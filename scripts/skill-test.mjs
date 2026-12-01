#!/usr/bin/env node
/**
 * Skill acceptance test: the catalog is in the prompt, the body is not, and both
 * change while the service keeps running.
 *
 * A skill is "instructions the model loads only when it needs them", so the four
 * things worth pinning down are exactly the four claims in that sentence:
 *
 *   1. **Progressive disclosure.** The system prompt carries names and one-line
 *      descriptions; the body reaches the model only through the `skill` tool, and
 *      a file beside the skill only through its `file` argument.
 *   2. **Hot deploy.** A skill saved in the console, and one written into
 *      `~/.steve/skills` by hand, are both usable on the *next* message — same pid,
 *      no restart. This is the whole reason skills are files rather than config.
 *   3. **The console sees the same thing.** List, detail and save go through the
 *      same loader the model uses, so the page cannot show a skill the model lacks.
 *   4. **Broken skills never break a session.** A `SKILL.md` with no front matter is
 *      reported and skipped; the rest still load.
 *
 * The model is `scripts/mock-server.mjs`: it asks for `skill <name>` when the user
 * says 打开技能 <name>, and the assertion reads the tool result back out of the
 * stream — that is the model's-eye view, not the loader's.
 *
 * Ports: serve 8975, mock 8976.
 */
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const SERVE = join(ROOT, "dist", "entries", "serve.js");
const MOCK = join(ROOT, "scripts", "mock-server.mjs");
const SERVE_PORT = 8975;
const MOCK_PORT = 8976;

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

const workspace = mkdtempSync(join(tmpdir(), "steve-skill-"));
const steveHome = join(workspace, ".steve");
const skillsDir = join(steveHome, "skills");
mkdirSync(skillsDir, { recursive: true });

