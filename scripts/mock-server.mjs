// Offline OpenAI-compatible mock server (no API key or network needed).
//
//   node scripts/mock-server.mjs      # or: npm run mock
//   LLM_API_KEY=mock LLM_MODEL_ID=mock-model LLM_BASE_URL=http://127.0.0.1:8899/v1 npm run dev "hello"
//
// It serves both wire protocols used by this demo:
//   POST /v1/chat/completions   (LLM_API=openai-completions, default)
//   POST /v1/responses          (LLM_API=openai-responses)
//
// Behaviour: a message asking about the time triggers a `get_current_time` tool
// call, "boom" plans a read outside the workspace (tool error path), and a tool result
// produces the final answer; anything else streams a fixed reply.
// A message containing "flaky" gets two HTTP 429s before succeeding (retry path);
// one containing "rm -rf" plans a destructive run_command (guard-hook path).
import { createServer } from "node:http";

const PORT = Number(process.env.MOCK_PORT ?? 8899);
const REPLY = "你好！我是一个基于 pi-agent-core 与 pi-ai 的最小对话 Agent。";
const FINAL = "（mock：这一轮没有工具结果可用，只能给个兜底回答）";

// Failure injection so retry behaviour is testable offline: a turn that mentions
// "flaky" is answered with HTTP 429 until it happened FLAKY_FAILURES times, then the
// successful reply carries FLAKY_MARKER plus how many failures were injected.
const FLAKY_FAILURES = 2;
const FLAKY_MARKER = "flaky-recovered";
let flakyFailures = 0;

const usage = () => ({ prompt_tokens: 11, completion_tokens: 7, total_tokens: 18 });

/* ---------------------------- chat completions --------------------------- */

const chunk = (delta, finishReason = null) =>
	`data: ${JSON.stringify({
		id: "chatcmpl-mock",
		object: "chat.completion.chunk",
		created: Math.floor(Date.now() / 1000),
		model: "mock-model",
		choices: [{ index: 0, delta, finish_reason: finishReason }],
	})}\n\n`;

function completionEvents(text) {
	return [
		chunk({ role: "assistant", content: "" }),
		...text.split(/(\s+)/).filter(Boolean).map((piece) => chunk({ content: piece })),
		chunk({}, "stop"),
		`data: ${JSON.stringify({ id: "chatcmpl-mock", object: "chat.completion.chunk", choices: [], usage: usage() })}\n\n`,
		"data: [DONE]\n\n",
	];
}

// A completion that reasons first: openai-compatible endpoints put that in
// `reasoning_content`, which pi turns into thinking_delta events.
function completionThinkingEvents(thinking, text) {
	return [
		chunk({ role: "assistant", content: "" }),
		...thinking.split(/(\s+)/).filter(Boolean).map((piece) => chunk({ reasoning_content: piece })),
		...text.split(/(\s+)/).filter(Boolean).map((piece) => chunk({ content: piece })),
		chunk({}, "stop"),
		`data: ${JSON.stringify({ id: "chatcmpl-mock", object: "chat.completion.chunk", choices: [], usage: usage() })}\n\n`,
		"data: [DONE]\n\n",
	];
}

function completionToolCallEvents(name, input) {
	const args = JSON.stringify(input);
	return [
		chunk({
			role: "assistant",
			content: "",
			tool_calls: [{ index: 0, id: "call_1", type: "function", function: { name, arguments: "" } }],
		}),
		chunk({ tool_calls: [{ index: 0, function: { arguments: args } }] }),
		chunk({}, "tool_calls"),
		"data: [DONE]\n\n",
	];
}

/* ------------------------------ responses API ---------------------------- */

