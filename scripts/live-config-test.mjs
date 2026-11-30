#!/usr/bin/env node
/**
 * Live model configuration acceptance test: a server that boots with no model.
 *
 * This is the fresh-machine path — `npm i -g @zhyoung/steve && steve start` on a
 * machine with no `~/.steve/.env` and no saved provider. Before, `serve` died in
 * `loadConfig()` before the console was listening, which made the one screen that
 * could fix it unreachable. The rules under test:
 *
 *   1. no usable model is a *state*, not a crash: the process starts, the console
 *      answers, and the overview says `source: "none"` with a reason;
 *   2. saving and activating a provider takes effect on the next message **in the
 *      same process** (the pid never changes) — no restart, no supervisor;
 *   3. a turn with no model fails with an actionable message instead of a stack
 *      trace or a 401 from a gateway;
 *   4. the console view never carries the API key.
 *
 * Runs offline: `scripts/mock-server.mjs` is the model from the moment a provider
 * points at it. Home and STEVE_HOME both go into a temp directory, and the env
 * that would have saved the boot (`LLM_API_KEY` etc.) is explicitly unset.
 */
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const SERVE = join(ROOT, "dist", "entries", "serve.js");
const SERVE_PORT = 8961;
const MOCK_PORT = 8962;
const RAW_KEY = "sk-live-config-1234567890";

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

const workspace = mkdtempSync(join(tmpdir(), "steve-live-config-test-"));
const steveHome = join(workspace, ".steve");