/** Writes one skill exactly the way a person would: a folder with a SKILL.md. */
function writeSkillFile(name, description, body, extra = {}) {
	const dir = join(skillsDir, name);
	mkdirSync(dir, { recursive: true });
	writeFileSync(join(dir, "SKILL.md"), `---\nname: ${name}\ndescription: ${description}\n---\n${body}\n`);
	for (const [file, text] of Object.entries(extra)) writeFileSync(join(dir, file), text);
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

/** Reads a stream's projected events (SSE stays open, so read to the first blank line). */
async function eventsOf(streamId, from = 1, port = SERVE_PORT) {
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), 4000);
	try {
		const response = await fetch(`http://127.0.0.1:${port}/streams/${streamId}/events?from=${from}`, { signal: controller.signal });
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

/**
 * Sends one message and returns the run's events once it settles.
 *
 * A run that calls a tool takes two model round-trips, so waiting for
 * `run.settled` — not just the HTTP 202 — is what makes the tool result readable.
 */
async function ask(text, streamId, port = SERVE_PORT) {
	const target = streamId ?? (await request("POST", "/streams", { body: { cwd: workspace }, port })).body?.streamId;
	const sent = await request("POST", `/streams/${target}/messages`, { body: { text }, port });
	return { streamId: target, runId: sent.body?.runId, sent, port };
}

/**
 * The events this run added, once it settled.
 *
 * A stream is a log, not a per-run buffer: reading it after the second message
 * returns the first turn's events too, in which case `find` would answer with the
 * older call. So track the highest seq seen and ask for what came after it — the
 * same rule `serve-test.mjs` follows for the prompt-hot-reload case.
 */
const lastSeq = new Map();

async function settled({ streamId, runId, port = SERVE_PORT }) {
	const key = `${port}:${streamId}`;
	const from = lastSeq.get(key) ?? 1;
	const events = await waitFor(async () => {
		const seen = await eventsOf(streamId, from, port);
		return seen.some((event) => event.type === "run.settled" || event.type === "run.failed") ? seen : undefined;
	}, { timeout: 30_000, label: "the run to settle" }).catch(() => undefined);
	for (const event of events ?? []) {
		if (typeof event.seq === "number") lastSeq.set(key, Math.max(lastSeq.get(key) ?? 1, event.seq + 1));
	}
	return events ?? [];
}

/**
 * The text a tool returned, read from the run's `tool_end` event.
 *
 * `tool_end` reports it as `{ name, isError, summary }`: the projection keeps a
 * summary because the console shows one line per call. That is the number the
 * model saw, which is what this test wants to check.
 */
function toolEnd(events, toolName) {
	return events.find((entry) => entry.type === "tool_end" && entry.name === toolName);
}

function toolResultText(events, toolName) {
	const event = toolEnd(events, toolName);
	if (event === undefined) return undefined;
	if (typeof event.summary === "string") return event.summary;
	const content = event.result?.content ?? event.content;
	if (!Array.isArray(content)) return undefined;
	return content.map((part) => (typeof part?.text === "string" ? part.text : "")).join("\n");
}

/** Whether the call failed, which is how the model learns "no such skill". */
function toolFailed(events, toolName) {
	return toolEnd(events, toolName)?.isError === true;
}

const env = { ...process.env, HOME: workspace, STEVE_HOME: steveHome, STEVE_DISCOVERY: "off" };
for (const name of ["LLM_API_KEY", "LLM_MODEL_ID", "LLM_BASE_URL", "LLM_MODEL", "LLM_API"]) delete env[name];

let mock;
let serve;
let full;
try {
	writeSkillFile("release-notes", "把这次的提交整理成发布说明", "# 步骤\n1. 跑 git log。\n2. 分类。", {
		"templates.md": "# 模板\n## 新增\n## 修复\n",
	});
	// No front matter: reported, skipped, and never in the prompt.
	mkdirSync(join(skillsDir, "broken"), { recursive: true });
	writeFileSync(join(skillsDir, "broken", "SKILL.md"), "# 忘了写 front matter\n");

	mock = start("mock", [MOCK], { cwd: workspace, env: { ...env, MOCK_PORT: String(MOCK_PORT) }, stdio: ["ignore", "pipe", "pipe"] });
	await waitFor(() => (/listening on/.test(mock.stdout + mock.stderr) ? true : undefined), { timeout: 15_000, label: "the mock model to listen" }).catch(() => undefined);

	serve = start("serve", [SERVE, "--port", String(SERVE_PORT), "--no-watch", "--no-feishu", "--no-wechat"], {
		cwd: workspace,
		env: { ...env, LLM_API_KEY: "sk-test", LLM_MODEL_ID: "mock-model", LLM_BASE_URL: `http://127.0.0.1:${MOCK_PORT}/v1` },
		stdio: ["ignore", "pipe", "pipe"],
	});
	await waitFor(() => (/listening on/.test(serve.stdout + serve.stderr) ? true : undefined), { timeout: 25_000, label: "serve to listen" }).catch(() => undefined);
	check("服务启动了", !serve.exited && /listening on/.test(serve.stdout + serve.stderr), (serve.stderr + serve.stdout).slice(-300));
	const bootPid = serve.child.pid;

	/* ---------- 1. the catalog is on disk and in the console ---------- */

	const listed = await request("GET", "/admin/api/skills");
	check("控制台列出了技能", listed.status === 200 && listed.body?.ok === true, `${listed.status}: ${listed.text.slice(0, 200)}`);
	check("列表里有安装的技能", (listed.body?.skills ?? []).some((skill) => skill.name === "release-notes"), JSON.stringify(listed.body?.skills?.map((skill) => skill.name)));
	check("目录地址对得上", listed.body?.dir === skillsDir, `${listed.body?.dir} vs ${skillsDir}`);
	check("坏技能被报出来而不是让列表为空", (listed.body?.problems ?? []).some((problem) => problem.startsWith("broken:")), JSON.stringify(listed.body?.problems));
	check("坏技能不在可用列表里", !(listed.body?.skills ?? []).some((skill) => skill.name === "broken"));

	const detail = await request("GET", "/admin/api/skills/body?name=release-notes");
	check("详情接口返回正文", detail.status === 200 && String(detail.body?.body).includes("跑 git log"), detail.text.slice(0, 200));
	check("详情里列了附件", JSON.stringify(detail.body?.files) === JSON.stringify(["templates.md"]), JSON.stringify(detail.body?.files));
	const missing = await request("GET", "/admin/api/skills/body?name=nope");
	check("问不存在的技能是 404 且带 ok:false", missing.status === 404 && missing.body?.ok === false, `${missing.status}: ${missing.text.slice(0, 200)}`);

	/* ---------- 2. the prompt has names, not bodies ---------- */

	/** Asks the mock to quote the prompt layers it received back into the reply. */
	const promptLayers = async () => {
		const quoted = await ask("回显系统提示词");
		const events = await settled(quoted);
		return events
			.filter((event) => event.type === "text_delta")
			.map((event) => event.text)
			.join("");
	};

	const first = await ask("你好");
	const firstEvents = await settled(first);
	check("第一轮跑完了", firstEvents.some((event) => event.type === "run.settled"), JSON.stringify(firstEvents.map((event) => event.type)));

	const layers = await promptLayers();
	check("系统提示里有技能目录", layers.includes("技能目录：有"), layers);
	check("提示里没有技能正文（正文只能通过 skill 工具拿）", !layers.includes("跑 git log"), layers);

	// The console's default projection is the `user` one: one line per tool call,
	// never the raw text. A second console on `--audience full` is where the raw
	// result is visible, which is how the tool's own output is read back below.
	const fullPort = SERVE_PORT + 10;
	const fullServe = start("full", [SERVE, "--port", String(fullPort), "--no-watch", "--no-feishu", "--no-wechat", "--audience", "full"], {
		cwd: workspace,
		env: { ...env, LLM_API_KEY: "sk-test", LLM_MODEL_ID: "mock-model", LLM_BASE_URL: `http://127.0.0.1:${MOCK_PORT}/v1` },
		stdio: ["ignore", "pipe", "pipe"],
	});
	full = fullServe;
	await waitFor(() => (/listening on/.test(fullServe.stdout + fullServe.stderr) ? true : undefined), { timeout: 25_000, label: "the full-audience serve to listen" }).catch(() => undefined);
	check("另起一个 full 档服务用于读工具原文", !fullServe.exited, (fullServe.stderr + fullServe.stdout).slice(-300));

	/* ---------- 3. the model opens the body through the tool ---------- */

	// Two readings of the same call, because the two audiences tell different
	// stories: the default console shows one line, and the raw text lives on the
	// `--audience full` one. Both are worth asserting — a tool result that reached
	// the model but looks empty in the console is a bug a person would report.
	const opened = await ask("打开技能 release-notes", first.streamId);
	const openEvents = await settled(opened);
	check("模型调用 skill 工具拿到了正文", toolResultText(openEvents, "skill") !== undefined && !toolFailed(openEvents, "skill"), JSON.stringify(toolEnd(openEvents, "skill")));
	check("工具声明的标题/种类用在了控制台事件上", openEvents.some((event) => event.type === "tool_start" && event.name === "skill" && event.kind === "other"), JSON.stringify(openEvents.find((event) => event.type === "tool_start")));

	const openFull = await ask("打开技能 release-notes");
	const openFullEvents = await settled(openFull);
	const bodyText = toolResultText(openFullEvents, "skill");
	check("正文确实进了工具结果", String(bodyText).includes("跑 git log"), String(bodyText).slice(0, 200));
	check("正文后面提示了还可以读的附件", String(bodyText).includes("templates.md"), String(bodyText).slice(-200));

	const withFile = await ask("打开技能 release-notes 附件文件 templates.md");
	const fileEvents = await settled(withFile);
	const fileText = toolResultText(fileEvents, "skill");
	check("file 参数读到了附件", String(fileText).includes("## 新增") && !String(fileText).includes("跑 git log"), String(fileText).slice(0, 200));

	const bogus = await ask("打开技能 no-such-skill");
	const bogusEvents = await settled(bogus);
	const bogusText = toolResultText(bogusEvents, "skill");
	check("问不存在的技能时工具报错（抛错 → isError，不会被当成成功）", toolFailed(bogusEvents, "skill"), JSON.stringify(toolEnd(bogusEvents, "skill")));
	check("报错里列出已装的技能，模型不用去翻目录", String(bogusText).includes("release-notes"), String(bogusText).slice(0, 200));

	/* ---------- 4. hot deploy: console save, same pid ---------- */

	const saved = await request("POST", "/admin/api/skills/save", {
		body: { action: "save", name: "weekly", description: "每周写一次周报", body: "# 周报\n按项目分组。" },
	});
	check("控制台保存技能成功", saved.status === 200 && saved.body?.ok === true, `${saved.status}: ${saved.text.slice(0, 200)}`);
	check("保存后明确说不用重启", saved.body?.restartRequired === false, JSON.stringify(saved.body?.restartRequired));
	check("保存后返回的列表已经包含它", (saved.body?.skills ?? []).some((skill) => skill.name === "weekly"), JSON.stringify(saved.body?.skills?.map((skill) => skill.name)));
	check(
		"文件按约定格式写下来了",
		readFileSync(join(skillsDir, "weekly", "SKILL.md"), "utf8").startsWith("---\nname: weekly\ndescription: 每周写一次周报\n---\n"),
		readFileSync(join(skillsDir, "weekly", "SKILL.md"), "utf8").slice(0, 120),
	);

	const hotOpen = await ask("打开技能 weekly", first.streamId);
	const hotEvents = await settled(hotOpen);
	check("新技能下一条消息就能用", toolResultText(hotEvents, "skill") !== undefined && !toolFailed(hotEvents, "skill"), JSON.stringify(toolEnd(hotEvents, "skill")));
	const hotFull = await ask("打开技能 weekly");
	check("新技能正文立刻可读", String(toolResultText(await settled(hotFull), "skill")).includes("按项目分组"), String(toolResultText(await settled(hotFull), "skill")).slice(0, 200));

	const overview = await request("GET", "/admin/api/overview");
	check("热部署没有重启进程（pid 不变）", overview.body?.pid === bootPid, `${overview.body?.pid} vs ${bootPid}`);

	/* ---------- 5. hot deploy: a hand edit and a hand-written skill ---------- */

	writeSkillFile("release-notes", "把这次的提交整理成发布说明", "# 步骤\n1. 跑 git log（改过了）。\n2. 分类。");
	writeSkillFile("hand-written", "手写进来的技能", "# 手写\n这是直接写进目录的。", {});
	const handOpen = await waitFor(async () => {
		const events = await settled(await ask("打开技能 hand-written"));
		const text = toolResultText(events, "skill");
		return text !== undefined && text.includes("直接写进目录") ? text : undefined;
	}, { timeout: 25_000, interval: 400, label: "the hand-written skill to be usable" }).catch(() => undefined);
	check("手写进目录的技能也能用（文件监听）", handOpen !== undefined, serve.stderr.split("\n").filter((line) => line.includes("[skill]")).slice(-3).join(" | "));

	const editedEvents = await settled(await ask("打开技能 release-notes"));
	check("改过的正文立刻读到", String(toolResultText(editedEvents, "skill")).includes("改过了"), String(toolResultText(editedEvents, "skill")).slice(0, 160));

	/* ---------- 6. deletion and validation ---------- */

	const removed = await request("POST", "/admin/api/skills/save", { body: { action: "delete", name: "weekly" } });
	check("控制台删除技能成功", removed.status === 200 && removed.body?.ok === true, removed.text.slice(0, 200));
	check("删掉的技能不在列表里了", !(removed.body?.skills ?? []).some((skill) => skill.name === "weekly"));

	const rejected = await request("POST", "/admin/api/skills/save", { body: { action: "save", name: "bad name", description: "x", body: "y" } });
	check("非法技能名被拒绝", rejected.status === 400 && rejected.body?.ok === false, `${rejected.status}: ${rejected.text.slice(0, 200)}`);
	const noDescription = await request("POST", "/admin/api/skills/save", { body: { action: "save", name: "no-desc", description: "  ", body: "y" } });
	check("缺描述被拒绝（模型靠它判断何时打开）", noDescription.status === 400 && String(noDescription.body?.error).includes("description"), noDescription.text.slice(0, 200));
	const unknownAction = await request("POST", "/admin/api/skills/save", { body: { action: "rename", name: "x" } });
	check("不认识的 action 被拒绝", unknownAction.status === 400, `${unknownAction.status}: ${unknownAction.text.slice(0, 160)}`);

	/* ---------- 7. /skills answers without a model turn ---------- */

	const command = await request("POST", `/streams/${first.streamId}/messages`, { body: { text: "/skills" } });
	check("/skills 不进入模型，直接回答", command.status === 202 && command.body?.command === true, `${command.status}: ${command.text.slice(0, 200)}`);
	const reply = String(command.body?.reply ?? "");
	check("/skills 列出了技能", reply.includes("release-notes") && reply.includes("hand-written"), reply.slice(0, 300));
	check("/skills 报出了坏技能", reply.includes("broken"), reply.slice(0, 400));

	/* ---------- 8. the console page exists ---------- */

	const page = await (await fetch(`http://127.0.0.1:${SERVE_PORT}/admin`)).text();
	check("控制台有技能页", page.includes('id="view-skills"') && page.includes('data-view="skills"'), "missing view-skills");
	check("控制台有新增技能的表单", page.includes('id="skillForm"') && page.includes('id="skillDescription"') && page.includes('id="skillBody"'));
	check("页面写清了保存后立即生效", page.includes("不用重启") || page.includes("下一条消息"));
	check("页面用的是同一套接口", page.includes("/admin/api/skills/save") && page.includes("/admin/api/skills/body"));

	check("整个过程服务没有退出", !serve.exited, `exited=${serve.exited} code=${serve.code}`);
} catch (error) {
	check("skill-test 跑完了没抛异常", false, describe(error));
} finally {
	await stop(full);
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
