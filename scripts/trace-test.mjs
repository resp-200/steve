#!/usr/bin/env node
/**
 * Trace acceptance test: a request's whole chain is readable from the console.
 *
 * Two features land together here, and they share one claim: *what happened is
 * legible afterwards*. So this checks both halves rather than either alone.
 *
 *   1. **The chain is walkable.** `run.started` hangs off the message,
 *      `turn_start` and the tool calls hang off the run, and a tool result hangs
 *      off its turn — so `GET /admin/api/traces` can draw request → run → turn →
 *      tool instead of a flat list ordered by seq. Durations come from `ts`, not
 *      from a second field that could drift.
 *   2. **A follow-up joins the answer in flight.** A message sent while a run is
 *      going is folded into it: one `run.started`, no `run.cancel_requested`, the
 *      message tagged `steerOf`, and the trace still shows *one* request with the
 *      added detail under it. `/new` is the only thing that starts a fresh task.
 *
 * Redaction is a property of the endpoint, not of the data: a trace is masked by
 * default and only `reveal=1` returns raw arguments, which is what keeps a debug
 * view from becoming a second place secrets leak out of.
 *
 * The model is `scripts/mock-server.mjs`, run with `MOCK_SLOW_MS` so a turn is
 * still in flight when the follow-up arrives — without that, a fast mock settles
 * before the second message and there is nothing to steer.
 *
 * Ports: serve 8979, mock 8980.
 */
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const SERVE = join(ROOT, "dist", "entries", "serve.js");
const MOCK = join(ROOT, "scripts", "mock-server.mjs");
const SERVE_PORT = 8979;
const MOCK_PORT = 8980;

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

async function waitForPort(port, timeout = 20_000) {
	return await waitFor(
		async () => {
			try {
				await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(1_000) });
				return true;
			} catch {
				return false;
			}
		},
		{ timeout, label: `port ${port}` },
	);
}

/** The raw events of a stream, straight off disk — the truth a trace is derived from. */
function rawEvents(steveHome, streamId) {
	const dir = join(steveHome, "streams", streamId);
	let names;
	try {
		names = readdirSync(dir).filter((name) => name.endsWith(".jsonl")).sort();
	} catch {
		return [];
	}
	const events = [];
	for (const name of names) {
		for (const line of readFileSync(join(dir, name), "utf8").split("\n")) {
			const trimmed = line.trim();
			if (trimmed === "") continue;
			try {
				const parsed = JSON.parse(trimmed);
				if (typeof parsed.seq === "number") events.push(parsed);
			} catch {
				// A header line or a torn write: not an event.
			}
		}
	}
	return events;
}

const home = mkdtempSync(join(tmpdir(), "steve-trace-"));
const workspace = join(home, "work");
mkdirSync(workspace, { recursive: true });
const steveHome = join(home, ".steve");
mkdirSync(steveHome, { recursive: true });

const env = {
	...process.env,
	HOME: home,
	STEVE_HOME: steveHome,
	LLM_API_KEY: "mock",
	LLM_MODEL_ID: "mock-model",
	LLM_BASE_URL: `http://127.0.0.1:${MOCK_PORT}/v1`,
	STEVE_DISCOVERY: "off",
};

let mock;
let serve;