/** Calls the console API; `token` doubles as the auth header when set. */
async function request(method, path, { body, port = SERVE_PORT } = {}) {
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
 * Reads a stream's projected events.
 *
 * `/streams/:id/events` is an SSE endpoint that stays open, so `response.text()`
 * never resolves — the reader has to stop at the first blank line. Everything we
 * assert on is in the replay, so "read until the first `\n\n` then abort" is the
 * whole client this test needs.
 */
async function eventsOf(streamId) {
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), 4000);
	try {
		const response = await fetch(`http://127.0.0.1:${SERVE_PORT}/streams/${streamId}/events`, { signal: controller.signal });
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

/** The env a machine would have if the user never configured a model. */
const bareEnv = { ...process.env, HOME: workspace, STEVE_HOME: steveHome, STEVE_DISCOVERY: "off" };
for (const name of ["LLM_API_KEY", "LLM_MODEL_ID", "LLM_BASE_URL", "LLM_MODEL", "LLM_API", "LLM_CONTEXT_WINDOW"]) delete bareEnv[name];

let mock;
let serve;
try {
	/* ---------- boot with nothing configured ---------- */

	serve = start("serve", [SERVE, "--port", String(SERVE_PORT), "--no-watch"], {
		cwd: workspace,
		env: bareEnv,
		stdio: ["ignore", "pipe", "pipe"],
	});
	await waitFor(() => (/listening on/.test(serve.stdout + serve.stderr) ? true : undefined), { timeout: 25_000, label: "serve to listen" }).catch(() => undefined);
	check("没有任何模型配置时服务照样启动", !serve.exited && /listening on/.test(serve.stdout + serve.stderr), `exited=${serve.exited} code=${serve.code} stdout=${serve.stdout.slice(-300)} stderr=${serve.stderr.slice(-300)}`);
	check("启动日志明确说了「还没配模型，去控制台配」", /no model configured yet/.test(serve.stdout + serve.stderr), (serve.stdout + serve.stderr).slice(-400));
	const bootPid = serve.child.pid;

	const page = await request("GET", "/admin");
	check("控制台页面可访问（不需要先有模型）", page.status === 200);

	const overview = await request("GET", "/admin/api/overview");
	const state0 = overview.body?.configState;
	check("overview 报告 source=none", state0?.source === "none", JSON.stringify(state0));
	check("overview 给出可读的原因", typeof state0?.reason === "string" && state0.reason.length > 0, JSON.stringify(state0?.reason));
	check("overview 说明 .env 缺什么", /LLM_/.test(String(state0?.envProblem)), String(state0?.envProblem));
	check("没有配置时 providerCount 为 0", state0?.providerCount === 0, String(state0?.providerCount));

	/* ---------- a turn with no model fails with words, not a stack trace ---------- */

	const stream = await request("POST", "/streams", { body: { cwd: workspace } });
	const streamId = stream.body?.streamId;
	check("没有模型时也能开会话", typeof streamId === "string" && streamId.length > 0, JSON.stringify(stream.body));

	const message = await request("POST", `/streams/${streamId}/messages`, { body: { text: "你好" } });
	check("没有模型时发消息仍然受理（202）", message.status === 202, `${message.status}: ${message.text.slice(0, 200)}`);
	const runId = message.body?.runId;
	await waitFor(async () => (await eventsOf(streamId)).find((event) => event.type === "run.failed" || event.type === "run.settled"), {
		timeout: 20_000,
		label: "the run to settle",
	}).catch(() => undefined);
	const parsed = await eventsOf(streamId);
	const failedEvents = parsed.filter((event) => event.type === "run.failed" && event.runId === runId);
	check("没有模型的那一轮以 run.failed 结束，而不是静默成功", failedEvents.length > 0, `runId=${runId}, events=${JSON.stringify(parsed.map((event) => event.type))}`);
	// Projection strips the text on purpose (provider errors are internal); the
	// actionable wording lives in `configState.reason`, checked above, and reaches
	// chat channels through `terminal.error`. Here we only require that the failure
	// is reported as non-retryable and carries no stack trace into the stream.
	check("失败事件标记为不可重试", failedEvents.every((event) => event.retryable === false), JSON.stringify(failedEvents));
	check("失败事件里没有内部异常名", !/TypeError|Cannot read properties/.test(JSON.stringify(parsed)), JSON.stringify(failedEvents));

	/* ---------- save + activate a provider: live, same process ---------- */

	mock = start("mock", [join(ROOT, "scripts", "mock-server.mjs")], {
		cwd: ROOT,
		env: { ...bareEnv, MOCK_PORT: String(MOCK_PORT) },
		stdio: ["ignore", "pipe", "pipe"],
	});
	await waitFor(() => (/listening|ready|mock/i.test(mock.stdout + mock.stderr) ? true : undefined), { timeout: 15_000, label: "the mock model to listen" }).catch(() => sleep(1500));

	const saved = await request("POST", "/admin/api/providers/save", {
		body: {
			provider: {
				name: "Mock",
				baseUrl: `http://127.0.0.1:${MOCK_PORT}/v1`,
				defaultModel: "mock-model",
				models: ["mock-model"],
				apiKey: RAW_KEY,
			},
		},
	});
	check("保存供应商成功", saved.status === 200 && saved.body?.ok === true, `${saved.status}: ${saved.text.slice(0, 300)}`);
	check("保存后不需要重启", saved.body?.restartRequired === false, JSON.stringify(saved.body?.restartRequired));
	check("保存但未激活时 source 仍是 none", saved.body?.configState?.source === "none", JSON.stringify(saved.body?.configState?.source));
	const providerId = saved.body?.provider?.id;
	check("保存后拿到供应商 id", typeof providerId === "string" && providerId.length > 0, JSON.stringify(providerId));

	const activated = await request("POST", "/admin/api/providers/activate", { body: { id: providerId } });
	check("激活供应商成功", activated.status === 200 && activated.body?.ok === true, `${activated.status}: ${activated.text.slice(0, 300)}`);
	check("激活后不需要重启", activated.body?.restartRequired === false);
	check("激活后 source 变为 console", activated.body?.configState?.source === "console", JSON.stringify(activated.body?.configState?.source));
	check("激活后控制台看到的是供应商名字", activated.body?.configState?.activeProviderName === "Mock", JSON.stringify(activated.body?.configState?.activeProviderName));

	/* ---------- the key never crosses to the page ---------- */

	const afterActivate = await request("GET", "/admin/api/overview");
	check("overview 的 configState 不含明文 apiKey", !afterActivate.text.includes(RAW_KEY), "overview 泄露了明文 key");
	check("configState 里根本没有 config 字段", afterActivate.body?.configState?.config === undefined, JSON.stringify(Object.keys(afterActivate.body?.configState ?? {})));

	/* ---------- the next turn uses it, without restarting ---------- */

	const secondStream = await request("POST", "/streams", { body: { cwd: workspace } });
	const secondId = secondStream.body?.streamId;
	const secondMessage = await request("POST", `/streams/${secondId}/messages`, { body: { text: "你好" } });
	check("配好模型后发消息被受理", secondMessage.status === 202, `${secondMessage.status}: ${secondMessage.text.slice(0, 200)}`);
	const reply = await waitFor(async () => {
		const events = await eventsOf(secondId);
		const settled = events.find((event) => event.type === "run.settled" || event.type === "run.failed");
		return settled === undefined ? undefined : events;
	}, { timeout: 40_000, label: "the mock reply" }).catch(() => undefined);
	const replyText = JSON.stringify(reply ?? []);
	check("下一条消息真的用上了新供应商（拿到 mock 回复）", reply !== undefined && /text_delta|run\.settled/.test(replyText), replyText.slice(0, 400));
	check("整个过程进程没有重启（pid 未变）", !serve.exited && serve.child.pid === bootPid, `boot pid ${bootPid}, now ${serve.child.pid}, exited=${serve.exited}`);

	const overviewAfter = await request("GET", "/admin/api/overview");
	check("overview 显示当前模型来自供应商", overviewAfter.body?.configState?.source === "console" && overviewAfter.body?.configState?.activeProviderId === providerId, JSON.stringify(overviewAfter.body?.configState?.source));

	/* ---------- switching to a second provider is also live ---------- */

	const second = await request("POST", "/admin/api/providers/save", {
		body: {
			provider: {
				name: "Mock 2",
				baseUrl: `http://127.0.0.1:${MOCK_PORT}/v1`,
				defaultModel: "mock-model",
				models: ["mock-model"],
				apiKey: RAW_KEY,
			},
		},
	});
	const switched = await request("POST", "/admin/api/providers/activate", { body: { id: second.body?.provider?.id } });
	check("切换到另一个供应商同样立即生效", switched.body?.configState?.activeProviderName === "Mock 2", JSON.stringify(switched.body?.configState?.activeProviderName));
	check("切来切去也不需要重启", switched.body?.restartRequired === false && serve.child.pid === bootPid);

	/* ---------- deleting the active provider degrades, does not crash ---------- */

	const deleted = await request("POST", "/admin/api/providers/delete", { body: { id: second.body?.provider?.id } });
	check("删掉激活中的供应商后服务仍在", deleted.status === 200 && !serve.exited, `${deleted.status}: ${deleted.text.slice(0, 200)}`);
	check("删完后 source 回到 none（不是崩掉）", deleted.body?.configState?.source === "none" || deleted.body?.configState?.source === "env", JSON.stringify(deleted.body?.configState?.source));
	check("删完后进程还是同一个", serve.child.pid === bootPid && !serve.exited);

	/* ---------- the console is still usable after all that ---------- */

	const stillPage = await request("GET", "/admin");
	check("折腾一圈后控制台仍可访问", stillPage.status === 200 && !serve.exited);
} catch (error) {
	check("测试执行未抛异常", false, describe(error));
} finally {
	await stop(serve);
	await stop(mock);
	if (existsSync(workspace)) rmSync(workspace, { recursive: true, force: true });
}

process.stdout.write(`\n${checks - failures.length}/${checks} checks passed\n`);
if (failures.length > 0) {
	process.stdout.write(`failed: ${failures.join(", ")}\n`);
	process.exit(1);
}
