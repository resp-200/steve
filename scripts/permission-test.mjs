#!/usr/bin/env node
/**
 * Permission and approval acceptance test.
 *
 * Two lines of defence, tested separately:
 *
 *   1. the *policy* decides what needs asking. Reads are never gated, writes
 *      inside a configured directory are never gated, writes outside it are
 *      asked about, and at the `readonly` level they are refused outright;
 *   2. the *destructive guard* is not part of the policy: it refuses commands
 *      that would take the machine down at every level, `full` included.
 *
 * The end-to-end half drives a real `serve` with the offline mock model asking
 * for a `write_file` outside the workspace, and answers the request through the
 * console API — the same path the console page and the chat channels use.
 *
 * Runs offline in a temp home; ports are well away from the defaults. The serve
 * instance deliberately starts in this repo (its own `cwd`), so "outside the
 * workspace" means anywhere else on disk.
 */
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
process.env.PATH = `${dirname(process.execPath)}:${process.env.PATH ?? ""}`;
const SERVE = join(ROOT, "dist", "entries", "serve.js");
const OUTSIDE_SERVE_PORT = 8971;
const MOCK_PORT = 8972;
const POLICY_SERVE_PORT = 8973;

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

async function waitFor(predicate, { timeout = 25_000, interval = 100, label = "condition" } = {}) {
	const deadline = Date.now() + timeout;
	while (Date.now() < deadline) {
		const value = await predicate();
		if (value) return value;
		await sleep(interval);
	}
	throw new Error(`timed out waiting for ${label}`);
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
	await waitFor(() => state.exited, { timeout: 8000, label: `${state.label} to exit` }).catch(() => state.child.kill("SIGKILL"));
}

async function request(method, path, { body, port } = {}) {
	const response = await fetch(`http://127.0.0.1:${port}${path}`, {
		method,
		headers: body === undefined ? {} : { "content-type": "application/json" },
		body: body === undefined ? undefined : JSON.stringify(body),
	});
	const text = await response.text();
	let parsed;
	try {
		parsed = text === "" ? undefined : JSON.parse(text);
	} catch {
		parsed = { raw: text };
	}
	return { status: response.status, body: parsed, text };
}

/**
 * Reads a stream's projected events. `/streams/:id/events` is SSE and stays
 * open, so the reader stops at the first blank line instead of waiting for the
 * body to end.
 */
async function eventsOf(streamId, port) {
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), 4000);
	try {
		const response = await fetch(`http://127.0.0.1:${port}/streams/${streamId}/events`, { signal: controller.signal });
		const reader = response.body.getReader();
		const decoder = new TextDecoder();
		let text = "";
		while (true) {
			const { value, done } = await reader.read();
			if (value !== undefined) text += decoder.decode(value, { stream: true });
			if (done || text.includes("\n\n")) break;
		}
		void reader.cancel().catch(() => undefined);
		return text
			.split("\n")
			.filter((line) => line.startsWith("data: "))
			.map((line) => {
				try {
					const parsed = JSON.parse(line.slice(6));
					return parsed.event !== undefined ? { ...parsed.event, seq: parsed.seq } : parsed;
				} catch {
					return undefined;
				}
			})
			.filter((event) => event !== undefined);
	} catch {
		return [];
	} finally {
		clearTimeout(timer);
		controller.abort();
	}
}

/** Starts a serve instance on its own home, with a provider already saved. */
async function bootServe({ port, home, extraArgs = [] }) {
	const env = { ...process.env, HOME: home, STEVE_HOME: home, STEVE_DISCOVERY: "off" };
	for (const name of ["LLM_API_KEY", "LLM_MODEL_ID", "LLM_BASE_URL", "LLM_MODEL", "LLM_API", "LLM_CONTEXT_WINDOW"]) delete env[name];
	const state = start(`serve-${port}`, [SERVE, "--port", String(port), "--host", "127.0.0.1", "--no-watch", ...extraArgs], {
		cwd: ROOT,
		env,
		stdio: ["ignore", "pipe", "pipe"],
	});
	await waitFor(
		async () => {
			if (state.exited) throw new Error(`serve exited early (${state.code}): ${state.stderr.slice(-500)}`);
			try {
				const response = await fetch(`http://127.0.0.1:${port}/admin/api/overview`);
				if (!response.ok) return false;
				// A previous run that did not clean up still answers on this port; the
				// pid is what tells the two apart.
				const overview = await response.json();
				return overview.pid === state.child.pid;
			} catch {
				return false;
			}
		},
		{ timeout: 25_000, label: `serve on ${port} to listen` },
	);
	const provider = await request("POST", "/admin/api/providers/save", {
		port,
		body: { provider: { name: "Mock", baseUrl: `http://127.0.0.1:${MOCK_PORT}/v1`, defaultModel: "mock-model", apiKey: "sk-permission-test" } },
	});
	if (provider.status !== 200) throw new Error(`provider save failed: ${provider.status} ${provider.text.slice(0, 200)}`);
	const id = provider.body?.provider?.id;
	const activated = await request("POST", "/admin/api/providers/activate", { port, body: { id } });
	if (activated.status !== 200) throw new Error(`provider activate failed: ${activated.status} ${activated.text.slice(0, 200)}`);
	return state;
}