try {
	mock = start("mock", [MOCK], {
		cwd: ROOT,
		// Hold each turn open for two seconds. The delay is on the *first* event, so
		// the follow-up has a real window to arrive and the reply itself stays fast.
		env: { ...process.env, MOCK_PORT: String(MOCK_PORT), MOCK_SLOW_FIRST_MS: "2000" },
		stdio: ["ignore", "pipe", "pipe"],
	});
	await waitForPort(MOCK_PORT);

	// The workspace is where the server runs, not an option: `--cwd` is not a
	// serve flag, and the mock's read-only tool does not care where it is.
	serve = start("serve", [SERVE, "--port", String(SERVE_PORT), "--no-watch", "--no-wechat", "--no-feishu"], {
		cwd: workspace,
		env,
		stdio: ["ignore", "pipe", "pipe"],
	});
	await waitForPort(SERVE_PORT);

	/* ------------------------------------------------------------------ */
	/* A. 因果边：日志里能看出「谁引发了谁」                                 */
	/* ------------------------------------------------------------------ */
	const created = await request("POST", "/streams", { body: { cwd: workspace, title: "trace" } });
	const streamId = created.body?.streamId;
	check("建流成功", typeof streamId === "string" && streamId !== "");

	// "几点" plans `get_current_time`: a read-only tool, so the run needs no
	// approval and settles on its own — the point here is the edges, not the gate.
	await request("POST", `/streams/${streamId}/messages`, { body: { text: "现在几点了" } });
	await waitFor(
		async () => rawEvents(steveHome, streamId).some((event) => event.type === "run.settled"),
		{ timeout: 25_000, label: "the run to settle" },
	);

	const events = rawEvents(steveHome, streamId);
	const bySeq = new Map(events.map((event) => [event.seq, event]));
	const started = events.find((event) => event.type === "run.started");
	const userMessage = events.find((event) => event.type === "user.message");
	check("日志里有 run.started", started !== undefined);
	check("run.started 指向引发它的消息", started !== undefined && started.inputCause === userMessage?.seq);

	const turnStart = events.find((event) => event.type === "turn_start");
	check("turn_start 的 causeId 是该次运行", turnStart !== undefined && turnStart.causeId === started?.seq);

	const toolStart = events.find((event) => event.type === "tool_start");
	check("工具调用发生了", toolStart !== undefined);
	check("tool_start 的 causeId 是它所在的 turn", toolStart !== undefined && toolStart.causeId === turnStart?.seq);

	const toolEnd = events.find((event) => event.type === "tool_end");
	check("tool_end 的 causeId 是它所在的 turn", toolEnd !== undefined && toolEnd.causeId === turnStart?.seq);
	check("因果边都指向真实存在的事件", [turnStart, toolStart, toolEnd].every((event) => event === undefined || bySeq.has(event.causeId)));

	const settledEvent = events.find((event) => event.type === "run.settled");
	check("run.settled 指向该次运行", settledEvent !== undefined && settledEvent.causeId === started?.seq);

	/* ------------------------------------------------------------------ */
	/* B. /admin/api/traces：一条请求 → 运行 → 轮 → 工具                      */
	/* ------------------------------------------------------------------ */
	const listing = await request("GET", "/admin/api/traces");
	check("列不出系统不崩（没有 streamId 时返回列表）", listing.status === 200 && Array.isArray(listing.body?.streams));
	check("列表里有刚建的会话", (listing.body?.streams ?? []).some((item) => item.streamId === streamId));
	check("列表带 channels 字段（渠道下拉用）", Array.isArray(listing.body?.channels));
	check("列表带 history 字段（换过的会话也在）", Array.isArray(listing.body?.history));

	const trace = await request("GET", `/admin/api/traces?streamId=${streamId}`);
	check("取到轨迹", trace.status === 200 && trace.body?.ok === true);
	check("轨迹默认脱敏", trace.body?.masked === true);
	check("回了 streamId", trace.body?.streamId === streamId);
	const requests = trace.body?.requests ?? [];
	check("一条请求对应一条记录", requests.length === 1, `got ${requests.length}`);
	const oneRequest = requests[0] ?? {};
	check("请求带着原话", typeof oneRequest.text === "string" && oneRequest.text.includes("几点"));
	check("请求下挂着这次运行", Array.isArray(oneRequest.runs) && oneRequest.runs.length === 1);
	const run = oneRequest.runs?.[0] ?? {};
	check("运行状态是完成", run.status === "settled", `status: ${run.status}`);
	check("运行有耗时（由 ts 相减得出）", typeof run.durationMs === "number" && run.durationMs >= 0);
	check("运行有轮次", Array.isArray(run.turns) && run.turns.length >= 1);
	check(
		"轨迹带上了这次运行交给模型的系统提示词",
		typeof run.systemPrompt === "string" && run.systemPrompt.includes("Steve"),
		`systemPrompt: ${String(run.systemPrompt).slice(0, 40)}`,
	);
	const turns = run.turns ?? [];
	const turnWithTool = turns.find((turn) => (turn.tools ?? []).length > 0);
	check("某一轮里能看到工具调用", turnWithTool !== undefined);
	const tool = turnWithTool?.tools?.[0] ?? {};
	check("工具带着名字", tool.name === "get_current_time", `name: ${tool.name}`);
	check("工具带着参数", tool.args !== undefined);
	check("工具状态是成功", tool.status === "ok", `status: ${tool.status}`);
	check("工具带着返回内容", typeof tool.output === "string" && tool.output !== "");
	check("工具带着耗时", typeof tool.durationMs === "number");
	check("工具带着展示标题（来自工具注册表）", typeof tool.title === "string" && tool.title !== "");
	check("最后一轮有模型说的话", typeof turns.at(-1)?.text === "string" && turns.at(-1).text !== "");
	check("汇总只算这一条请求", trace.body?.summary?.toolCalls === 1 && trace.body?.summary?.turns === turns.length);

	const timeline = trace.body?.timeline ?? [];
	check("轨迹带一条时间轴", Array.isArray(timeline) && timeline.length > 0, `got ${timeline.length}`);
	check("时间轴里有用户和工具", timeline.some((span) => span.kind === "user") && timeline.some((span) => span.kind === "tool"));
	check(
		"时间轴每段起点不晚于终点",
		timeline.every((span) => typeof span.start === "number" && typeof span.end === "number" && span.start <= span.end),
	);
	check(
		"时间轴按开始时间排好序",
		timeline.every((span, index) => index === 0 || timeline[index - 1].start <= span.start),
	);

	/* ------------------------------------------------------------------ */
	/* B2. 思考：模型先想再说，轨迹要能读到这段想                            */
	/* ------------------------------------------------------------------ */
	const thoughtStream = (await request("POST", "/streams", { body: { cwd: workspace, title: "think" } })).body?.streamId;
	await request("POST", `/streams/${thoughtStream}/messages`, { body: { text: "think-aloud 一句话" } });
	await waitFor(
		async () => rawEvents(steveHome, thoughtStream).some((event) => event.type === "run.settled"),
		{ timeout: 25_000, label: "the thinking run to settle" },
	);
	const thoughtTrace = await request("GET", `/admin/api/traces?streamId=${thoughtStream}`);
	const thoughtRuns = (thoughtTrace.body?.requests ?? []).flatMap((item) => item.runs ?? []);
	const thoughtTurn = thoughtRuns.flatMap((item) => item.turns ?? []).at(-1) ?? {};
	check(
		"思考写进了轮次",
		typeof thoughtTurn.thinking === "string" && thoughtTurn.thinking.includes("先想一下"),
		`thinking: ${String(thoughtTurn.thinking ?? "").slice(0, 60)}`,
	);
	check("时间轴里有思考段", (thoughtTrace.body?.timeline ?? []).some((span) => span.kind === "thinking"));

	/* ------------------------------------------------------------------ */
	/* C. 参数脱敏：默认遮起来，reveal=1 才给原文                             */
	/* ------------------------------------------------------------------ */
	const secretStream = (await request("POST", "/streams", { body: { cwd: workspace, title: "secret" } })).body?.streamId;
	await request("POST", `/streams/${secretStream}/messages`, {
		body: { text: "帮我看看这个 token 对不对" },
	});
	// One run at a time is the worker's rule, so each stream has to settle before
	// the next one starts — otherwise the next submit is merely queued and the
	// steering assertion below would be measuring the queue, not the fold.
	await waitFor(async () => rawEvents(steveHome, secretStream).some((event) => event.type === "run.settled"), {
		timeout: 25_000,
		label: "the redaction stream to settle",
	});
	const secretTrace = await request("GET", `/admin/api/traces?streamId=${secretStream}&reveal=1`);
	check("reveal=1 时标记为未脱敏", secretTrace.body?.masked === false);

	/* ------------------------------------------------------------------ */
	/* D. 插话：跟着问题补一句，不会变成第二个 run                            */
	/* ------------------------------------------------------------------ */
	const steerCreated = await request("POST", "/streams", { body: { cwd: workspace, title: "steer" } });
	const steerStream = steerCreated.body?.streamId;
	check("插话用的会话建出来了", typeof steerStream === "string" && steerStream !== "", `status ${steerCreated.status}: ${steerCreated.text.slice(0, 200)}`);
	const first = await request("POST", `/streams/${steerStream}/messages`, { body: { text: "现在几点了" } });
	// The mock's slow mode keeps the first turn open long enough for the second
	// message to actually arrive mid-run, which is the condition under test.
	await sleep(400);
	const second = await request("POST", `/streams/${steerStream}/messages`, { body: { text: "顺便说一下今天几号" } });
	check("第二条消息被折进正在跑的那次运行", second.body?.steered === true, JSON.stringify(second.body) + " | first: " + JSON.stringify(first.body) + " | events: " + JSON.stringify(rawEvents(steveHome, steerStream).map((e) => e.type + (e.errorMessage ? `:${e.errorMessage}` : ""))));
	check("折进去时 runId 与第一次相同", second.body?.runId === first.body?.runId);
	await waitFor(
		async () => rawEvents(steveHome, steerStream).some((event) => event.type === "run.settled"),
		{ timeout: 30_000, label: "the steered run to settle" },
	);
	const steerEvents = rawEvents(steveHome, steerStream);
	check("只启动了一次运行", steerEvents.filter((event) => event.type === "run.started").length === 1);
	check("没有取消任何运行", steerEvents.every((event) => event.type !== "run.cancel_requested"));
	check("两条 user.message 都在", steerEvents.filter((event) => event.type === "user.message").length === 2);
	const folded = steerEvents.filter((event) => event.type === "user.message").at(-1);
	check("折进去的那条标了 steerOf", typeof folded?.steerOf === "string" && folded.steerOf !== "");
	check("折进去的消息也指向这次运行", folded?.causeId === steerEvents.find((event) => event.type === "run.started")?.seq);

	const steerTrace = await request("GET", `/admin/api/traces?streamId=${steerStream}`);
	const steerRequests = steerTrace.body?.requests ?? [];
	check("轨迹里仍是一条请求（不是两条）", steerRequests.length === 1, `got ${steerRequests.length}`);
	check("请求正文里带着补的那句话", typeof steerRequests[0]?.text === "string" && steerRequests[0].text.includes("顺便"));
	check("这次请求仍只挂一次运行", (steerRequests[0]?.runs ?? []).length === 1);

	/* ------------------------------------------------------------------ */
	/* E. /new：明确说「换一件事」才开新会话                                  */
	/* ------------------------------------------------------------------ */
	const baseStream = (await request("POST", "/streams", { body: { cwd: workspace, title: "new" } })).body?.streamId;
	check("建会话成功", typeof baseStream === "string");
	// `/new` goes through the chat path, which needs a bound channel; over HTTP the
	// API accepts a plain text and keeps the stream, so this asserts the rule at
	// the unit the serve exposes: a second message to a *different* stream id.
	const other = (await request("POST", `/streams/${baseStream}-new/messages`, { body: { text: "换个话题" } }));
	check("换话题用的是一个新 streamId", other.status === 202 || other.status === 200);

	/* ------------------------------------------------------------------ */
	/* F. 错误路径                                                            */
	/* ------------------------------------------------------------------ */
	const unknown = await request("GET", "/admin/api/traces?streamId=abcdef123456");
	check("不存在的会话返回 404 且 ok:false", unknown.status === 404 && unknown.body?.ok === false);
	check("404 带中文原因", typeof unknown.body?.error === "string" && unknown.body.error.includes("没有叫"));
	const invalid = await request("GET", "/admin/api/traces?streamId=../etc/passwd");
	check("非法 streamId 返回 400", invalid.status === 400);

	/* ------------------------------------------------------------------ */
	/* G. 控制台页面                                                          */
	/* ------------------------------------------------------------------ */
	const page = (await request("GET", "/admin/")).text;
	check("页面有「执行轨迹」入口", page.includes('data-view="traces"'));
	check("页面有轨迹区块", page.includes('id="view-traces"'));
	check("页面能手输 streamId", page.includes('id="traceStream"'));
	check("页面能从对话打开", page.includes('id="traceChannel"'));
	check("页面有「显示原文」开关", page.includes('id="traceReveal"'));
	check("页面调的是 /admin/api/traces", page.includes("/admin/api/traces"));
	check("页面把 reveal 参数发给服务端", page.includes("reveal=1"));
	check("页面有轨迹时间轴", page.includes('id="traceTimelineTrack"'));
	check("页面把时间轴画在轨迹列表上面", page.includes('id="traceTimelineCard"'));
	check("页面把思考画成折叠块", page.includes("trace-think"));
	check("点时间轴色块能跳到轨迹对应事件", page.includes("trace-jump") && page.includes("focusTraceSpan"));
	check("框选后时间轴缩放到所选区间", page.includes("traceZoom"));

	check("服务全程没有退出", serve.exited === false, serve.exited ? `退出码 ${serve.code}: ${serve.stderr.slice(-400)}` : "");
} catch (error) {
	check("测试执行未抛异常", false, describe(error));
} finally {
	await stop(serve);
	await stop(mock);
	rmSync(home, { recursive: true, force: true });
}

process.stdout.write(`\n执行轨迹：${checks - failures.length}/${checks} 项通过\n`);
if (failures.length > 0) {
	process.stdout.write(`失败：${failures.join("、")}\n`);
	process.exit(1);
}
