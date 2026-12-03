#!/usr/bin/env node
/**
 * Long-term memory acceptance test.
 *
 * The feature has three layers, and each one is checked here:
 *
 *   A. The store. Facts and the profile live in `~/.steve/memory`; identical
 *      text updates one line, retrieval is keyword/tag/recency, ambiguous
 *      deletion is refused, and a corrupt line is reported without losing the
 *      rest.
 *   B. The plugin. `remember` / `recall` / `forget` are callable tools, `/memory`
 *      works without a model turn, and the context hook injects the profile
 *      plus relevant facts before the person's latest message — and only there.
 *   C. The running service. A chat message can make the mock model call
 *      `remember`; a later message can call `recall`; the injected block is
 *      visible to the provider (the mock quotes it back); and the console API
 *      reads and edits the same files.
 *
 * Ports: serve 8981, mock 8982.
 */
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const SERVE = join(ROOT, "dist", "entries", "serve.js");
const MOCK = join(ROOT, "scripts", "mock-server.mjs");
const SERVE_PORT = 8981;
const MOCK_PORT = 8982;
const TOKEN = "memory-test-token";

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

async function waitForPort(port, timeoutMs = 15_000) {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		const open = await new Promise((resolve) => {
			const socket = connect({ port, host: "127.0.0.1" });
			socket.once("connect", () => {
				socket.destroy();
				resolve(true);
			});
			socket.once("error", () => resolve(false));
		});
		if (open) return;
		await sleep(120);
	}
	throw new Error(`port ${port} never opened`);
}

/* ------------------------------------------------------------------ */
/* A + B. Store and plugin, in process                                 */
/* ------------------------------------------------------------------ */

const home = mkdtempSync(join(tmpdir(), "steve-memory-home-"));
process.env.STEVE_HOME = home;

const store = await import("../dist/features/memory/store.js");
const plugin = await import("../dist/extensions/builtin/memory.js");

const empty = await store.readMemory();
check("没有目录时是空记忆，不报错", empty.facts.length === 0 && empty.problems.length === 0);
check("路径指向 ~/.steve/memory", empty.file.endsWith(join("memory", "facts.jsonl")) && empty.profileFile.endsWith(join("memory", "profile.md")));

const first = await store.rememberFact({ text: "用户喜欢喝美式咖啡，不加糖", tags: ["preference", "coffee"], now: 1_000 });
check("remember 写入一条记忆", first.created && first.fact.id.startsWith("mem_") && first.fact.text.includes("美式咖啡"));
check("facts.jsonl 真的落盘", readFileSync(empty.file, "utf8").includes("美式咖啡"));

const duplicate = await store.rememberFact({ text: "  用户喜欢喝美式咖啡，不加糖  ", tags: ["food"], now: 2_000 });
check("同样的话再记一次是更新而不是重复", !duplicate.created && duplicate.fact.id === first.fact.id);
check("再次 remember 会合并标签", duplicate.fact.tags.includes("coffee") && duplicate.fact.tags.includes("food"));

const byId = await store.rememberFact({ id: first.fact.id, text: "用户喜欢喝美式咖啡，不加糖", tags: ["drink"], pinned: false, now: 3_000 });
check("按 id 更新会替换标签", byId.fact.tags.length === 1 && byId.fact.tags[0] === "drink");

const coffee = store.recallFrom(await store.readMemory(), { query: "我喜欢喝什么咖啡" });
check("recall 能按中文关键词找到记忆", coffee.facts.some((fact) => fact.text.includes("美式咖啡")));
const weather = store.recallFrom(await store.readMemory(), { query: "明天的天气怎么样" });
check("不相关的查询不会带回普通记忆", weather.facts.length === 0);

const allergy = await store.rememberFact({ text: "用户对花生过敏", pinned: true, now: 4_000 });
const pinnedRecall = store.recallFrom(await store.readMemory(), { query: "明天的天气怎么样" });
check("长期记忆在无关查询里也会带上", pinnedRecall.facts.some((fact) => fact.id === allergy.fact.id));

const withTags = store.recallFrom(await store.readMemory(), { tags: ["drink"] });
check("按标签过滤", withTags.facts.length === 1 && withTags.facts[0].id === first.fact.id);

await store.writeProfile("我在杭州，做后端。\n回答尽量简短，先给结论。");
const profiled = await store.readMemory();
check("画像写入 profile.md", profiled.profile.includes("杭州") && readFileSync(profiled.profileFile, "utf8").includes("先给结论"));

