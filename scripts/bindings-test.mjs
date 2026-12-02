#!/usr/bin/env node
/**
 * Session bindings: a chat surface points at a stream, and the console can move it.
 *
 * The point of these bindings is that "which conversation am I in" stops being a
 * hash of the chat id and becomes a record a person can see and change:
 *
 *   1. **The store is durable.** A binding survives a reopen, and an unreadable
 *      file degrades to "no bindings" instead of refusing to boot.
 *   2. **Two surfaces, one stream.** Bind a Feishu chat and a WeChat user to the
 *      same stream id and they share one conversation — no thread ids involved.
 *   3. **The console is the same surface.** List, new, bind and unbind go through
 *      the routes the page calls, and a bad stream id is rejected, not stored.
 *
 * Ports: serve 8981, mock 8982.
 */
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { openSessionBindings } from "../dist/features/session/binding.js";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const SERVE = join(ROOT, "dist", "entries", "serve.js");
const MOCK = join(ROOT, "scripts", "mock-server.mjs");
const SERVE_PORT = 8981;
const MOCK_PORT = 8982;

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
	throw new Error(`timed out waiting for ${label}`);
}

async function rejects(promise, fragment) {
	try {
		await promise;
		return false;
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		return message.includes(fragment);
	}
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

const workspace = mkdtempSync(join(tmpdir(), "steve-bindings-"));
const steveHome = join(workspace, ".steve");

/* ---------- 1. the store ---------- */

const store = await openSessionBindings({ home: steveHome });
check("绑定文件落在 steve home 下", store.file === join(steveHome, "bindings.json"), store.file);
await store.bind("feishu:oc_a", "abc-1");
await store.bind("wechat:wxid_b", "abc-1");
check("两个渠道可以绑到同一条会话", store.streamFor("feishu:oc_a") === "abc-1" && store.streamFor("wechat:wxid_b") === "abc-1");
check("绑定按 surface 独立记录", store.list().length === 2, JSON.stringify(store.list()));

const reopened = await openSessionBindings({ home: steveHome });
check("重新打开后绑定还在", reopened.streamFor("feishu:oc_a") === "abc-1" && reopened.streamFor("wechat:wxid_b") === "abc-1");
check("文件是 JSON 且带版本", (() => {
	const parsed = JSON.parse(readFileSync(join(steveHome, "bindings.json"), "utf8"));
	return parsed.version === 1 && parsed.bindings["feishu:oc_a"].streamId === "abc-1";
})());

await reopened.unbind("feishu:oc_a");
check("解除后只剩另一条", reopened.list().length === 1 && reopened.streamFor("feishu:oc_a") === undefined);
check("解除不存在的绑定不报错", (() => {
	try {
		reopened.unbind("feishu:oc_a");
		return true;
	} catch {
		return false;
	}
})());
check("非法 surface 被拒", await rejects(reopened.bind("nope", "abc-1"), "not a chat surface"));
check("非法 stream 被拒", await rejects(reopened.bind("wechat:x", "../evil"), "not a stream id"));

/* ---------- 2. the console ---------- */

/* The console phase starts clean: the store checks above are a separate concern. */
rmSync(join(steveHome, "bindings.json"), { force: true });

const env = { ...process.env, HOME: workspace, STEVE_HOME: steveHome, STEVE_DISCOVERY: "off" };
for (const name of ["LLM_API_KEY", "LLM_MODEL_ID", "LLM_BASE_URL", "LLM_MODEL", "LLM_API"]) delete env[name];

let mock;
let serve;
try {
	mock = start("mock", [MOCK], { cwd: workspace, env: { ...env, MOCK_PORT: String(MOCK_PORT) }, stdio: ["ignore", "pipe", "pipe"] });
	await waitFor(() => (/listening on/.test(mock.stdout + mock.stderr) ? true : undefined), { timeout: 15_000, label: "the mock model to listen" }).catch(() => undefined);
	serve = start("serve", [SERVE, "--port", String(SERVE_PORT), "--no-watch", "--no-feishu", "--no-wechat"], {
		cwd: workspace,
		env: { ...env, LLM_API_KEY: "sk-test", LLM_MODEL_ID: "mock-model", LLM_BASE_URL: `http://127.0.0.1:${MOCK_PORT}/v1` },
		stdio: ["ignore", "pipe", "pipe"],
	});
	await waitFor(() => (/listening on/.test(serve.stdout + serve.stderr) ? true : undefined), { timeout: 25_000, label: "serve to listen" }).catch(() => undefined);
	check("服务启动了", !serve.exited && /listening on/.test(serve.stdout + serve.stderr), (serve.stderr + serve.stdout).slice(-300));

	const listed = await request("GET", "/admin/api/bindings");
	check("控制台能读出绑定文件", listed.status === 200 && listed.body?.file === join(steveHome, "bindings.json"), `${listed.status}: ${listed.text.slice(0, 200)}`);
	check("启动时没有绑定就是空列表", Array.isArray(listed.body?.bindings) && listed.body.bindings.length === 0);

	const created = await request("POST", "/admin/api/bindings/save", {
		body: { action: "new", channel: "feishu", key: "oc_test_group", title: "测试群" },
	});
	const createdBinding = (created.body?.bindings ?? [])[0];
	check("能在后台新开会话", created.status === 200 && created.body?.ok === true && typeof createdBinding?.streamId === "string", `${created.status}: ${created.text.slice(0, 200)}`);
	check("新会话绑给了那个聊天", createdBinding?.surface === "feishu:oc_test_group" && createdBinding?.channel === "feishu" && createdBinding?.key === "oc_test_group");
	check("新会话出现在轨迹列表里", (created.body?.streams ?? []).some((stream) => stream.streamId === createdBinding?.streamId));

	const streamId = createdBinding?.streamId;
	const shared = await request("POST", "/admin/api/bindings/save", { body: { action: "bind", channel: "wechat", key: "wxid_test", streamId } });
	const surfaces = Object.fromEntries((shared.body?.bindings ?? []).map((binding) => [binding.surface, binding.streamId]));
	check("把微信绑到同一条会话", shared.status === 200 && surfaces["wechat:wxid_test"] === streamId, `${shared.status}: ${shared.text.slice(0, 200)}`);
	check("两个渠道因此共享会话", surfaces["feishu:oc_test_group"] === streamId);

	const good = await request("POST", "/admin/api/bindings/save", { body: { action: "bind", surface: "feishu:oc_other", streamId } });
	check("也可以直接按 surface 绑定", good.status === 200 && (good.body?.bindings ?? []).some((binding) => binding.surface === "feishu:oc_other"));

	const badStream = await request("POST", "/admin/api/bindings/save", { body: { action: "bind", surface: "feishu:oc_other", streamId: "../evil" } });
	check("不存在的会话 id 被拒", badStream.status === 400, `${badStream.status}: ${badStream.text.slice(0, 200)}`);
	const missing = await request("POST", "/admin/api/bindings/save", { body: { action: "bind" } });
	check("缺 surface/channel 的请求是 400", missing.status === 400, `${missing.status}: ${missing.text.slice(0, 200)}`);
	const unknownAction = await request("POST", "/admin/api/bindings/save", { body: { action: "rename" } });
	check("未知动作是 400", unknownAction.status === 400);

	const removed = await request("POST", "/admin/api/bindings/save", { body: { action: "unbind", surface: "wechat:wxid_test" } });
	check("后台能解除绑定", removed.status === 200 && !(removed.body?.bindings ?? []).some((binding) => binding.surface === "wechat:wxid_test"));
	check("解绑后另一个渠道不受影响", (removed.body?.bindings ?? []).some((binding) => binding.surface === "feishu:oc_test_group" && binding.streamId === streamId));

	const page = await request("GET", "/admin");
	check("后台页面有会话板块", page.status === 200 && page.text.includes('id="sessionNewForm"') && page.text.includes("会话"));
	check("页面说清两个渠道可以绑同一条流", page.text.includes("同一条流") || page.text.includes("同一个会话"));

	const rebind = await request("POST", "/admin/api/bindings/save", { body: { action: "bind", surface: "feishu:oc_test_group", streamId: `${streamId}-next` } });
	check("绑到不存在的会话会被拒（不悄悄建）", rebind.status === 400);
} finally {
	await stop(serve);
	await stop(mock);
}

process.stdout.write(`\n${checks - failures.length}/${checks} checks passed\n`);
if (failures.length > 0) {
	process.stderr.write(`failed: ${failures.join(", ")}\n`);
	process.exit(1);
}
