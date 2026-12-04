#!/usr/bin/env node
/**
 * Reminder acceptance test: "10 分钟后提醒我开会" has to actually arrive.
 *
 * The bug this test exists for shipped three ways at once, and each one is a
 * check here:
 *
 *   1. **The sentence is understood.** "多久以后通知我" is parsed without a model
 *      turn, and a reminder written that way shows up in the console — they are
 *      the same `~/.steve/reminders.json`. They used to be two different files
 *      (`~/.steve/watch.json` for the console, `<cwd>/.steve/watch.json` for the
 *      engine), so the page stayed empty.
 *   2. **It fires.** A one-off reminder's cron has to match the target minute and
 *      nothing else — a `m h dom mon *` expression with both day fields restricted
 *      matched a year out, which is the second bug this pins down.
 *   3. **The answer is delivered.** The run's output is pushed back to the
 *      conversation that asked, and `lastFiredAt` is written so the console can
 *      say it went out.
 *
 * A fourth check matters as much as the others: a restart re-arms what is on
 * disk, because a reminder that dies with the process is not a reminder.
 *
 * Ports: serve 8977, mock 8978.
 */
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const SERVE = join(ROOT, "dist", "entries", "serve.js");
const MOCK = join(ROOT, "scripts", "mock-server.mjs");
const SERVE_PORT = 8977;
const MOCK_PORT = 8978;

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

async function waitFor(predicate, { timeout = 25_000, interval = 150, label = "condition" } = {}) {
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
	// SIGKILL frees the port only once the process is actually gone; restarting
	// before that loses the bind and every later request fails with ECONNREFUSED.
	state.child.kill("SIGKILL");
	await waitFor(() => state.exited, { timeout: 5000, label: `${state.label} to exit after SIGKILL` }).catch(() => undefined);
}

/** A closed port refuses the connection; that is how a restart knows the old socket is gone. */
async function portClosed(port) {
	try {
		await fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(500) });
		return false;
	} catch {
		return true;
	}
}