const block = store.memoryPromptBlock(profiled, "咖啡");
check("注入块带标记与工具说明", block.includes(store.MEMORY_MARKER) && block.includes("remember"));
check("注入块包含画像与相关事实", block.includes("杭州") && block.includes("美式咖啡"));
check("注入块里的长期记忆不会被查询过滤掉", block.includes("花生过敏"));
const unrelatedBlock = store.memoryPromptBlock(profiled, "量子力学");
check("无关查询只带画像和长期记忆，不带普通事实", unrelatedBlock.includes("花生过敏") && !unrelatedBlock.includes("美式咖啡"));

let secretRejected = false;
try {
	await store.rememberFact({ text: "key 是 sk-abcdefghijklmnopqrstuvwxyz123456" });
} catch {
	secretRejected = true;
}
check("看起来像密钥的内容拒绝入库", secretRejected);

let ambiguous = false;
await store.rememberFact({ text: "用户喜欢猫", now: 5_000 });
await store.rememberFact({ text: "用户喜欢下雨天", now: 6_000 });
try {
	await store.forgetFact({ text: "喜欢" });
} catch (error) {
	ambiguous = String(describe(error)).includes("匹配到");
}
check("文本匹配到多条时拒绝删除并列出候选", ambiguous);

const removed = await store.forgetFact({ id: first.fact.id });
check("按 id 删除", removed.remaining >= 1 && !(await store.readMemory()).facts.some((fact) => fact.id === first.fact.id));
// Put the coffee fact back: the command and context checks below need a known
// target after the delete test removed it.
const coffeeAgain = await store.rememberFact({ text: "用户喜欢喝美式咖啡，不加糖", tags: ["drink"], now: 9_000 });
await store.rememberFact({ text: "用户周末通常去爬山", tags: ["habit"], now: 10_000 });

const corruptHome = mkdtempSync(join(tmpdir(), "steve-memory-corrupt-"));
process.env.STEVE_HOME = corruptHome;
mkdirSync(join(corruptHome, "memory"), { recursive: true });
writeFileSync(join(corruptHome, "memory", "facts.jsonl"), `${JSON.stringify({ id: "mem_good", text: "好的记忆", createdAt: 1, updatedAt: 1, tags: [] })}\nnot json\n`);
const corrupt = await store.readMemory();
check("坏行被报告但好的记忆仍然读得出来", corrupt.problems.length === 1 && corrupt.facts.length === 1);
process.env.STEVE_HOME = home;

const idHome = mkdtempSync(join(tmpdir(), "steve-memory-ids-"));
process.env.STEVE_HOME = idHome;
const original = await store.rememberFact({ text: "用户喜欢喝美式咖啡", now: 1 });
await store.rememberFact({ id: original.fact.id, text: "用户喜欢喝茶", now: 2 });
const reAdded = await store.rememberFact({ text: "用户喜欢喝美式咖啡", now: 3 });
const idFacts = await store.readMemory();
check("编辑过的条目不会和新内容撞 id", reAdded.fact.id !== original.fact.id && idFacts.facts.length === 2);
process.env.STEVE_HOME = home;

/* ------------------------------ plugin ------------------------------ */

const records = { tools: new Map(), commands: new Map(), contexts: [] };
const pi = {
	ctx: { log: () => {}, session: { id: "memory-test-session" } },
	registerTool: (tool) => records.tools.set(tool.name, tool),
	registerCommand: (command) => records.commands.set(command.name, command),
	on: (event, handler) => {
		if (event === "context") records.contexts.push(handler);
	},
};
plugin.memory(pi);
check("插件注册了三个工具", ["remember", "recall", "forget"].every((name) => records.tools.has(name)));
check("插件注册了 /memory 命令", records.commands.has("memory"));
check("插件注册了 context 钩子", records.contexts.length === 1);

const rememberTool = records.tools.get("remember");
const recallTool = records.tools.get("recall");
const forgetTool = records.tools.get("forget");
const remembered = await rememberTool.execute("call_1", { text: "用户周末通常去爬山", tags: ["habit"] });
check("remember 工具能执行", /已(记住|更新记忆)/.test(String(remembered.content[0].text)));
const recalled = await recallTool.execute("call_2", { query: "周末做什么" });
check("recall 工具能查到", String(recalled.content[0].text).includes("爬山"));
const forgotten = await forgetTool.execute("call_3", { id: remembered.details.fact.id });
check("forget 工具能删除", String(forgotten.content[0].text).includes("已忘记"));
// The context check below needs something to find; the tool test just removed it.
await store.rememberFact({ text: "用户周末通常去爬山", tags: ["habit"], now: 11_000 });

const contextHandler = records.contexts[0];
const emptyContextHome = mkdtempSync(join(tmpdir(), "steve-memory-empty-"));
process.env.STEVE_HOME = emptyContextHome;
const emptyContext = await contextHandler([{ role: "user", content: "你好", timestamp: 0 }], pi.ctx);
check("空记忆时 context 钩子不注入", emptyContext.length === 1 && emptyContext[0].content === "你好");
process.env.STEVE_HOME = home;