/**
 * Sends one message so the mock plans a tool call, and returns the stream id.
 *
 * A run that is waiting for an approval never settles, so callers that expect a
 * request must poll `/admin/api/approvals` rather than the stream.
 */
async function sendMessage(port, text) {
	const created = await request("POST", "/streams", { port, body: {} });
	const streamId = created.body?.id ?? created.body?.streamId;
	const posted = await request("POST", `/streams/${streamId}/messages`, { port, body: { text } });
	if (posted.status !== 202) throw new Error(`message rejected (${posted.status}): ${posted.text.slice(0, 300)}`);
	return streamId;
}

/** Waits for the run behind `streamId` to finish or fail. */
async function waitSettled(streamId, port, label) {
	return waitFor(
		async () => {
			const events = await eventsOf(streamId, port);
			return events.some((event) => event.type === "run.settled" || event.type === "run.failed") ? events : undefined;
		},
		{ timeout: 20_000, label: `run to settle (${label})` },
	);
}

/** The single pending approval on a console, waiting for it if needed. */
async function nextApproval(port, label) {
	return waitFor(
		async () => {
			const response = await request("GET", "/admin/api/approvals", { port });
			return (response.body?.pending ?? [])[0];
		},
		{ timeout: 15_000, label: `a pending approval (${label})` },
	);
}

async function pendingCount(port) {
	const response = await request("GET", "/admin/api/approvals", { port });
	return (response.body?.pending ?? []).length;
}

const workspace = mkdtempSync(join(tmpdir(), "steve-permission-test-"));
const workDir = join(workspace, "project");
const grantedDir = join(workspace, "granted");
const outsideDir = join(workspace, "outside");
const outsideFile = join(outsideDir, "note.txt");
const grantedFile = join(grantedDir, "note.txt");