async function request(method, path, { body, port = SERVE_PORT } = {}) {
	// A just-restarted server refuses the first connection for a few hundred ms;
	// that is a startup race, not a failed check.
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

/** One message, no model turn expected: the reply comes back in the 202. */
async function say(text, streamId) {
	const target = streamId ?? (await request("POST", "/streams", { body: { cwd: workspace } })).body?.streamId;
	const sent = await request("POST", `/streams/${target}/messages`, { body: { text } });
	return { streamId: target, status: sent.status, body: sent.body, reply: String(sent.body?.reply ?? "") };
}

const workspace = mkdtempSync(join(tmpdir(), "steve-reminder-"));
const steveHome = join(workspace, ".steve");
const remindersFile = join(steveHome, "reminders.json");
mkdirSync(steveHome, { recursive: true });

function readReminders() {
	try {
		return JSON.parse(readFileSync(remindersFile, "utf8"));
	} catch {
		return [];
	}
}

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
	// Startup is allowed a wide budget: CI runners are slow and this boot follows
	// a kill, so the failure must say whether the process died or merely crawled.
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

try {
	mock = start("mock", [MOCK], { cwd: workspace, env: { ...env, MOCK_PORT: String(MOCK_PORT) }, stdio: ["ignore", "pipe", "pipe"] });
	await waitFor(() => (/listening on/.test(mock.stdout + mock.stderr) ? true : undefined), { timeout: 15_000, label: "the mock model to listen" }).catch(() => undefined);

	serve = await boot("serve");
	check("服务在没有提醒时也能启动", !serve.exited && /listening on/.test(serve.stdout + serve.stderr), (serve.stderr + serve.stdout).slice(-300));

	/* ---------- 1. the console starts empty and shares the file ---------- */

	const empty = await request("GET", "/admin/api/schedules");
	check("控制台的定时任务读的是提醒文件", empty.status === 200 && empty.body?.ok === true && String(empty.body?.file ?? "").endsWith("reminders.json"), `${empty.status}: ${empty.text.slice(0, 240)}`);
	check("空列表不是错误", Array.isArray(empty.body?.reminders) && empty.body.reminders.length === 0, empty.text.slice(0, 200));
	check("保存后不需要重启", empty.body?.restartRequired === false, String(empty.body?.restartRequired));

	/* ---------- 2. "多久以后提醒我" is understood without a model turn ---------- */

	const created = await say("1分钟后提醒我开会");
	check("「1 分钟后提醒我开会」不花模型轮次", created.status === 202 && created.body?.command === true, `${created.status}: ${JSON.stringify(created.body).slice(0, 240)}`);
	check("回复里说了定在什么时候", /已经定好了/.test(created.reply) && /开会/.test(created.reply), created.reply.slice(0, 240));

	const stored = readReminders();
	check("提醒写进了 reminders.json", stored.length === 1 && stored[0]?.prompt === "开会", JSON.stringify(stored).slice(0, 300));
	const once = stored[0] ?? {};
	check("一次性提醒记成 once", once.kind === "once", String(once.kind));
	// Day-of-month and weekday in one cron means "either" (standard cron), so a
	// one-off may pin only the date. What must hold is that the weekday field is
	// left `*` and the next match is this year, not next week.
	const cronFields = String(once.cron ?? "").split(/\s+/);
	check("一次性提醒只钉日期、不钉星期（否则会每周重复）", cronFields.length === 5 && cronFields[4] === "*" && cronFields[3] !== "*", String(once.cron));

	const listedAfter = await request("GET", "/admin/api/schedules");
	check("控制台立刻能看到聊天里定的提醒", (listedAfter.body?.reminders ?? []).some((item) => item.name === once.name), JSON.stringify(listedAfter.body?.reminders?.map((item) => item.name)));
	check("控制台算出了下次触发时间", Number((listedAfter.body?.reminders ?? [])[0]?.nextAt) > Date.now(), String((listedAfter.body?.reminders ?? [])[0]?.nextAt));

	/* ---------- 3. it fires, and the answer comes back ---------- */

	// A one-off reminder is minute-precision and fired by the engine's minute tick,
	// so wait for the fire rather than assume it happened.
	const fired = await waitFor(() => {
		const rows = readReminders();
		return rows.some((item) => item.name === once.name && item.lastFiredAt !== undefined) ? rows : undefined;
	}, { timeout: 240_000, interval: 500, label: "the reminder to fire" }).catch(() => undefined);
	const firedRow = (fired ?? []).find((item) => item.name === once.name);
	check("到点真的触发了", fired !== undefined, fired === undefined ? `never fired; log: ${(serve.stdout + serve.stderr).split("\n").filter((line) => /reminder|trigger/.test(line)).slice(-6).join(" | ")}` : "ok");
	check("落盘了最后触发时间（控制台靠它显示结果）", typeof firedRow?.lastFiredAt === "number", JSON.stringify(firedRow).slice(0, 300));

	const afterFire = await request("GET", "/admin/api/schedules");
	const row = (afterFire.body?.reminders ?? []).find((item) => item.name === once.name);
	check("控制台显示了「已送出」而不是错误", row?.lastError === undefined, JSON.stringify(row).slice(0, 300));

	// The run's own stream holds the transcript: the trigger's message, and the
	// run it started. Read it as a list of events, so a failure names what was
	// missing instead of printing a wall of JSON.
	const runStream = String(firedRow?.targetStream ?? "");
	const runEvents = runStream === "" ? [] : await (async () => {
		// `/events` is SSE and stays open, so stop at the first blank line rather than
		// waiting for a body end that never comes.
		const controller = new AbortController();
		const timer = setTimeout(() => controller.abort(), 4000);
		try {
			const response = await fetch(`http://127.0.0.1:${SERVE_PORT}/streams/${runStream}/events?from=1&audience=full`, { signal: controller.signal });
			const reader = response.body.getReader();
			const decoder = new TextDecoder();
			let text = "";
			while (true) {
				const { value, done } = await reader.read();
				if (value !== undefined) text += decoder.decode(value, { stream: true });
				if (text.includes("\n\n") || done) break;
			}
			void reader.cancel().catch(() => undefined);
			return text
				.split("\n")
				.filter((line) => line.startsWith("data: "))
				.map((line) => {
					try {
						const parsed = JSON.parse(line.slice(6));
						return parsed.event ?? parsed;
					} catch {
						return undefined;
					}
				})
				.filter((event) => event !== undefined);
		} catch {
			return [];
		} finally {
			clearTimeout(timer);
		}
	})();
	const types = runEvents.map((event) => String(event.type));
	check("触发流里有这次触发的记录", types.includes("trigger.fired"), types.join(", ").slice(0, 200));
	check("触发后真的跑了一次", types.includes("run.started") || types.includes("run.settled"), types.join(", ").slice(0, 240));
	check("运行的是提醒的内容", runEvents.some((event) => String(event.text ?? "").includes("开会")), types.join(", ").slice(0, 240));

	/* ---------- 4. a restart re-arms what is on disk ---------- */

	const again = await say("每天下午6点提醒我交周报");
	check("重复提醒按 cron 记下来", again.status === 202 && String(again.body?.reply ?? "").includes("18 * * *"), again.reply.slice(0, 240));
	const beforeRestart = readReminders().filter((item) => item.kind === "cron");
	check("重复提醒落在文件里", beforeRestart.length === 1 && beforeRestart[0]?.cron === "0 18 * * *", JSON.stringify(beforeRestart).slice(0, 300));

	const firstPid = serve.child.pid;
	await stop(serve);
	// The exit event and the socket release are not the same moment. Booting while
	// the old listener still holds 8977 would make the new serve fail to bind, so
	// wait until the port actually refuses a connection.
	await waitFor(() => portClosed(SERVE_PORT), { timeout: 10_000, interval: 100, label: `port ${SERVE_PORT} to be released` }).catch(() => undefined);
	serve = await boot("serve again");
	check("重启后服务起来了", !serve.exited && serve.child.pid !== firstPid, `pid ${firstPid} -> ${serve.child.pid}`);
	const afterRestart = await request("GET", "/admin/api/schedules");
	check("重启后提醒还在", (afterRestart.body?.reminders ?? []).some((item) => item.cron === "0 18 * * *"), JSON.stringify(afterRestart.body?.reminders?.map((item) => item.cron)));
	check("重启后重新武装了定时器", /reminder.? boot: 2 reminder\(s\) armed/.test(serve.stdout + serve.stderr), (serve.stdout + serve.stderr).split("\n").filter((line) => line.includes("[reminder]")).slice(-3).join(" | "));

	/* ---------- 5. list and cancel ---------- */

	const listing = await say("看提醒");
	check("「看提醒」直接回答", listing.body?.command === true, JSON.stringify(listing.body).slice(0, 200));
	check("列出的都是当前提醒", listing.reply.includes("交周报") && /共 \d+ 条/.test(listing.reply), listing.reply.slice(0, 300));

	const recurring = readReminders().find((item) => item.kind === "cron");
	const cancelled = await say(`取消提醒 ${recurring?.name ?? "missing"}`);
	check("「取消提醒」直接回答", cancelled.body?.command === true && /已取消/.test(cancelled.reply), cancelled.reply.slice(0, 200));
	check("取消后文件里真的没了", !readReminders().some((item) => item.name === recurring?.name), JSON.stringify(readReminders()).slice(0, 300));
	const cancelMissing = await say("取消提醒 nope");
	check("取消不存在的提醒会说没有", /没有叫/.test(cancelMissing.reply), cancelMissing.reply.slice(0, 200));

	/* ---------- 6. the console writes and deletes, live ---------- */

	const saved = await request("POST", "/admin/api/schedules/save", { body: { name: "console-demo", cron: "30 8 * * 1", prompt: "整理上周五到今天的提交，写一份周报" } });
	check("控制台能新增提醒", saved.status === 200 && saved.body?.ok === true && saved.body?.restartRequired === false, `${saved.status}: ${saved.text.slice(0, 240)}`);
	check("控制台新增的提醒落到同一个文件", readReminders().some((item) => item.name === "console-demo" && item.cron === "30 8 * * 1"), JSON.stringify(readReminders().map((item) => item.name)));
	check("保存后立刻生效，没有重启", serve.child.pid !== firstPid + 0 && !serve.exited && /console save/.test(serve.stdout + serve.stderr), (serve.stdout + serve.stderr).split("\n").filter((line) => line.includes("[reminder]")).slice(-2).join(" | "));

	const badCron = await request("POST", "/admin/api/schedules/save", { body: { name: "bad", cron: "nope", prompt: "x" } });
	check("坏 cron 被拒绝", badCron.status === 400 && badCron.body?.ok === false, `${badCron.status}: ${badCron.text.slice(0, 200)}`);
	const noPrompt = await request("POST", "/admin/api/schedules/save", { body: { name: "empty", cron: "0 9 * * *", prompt: "  " } });
	check("缺内容被拒绝", noPrompt.status === 400 && String(noPrompt.body?.error ?? "").length > 0, noPrompt.text.slice(0, 200));

	const removed = await request("POST", "/admin/api/schedules/delete", { body: { name: "console-demo" } });
	check("控制台能删除提醒", removed.status === 200 && removed.body?.ok === true, `${removed.status}: ${removed.text.slice(0, 200)}`);
	const removedMissing = await request("POST", "/admin/api/schedules/delete", { body: { name: "console-demo" } });
	check("删第二次说没有", removedMissing.body?.ok === false && /没有叫/.test(String(removedMissing.body?.error ?? "")), removedMissing.text.slice(0, 200));

	/* ---------- 7. a hand-written file is picked up (hot reload) ---------- */

	writeFileSync(remindersFile, JSON.stringify([
		{
			name: "hand-written",
			kind: "cron",
			cron: "0 7 * * *",
			timezone: "Asia/Shanghai",
			prompt: "读一遍今天的日程",
			targetStream: "reminder-hand-written",
			deliverTo: { channel: "console", key: "reminder-hand-written" },
			createdAt: Date.now(),
		},
	], null, "\t"));
	const hot = await waitFor(async () => {
		const data = await request("GET", "/admin/api/schedules");
		return (data.body?.reminders ?? []).some((item) => item.name === "hand-written") ? data.body : undefined;
	}, { timeout: 15_000, label: "the edited file to be picked up" }).catch(() => undefined);
	check("手写进文件的提醒会被热加载", hot !== undefined, "file edit never took effect");
	check("热加载没有重启服务", !serve.exited, `exited=${serve.exited}`);

	/* ---------- 8. the console page ---------- */

	const page = await (await fetch(`http://127.0.0.1:${SERVE_PORT}/admin`)).text();
	check("控制台有定时提醒页", page.includes('id="view-schedules"') && page.includes('data-view="schedules"'), "missing view-schedules");
	check("页面说清了与聊天是同一份数据", page.includes("同一份数据"), "missing the shared-store note");
	// The schedules form itself must not ask for a restart; other forms on the page
	// (system config, wechat login) still say so and are none of this test's business.
	check("定时提醒的保存不再要求重启", page.includes("保存即生效") && !/定时提醒[\s\S]{0,4000}需重启服务生效/.test(page), "the schedules section still mentions a restart");
	check("页面读的是 reminders 而不是 schedules", page.includes("data.reminders"), "page still reads data.schedules only");

	check("整个过程服务没有退出", !serve.exited, `exited=${serve.exited} code=${serve.code}`);
} catch (error) {
	check("reminder-test 跑完了没抛异常", false, describe(error));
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