const userOnly = [{ role: "user", content: "我周末一般做什么？", timestamp: 1 }];
const injected = await contextHandler(userOnly, pi.ctx);
check("context 钩子在用户消息前插入一块记忆", Array.isArray(injected) && injected.length === 2);
check("注入块在用户消息之前，原消息不动", injected[0].content.includes(store.MEMORY_MARKER) && injected[1] === userOnly[0] && userOnly.length === 1);
check("注入块带上了相关记忆", injected[0].content.includes("爬山"));

const withFactHome = mkdtempSync(join(tmpdir(), "steve-memory-context-"));
process.env.STEVE_HOME = withFactHome;
await store.rememberFact({ text: "用户养了一只叫豆豆的猫", now: 7_000 });
const contextInjected = await contextHandler([{ role: "user", content: "我家豆豆今天怎么样？", timestamp: 2 }], pi.ctx);
check("自动注入能按当前消息找到相关记忆", contextInjected.length === 2 && contextInjected[0].content.includes("豆豆"));

const toolResultLast = [
	{ role: "user", content: "查一下天气", timestamp: 3 },
	{ role: "toolResult", toolCallId: "call_4", toolName: "weather", content: [{ type: "text", text: "晴" }], isError: false, timestamp: 4 },
];
const unchanged = await contextHandler(toolResultLast, pi.ctx);
check("工具循环里的 toolResult 不重复注入", unchanged.length === 2 && unchanged === toolResultLast);

const already = [{ role: "user", content: `${store.MEMORY_MARKER}\n旧块`, timestamp: 5 }];
const notTwice = await contextHandler(already, pi.ctx);
check("已有注入块时不重复注入", notTwice.length === 1 && notTwice === already);
process.env.STEVE_HOME = home;

const memoryCommand = records.commands.get("memory");
const described = await memoryCommand.run("", pi.ctx);
check("/memory 能列出记忆", described.includes("长期记忆"));
const searched = await memoryCommand.run("search 咖啡", pi.ctx);
check("/memory search 能检索", searched.includes("美式咖啡"));
const commandForget = await memoryCommand.run(`forget ${coffeeAgain.fact.id}`, pi.ctx);
check("/memory forget 能删除", commandForget.includes("已忘记"));

/* ------------------------------------------------------------------ */
/* C. A real service: model tools, automatic injection, console API     */
/* ------------------------------------------------------------------ */

const serveHome = mkdtempSync(join(tmpdir(), "steve-memory-serve-home-"));
const mock = start("mock", [MOCK], { env: { ...process.env, MOCK_PORT: String(MOCK_PORT) } });
const serve = start("serve", [
	SERVE,
	"--port", String(SERVE_PORT),
	"--token", TOKEN,
	"--no-feishu",
	"--no-wechat",
	"--no-watch",
], {
	env: {
		...process.env,
		STEVE_HOME: serveHome,
		HOME: serveHome,
		USERPROFILE: serveHome,
		LLM_API_KEY: "mock",
		LLM_MODEL_ID: "mock",
		LLM_BASE_URL: `http://127.0.0.1:${MOCK_PORT}/anthropic`,
	},
});