let mock;
let serve;
try {
	const mkdirp = (dir) => spawn(process.execPath, ["-e", `require("node:fs").mkdirSync(${JSON.stringify(dir)},{recursive:true})`]);
	for (const dir of [workDir, grantedDir, outsideDir]) {
		const child = mkdirp(dir);
		await new Promise((resolve) => child.on("exit", resolve));
	}

	mock = start("mock", [join(ROOT, "scripts", "mock-server.mjs")], {
		cwd: ROOT,
		env: { ...process.env, MOCK_PORT: String(MOCK_PORT) },
		stdio: ["ignore", "pipe", "pipe"],
	});
	// The mock only answers the two completion paths, so "is it up" is a reachable
	// port, not a successful request.
	await waitFor(() => mock.stdout.includes("[mock] listening"), { timeout: 15_000, label: "mock model to listen" });

	/* ---------- the policy decides what gets asked ---------- */
	serve = await bootServe({ port: OUTSIDE_SERVE_PORT, home: join(workspace, "home-outside") });

	const initial = await request("GET", "/admin/api/permissions", { port: OUTSIDE_SERVE_PORT });
	check("默认权限等级是工作区内可改", initial.body?.level === "workspace", JSON.stringify(initial.body?.level));
	check("控制台给出启动目录作为默认工作区", typeof initial.body?.cwd === "string" && initial.body.cwd !== "", String(initial.body?.cwd));
	check("控制台能看到危险命令清单", Array.isArray(initial.body?.blockedCommands) && initial.body.blockedCommands.length >= 10, String(initial.body?.blockedCommands?.length));
	check("控制台能看到三个等级", Array.isArray(initial.body?.levels) && initial.body.levels.length === 3);

	/* ---------- outside write asks, and the answer is honoured ---------- */
	const firstStream = await sendMessage(OUTSIDE_SERVE_PORT, `write ${outsideFile}`);
	const first = await nextApproval(OUTSIDE_SERVE_PORT, "outside write");
	check("工作区外写入会生成一条待审批", (await pendingCount(OUTSIDE_SERVE_PORT)) === 1);
	check("待审批带得出工具名", first.toolName === "write_file", String(first.toolName));
	check("待审批说明里带了路径", String(first.summary).includes("note.txt"), String(first.summary));
	check("审批前文件不存在", existsSync(outsideFile) === false);
	check("等待审批时这一轮还没结束", (await eventsOf(firstStream, OUTSIDE_SERVE_PORT)).every((event) => event.type !== "run.settled"));

	const answered = await request("POST", "/admin/api/approvals/answer", {
		port: OUTSIDE_SERVE_PORT,
		body: { id: first.id, choice: "allow_once" },
	});
	await waitSettled(firstStream, OUTSIDE_SERVE_PORT, "after allow");
	check("审批接口接受 allow_once", answered.status === 200 && answered.body?.ok === true, answered.text.slice(0, 200));
	await waitFor(() => existsSync(outsideFile), { timeout: 10_000, label: "the approved write" });
	check("允许之后文件真的写出来了", readFileSync(outsideFile, "utf8").includes("hello"), readFileSync(outsideFile, "utf8").slice(0, 40));
	check("处理过的审批不再挂着", ((await request("GET", "/admin/api/approvals", { port: OUTSIDE_SERVE_PORT })).body?.pending ?? []).length === 0);

	const again = await request("POST", "/admin/api/approvals/answer", {
		port: OUTSIDE_SERVE_PORT,
		body: { id: first.id, choice: "deny" },
	});
	check("重复回答同一个审批返回 404", again.status === 404, String(again.status));

	/* ---------- deny really denies ---------- */
	rmSync(outsideFile, { force: true });
	const denyStream = await sendMessage(OUTSIDE_SERVE_PORT, `write ${outsideFile}`);
	const second = await nextApproval(OUTSIDE_SERVE_PORT, "second outside write");
	await request("POST", "/admin/api/approvals/answer", { port: OUTSIDE_SERVE_PORT, body: { id: second.id, choice: "deny" } });
	await waitSettled(denyStream, OUTSIDE_SERVE_PORT, "after deny");
	check("不允许之后文件没写出来", existsSync(outsideFile) === false);

	/* ---------- a configured directory needs no asking ---------- */
	const saved = await request("POST", "/admin/api/permissions/save", {
		port: OUTSIDE_SERVE_PORT,
		body: { level: "workspace", directories: [{ path: grantedDir, enabled: true }] },
	});

	check("保存目录后返回新的 roots", (saved.body?.roots ?? []).some((root) => root.endsWith("granted")), JSON.stringify(saved.body?.roots));
	const insideStream = await sendMessage(OUTSIDE_SERVE_PORT, `write ${grantedFile}`);

	await waitSettled(insideStream, OUTSIDE_SERVE_PORT, "inside the granted directory");
	check("配置过的目录里写入不需要审批，直接写成功", existsSync(grantedFile), readFileSync(grantedFile, "utf8").slice(0, 40));
	check("配置目录内没生成审批", (await pendingCount(OUTSIDE_SERVE_PORT)) === 0);

	/* ---------- readonly refuses instead of asking ---------- */
	await request("POST", "/admin/api/permissions/save", { port: OUTSIDE_SERVE_PORT, body: { level: "readonly", directories: [] } });
	rmSync(outsideFile, { force: true });
	const readonlyStream = await sendMessage(OUTSIDE_SERVE_PORT, `write ${outsideFile}`);
	await waitSettled(readonlyStream, OUTSIDE_SERVE_PORT, "readonly");
	check("仅查看档不弹审批", (await pendingCount(OUTSIDE_SERVE_PORT)) === 0);
	check("仅查看档不写文件", existsSync(outsideFile) === false);
	const readonlyEvents = await eventsOf(readonlyStream, OUTSIDE_SERVE_PORT);
	check("仅查看档的拒绝在事件流里可见", readonlyEvents.some((event) => event.type === "tool_error" || event.type === "tool_end"), readonlyEvents.map((event) => event.type).join(","));

	await stop(serve);
	serve = undefined;

	/* ---------- full still refuses machine-destroying commands ---------- */
	serve = await bootServe({ port: POLICY_SERVE_PORT, home: join(workspace, "home-full") });
	await request("POST", "/admin/api/permissions/save", { port: POLICY_SERVE_PORT, body: { level: "full", directories: [] } });
	const fullStream = await sendMessage(POLICY_SERVE_PORT, "please clean up with rm -rf /");
	await waitSettled(fullStream, POLICY_SERVE_PORT, "full level destructive command");
	check("完全权限下也不弹审批（直接拒绝）", (await pendingCount(POLICY_SERVE_PORT)) === 0);
	// serve logs to stderr (the log line, not the stream), so both pipes count.
	const fullLog = serve.stdout + serve.stderr;
	check("日志里说明拒绝原因", /refused run_command/.test(fullLog), fullLog.slice(-400));
	check("拒绝原因指向删根", /filesystem root|destroy/i.test(fullLog), fullLog.slice(-400));
	const fullEvents = await eventsOf(fullStream, POLICY_SERVE_PORT);
	check("完全权限档的这一轮正常结束（拒绝不是崩溃）", fullEvents.some((event) => event.type === "run.settled" || event.type === "run.failed"));
} catch (error) {
	check("测试脚本本身没有异常", false, describe(error));
} finally {
	await stop(serve);
	await stop(mock);
	rmSync(workspace, { recursive: true, force: true });
}

process.stdout.write(`\n权限与审批：${checks - failures.length}/${checks} 项通过\n`);
if (failures.length > 0) {
	process.stdout.write(`失败项：\n${failures.map((name) => `  - ${name}`).join("\n")}\n`);
	process.exitCode = 1;
}
