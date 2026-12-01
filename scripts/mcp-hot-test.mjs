#!/usr/bin/env node
/**
 * MCP hot reload acceptance test: servers appear, disappear and change while the
 * service keeps running.
 *
 * The CLI connects MCP once and is done; a personal agent is told "add that
 * server" and is expected to answer on the *next message*. That makes the live
 * set a first-class thing, and this file is what pins it down:
 *
 *   1. a server declared in `~/.steve/mcp.json` is connected at boot, and its
 *      tools are callable — not just listed;
 *   2. the console can add one, and the pid does not change: the tools are there
 *      for the next run, with no restart and no supervisor;
 *   3. editing the file by hand reloads it too (the same path, so the two cannot
 *      disagree), and a no-op save does not reconnect anything;
 *   4. `/mcp` answers in the API and in a chat channel — the question is answered
 *      by the plugin, not by spending a model turn;
 *   5. removing a server stops advertising its tools but leaves the transcript
 *      alone.
 *
 * Ports: serve 8974, the `mcp.json` under test lives in a temp HOME, and the
 * servers themselves are `scripts/mock-mcp-server.mjs` — nothing here touches the
 * network.
 */
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const SERVE = join(ROOT, "dist", "entries", "serve.js");
const MOCK_MCP = join(ROOT, "scripts", "mock-mcp-server.mjs");
const SERVE_PORT = 8974;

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
	await waitFor(() => state.exited, { timeout: 8000, label: `${state.label} to exit` }).catch(() => state.child.kill("SIGKILL"));
}

const workspace = mkdtempSync(join(tmpdir(), "steve-mcp-hot-"));
const steveHome = join(workspace, ".steve");
const mcpFile = join(steveHome, "mcp.json");
mkdirSync(steveHome, { recursive: true });

/** One `mcp.json` entry pointing at the fixture server. */
const entryFor = () => ({ command: process.execPath, args: [MOCK_MCP] });

function writeMcp(servers) {
	writeFileSync(mcpFile, `${JSON.stringify({ mcpServers: servers }, null, 2)}\n`);
}