const sse = (event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`;

function responseEvents(text) {
	const message = (status, content = []) => ({ id: "msg_1", type: "message", status, role: "assistant", content });
	const part = { type: "output_text", text, annotations: [] };
	const model = { id: "resp_1", object: "response", created_at: 1, status: "completed", model: "mock-model", parallel_tool_calls: true, tool_choice: "auto", tools: [] };

	const events = [
		{ type: "response.created", sequence_number: 0, response: { ...model, status: "in_progress", output: [] } },
		{ type: "response.output_item.added", sequence_number: 1, output_index: 0, item: message("in_progress") },
		{ type: "response.content_part.added", sequence_number: 2, item_id: "msg_1", output_index: 0, content_index: 0, part: { ...part, text: "" } },
		{ type: "response.output_text.delta", sequence_number: 3, item_id: "msg_1", output_index: 0, content_index: 0, delta: text },
		{ type: "response.output_text.done", sequence_number: 4, item_id: "msg_1", output_index: 0, content_index: 0, text },
		{ type: "response.output_item.done", sequence_number: 5, output_index: 0, item: message("completed", [part]) },
		{
			type: "response.completed",
			sequence_number: 6,
			response: {
				...model,
				output: [message("completed", [part])],
				usage: { input_tokens: 11, output_tokens: 7, total_tokens: 18, input_tokens_details: { cached_tokens: 0 }, output_tokens_details: { reasoning_tokens: 0 } },
			},
		},
	];
	return events.map(sse);
}

/* --------------------------------- server -------------------------------- */
/** True when any message in the payload carries an image block, in either dialect. */
function payloadHasImage(list) {
	return list.some(
		(message) =>
			Array.isArray(message?.content) &&
			message.content.some((block) => block?.type === "image" || block?.type === "input_image" || block?.type === "image_url"),
	);
}

/* ---------------------------- anthropic messages -------------------------- */

function anthropicEvents(blocks, stopReason, usage) {
	const events = [
		{
			type: "message_start",
			message: { id: "msg_mock", type: "message", role: "assistant", model: "mock-model", content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: usage.input_tokens, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 0 } },
		},
	];

	for (const [index, block] of blocks.entries()) {
		events.push({ type: "content_block_start", index, content_block: block.start });
		for (const delta of block.deltas) events.push({ type: "content_block_delta", index, delta });
		events.push({ type: "content_block_stop", index });
	}

	events.push(
		{ type: "message_delta", delta: { stop_reason: stopReason, stop_sequence: null }, usage: { output_tokens: usage.output_tokens } },
		{ type: "message_stop" },
	);
	return events.map(sse);
}

const anthropicText = (text) =>
	anthropicEvents(
		[{ start: { type: "text", text: "" }, deltas: text.split(/(\s+)/).filter(Boolean).map((piece) => ({ type: "text_delta", text: piece })) }],
		"end_turn",
		{ input_tokens: 11, output_tokens: 7 },
	);

// A reply that thinks first: the trace page keeps thinking_delta in its own
// buffer, so this is how a test proves the axis carries it.
const anthropicThinking = (thinking, text) =>
	anthropicEvents(
		[
			{
				start: { type: "thinking", thinking: "" },
				deltas: thinking.split(/(\s+)/).filter(Boolean).map((piece) => ({ type: "thinking_delta", thinking: piece })),
			},
			{
				start: { type: "text", text: "" },
				deltas: text.split(/(\s+)/).filter(Boolean).map((piece) => ({ type: "text_delta", text: piece })),
			},
		],
		"end_turn",
		{ input_tokens: 11, output_tokens: 7 },
	);

const anthropicToolCall = (toolName, input) =>
	anthropicEvents(
		[
			{
				start: { type: "tool_use", id: "toolu_mock", name: toolName, input: {} },
				deltas: [{ type: "input_json_delta", partial_json: JSON.stringify(input) }],
			},
		],
		"tool_use",
		{ input_tokens: 11, output_tokens: 7 },
	);

/**
 * Keyword-driven tool routing so ACP scenarios (fs / terminal / permissions)
 * can be exercised offline: "read <abs path>", "write <abs path>", "run ...".
 */
function planToolCall(text) {
	// Lets the web-search settings hot-reload be exercised end to end (see
	// scripts/admin-ui-test.mjs): the prompt must reach `web_search`, whose
	// provider is what the console just changed.
	if (/\bweb-search\b|\u8054\u7f51\u641c\u7d22|\u641c\u4e00\u4e0b/i.test(text)) {
		return { name: "web_search", input: { query: "steve web search", maxResults: 3 } };
	}
	// Long-term memory, exercised end to end by scripts/memory-test.mjs:
	// "\u8bb0\u4f4f\uff1a..." writes one fact, "\u56de\u5fc6..." asks for matching ones back.
	const remembered = text.match(/(?:\u8bb0\u4f4f|remember)\s*[:\uff1a]\s*(.+)/i);
	if (remembered && remembered[1]) return { name: "remember", input: { text: remembered[1].trim() } };
	if (/(?:\u56de\u5fc6|recall)/i.test(text)) return { name: "recall", input: { query: text } };
	// Skills are opened by name, not by path: "打开技能 <name>" makes the mock call
	// the `skill` tool so the two-step disclosure can be exercised offline. Checked
	// first because the name is also what the description matches on.
	const skillName = (text.match(/(?:\u6253\u5f00\u6280\u80fd|open-skill)\s*[:\uff1a]?\s*\"?([a-z0-9][a-z0-9._-]*)/i) ?? [])[1];
	if (skillName) {
		// The colon is optional: people (and the test scripts) write both
		// "附件文件：templates.md" and "附件文件 templates.md".
		const file = (text.match(/(?:\u9644\u4ef6\u6587\u4ef6|file)\s*[:\uff1a]?\s*\"?([\w./-]+)/i) ?? [])[1];
		return { name: "skill", input: file ? { name: skillName, file } : { name: skillName } };
	}
	const path = (text.match(/\/[^\s"'`,;)]+/) ?? [])[0];
	if (/\b(read|cat|open)\b/i.test(text) && path) return { name: "read_file", input: { path, limit: 20 } };
	if (/\b(write|save|create)\b/i.test(text) && path) return { name: "write_file", input: { path, content: "hello from the mock model\n" } };
	// Lets the MCP passthrough be exercised end to end (see scripts/mcp-test.mjs).
	if (/\bmcp-echo\b/i.test(text)) return { name: "mcp__mock__echo", input: { text: "hello from the gateway" } };
	// A destructive-looking command, so tool_call guards are reachable offline.
	// The words after "rm -rf" are the target, so "rm -rf / --no-preserve-root"
	// exercises the guard that refuses anything at every permission level, while
	// plain "rm -rf /tmp/steve-demo" stays a mere "-r/-f" match for plugins.
	if (/\brm\b/i.test(text) && /-rf|--recursive/i.test(text)) {
		const target = (text.match(/rm\s+-[a-z]*\s+([\w./~-]+)/i) ?? [])[1] ?? "/tmp/steve-demo";
		// Trailing punctuation ("rm -rf /") would end up inside the shell string.
		return { name: "run_command", input: { command: `rm -rf ${target.replace(/[.,;:!?]+$/, "")}` } };
	}
	if (/\b(run|exec|execute|ls|shell)\b/i.test(text)) return { name: "run_command", input: { command: "ls" } };
	// Error path: an out-of-workspace path, so the tool result comes back isError.
	if (text.includes("boom")) return { name: "read_file", input: { path: "/nonexistent/boom.txt" } };
	if (/\btime\b|几点|时间/i.test(text)) return { name: "get_current_time", input: {} };
	// Card replies that carry code: card JSON 2.0 is what renders a code block, and
	// an old tenant rejects it — this is the shape the 1.0 fallback has to survive.
	if (/\u5e26\u4ee3\u7801\u7684\u5361\u7247|card-with-code/i.test(text)) {
		return {
			name: "send_feishu_card",
			input: {
				title: "代码卡片",
				theme: "blue",
				body: "下面是一段代码：\n\n```ts\nconst a = 1;\n```\n\n以上。",
			},
		};
	}
	// Feishu card replies: the tool is only offered to runs started by a Feishu
	// message, so this also proves the per-run tool reached the model.
	if (/\bcard\b|卡片|feishu_card/i.test(text)) {
		return {
			name: "send_feishu_card",
			input: {
				title: "卡片回复",
				theme: "green",
				body: "**第一行**\n\n- 一条列表\n- 第二条",
			},
		};
	}
	return undefined;
}