async function request(method, path, body, { token = TOKEN } = {}) {
	const response = await fetch(`http://127.0.0.1:${SERVE_PORT}${path}`, {
		method,
		headers: {
			...(token === "" ? {} : { authorization: `Bearer ${token}` }),
			...(body === undefined ? {} : { "content-type": "application/json" }),
		},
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

function streamEvents(streamId) {
	const dir = join(serveHome, "streams", streamId);
	let names;
	try {
		names = readdirSync(dir).filter((name) => name.endsWith(".jsonl")).sort();
	} catch {
		return [];
	}
	const events = [];
	for (const name of names) {
		for (const line of readFileSync(join(dir, name), "utf8").split(/\r?\n/)) {
			if (line.trim() === "") continue;
			try {
				events.push(JSON.parse(line));
			} catch {
				// A torn line is the log's problem, not this test's.
			}
		}
	}
	return events;
}

function textOf(message) {
	const content = message && message.content;
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	return content.filter((block) => block && block.type === "text" && typeof block.text === "string").map((block) => block.text).join("\n");
}

async function waitForRuns(streamId, count) {
	return waitFor(() => {
		const events = streamEvents(streamId);
		const settled = events.filter((event) => event.type === "run.settled" || event.type === "run.failed" || event.type === "run.cancelled");
		return settled.length >= count ? events : undefined;
	}, { timeout: 30_000, label: `${count} settled run(s) on ${streamId}` });
}

function factsOnDisk() {
	const file = join(serveHome, "memory", "facts.jsonl");
	let raw;
	try {
		raw = readFileSync(file, "utf8");
	} catch {
		return [];
	}
	return raw.split(/\r?\n/).filter((line) => line.trim() !== "").flatMap((line) => {
		try {
			return [JSON.parse(line)];
		} catch {
			return [];
		}
	});
}

try {
	await waitForPort(MOCK_PORT);
	await waitForPort(SERVE_PORT);
	const health = await request("GET", "/health");
	check("服务起来了", health.status === 200 && health.body.ok === true);

	const page = await request("GET", "/admin", undefined, { token: "" });
	check("控制台有记忆页", page.status === 200 && page.text.includes("view-memory") && page.text.includes("记忆"));

	const unauthorized = await request("GET", "/admin/api/memory", undefined, { token: "" });
	check("记忆接口需要 token", unauthorized.status === 401);

	const firstMessage = await request("POST", "/streams/memory-test/messages", { text: "记住：我喜欢喝美式咖啡，不加糖。" });
	check("对话里说「记住」会被受理", firstMessage.status === 202 && typeof firstMessage.body.runId === "string");
	await waitForRuns("memory-test", 1);
	const afterRemember = streamEvents("memory-test");
	check("模型真的调用了 remember", afterRemember.some((event) => event.type === "tool_start" && event.name === "remember"));
	check("记忆文件在服务里落盘", factsOnDisk().some((fact) => String(fact.text).includes("美式咖啡")));

	const secondMessage = await request("POST", "/streams/memory-test/messages", { text: "回忆一下我喜欢喝什么" });
	check("第二次消息被受理", secondMessage.status === 202);
	await waitForRuns("memory-test", 2);
	const afterRecall = streamEvents("memory-test");
	const recallEnd = afterRecall.find((event) => event.type === "tool_end" && event.name === "recall");
	check("模型真的调用了 recall", recallEnd !== undefined);
	check("recall 的工具结果里有那条记忆", recallEnd !== undefined && String(recallEnd.text).includes("美式咖啡"));

	const thirdMessage = await request("POST", "/streams/memory-test/messages", { text: "memory-context 我喜欢喝什么咖啡？" });
	check("第三次消息被受理", thirdMessage.status === 202);
	await waitForRuns("memory-test", 3);
	const afterContext = streamEvents("memory-test");
	const replies = afterContext.filter((event) => event.type === "run.turn.settled").map((event) => textOf(event.message));
	check("注入的记忆到达了 provider", replies.some((text) => text.includes("【长期记忆") && text.includes("美式咖啡")));

	const memoryApi = await request("GET", "/admin/api/memory");
	check("控制台 API 读到同一条记忆", memoryApi.status === 200 && memoryApi.body.facts.some((fact) => fact.text.includes("美式咖啡")));
	check("控制台 API 给出文件路径", String(memoryApi.body.file).endsWith(join("memory", "facts.jsonl")));

	const profileSaved = await request("POST", "/admin/api/memory/save", { action: "profile", profile: "我在杭州，回答尽量简短。" });
	check("控制台能保存画像", profileSaved.status === 200 && profileSaved.body.profile.includes("杭州") && readFileSync(join(serveHome, "memory", "profile.md"), "utf8").includes("杭州"));

	const adminFact = await request("POST", "/admin/api/memory/save", { action: "save", text: "用户住在杭州", tags: ["location"], pinned: true });
	check("控制台能新增记忆", adminFact.status === 200 && adminFact.body.facts.some((fact) => fact.text === "用户住在杭州" && fact.pinned === true));

	const afterAdmin = await request("GET", "/admin/api/memory");
	check("控制台列表包含新增与模型写的记忆", afterAdmin.body.facts.length >= 2);

	const removedFact = afterAdmin.body.facts.find((fact) => fact.text === "用户住在杭州");
	const deleted = await request("POST", "/admin/api/memory/save", { action: "delete", id: removedFact.id });
	check("控制台能删除记忆", deleted.status === 200 && !deleted.body.facts.some((fact) => fact.text === "用户住在杭州"));

	const invalid = await request("POST", "/admin/api/memory/save", { action: "save", text: "" });
	check("空内容被 400 拒绝", invalid.status === 400 && invalid.body.ok === false);
} finally {
	await stop(serve);
	await stop(mock);
}

/* ------------------------------------------------------------------ */

rmSync(home, { recursive: true, force: true });
rmSync(corruptHome, { recursive: true, force: true });
rmSync(idHome, { recursive: true, force: true });
rmSync(withFactHome, { recursive: true, force: true });
rmSync(emptyContextHome, { recursive: true, force: true });
rmSync(serveHome, { recursive: true, force: true });

console.log(`\n${checks - failures.length}/${checks} checks passed`);
if (failures.length > 0) {
	console.error(`失败：${failures.join("; ")}`);
	process.exit(1);
}