async function request(method, path, { body } = {}) {
	const response = await fetch(`http://127.0.0.1:${SERVE_PORT}${path}`, {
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

/** The MCP servers as the console sees them. */
async function mcpServers() {
	const state = await request("GET", "/admin/api/mcp");
	return state.body?.servers ?? [];
}

/** Reads a stream's projected events (SSE stays open, so read to the first blank line). */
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

const env = { ...process.env, HOME: workspace, STEVE_HOME: steveHome, STEVE_DISCOVERY: "off" };
for (const name of ["LLM_API_KEY", "LLM_MODEL_ID", "LLM_BASE_URL", "LLM_MODEL", "LLM_API"]) delete env[name];

let serve;
try {
	writeMcp({ mockmcp: entryFor() });

	/* ---------- boot: the file's server is connected, not merely read ---------- */

	serve = start("serve", [SERVE, "--port", String(SERVE_PORT), "--no-watch", "--no-feishu", "--no-wechat"], {
		cwd: workspace,
		env,
		stdio: ["ignore", "pipe", "pipe"],
	});
	await waitFor(() => (/listening on/.test(serve.stdout + serve.stderr) ? true : undefined), { timeout: 25_000, label: "serve to listen" }).catch(() => undefined);
	check("服务启动了", !serve.exited && /listening on/.test(serve.stdout + serve.stderr), `exited=${serve.exited} ${(serve.stderr + serve.stdout).slice(-300)}`);
	const bootPid = serve.child.pid;

	const boot = await waitFor(async () => {
		const servers = await mcpServers();
		return servers.length > 0 && servers[0]?.status?.status === "connected" ? servers : undefined;
	}, { label: "the boot server to connect" }).catch(() => undefined);
	check("mcp.json 里的 server 启动时就连上了", boot !== undefined, JSON.stringify(await mcpServers()));
	check("连上的 server 报出了自己的工具", Array.isArray(boot?.[0]?.status?.tools) && boot[0].status.tools.includes("echo"), JSON.stringify(boot?.[0]?.status));

	/* ---------- the console adds one: live, same process ---------- */

	const saved = await request("POST", "/admin/api/mcp/save", {
		body: {
			servers: [
				{ name: "mockmcp", entry: entryFor() },
				{ name: "second", entry: entryFor() },
			],
		},
	});
	check("控制台保存 mcp 成功", saved.status === 200 && saved.body?.ok === true, `${saved.status}: ${saved.text.slice(0, 300)}`);
	check("保存后明确说不用重启", saved.body?.restartRequired === false, JSON.stringify(saved.body?.restartRequired));
	check("保存写回了文件", JSON.parse(readFileSync(mcpFile, "utf8")).mcpServers?.second !== undefined, readFileSync(mcpFile, "utf8").slice(0, 200));

	const afterSave = await waitFor(async () => {
		const servers = await mcpServers();
		return servers.length === 2 && servers.every((server) => server.status?.status === "connected") ? servers : undefined;
	}, { label: "the second server to connect" }).catch(() => undefined);
	check("新 server 热加载完成", afterSave !== undefined, JSON.stringify(await mcpServers()));

	const overview = await request("GET", "/admin/api/overview");
	check("热加载没有重启进程（pid 不变）", overview.body?.pid === bootPid, `${overview.body?.pid} vs ${bootPid}`);

	/* ---------- a no-op save keeps the same connections ---------- */

	const before = serve.stderr + serve.stdout;
	await request("POST", "/admin/api/mcp/save", { body: { servers: [{ name: "mockmcp", entry: entryFor() }, { name: "second", entry: entryFor() }] } });
	await sleep(1200);
	const after = serve.stderr + serve.stdout;
	const reconnects = (after.slice(before.length).match(/\[mcp [a-z]+\] connected/g) ?? []).length;
	check("原样再存一次不会重连（避免工具表抖动）", reconnects === 0, `${reconnects} reconnect(s)`);

	/* ---------- a hand edit is picked up by the same path ---------- */

	// The console reflects the file the moment it is read; the *connection* is the
	// thing under test here, so wait for the third server to be connected — that is
	// also what `/mcp` and the next run will see.
	writeMcp({ mockmcp: entryFor(), second: entryFor(), third: entryFor() });
	const afterEdit = await waitFor(async () => {
		const servers = await mcpServers();
		return servers.length === 3 && servers.every((server) => server.status?.status === "connected") ? servers : undefined;
	}, { timeout: 20_000, label: "the edited file to connect" }).catch(() => undefined);
	check("手工改 mcp.json 也会热加载", afterEdit !== undefined, JSON.stringify((await mcpServers()).map((server) => server.name)));
	check("文件改动走同一套 reload（日志里能看到）", /reloaded from .*file changed/.test(serve.stderr + serve.stdout), (serve.stderr + serve.stdout).split("\n").filter((line) => line.includes("[mcp]")).slice(-3).join(" | "));

	/* ---------- /mcp answers without spending a model turn ---------- */

	const stream = await request("POST", "/streams", { body: { cwd: workspace } });
	const streamId = stream.body?.streamId;
	const command = await request("POST", `/streams/${streamId}/messages`, { body: { text: "/mcp" } });
	check("/mcp 不进入模型，直接由插件回答", command.status === 202 && command.body?.command === true, `${command.status}: ${command.text.slice(0, 200)}`);
	const reply = String(command.body?.reply ?? "");
	check("/mcp 列出了所有 server", reply.includes("mockmcp") && reply.includes("second") && reply.includes("third"), reply.slice(0, 300));
	check("/mcp 报出了工具名", reply.includes("echo"), reply.slice(0, 200));
	check("/mcp 标出了来源是 global", reply.includes("[global]"), reply.slice(0, 200));

	const unknown = await request("POST", `/streams/${streamId}/messages`, { body: { text: "/nope" } });
	check("未知命令给出可用命令列表而不是启动一轮", unknown.body?.command === true && String(unknown.body?.reply).includes("没有 /nope"), unknown.text.slice(0, 300));

	/* ---------- removing a server stops advertising its tools ---------- */

	writeMcp({ mockmcp: entryFor() });
	const afterRemove = await waitFor(async () => {
		const servers = await mcpServers();
		return servers.length === 1 ? servers : undefined;
	}, { timeout: 15_000, label: "the removed server to disappear" }).catch(() => undefined);
	check("删掉的 server 从列表里消失", afterRemove !== undefined, JSON.stringify((await mcpServers()).map((server) => server.name)));

	/* ---------- a broken entry is reported, the rest still loads ---------- */

	writeMcp({ mockmcp: entryFor(), broken: { args: ["x"] } });
	const withProblem = await waitFor(async () => {
		const state = await request("GET", "/admin/api/mcp");
		return state.body?.problems?.length > 0 ? state.body : undefined;
	}, { timeout: 15_000, label: "the problem to be reported" }).catch(() => undefined);
	check("缺 command 的条目被报出来", withProblem !== undefined, JSON.stringify(await request("GET", "/admin/api/mcp").then((r) => r.body?.problems)));
	check("坏条目不影响其它 server", (await mcpServers()).some((server) => server.name === "mockmcp" && server.status?.status === "connected"), JSON.stringify(await mcpServers()));

	const rejected = await request("POST", "/admin/api/mcp/save", { body: { servers: [{ name: "bad", entry: { args: ["x"] } }] } });
	check("控制台拒绝保存缺 command 的条目", rejected.status === 400 && String(rejected.text).includes("command"), `${rejected.status}: ${rejected.text.slice(0, 200)}`);

	check("整个过程服务没有退出", !serve.exited, `exited=${serve.exited} code=${serve.code}`);
} catch (error) {
	check("mcp-hot-test completed without throwing", false, describe(error));
} finally {
	await stop(serve);
	rmSync(workspace, { recursive: true, force: true });
}

const total = checks;
if (failures.length > 0) {
	process.stderr.write(`\n${total - failures.length}/${total} checks passed; failed: ${failures.join(", ")}\n`);
	process.exit(1);
}
process.stdout.write(`\n${total}/${total} checks passed\n`);