/** Text a tool result carried, so the final answer proves the round trip. */
function toolResultText(messages) {
	for (const message of [...messages].reverse()) {
		if (message.role === "tool" && typeof message.content === "string") return message.content;
		if (!Array.isArray(message.content)) continue;
		for (const block of message.content) {
			if (block.type === "tool_result") {
				const inner = Array.isArray(block.content) ? block.content : [block.content];
				return inner.map((part) => (typeof part === "string" ? part : part?.text ?? "")).join(" ");
			}
		}
	}
	return undefined;
}

/**
 * Per-event delay. `MOCK_SLOW_MS` stretches every reply, which is how a test gets
 * a turn that is still in flight when the next message arrives — the only way to
 * exercise "fold this into the answer already coming" without racing a fast mock.
 */
const SLOW_MS = Number(process.env.MOCK_SLOW_MS ?? 12);
// The first event of a reply can be held back on its own, so a caller that needs
// the turn to stay open longer does not have to slow every chunk down to a crawl.
const SLOW_FIRST_MS = Number(process.env.MOCK_SLOW_FIRST_MS ?? 0);

function streamEvents(res, events, delayMs = SLOW_MS) {
	res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
	let index = 0;
	// Only the opening event is held back; everything after runs at the normal
	// pace, so a test can hold a turn open without making the reply crawl.
	const timer = setInterval(() => {
		if (index >= events.length) {
			clearInterval(timer);
			res.end();
			return;
		}
		res.write(events[index++]);
		if (index === events.length) {
			clearInterval(timer);
			res.end();
		}
	}, delayMs);
	// A slow first event is a separate gate, not a different interval.
	const firstDelay = SLOW_FIRST_MS - delayMs;
	if (firstDelay > 0) {
		clearInterval(timer);
		setTimeout(() => {
			const rest = setInterval(() => {
				if (index >= events.length) {
					clearInterval(rest);
					res.end();
					return;
				}
				res.write(events[index++]);
				if (index === events.length) {
					clearInterval(rest);
					res.end();
				}
			}, delayMs);
		}, firstDelay);
	}
}

