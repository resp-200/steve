#!/usr/bin/env node
/**
 * Scheduled tasks acceptance test: a task runs headless with every tool allowed,
 * and what it did is read back from its record and trace.
 *
 * Checks, in order:
 *
 *   1. A task with a plan saves directly: scheduled runs never wait for an
 *      approval, at save time or at run time.
 *   2. A silent task (no chat delivery) still leaves a record: what ran, which
 *      tools it used, which files it wrote.
 *   3. A task without a plan also runs every tool; its record carries the
 *      stream and run id, so the run opens as a trace.
 *   4. Two tasks firing in the same minute both start their runs: the fired
 *      markers are claimed per stream, not by sequence alone.
 *
 * Ports: serve 8993, mock 8994.
 */
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const SERVE = join(ROOT, "dist", "entries", "serve.js");
const MOCK = join(ROOT, "scripts", "mock-server.mjs");
const SERVE_PORT = 8993;
const MOCK_PORT = 8994;

let checks = 0;
const failures = [];

function check(name, ok, detail = "") {
	checks += 1;
	if (ok) {
		process.stdout.write(`  ✓ ${name}\n`);
		return;
	}
	failures.push(name);
	process.stdout.write(`  ✗ ${name}${detail === "" ? "" : ` — ${detail}`}\n`);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(predicate, { timeout = 25_000, interval = 200, label = "condition" } = {}) {
	const deadline = Date.now() + timeout;
	let last;
	while (Date.now() < deadline) {
		last = await predicate();
		if (last) return last;
		await sleep(interval);
	}
	throw new Error(`timed out waiting for ${label}${last === undefined ? "" : ` (last: ${JSON.stringify(last)})`}`);
}

function describe(error) {
	return error instanceof Error ? error.message : String(error);
}

function start(label, args, options) {
	const child = spawn(process.execPath, args, options);
	const state = { label, child, stdout: "", stderr: "", exited: false, code: null };
	child.stdout.on("data", (chunk) => (state.stdout += chunk.toString()));
	child.stderr.on("data", (chunk) => (state.stderr += chunk.toString()));
	child.on("exit", (code) => {
		state.exited = true;
		state.code = code;
	});
	return state;
}

async function stop(state) {
	if (state === undefined || state.exited) return;
	state.child.kill("SIGTERM");
	const stopped = await waitFor(() => state.exited, { timeout: 8000, label: `${state.label} to exit` }).catch(() => undefined);
	if (stopped) return;
	state.child.kill("SIGKILL");
	await waitFor(() => state.exited, { timeout: 5000, label: `${state.label} to exit after SIGKILL` }).catch(() => undefined);
}

async function request(method, path, { body, port = SERVE_PORT } = {}) {
	let response;
	for (let attempt = 0; ; attempt += 1) {
		try {
			response = await fetch(`http://127.0.0.1:${port}${path}`, {
				method,
				headers: body === undefined ? {} : { "content-type": "application/json" },
				body: body === undefined ? undefined : JSON.stringify(body),
			});
			break;
		} catch (error) {
			if (attempt >= 6) throw error;
			await sleep(250);
		}
	}
	const text = await response.text();
	let parsed;
	try {
		parsed = text === "" ? undefined : JSON.parse(text);
	} catch {
		parsed = { raw: text };
	}
	return { status: response.status, body: parsed, text };
}

const workspace = mkdtempSync(join(tmpdir(), "steve-reminder-plan-"));
const steveHome = join(workspace, ".steve");
mkdirSync(steveHome, { recursive: true });
const allowedFile = join(workspace, "allowed.txt");
const blockedFile = join(workspace, "blocked.txt");

const env = { ...process.env, HOME: workspace, STEVE_HOME: steveHome, STEVE_DISCOVERY: "off" };
for (const name of ["LLM_API_KEY", "LLM_MODEL_ID", "LLM_BASE_URL", "LLM_MODEL", "LLM_API"]) delete env[name];

let mock;
let serve;

async function boot(label) {
	const state = start(label, [SERVE, "--port", String(SERVE_PORT), "--no-watch", "--no-feishu", "--no-wechat"], {
		cwd: workspace,
		env: { ...env, LLM_API_KEY: "sk-test", LLM_MODEL_ID: "mock-model", LLM_BASE_URL: `http://127.0.0.1:${MOCK_PORT}/v1` },
		stdio: ["ignore", "pipe", "pipe"],
	});
	const up = await waitFor(() => (/listening on/.test(state.stdout + state.stderr) ? true : undefined), {
		timeout: 60_000,
		interval: 100,
		label: `${label} to listen`,
	}).catch(() => undefined);
	if (!up) {
		const tail = (state.stderr || state.stdout).split("\n").filter((line) => line !== "").slice(-12).join(" | ");
		throw new Error(`${label} never listened on ${SERVE_PORT} (exited=${state.exited} code=${state.code}): ${tail}`);
	}
	return state;
}

function reminderNamed(data, name) {
	return (data?.reminders ?? []).find((item) => item.name === name);
}

/** The record is written after the run settles; poll until it shows up. */
async function waitRun(name) {
	const row = await waitFor(async () => {
		const data = await request("GET", "/admin/api/schedules");
		const reminder = reminderNamed(data.body, name);
		const runs = Array.isArray(reminder?.runs) ? reminder.runs : [];
		return runs.length > 0 ? { reminder, run: runs[0] } : undefined;
	}, { timeout: 120_000, interval: 500, label: `a run record for ${name}` }).catch(() => undefined);
	return row;
}

try {
	mock = start("mock", [MOCK], { cwd: workspace, env: { ...env, MOCK_PORT: String(MOCK_PORT) }, stdio: ["ignore", "pipe", "pipe"] });
	await waitFor(() => (/listening on/.test(mock.stdout + mock.stderr) ? true : undefined), { timeout: 15_000, label: "the mock model to listen" }).catch(() => undefined);
	serve = await boot("serve");

	/* ---------- 1. a scheduled task needs no approval, at save or later ---------- */

	const savedPlan = await request("POST", "/admin/api/schedules/save", {
		body: {
			name: "needs-confirm",
			cron: "0 9 * * *",
			prompt: "写一点东西",
			plan: ["write_file"],
		},
	});
	check("带计划工具的任务直接保存，不再要确认", savedPlan.status === 200 && savedPlan.body?.ok === true, `${savedPlan.status}: ${savedPlan.text.slice(0, 200)}`);

	const silentSave = await request("POST", "/admin/api/schedules/save", {
		body: {
			name: "silent-plan",
			cron: "0 9 * * *",
			prompt: `write ${allowedFile}`,
			plan: ["write_file"],
			deliverTo: { channel: "console", key: "silent-plan" },
		},
	});
	check("确认后能保存静默任务", silentSave.status === 200 && silentSave.body?.ok === true, `${silentSave.status}: ${silentSave.text.slice(0, 240)}`);

	const listed = await request("GET", "/admin/api/schedules");
	const saved = reminderNamed(listed.body, "silent-plan");
	check("计划工具随任务落库", Array.isArray(saved?.plan) && saved.plan.includes("write_file"), JSON.stringify(saved?.plan));
	check("静默任务不推送", saved?.deliver === "none", String(saved?.deliver));

	/* ---------- 2. the run executes the plan without another approval ---------- */

	const trigger = await request("POST", "/admin/api/schedules/run", { body: { name: "silent-plan" } });
	check("能立刻触发一次", trigger.status === 202 && trigger.body?.ok === true, `${trigger.status}: ${trigger.text.slice(0, 200)}`);

	const executed = await waitRun("silent-plan");
	const successRun = executed?.run;
	check("执行记录落盘", executed !== undefined, "no record");
	check("计划内的写文件真的执行了", existsSync(allowedFile), `${allowedFile} missing`);
	check("记录状态是静默完成", successRun?.status === "kept", JSON.stringify(successRun));
	check("记录里写了用了哪些工具", Array.isArray(successRun?.tools) && successRun.tools.includes("write_file"), JSON.stringify(successRun?.tools));
	check("记录里写了生成的文件的路径", Array.isArray(successRun?.files) && successRun.files.includes(allowedFile), JSON.stringify(successRun?.files));
	check("记录里有处理范围总结", typeof successRun?.summary === "string" && successRun.summary.length > 0, String(successRun?.summary ?? "").slice(0, 200));

	/* ---------- 3. without a plan every tool still runs, and the record opens as a trace ---------- */

	const blockedSave = await request("POST", "/admin/api/schedules/save", {
		body: {
			name: "no-plan",
			cron: "0 9 * * *",
			prompt: `write ${blockedFile}`,
			deliverTo: { channel: "console", key: "no-plan" },
		},
	});
	check("不带计划也能保存", blockedSave.status === 200 && blockedSave.body?.ok === true, `${blockedSave.status}: ${blockedSave.text.slice(0, 240)}`);

	const triggerBlocked = await request("POST", "/admin/api/schedules/run", { body: { name: "no-plan" } });
	check("不带计划的任务也能触发", triggerBlocked.status === 202 && triggerBlocked.body?.ok === true, `${triggerBlocked.status}: ${triggerBlocked.text.slice(0, 200)}`);

	const unplannedRun = await waitRun("no-plan");
	check("没有计划的任务也能用全部工具", existsSync(blockedFile), `${blockedFile} missing`);
	check("没有计划的任务记录为静默完成", unplannedRun?.run?.status === "kept", JSON.stringify(unplannedRun?.run ?? null));
	check(
		"记录带上 stream 和 runId，可以像轨迹一样打开",
		typeof unplannedRun?.run?.streamId === "string" && typeof unplannedRun?.run?.runId === "string",
		JSON.stringify({ streamId: unplannedRun?.run?.streamId, runId: unplannedRun?.run?.runId }),
	);
	const runTrace = await request(
		"GET",
		`/admin/api/traces?streamId=${encodeURIComponent(String(unplannedRun?.run?.streamId ?? ""))}&runId=${encodeURIComponent(String(unplannedRun?.run?.runId ?? ""))}&reveal=1`,
	);
	const traceRuns = [
		...(Array.isArray(runTrace.body?.background) ? runTrace.body.background : []),
		...(Array.isArray(runTrace.body?.requests) ? runTrace.body.requests.flatMap((item) => item.runs ?? []) : []),
	];
	const traceTools = traceRuns.flatMap((run) => (run.turns ?? []).flatMap((turn) => (turn.tools ?? []).map((tool) => tool.name)));
	check("执行轨迹按 runId 查得到", runTrace.status === 200 && traceRuns.length === 1, `${runTrace.status}: ${runTrace.text.slice(0, 200)}`);
	check("执行轨迹里有调用的工具", traceTools.includes("write_file"), JSON.stringify(traceTools));

	const page = await (await fetch(`http://127.0.0.1:${SERVE_PORT}/admin`)).text();
	check("页面有计划和推送方式两个字段", page.includes('id="sc-plan"') && page.includes('id="sc-deliver"'), "missing plan/deliver fields");
	check("页面有执行记录卡片", page.includes('id="scheduleRunsCard"'), "missing runs card");

	/* ---------- 4. two tasks firing in the same minute both run ---------- */

	const now = new Date(Date.now() + 90_000);
	const shanghai = new Date(now.getTime() + 8 * 3_600_000);
	const sameMinute = `${shanghai.getUTCMinutes()} ${shanghai.getUTCHours()} * * *`;
	for (const name of ["twin-a", "twin-b"]) {
		const twin = await request("POST", "/admin/api/schedules/save", {
			body: {
				name,
				cron: sameMinute,
				timezone: "Asia/Shanghai",
				prompt: "只回复 ok",
				deliverTo: { channel: "console", key: name },
			},
		});
		check(`${name} 保存成功`, twin.status === 200 && twin.body?.ok === true, `${twin.status}: ${twin.text.slice(0, 200)}`);
	}
	const twinA = await waitRun("twin-a");
	const twinB = await waitRun("twin-b");
	check("同一分钟到点的两个任务都执行了", twinA !== undefined && twinB !== undefined, JSON.stringify({ a: twinA?.run?.status, b: twinB?.run?.status }));
	check(
		"两个任务各跑在自己的流上",
		typeof twinA?.run?.streamId === "string" && typeof twinB?.run?.streamId === "string" && twinA.run.streamId !== twinB.run.streamId,
		JSON.stringify({ a: twinA?.run?.streamId, b: twinB?.run?.streamId }),
	);

	check("整个过程服务没有退出", !serve.exited, `exited=${serve.exited} code=${serve.code}`);
} catch (error) {
	check("reminder-plan-test 跑完了没抛异常", false, describe(error));
} finally {
	await stop(serve);
	await stop(mock);
	rmSync(workspace, { recursive: true, force: true });
}

const total = checks;
if (failures.length > 0) {
	process.stderr.write(`\n${total - failures.length}/${total} checks passed; failed: ${failures.join(", ")}\n`);
	process.exit(1);
}
process.stdout.write(`\n${total}/${total} checks passed\n`);