createServer((req, res) => {
	let body = "";
	req.on("data", (piece) => (body += piece));
	req.on("end", () => {
		const pathname = (req.url ?? "").split("?")[0] ?? "";   // anthropic uses /v1/messages?beta=true
		if (!pathname.endsWith("/chat/completions") && !pathname.endsWith("/responses") && !pathname.endsWith("/messages")) {
			res.writeHead(404).end("not found");
			return;
		}

		const payload = JSON.parse(body || "{}");
		const responsesApi = pathname.endsWith("/responses");
		const messages = payload.messages ?? payload.input ?? [];
		const list = Array.isArray(messages) ? messages : [];
		// Only the *current* turn matters: a trailing tool result means "answer now".
		const lastMessage = list.at(-1);
		const sawToolResult = Boolean(
			lastMessage &&
				((lastMessage.type ?? lastMessage.role) === "function_call_output" ||
					lastMessage.role === "tool" ||
					(Array.isArray(lastMessage.content) && lastMessage.content.some((block) => block.type === "tool_result"))),
		);
		const asked = JSON.stringify(list.at(-1)?.content ?? list.at(-1)?.content?.[0]?.text ?? payload.input ?? "");

		if (!asked.includes("flaky")) {
			flakyFailures = 0; // a different turn resets the scenario
		} else if (flakyFailures < FLAKY_FAILURES) {
			flakyFailures += 1;
			console.log(`[mock] injected 429 ${flakyFailures}/${FLAKY_FAILURES}`);
			res.writeHead(429, { "content-type": "application/json" });
			res.end(
				JSON.stringify(
					pathname.endsWith("/messages")
						? { type: "error", error: { type: "rate_limit_error", message: "gateway_concurrency_limit" } }
						: { error: { type: "rate_limit_error", message: "gateway_concurrency_limit", code: "rate_limit_exceeded" } },
				),
			);
			return;
		}

		// "回显图片" reports what image blocks the model actually received. It is the
		// only place a test can see that a picture survived every hop: the front end
		// downloaded it, the run event carried it, the fold rebuilt it as a block.
		if (asked.includes("回显图片") || payloadHasImage(list)) {
			// Only the newest message with pictures: a conversation accumulates
			// earlier turns' images, and counting those would make every turn after
			// the first report one picture too many.
			const newest = [...list].reverse().find((message) => Array.isArray(message?.content) && message.content.some((block) => block?.type === "image"));
			let count = 0;
			let bytes = 0;
			let mimeType = "none";
			for (const block of Array.isArray(newest?.content) ? newest.content : []) {
				if (block?.type !== "image") continue;
				const source = block.source ?? block;
				const data = typeof source.data === "string" ? source.data : "";
				count += 1;
				const pad = data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0;
				bytes = Math.max(bytes, Math.floor((data.length * 3) / 4) - pad);
				mimeType = String(source.media_type ?? source.mimeType ?? block.mimeType ?? "unknown");
			}
			const summary = count === 0 ? "图片数量：0" : `图片数量：${count} 类型：${mimeType} 大小：${bytes}`;
			const events = pathname.endsWith("/messages")
				? anthropicText(summary)
				: responsesApi
					? responseEvents(summary)
					: completionEvents(summary);
			streamEvents(res, events);
			return;
		}

		// "回显系统提示词" makes the mock quote the prompt back, so an end-to-end
		// test can see which prompt a live run actually used (prompt edits must
		// reach a running service, not just a new one).
		if (/\u56de\u663e\u7cfb\u7edf\u63d0\u793a\u8bcd|echo-system/i.test(asked)) {
			// Each wire format carries the system prompt somewhere else: Chat
			// Completions puts it in a leading `system`/`developer` message,
			// Anthropic and Responses use a top-level field.
			const leading = list[0];
			const leadingRole = leading?.role;
			const leadingSystem =
				leadingRole === "system" || leadingRole === "developer"
					? Array.isArray(leading.content)
						? leading.content.map((block) => (typeof block === "string" ? block : block?.text ?? "")).join("\n")
						: String(leading.content ?? "")
					: undefined;
			const raw = leadingSystem ?? payload.system ?? payload.system_instruction ?? payload.instructions;
			const system =
				typeof raw === "string"
					? raw
					: Array.isArray(raw)
						? raw.map((block) => (typeof block === "string" ? block : block?.text ?? "")).join("\n")
						: "";
			// Role, plus a marker for each optional layer, on one line so a test can
			// assert "the catalog is in the prompt, the body is not" without guessing
			// at formatting.
			const layers = [
				`角色设定：${system.includes("# 用户的额外要求") ? "是" : "否"}`,
				`技能目录：${system.includes("# 可用技能") ? "有" : "无"}`,
			];
			const quoted = `系统提示词包含${layers.join(" · ")}`;
			const events = pathname.endsWith("/messages")
				? anthropicText(quoted)
				: responsesApi
					? responseEvents(quoted)
					: completionEvents(quoted);
			streamEvents(res, events);
			return;
		}

		// "回显记忆注入" quotes the injected long-term memory block back, so an
		// end-to-end test can prove the context hook reached the provider (the
		// block is request-only; it never appears in a stream or a trace).
		if (/memory-context|echo-memory-context/i.test(asked)) {
			const injected = [...list].reverse().find(
				(message) => message.role === "user" && typeof message.content === "string" && message.content.includes("【长期记忆"),
			);
			const quoted = `记忆注入：${injected ? injected.content : "无"}`;
			const events = pathname.endsWith("/messages")
				? anthropicText(quoted)
				: responsesApi
					? responseEvents(quoted)
					: completionEvents(quoted);
			streamEvents(res, events);
			return;
		}

		// "回显 markdown" answers with the constructs Feishu only renders in a
		// `post` message: a heading, a pipe table, bold, and an inline code span.
		// If the adapter sends this as `text`, the user reads the source.
		if (/\u56de\u663e\s*markdown|echo-markdown/i.test(asked)) {
			const markdown = [
				"## 标题在这里",
				"",
				"| 列一 | 列二 |",
				"| --- | --- |",
				"| a | 1 |",
				"| b | 2 |",
				"",
				"**加粗** 和 `行内代码`",
			].join("\n");
			const events = pathname.endsWith("/messages")
				? anthropicText(markdown)
				: responsesApi
					? responseEvents(markdown)
					: completionEvents(markdown);
			streamEvents(res, events);
			return;
		}

		// "回显长文" answers with more than one Feishu message holds, so the split
		// path (and its `(1/N)` markers) can be seen end to end.
		if (/\u56de\u663e\u957f\u6587|echo-long/i.test(asked) && !sawToolResult) {
			// Just over two messages' worth: enough to exercise the split without
			// the mock's per-event delay turning the reply into a minute of stream.
			const filler = Array.from({ length: 420 }, () => "这是一段很长的回答，用来撑过单条消息的上限。");
			const longText = ["## 长文开始", "", ...filler, "", "## 长文结束"].join("\n");
			const events = pathname.endsWith("/messages")
				? anthropicText(longText)
				: responsesApi
					? responseEvents(longText)
					: completionEvents(longText);
			streamEvents(res, events);
			return;
		}

		const planned = sawToolResult ? undefined : planToolCall(asked);
		const toolResult = sawToolResult ? toolResultText(list) : undefined;
		const answer = toolResult ? `工具返回：${toolResult.slice(0, 400)}` : FINAL;
		const reply = asked.includes("flaky")
			? `${REPLY} [${FLAKY_MARKER} after ${flakyFailures} injected 429s]`
			: REPLY;

		let events;
		if (pathname.endsWith("/messages")) {
			events = sawToolResult
				? anthropicText(answer)
				: asked.includes("think-aloud")
					? anthropicThinking("先想一下这句话该怎么回答。" + " 用一句话说清楚就行。", reply)
					: planned
						? anthropicToolCall(planned.name, planned.input)
						: anthropicText(reply);
		} else if (responsesApi) {
			events = responseEvents(sawToolResult ? answer : reply);
		} else {
			events = sawToolResult
				? completionEvents(answer)
				: asked.includes("think-aloud")
					? completionThinkingEvents("先想一下这句话该怎么回答。" + " 用一句话说清楚就行。", reply)
					: planned
						? completionToolCallEvents(planned.name, planned.input)
						: completionEvents(reply);
		}

		const pluginHeader = req.headers["x-steve-plugin"];
		console.log(
			`[mock] ${req.url} model=${payload.model} messages=${list.length} tools=${payload.tools?.length ?? 0} toolResult=${sawToolResult}${pluginHeader ? ` plugin-header=${pluginHeader}` : ""}`,
		);
		streamEvents(res, events);
	});
}).listen(PORT, "127.0.0.1", () => console.log(`[mock] listening on http://127.0.0.1:${PORT}/v1`));
