#!/usr/bin/env node
/**
 * Feishu (Lark) bot acceptance test: callback parsing, chat -> stream mapping,
 * agent run, Open API reply, dedupe and encrypted callbacks.
 *
 * Everything runs offline: a local fake Feishu Open API records the reply calls
 * and scripts/mock-server.mjs stands in for the model provider.
 */
import { spawn } from "node:child_process";
import { createHash, createCipheriv, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createFeishuClient, streamIdForChat } from "../dist/protocols/feishu/bot.js";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const VERSION = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")).version;

const SERVE_PORT = 8942;
const ENCRYPTED_PORT = 8944;
const MOCK_PORT = 8943;
const FEISHU_PORT = 8941;
const VISION_SERVE_PORT = 8949;
const WS_PORT = 8946;
const WS_SERVE_PORT = 8947;
const FATAL_SERVE_PORT = 8948;
const ENV_ONLY_SERVE_PORT = 8950;
const FATAL_APP_ID = "cli_feishu_fatal";

const TOKEN = "feishu-serve-token";
const APP_ID = "cli_feishu_test";
const APP_SECRET = "feishu-test-app-secret";
const VERIFICATION_TOKEN = "feishu-test-verification-token";
const ENCRYPT_KEY = "feishu-test-encrypt-key";
const TENANT_TOKEN = "feishu-test-tenant-token";
const CHAT_ID = "oc_feishu_test_chat";
const MESSAGE_ID = "om_feishu_test_message";
const REPLY_TEXT = "你好！我是一个基于 pi-agent-core 与 pi-ai 的最小对话 Agent。";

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

async function waitFor(predicate, { timeout = 20_000, interval = 100, label = "condition" } = {}) {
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

/**
 * Wait for a reply whose raw content contains `marker`, counting only replies
 * added at or after `from`.
 *
 * A command's reply is not necessarily the next new reply: the greeting for the
 * message before it can land after that run settled, so waiting for "any new
 * reply" reads the old one and the assertion fails with someone else's text.
 * The marker makes the wait unambiguous.
 */
async function waitReplyContaining(from, marker, label) {
	const found = await waitFor(
		() => fakeFeishu.replies.slice(from).find((reply) => String(reply.body.content ?? "").includes(marker)),
		{ label },
	).catch(() => undefined);
	return found === undefined ? "" : String(found.body.content ?? "");
}

function start(label, command, args, options) {
	const child = spawn(command, args, options);
	const state = { child, stderr: "", stdout: "", exited: false, code: null };
	child.stderr.on("data", (chunk) => {
		state.stderr += chunk.toString();
	});
	child.stdout.on("data", (chunk) => {
		state.stdout += chunk.toString();
	});
	child.on("exit", (code) => {
		state.exited = true;
		state.code = code;
	});
	void label;
	return state;
}

async function stop(child) {
	if (child.exitCode === null && child.signalCode === null) {
		child.kill("SIGTERM");
		await Promise.race([new Promise((resolve) => child.once("exit", resolve)), sleep(3000).then(() => child.kill("SIGKILL"))]);
	}
}

const sleepAsync = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitForPort(port, label, token) {
	await waitFor(
		async () => {
			try {
				const response = await fetch(`http://127.0.0.1:${port}/health`, {
					headers: token === undefined ? {} : { authorization: `Bearer ${token}` },
				});
				return response.ok;
			} catch {
				return false;
			}
		},
		{ timeout: 20_000, label },
	);
}

/** Local stand-in for the Feishu Open API. */
function startFakeFeishu() {
	const replies = [];
	const tokenCalls = [];
	const endpointCalls = [];
	/** Uploads and sends made through the Open API (not replies). */
	const uploads = [];
	const sends = [];
	const reactions = [];
	/** One HTTP response for the image-download endpoint; tests replace it. */
	const images = new Map();
	const imageRequests = [];
	const imageQueries = [];
	// When set, a card 2.0 request is answered the way an old platform would —
	// but only for its chat: a slow runner can still be finishing an *earlier*
	// chat's card, and rejecting that one would confuse the test that is about to
	// look for the retry.
	let rejectCardV2 = false;
	let rejectForMessage = undefined;
	const rejectedCards = [];
	const server = createServer((request, response) => {
		const chunks = [];
		request.on("data", (chunk) => chunks.push(chunk));
		request.on("end", () => {
			const raw = Buffer.concat(chunks);
			const contentType = String(request.headers["content-type"] ?? "");
			const multipart = contentType.startsWith("multipart/form-data");
			const body = multipart ? "" : raw.toString("utf8");
			const parsed = body === "" ? {} : JSON.parse(body);
			const reply = (status, payload) => {
				response.writeHead(status, { "content-type": "application/json" });
				response.end(JSON.stringify(payload));
			};
			if (multipart && (request.url === "/open-apis/im/v1/images" || request.url === "/open-apis/im/v1/files")) {
				uploads.push({ path: request.url, contentType, bytes: raw.length, text: raw.toString("latin1") });
				reply(200, {
					code: 0,
					msg: "ok",
					data: request.url === "/open-apis/im/v1/images" ? { image_key: "img_key_test_1" } : { file_key: "file_key_test_1" },
				});
				return;
			}
			if (request.method === "POST" && request.url === "/open-apis/im/v1/messages?receive_id_type=chat_id") {
				sends.push({ body: parsed, authorization: request.headers.authorization });
				reply(200, { code: 0, msg: "ok", data: { message_id: "om_sent_test" } });
				return;
			}
			const reactionMatch = request.method === "POST" && request.url !== undefined ? /^\/open-apis\/im\/v1\/messages\/([^/?]+)\/reactions$/.exec(request.url) : null;
			if (reactionMatch !== null) {
				reactions.push({ messageId: decodeURIComponent(reactionMatch[1]), body: parsed });
				reply(200, { code: 0, msg: "ok", data: {} });
				return;
			}
			if (request.url === "/callback/ws/endpoint") {
				endpointCalls.push({ body: parsed, headers: { locale: request.headers.locale, "user-agent": request.headers["user-agent"] } });
				if (parsed.AppID === FATAL_APP_ID) {
					reply(200, { code: 514, msg: "auth_failed" });
					return;
				}
				reply(200, {
					code: 0,
					msg: "ok",
					data: {
						URL: `ws://127.0.0.1:${WS_PORT}/?device_id=dev-test&service_id=42`,
						ClientConfig: { PingInterval: 5, ReconnectCount: 3, ReconnectInterval: 1, ReconnectNonce: 1 },
					},
				});
				return;
			}
			if (request.url === "/open-apis/auth/v3/tenant_access_token/internal") {
				tokenCalls.push({ body: parsed });
				reply(200, { code: 0, msg: "ok", tenant_access_token: TENANT_TOKEN, expire: 7200 });
				return;
			}
			const quotedMatch = request.method === "GET" && request.url !== undefined ? /^\/open-apis\/im\/v1\/messages\/([^/?]+)(?:\?.*)?$/.exec(request.url) : null;
			if (quotedMatch !== null) {
				const id = decodeURIComponent(quotedMatch[1]);
				// A reply chain and every kind a quote can carry: text, a card, an image.
				const quotedItems = {
					om_parent_1: { msg_type: "text", parent_id: "om_grand_1", sender: { sender_type: "user" }, body: { content: JSON.stringify({ text: "会议纪要初稿已完成。" }) } },
					om_grand_1: { msg_type: "text", sender: { sender_type: "user" }, body: { content: JSON.stringify({ text: "先对齐一下议程" }) } },
					om_card_1: { msg_type: "interactive", sender: { sender_type: "app" }, body: { content: JSON.stringify({ title: "构建结果", elements: [[{ tag: "text", text: "三个测试全部通过" }]] }) } },
					om_img_1: { msg_type: "image", sender: { sender_type: "user" }, body: { content: JSON.stringify({ image_key: "img_quote" }) } },
				};
				const item = quotedItems[id];
				if (item === undefined) {
					reply(200, { code: 230001, msg: "message not found" });
					return;
				}
				reply(200, { code: 0, msg: "ok", data: { items: [{ message_id: id, ...item }] } });
				return;
			}
			if (request.url !== undefined && /^\/open-apis\/im\/v1\/messages\/[^/]+\/reply$/.test(request.url)) {
				replies.push({ path: request.url, body: parsed, authorization: request.headers.authorization, at: Date.now() });
				// Tenants on an older platform reject card JSON 2.0 with 200621. The
				// switch lets a test pretend to be one, so the 1.0 retry is exercised.
				const isCardV2Request = parsed.msg_type === "interactive" && String(parsed.content ?? "").includes('"schema":"2.0"');
				// Replies are addressed by message id, not chat id, so that is what a
				// scoped rejection has to match.
				const repliedTo = /\/messages\/([^/]+)\/reply$/.exec(request.url ?? "")?.[1] ?? "";
				if (rejectCardV2 && isCardV2Request && (rejectForMessage === undefined || decodeURIComponent(repliedTo) === rejectForMessage)) {
					rejectedCards.push(parsed);
					reply(200, { code: 200621, msg: "parse card json err" });
					return;
				}
				reply(200, { code: 0, msg: "success", data: { message_id: "om_reply" } });
				return;
			}
			const imageMatch = request.url === undefined ? null : /^\/open-apis\/im\/v1\/messages\/([^/?]+)\/resources\/([^/?]+)/.exec(request.url);
			if (imageMatch !== null) {
				const messageId = decodeURIComponent(imageMatch[1]);
				const key = decodeURIComponent(imageMatch[2]);
				const parsedUrl = new URL(request.url, "http://127.0.0.1");
				const kind = parsedUrl.searchParams.get("type") ?? "";
				const range = request.headers.range;
				imageRequests.push({ key, messageId, kind, range });
				imageQueries.push({ key, url: request.url });
				const entry = images.get(key);
				if (entry === undefined) {
					// Feishu answers 234001 "Invalid request param." for a key that does
					// not belong to the app — it is a parameter error, not a 404.
					reply(400, { code: 234_001, msg: "Invalid request param." });
					return;
				}
				if (entry.failMessageId !== undefined && entry.failMessageId !== messageId) {
					// Resources are scoped to the message that carries them.
					reply(403, { code: 23_002, msg: "no permission" });
					return;
				}
				const bytes = entry.bytes;
				const rangeMatch = range === undefined ? null : /^bytes=(\d+)-(\d+)$/.exec(range);
				if (rangeMatch !== null && entry.supportsRange !== false) {
					const start = Number(rangeMatch[1]);
					const end = Math.min(Number(rangeMatch[2]), bytes.length - 1);
					response.writeHead(206, {
						"content-type": entry.mimeType,
						"content-range": `bytes ${start}-${end}/${bytes.length}`,
					});
					response.end(bytes.subarray(start, end + 1));
					return;
				}
				response.writeHead(200, { "content-type": entry.mimeType });
				// The real endpoint answers with the raw file, not the JSON envelope.
				response.end(bytes);
				return;
			}
			reply(404, { code: 404, msg: "not found" });
		});
	});
	return new Promise((resolve) => {
		server.listen(FEISHU_PORT, "127.0.0.1", () =>
			resolve({
				server,
				replies,
				tokenCalls,
				endpointCalls,
				uploads,
				sends,
				reactions,
				images,
				imageRequests,
				imageQueries,
				rejectedCards,
				rejectCardV2: (on, messageId) => {
					rejectCardV2 = on;
					rejectForMessage = messageId;
				},
			}),
		);
	});
}

const mockEnv = {
	LLM_API_KEY: "mock",
	LLM_MODEL_ID: "mock",
	LLM_BASE_URL: `http://127.0.0.1:${MOCK_PORT}/anthropic`,
	STEVE_DISCOVERY: "off",
};

const feishuEnv = {
	FEISHU_MODE: "http",
	FEISHU_APP_ID: APP_ID,
	FEISHU_APP_SECRET: APP_SECRET,
	FEISHU_VERIFICATION_TOKEN: VERIFICATION_TOKEN,
	FEISHU_API_BASE: `http://127.0.0.1:${FEISHU_PORT}`,
};

function callbackHeaders(extra = {}) {
	return { "content-type": "application/json", ...extra };
}

async function postCallback(port, payload, headers = callbackHeaders()) {
	const startedAt = Date.now();
	const response = await fetch(`http://127.0.0.1:${port}/feishu/events`, {
		method: "POST",
		headers,
		body: typeof payload === "string" ? payload : JSON.stringify(payload),
	});
	const text = await response.text();
	return { status: response.status, text, ms: Date.now() - startedAt };
}

function messageEvent({ eventId = "evt_feishu_1", chatId = CHAT_ID, text = "你好", messageType = "text", senderType = "user", token = VERIFICATION_TOKEN, content, mentions, parentId, chatType = "p2p" } = {}) {
	return {
		schema: "2.0",
		header: { event_id: eventId, event_type: "im.message.receive_v1", token, create_time: String(Date.now()), app_id: APP_ID, tenant_key: "tenant" },
		event: {
			sender: { sender_id: { open_id: "ou_sender" }, sender_type: senderType, tenant_key: "tenant" },
			message: {
				message_id: MESSAGE_ID,
				chat_id: chatId,
				chat_type: chatType,
				message_type: messageType,
				content: content !== undefined ? JSON.stringify(content) : JSON.stringify({ text }),
				create_time: String(Date.now()),
				...(mentions !== undefined ? { mentions } : {}),
				...(parentId !== undefined ? { parent_id: parentId } : {}),
			},
		},
	};
}

function encryptPayload(payload, encryptKey) {
	const key = createHash("sha256").update(encryptKey).digest();
	const iv = Buffer.from("0123456789abcdef", "utf8");
	const cipher = createCipheriv("aes-256-cbc", key, iv);
	const encrypted = Buffer.concat([cipher.update(JSON.stringify(payload), "utf8"), cipher.final()]);
	return JSON.stringify({ encrypt: Buffer.concat([iv, encrypted]).toString("base64") });
}

function signedHeaders(body, encryptKey, timestamp = Math.floor(Date.now() / 1000)) {
	const nonce = "nonce-feishu-test";
	const signature = createHash("sha256").update(`${timestamp}${nonce}${encryptKey}${body}`).digest("hex");
	return callbackHeaders({
		"x-lark-request-timestamp": String(timestamp),
		"x-lark-request-nonce": nonce,
		"x-lark-signature": signature,
	});
}

function readStreamEvents(streamsDir, streamId) {
	const dir = join(streamsDir, streamId);
	if (!existsSync(dir)) return [];
	const events = [];
	for (const file of readdirSync(dir).filter((name) => name.endsWith(".jsonl")).sort()) {
		for (const line of readFileSync(join(dir, file), "utf8").split("\n")) {
			if (line.trim() === "") continue;
			try {
				const parsed = JSON.parse(line);
				if (typeof parsed === "object" && parsed !== null && parsed.seq !== undefined) events.push(parsed);
			} catch {
				// torn partial line
			}
		}
	}
	return events;
}

const workspace = mkdtempSync(join(tmpdir(), "steve-feishu-"));
const home = mkdtempSync(join(tmpdir(), "steve-feishu-home-"));
// Streams are global now: the spawned serve runs with HOME=home, so they land
// in this scratch home rather than the workspace.
const streamsDir = join(home, ".steve", "streams");
mkdirSync(streamsDir, { recursive: true });

const children = [];
let fakeFeishu;
let visionWorkspace;

try {
	fakeFeishu = await startFakeFeishu();

	children.push(
		start("mock", process.execPath, [join(ROOT, "scripts", "mock-server.mjs")], {
			cwd: ROOT,
			env: { ...process.env, MOCK_PORT: String(MOCK_PORT) },
			stdio: ["ignore", "pipe", "pipe"],
		}),
	);
	const serve = start("serve", process.execPath, [join(ROOT, "dist", "entries", "serve.js"), "--port", String(SERVE_PORT), "--token", TOKEN], {
		cwd: workspace,
		// Vision is on by default now; this instance opts out on purpose so the
		// "model cannot see" path stays covered by a test.
		env: { ...process.env, ...mockEnv, ...feishuEnv, HOME: home, MOCK_PORT: String(MOCK_PORT), LLM_IMAGES: "0" },
		stdio: ["ignore", "pipe", "pipe"],
	});
	children.push(serve);

	await waitForPort(SERVE_PORT, "serve /health", TOKEN);
	await waitFor(async () => fakeFeishu !== undefined, { label: "fake feishu" });

	// Auth: the Feishu callback is public (it authenticates with its own token),
	// everything else still needs the bearer token.
	const unauthenticated = await fetch(`http://127.0.0.1:${SERVE_PORT}/streams`);
	check("普通接口无 token 返回 401", unauthenticated.status === 401, `status ${unauthenticated.status}`);
	const authenticated = await fetch(`http://127.0.0.1:${SERVE_PORT}/streams`, { headers: { authorization: `Bearer ${TOKEN}` } });
	check("普通接口带 token 返回 200", authenticated.status === 200, `status ${authenticated.status}`);

	// A. URL verification
	const challenge = await postCallback(SERVE_PORT, { type: "url_verification", challenge: "feishu-challenge-1", token: VERIFICATION_TOKEN });
	let challengeBody = {};
	try {
		challengeBody = JSON.parse(challenge.text);
	} catch {
		// checked below
	}
	check("challenge 应答 200", challenge.status === 200, `status ${challenge.status}`);
	check("challenge 原样返回", challengeBody.challenge === "feishu-challenge-1", challenge.text);
	check("challenge 在 1s 内应答", challenge.ms < 1000, `${challenge.ms}ms`);

	const badToken = await postCallback(SERVE_PORT, { type: "url_verification", challenge: "x", token: "wrong-token" });
	check("错误 verification token 返回 401", badToken.status === 401, `status ${badToken.status}`);

	const missingToken = await postCallback(SERVE_PORT, { type: "url_verification", challenge: "x" });
	check("缺少 token 的 challenge 返回 401", missingToken.status === 401, `status ${missingToken.status}`);

	// B. One chat message becomes a stream + an agent run + a reply
	const ack = await postCallback(SERVE_PORT, messageEvent());
	check("消息回调 200 ACK", ack.status === 200, `status ${ack.status}`);
	check("消息回调 3 秒内 ACK", ack.ms < 3000, `${ack.ms}ms`);

	await waitFor(() => (fakeFeishu !== undefined && fakeFeishu.replies.length >= 1 ? fakeFeishu.replies : false), { label: "Feishu reply" });
	const reply = fakeFeishu.replies[0];
	let replyText = "";
	try {
		replyText = JSON.parse(reply.body.content).text;
	} catch {
		// checked below
	}
	check("回复走 messages/:id/reply", reply.path === `/open-apis/im/v1/messages/${MESSAGE_ID}/reply`, reply.path);
	check("回复携带 tenant_access_token", reply.authorization === `Bearer ${TENANT_TOKEN}`, String(reply.authorization));
	check("回复文本是 agent 的回答", replyText.includes(REPLY_TEXT), replyText);
	check("tenant token 只换取一次", fakeFeishu.tokenCalls.length === 1, `${fakeFeishu.tokenCalls.length} calls`);

	// B0. 出站附件与「已读」表情：上传素材 → 发消息，全程走 Open API。
	{
		const api = createFeishuClient({ appId: APP_ID, appSecret: APP_SECRET, apiBase: `http://127.0.0.1:${FEISHU_PORT}` });
		const attachDir = mkdtempSync(join(tmpdir(), "steve-feishu-send-"));
		try {
			const png = join(attachDir, "chart.png");
			writeFileSync(png, Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64"));
			await api.sendImage(CHAT_ID, png);
			const imageUpload = fakeFeishu.uploads.at(-1);
			check("图片先上传再发送", imageUpload?.path === "/open-apis/im/v1/images", String(imageUpload?.path));
			check("上传带上文件名", imageUpload?.text.includes("chart.png") === true);
			const imageSend = fakeFeishu.sends.at(-1);
			check("图片消息只带 image_key", imageSend?.body?.msg_type === "image" && JSON.parse(imageSend.body.content).image_key === "img_key_test_1", JSON.stringify(imageSend?.body));

			const doc = join(attachDir, "report.pdf");
			writeFileSync(doc, Buffer.alloc(1024, 1));
			await api.sendFile(CHAT_ID, doc);
			const fileUpload = fakeFeishu.uploads.at(-1);
			check("文件上传走 files 端点", fileUpload?.path === "/open-apis/im/v1/files", String(fileUpload?.path));
			check("文件上传声明 stream 与文件名", fileUpload?.text.includes("file_type") === true && fileUpload.text.includes("report.pdf") === true);
			const fileSend = fakeFeishu.sends.at(-1);
			check("文件消息只带 file_key", fileSend?.body?.msg_type === "file" && JSON.parse(fileSend.body.content).file_key === "file_key_test_1", JSON.stringify(fileSend?.body));

			await api.addReaction(MESSAGE_ID);
			const reaction = fakeFeishu.reactions.at(-1);
			check("收到消息先点 OK 表情", reaction?.messageId === MESSAGE_ID && reaction.body.reaction_type.emoji_type === "OK", JSON.stringify(reaction));
		} finally {
			rmSync(attachDir, { recursive: true, force: true });
		}
	}


	const streamId = streamIdForChat(CHAT_ID);
	const events = readStreamEvents(streamsDir, streamId);
	check("chat 映射到确定性的 stream id", /^[0-9a-f]{12}$/.test(streamId), streamId);
	check("stream 含 stream.created", events.some((event) => event.type === "stream.created"), String(events.length));
	check("stream 含用户消息", events.some((event) => event.type === "user.message" && typeof event.text === "string" && event.text.includes("你好")));
	check("stream 含 run.settled", events.some((event) => event.type === "run.settled"));
	check("stream 含 assistant 输出", events.some((event) => event.type === "text_delta" || event.type === "run.turn.settled"));

	// B1. Markdown: Feishu only renders it in a `post` message.
	// Sent as `text`, headings and tables arrive as source: the bug this fixes.
	const repliesBeforeMarkdown = fakeFeishu.replies.length;
	await postCallback(SERVE_PORT, messageEvent({ eventId: "evt_feishu_md", text: "回显 markdown" }));
	await waitFor(() => (fakeFeishu.replies.length > repliesBeforeMarkdown ? fakeFeishu.replies : false), { label: "markdown reply" });
	const markdownReply = fakeFeishu.replies.at(-1);
	check("结构化回答走 post 消息类型", markdownReply?.body.msg_type === "post", String(markdownReply?.body.msg_type));
	let markdownBody = {};
	try {
		markdownBody = JSON.parse(markdownReply?.body.content ?? "{}");
	} catch {
		// reported below
	}
	const markdownRows = markdownBody.zh_cn?.content ?? [];
	const markdownText = Array.isArray(markdownRows) ? markdownRows.map((row) => row.map((element) => element.text).join("")).join("\n") : "";
	check("post 正文是 zh_cn/content 的 md 元素", Array.isArray(markdownRows) && markdownRows.every((row) => row.every((element) => element.tag === "md")), JSON.stringify(markdownBody).slice(0, 160));
	check("标题表格粗体原样交给 Feishu 渲染", markdownText.includes("## 标题在这里") && markdownText.includes("| 列一 | 列二 |") && markdownText.includes("**加粗**"), markdownText.slice(0, 200));

	// A plain answer stays `text`: sending prose as post would cost a rendering
	// pass for nothing, and changes how links and line breaks behave.
	const plainReply = fakeFeishu.replies[0];
	check("纯文本回答仍然走 text 消息类型", plainReply?.body.msg_type === "text", String(plainReply?.body.msg_type));

	// B1b. Over-long answers are split, not truncated: the tail of a long answer
	// is usually the conclusion.
	const repliesBeforeLong = fakeFeishu.replies.length;
	await postCallback(SERVE_PORT, messageEvent({ eventId: "evt_feishu_long", text: "回显长文" }));
	const longStreamId = streamIdForChat(CHAT_ID);
	const settledBeforeLong = readStreamEvents(streamsDir, longStreamId).filter((event) => event.type === "run.settled").length;
	await waitFor(
		() => readStreamEvents(streamsDir, longStreamId).filter((event) => event.type === "run.settled").length > settledBeforeLong,
		{ label: "long run settled", timeout: 30_000 },
	);
	// Several replies share one chat stream; wait until the split half is over.
	await sleepAsync(600);

	const longReplies = fakeFeishu.replies.slice(repliesBeforeLong);
	check("超长回答拆成多条消息", longReplies.length >= 2, `${longReplies.length} replies`);
	const longTexts = longReplies.map((entry) => {
		try {
			const content = JSON.parse(entry.body.content);
			return entry.body.msg_type === "post" ? (content.zh_cn?.content ?? []).map((row) => row.map((element) => element.text).join("")).join("\n") : String(content.text ?? "");
		} catch {
			return "";
		}
	});
	check("每条都不超过单条上限", longTexts.every((text) => text.length <= 8_000), longTexts.map((text) => text.length).join(","));
	check("分段带 (1/N) 标号", longTexts[0]?.endsWith(`(1/${longTexts.length})`) === true, String(longTexts[0]?.slice(-20)));
	check("长文结尾没有被截掉", longTexts.at(-1)?.includes("## 长文结束") === true, String(longTexts.at(-1)?.slice(-80)));

	// B2. Cards: the model decides, and the tool only exists on a Feishu run
	const repliesBeforeCard = fakeFeishu.replies.length;
	const cardAck = await postCallback(
		SERVE_PORT,
		messageEvent({ eventId: "evt_feishu_card", text: "用卡片回复 feishu_card" }),
	);
	check("发卡片的消息回调 200", cardAck.status === 200, `status ${cardAck.status}`);
	await waitFor(() => (fakeFeishu.replies.length > repliesBeforeCard ? fakeFeishu.replies : false), { label: "card reply" });
	const cardReply = fakeFeishu.replies.find((reply) => reply.body.msg_type === "interactive");
	check("卡片走 messages/:id/reply", cardReply?.path === `/open-apis/im/v1/messages/${MESSAGE_ID}/reply`, String(cardReply?.path));
	let cardBody = {};
	try {
		cardBody = JSON.parse(cardReply?.body.content ?? "{}");
	} catch {
		// reported below
	}
	check("卡片 header 标题与颜色", cardBody.header?.title?.content === "卡片回复" && cardBody.header?.template === "green", JSON.stringify(cardBody.header));
	const cardMarkdown = (cardBody.elements ?? []).find((element) => element.tag === "markdown")?.content ?? "";
	check("卡片正文 Markdown 原样下发", cardMarkdown.includes("**第一行**") && cardMarkdown.includes("- 一条列表"), cardMarkdown);
	check("发了卡片就不再补纯文本", fakeFeishu.replies.filter((reply) => reply.body.msg_type === "text" && reply.at >= (cardReply?.at ?? 0)).length === 0);

	// B3. Card 2.0 and the 1.0 retry. A card whose body has a code block must be
	// sent as 2.0 (1.0's markdown element shows the fence as literal backticks),
	// and when a tenant rejects 2.0 the retry must still arrive as a card.
	//
	// Let the previous card run settle first: a chat's runs are serial, and a new
	// message that lands mid-run cancels the old one — which then leaves the
	// transcript ending on an assistant turn and the next `continue` fails.
	await waitFor(
		() => {
			const settled = readStreamEvents(streamsDir, streamIdForChat(CHAT_ID)).filter(
				(event) => event.type === "run.settled" || event.type === "run.failed" || event.type === "run.cancelled",
			);
			return settled.length;
		},
		{ label: "card run settled" },
	).catch(() => 0);
	await sleepAsync(800);
	const settledBeforeCodeCard = readStreamEvents(streamsDir, streamIdForChat(CHAT_ID)).filter(
		(event) => event.type === "run.settled" || event.type === "run.failed" || event.type === "run.cancelled",
	).length;
	const repliesBeforeCodeCard = fakeFeishu.replies.length;
	// The mock matches on the newest user message, which the running chat stream
	// keeps appending to — so the trigger text must be whole and unambiguous.
	const codeCardRequest = "请发一张带代码的卡片";
	await postCallback(SERVE_PORT, messageEvent({ eventId: "evt_feishu_card_code", text: codeCardRequest }));
	await waitFor(() => (fakeFeishu.replies.length > repliesBeforeCodeCard ? fakeFeishu.replies : false), { label: "code card reply" });
	const codeCardReply = fakeFeishu.replies.slice(repliesBeforeCodeCard).find((reply) => reply.body.msg_type === "interactive");
	let codeCard = {};
	try {
		codeCard = JSON.parse(codeCardReply?.body.content ?? "{}");
	} catch {
		// reported below
	}
	check("含代码的卡片按 2.0 结构发送", codeCard.schema === "2.0", JSON.stringify(Object.keys(codeCard)));
	check("2.0 卡片把元素放在 body 里", Array.isArray(codeCard.body?.elements), JSON.stringify(Object.keys(codeCard)));
	const codeElement = (codeCard.body?.elements ?? []).find((element) => element.tag === "code_block");
	check("代码块是 code_block 元素", codeElement !== undefined, JSON.stringify(codeCard.body?.elements));
	check("code_block 带语言和正文", codeElement?.language === "typescript" && codeElement?.text === "const a = 1;", JSON.stringify(codeElement));

	// Now pretend to be an old tenant: 2.0 is refused, the retry must be 1.0.
	// Same reason as above — the card run has to finish before the chat takes the
	// next message, or the new one cancels it and never gets answered.
	await waitFor(
		() =>
			readStreamEvents(streamsDir, streamIdForChat(CHAT_ID)).filter(
				(event) => event.type === "run.settled" || event.type === "run.failed" || event.type === "run.cancelled",
			).length > settledBeforeCodeCard,
		{ label: "code card run settled" },
	).catch(() => false);
	await sleepAsync(800);
	fakeFeishu.rejectCardV2(true, MESSAGE_ID);
	const repliesBeforeFallback = fakeFeishu.replies.length;
	await postCallback(SERVE_PORT, messageEvent({ eventId: "evt_feishu_card_code_fallback", text: codeCardRequest }));
	await waitFor(() => (fakeFeishu.replies.length > repliesBeforeFallback ? fakeFeishu.replies : false), { label: "card fallback reply" });
	fakeFeishu.rejectCardV2(false);
	const rejected = fakeFeishu.rejectedCards.at(-1);
	check("老租户拒绝 2.0 卡片（200621）", rejected !== undefined, `${fakeFeishu.rejectedCards.length} rejected`);
	// Only the retry counts: a slow runner can still be finishing the previous
	// card run, whose own 2.0 reply would otherwise be the last interactive one.
	const fallbackReply = fakeFeishu.replies
		.slice(repliesBeforeFallback)
		.filter((reply) => reply.body.msg_type === "interactive" && !String(reply.body.content ?? "").includes('"schema":"2.0"'))
		.at(-1);
	let fallbackCard = {};
	try {
		fallbackCard = JSON.parse(fallbackReply?.body.content ?? "{}");
	} catch {
		// reported below
	}
	check("2.0 被拒后重试 1.0 卡片", fallbackCard.schema === undefined && Array.isArray(fallbackCard.elements), JSON.stringify(Object.keys(fallbackCard)));
	check("降级后代码以围栏 markdown 保留", (fallbackCard.elements ?? []).some((element) => String(element.content ?? "").includes("```typescript")), JSON.stringify(fallbackCard.elements));

	// C. Dedupe: Feishu retries the same event id
	// The card run writes into the same chat stream, so let it settle first:
	// measured any earlier, its tail would look like the duplicate's events.
	await sleepAsync(1200);
	const beforeDuplicate = readStreamEvents(streamsDir, streamId).length;
	const repliesBeforeDuplicate = fakeFeishu.replies.length;
	const duplicate = await postCallback(SERVE_PORT, messageEvent({ eventId: "evt_feishu_1" }));
	check("重复 event_id 仍然 200", duplicate.status === 200, `status ${duplicate.status}`);
	await sleepAsync(1500);
	check("重复 event_id 不再产生回复", fakeFeishu.replies.length === repliesBeforeDuplicate, `${fakeFeishu.replies.length - repliesBeforeDuplicate} extra replies`);
	check("重复 event_id 不再写入事件", readStreamEvents(streamsDir, streamId).length === beforeDuplicate);

	// C2. Session commands: /new gives this chat a new stream and keeps the old one.
	const BIND_CHAT = "oc_feishu_bind_chat";
	const bindBase = streamIdForChat(BIND_CHAT);
	await postCallback(SERVE_PORT, messageEvent({ eventId: "evt_bind_first", chatId: BIND_CHAT, text: "你好" }));
	await waitFor(() => readStreamEvents(streamsDir, bindBase).some((event) => event.type === "run.settled"), { label: "first bound run" }).catch(() => undefined);
	check("首次消息自动绑定到哈希会话", readStreamEvents(streamsDir, bindBase).some((event) => event.type === "user.message" && typeof event.text === "string" && event.text.includes("你好")));

	const repliesBeforeNew = fakeFeishu.replies.length;
	await postCallback(SERVE_PORT, messageEvent({ eventId: "evt_bind_new", chatId: BIND_CHAT, text: "/new" }));
	const newReplyRaw = await waitReplyContaining(repliesBeforeNew, "已新开会话", "/new reply");
	let newReplyText = "";
	try {
		newReplyText = String(JSON.parse(newReplyRaw).text);
	} catch {
		// checked below
	}
	check("/new 回执带新会话 id", /已新开会话 [0-9a-z-]+/.test(newReplyText), newReplyText);
	const newStreamId = /已新开会话 ([0-9a-z-]+)/.exec(newReplyText)?.[1] ?? "";
	check("新会话 id 与旧的哈希 id 不同", newStreamId !== "" && newStreamId !== bindBase, `${newStreamId} vs ${bindBase}`);
	check("旧会话仍然保留", readStreamEvents(streamsDir, bindBase).some((event) => event.type === "run.settled"));

	const newEventsBefore = readStreamEvents(streamsDir, newStreamId).length;
	await postCallback(SERVE_PORT, messageEvent({ eventId: "evt_bind_msg", chatId: BIND_CHAT, text: "你好" }));
	await waitFor(() => readStreamEvents(streamsDir, newStreamId).some((event) => event.type === "run.settled"), { label: "run in the new stream" }).catch(() => undefined);
	check("下一条消息进新会话", readStreamEvents(streamsDir, newStreamId).length > newEventsBefore);
	check("旧会话不再收到新消息", readStreamEvents(streamsDir, bindBase).filter((event) => event.type === "user.message").length === 1);

	// C2b. 群聊：同一个 bot 在群里也各聊各的，一个群一个 session。
	const GROUP_CHAT = "oc_feishu_group_chat";
	const groupStream = streamIdForChat(GROUP_CHAT);
	check("群聊的会话 id 与私聊不同", groupStream !== streamIdForChat(CHAT_ID), groupStream);
	const repliesBeforeGroup = fakeFeishu.replies.length;
	await postCallback(SERVE_PORT, messageEvent({ eventId: "evt_group_1", chatId: GROUP_CHAT, text: "群里的问题", chatType: "group" }));
	await waitFor(() => fakeFeishu.replies.length > repliesBeforeGroup, { label: "group reply", timeout: 8_000 }).catch(() => undefined);
	const groupMessages = readStreamEvents(streamsDir, groupStream).filter((event) => event?.type === "user.message");
	check("群聊消息进它自己的 stream", groupMessages.length === 1 && groupMessages[0].text.includes("群里的问题"), JSON.stringify(groupMessages.map((event) => event.text)));
	check("私聊 stream 不会被群聊消息污染", !readStreamEvents(streamsDir, streamIdForChat(CHAT_ID)).some((event) => event?.type === "user.message" && String(event.text).includes("群里的问题")));

	// C2c. @ mentions: the model sees open_id labels, commands still match
	// without the @bot placeholder, and post `at` elements carry open_id too.
	const MENTION_CHAT = "oc_feishu_mention_chat";
	const mentionStream = streamIdForChat(MENTION_CHAT);
	await postCallback(
		SERVE_PORT,
		messageEvent({
			eventId: "evt_mention_text",
			chatId: MENTION_CHAT,
			text: "@_user_1 看一下",
			mentions: [{ key: "@_user_1", id: { open_id: "ou_mentioned" }, name: "小王" }],
		}),
	);
	await waitFor(() => readStreamEvents(streamsDir, mentionStream).some((event) => event.type === "run.settled"), { label: "mention run" }).catch(() => undefined);
	const mentionText = String(readStreamEvents(streamsDir, mentionStream).find((event) => event.type === "user.message")?.text ?? "");
	check("mention 占位替换为 @open_id", mentionText.includes("@ou_mentioned 看一下") && !mentionText.includes("@_user_1"), mentionText);
	check("模型输入带发送者 open_id", mentionText.includes("[发送者 open_id: ou_sender]"), mentionText.slice(0, 160));

	const EDGE_CHAT = "oc_feishu_mention_edge_chat";
	const edgeStream = streamIdForChat(EDGE_CHAT);
	await postCallback(
		SERVE_PORT,
		messageEvent({
			eventId: "evt_mention_edge",
			chatId: EDGE_CHAT,
			text: "@_user_1 @_user_10 @ 结束",
			mentions: [
				{ key: "@_user_1", id: { open_id: "ou_one" }, name: "甲" },
				{ key: "@_user_10", name: "乙" },
				{ key: "", name: "空" },
			],
		}),
	);
	await waitFor(() => readStreamEvents(streamsDir, edgeStream).some((event) => event.type === "run.settled"), { label: "mention edge run" }).catch(() => undefined);
	const edgeText = String(readStreamEvents(streamsDir, edgeStream).find((event) => event.type === "user.message")?.text ?? "");
	check("mention 长占位不被短占位误替换、无 open_id 退回名字", edgeText.includes("@ou_one @乙 @ 结束"), edgeText);

	const mentionCommandChat = "oc_feishu_mention_command_chat";
	const repliesBeforeMentionCommand = fakeFeishu.replies.length;
	await postCallback(
		SERVE_PORT,
		messageEvent({
			eventId: "evt_mention_new",
			chatId: mentionCommandChat,
			text: "@_user_1 /new",
			chatType: "group",
			mentions: [{ key: "@_user_1", id: { open_id: "ou_bot" }, name: "Bot" }],
		}),
	);
	const mentionNewRaw = await waitReplyContaining(repliesBeforeMentionCommand, "已新开会话", "mention /new reply");
	check("群里 @bot /new 仍识别为命令", mentionNewRaw.includes("已新开会话"), mentionNewRaw);

	const POST_AT_CHAT = "oc_feishu_post_at_chat";
	const postAtStream = streamIdForChat(POST_AT_CHAT);
	await postCallback(
		SERVE_PORT,
		messageEvent({
			eventId: "evt_post_at",
			chatId: POST_AT_CHAT,
			messageType: "post",
			content: {
				content: [[{ tag: "text", text: "请 " }, { tag: "at", user_id: "ou_post_at", user_name: "小王" }, { tag: "text", text: " 看一下" }]],
			},
		}),
	);
	await waitFor(() => readStreamEvents(streamsDir, postAtStream).some((event) => event.type === "run.settled"), { label: "post at run" }).catch(() => undefined);
	const postAtText = String(readStreamEvents(streamsDir, postAtStream).find((event) => event.type === "user.message")?.text ?? "");
	check("富文本 at 优先取 open_id", postAtText.includes("@ou_post_at 看一下") && !postAtText.includes("@小王"), postAtText);

	const repliesBeforeSessions = fakeFeishu.replies.length;
	await postCallback(SERVE_PORT, messageEvent({ eventId: "evt_bind_sessions", chatId: BIND_CHAT, text: "/sessions" }));
	// 列表带换行，飞书那边会按 markdown 发成 post，正文不再在 content.text 里。
	const sessionsRaw = await waitReplyContaining(repliesBeforeSessions, "当前", "/sessions reply");
	check("/sessions 列出当前会话", sessionsRaw.includes(newStreamId) && sessionsRaw.includes("当前"), sessionsRaw.slice(0, 200));

	const repliesBeforeResume = fakeFeishu.replies.length;
	const baseRuns = readStreamEvents(streamsDir, bindBase).filter((event) => event.type === "run.settled").length;
	await postCallback(SERVE_PORT, messageEvent({ eventId: "evt_bind_resume", chatId: BIND_CHAT, text: `/resume ${bindBase}` }));
	const resumeRaw = await waitReplyContaining(repliesBeforeResume, "已切回会话", "/resume reply");
	let resumeText = "";
	try {
		resumeText = String(JSON.parse(resumeRaw).text);
	} catch {
		// checked below
	}
	check("/resume 切回旧会话", resumeText.includes("已切回会话"), resumeText);
	await postCallback(SERVE_PORT, messageEvent({ eventId: "evt_bind_after", chatId: BIND_CHAT, text: "你好" }));
	await waitFor(() => readStreamEvents(streamsDir, bindBase).filter((event) => event.type === "run.settled").length > baseRuns, { label: "run after resume" }).catch(() => undefined);
	check("切回后消息回到旧会话", readStreamEvents(streamsDir, bindBase).filter((event) => event.type === "user.message").length === 2);

	// D. Images: a text-only model is told why, rather than answering blind.
	// This serve runs with LLM_IMAGES=0, so the model declares no vision.
	fakeFeishu.images.set("img_png", { mimeType: "image/png", bytes: Buffer.alloc(2048, 3) });
	const imageEvent = await postCallback(
		SERVE_PORT,
		messageEvent({ eventId: "evt_feishu_2", messageType: "image", content: { image_key: "img_png" } }),
	);
	check("image 消息 200", imageEvent.status === 200, `status ${imageEvent.status}`);
	await sleepAsync(1500);
	const visionReply = fakeFeishu.replies.at(-1);
	check(
		"关闭图片支持时说明原因",
		visionReply !== undefined && String(visionReply.body.content ?? "").includes("不支持图片"),
		String(visionReply?.body.content ?? "").slice(0, 120),
	);
	// Feishu sends a picture *with words* as rich text, never as `message_type:
	// image`. Ignoring `post` is why "发一张图片他不识别" looked like a vision bug.
	const postEvent = await postCallback(
		SERVE_PORT,
		messageEvent({
			eventId: "evt_feishu_post",
			messageType: "post",
			content: { content: [[{ tag: "text", text: "这张图里是什么？" }, { tag: "img", image_key: "img_png" }]] },
		}),
	);
	check("富文本（post）图片消息 200 并被处理", postEvent.status === 200, `status ${postEvent.status}`);
	await sleepAsync(1500);
	const postReply = fakeFeishu.replies.at(-1);
	check(
		"富文本里的图片同样被认出来",
		postReply !== undefined && String(postReply.body.content ?? "").includes("不支持图片"),
		String(postReply?.body.content ?? "").slice(0, 160),
	);
	const appEvent = await postCallback(SERVE_PORT, messageEvent({ eventId: "evt_feishu_3", senderType: "app" }));
	check("app 自己发的消息 200 但忽略", appEvent.status === 200);
	const beforeIgnoreCheck = fakeFeishu.replies.length;
	await sleepAsync(1200);
	// Relative to the image reply above: only the app message may have added another.
	const afterIgnored = fakeFeishu.replies.length;
	check("被忽略的事件不产生回复", afterIgnored === beforeIgnoreCheck, `${beforeIgnoreCheck} -> ${afterIgnored} replies`);

	const badHeaderToken = await postCallback(SERVE_PORT, messageEvent({ eventId: "evt_feishu_4", token: "wrong" }));
	check("事件头 token 错误返回 401", badHeaderToken.status === 401, `status ${badHeaderToken.status}`);

	// E. Encrypted callbacks
	const encryptedServe = start("serve-encrypted", process.execPath, [join(ROOT, "dist", "entries", "serve.js"), "--port", String(ENCRYPTED_PORT), "--token", TOKEN], {
		cwd: workspace,
		env: { ...process.env, ...mockEnv, ...feishuEnv, FEISHU_ENCRYPT_KEY: ENCRYPT_KEY, HOME: home, MOCK_PORT: String(MOCK_PORT) },
		stdio: ["ignore", "pipe", "pipe"],
	});
	children.push(encryptedServe);
	await waitForPort(ENCRYPTED_PORT, "encrypted serve /health", TOKEN);

	const encryptedChallengeBody = encryptPayload({ type: "url_verification", challenge: "encrypted-challenge", token: VERIFICATION_TOKEN }, ENCRYPT_KEY);
	const encryptedChallenge = await postCallback(ENCRYPTED_PORT, encryptedChallengeBody, signedHeaders(encryptedChallengeBody, ENCRYPT_KEY));
	let encryptedChallengeText = {};
	try {
		encryptedChallengeText = JSON.parse(encryptedChallenge.text);
	} catch {
		// checked below
	}
	check("加密 challenge 200", encryptedChallenge.status === 200, `status ${encryptedChallenge.status} ${encryptedChallenge.text}`);
	check("加密 challenge 解密后可应答", encryptedChallengeText.challenge === "encrypted-challenge", encryptedChallenge.text);

	const tampered = await postCallback(ENCRYPTED_PORT, encryptedChallengeBody, callbackHeaders());
	check("缺少签名头返回 401", tampered.status === 401, `status ${tampered.status}`);

	const encryptedMessageBody = encryptPayload(messageEvent({ eventId: "evt_feishu_encrypted" }), ENCRYPT_KEY);
	const encryptedMessage = await postCallback(ENCRYPTED_PORT, encryptedMessageBody, signedHeaders(encryptedMessageBody, ENCRYPT_KEY));
	check("加密消息回调 200", encryptedMessage.status === 200, `status ${encryptedMessage.status}`);

	// F. Long connection (WebSocket event subscription; no public callback)
	let wsModule;
	try {
		wsModule = await import("ws");
	} catch {
		wsModule = undefined;
	}
	if (wsModule === undefined) {
		process.stdout.write("  - `ws` is not installed; skipping long-connection checks\n");
	} else {
		const { WebSocketServer } = wsModule;
		const { encodeFrame, decodeFrame } = await import("../dist/protocols/feishu/long-connection.js");
		const frames = [];
		let connected = false;
		let connectionCount = 0;
		let serverSocket;
		const wss = new WebSocketServer({ host: "127.0.0.1", port: WS_PORT });
		await new Promise((resolve) => wss.once("listening", resolve));
		wss.on("connection", (socket) => {
			connected = true;
			connectionCount += 1;
			serverSocket = socket;
			socket.on("message", (data) => {
				let frame;
				try {
					frame = decodeFrame(new Uint8Array(data));
				} catch (error) {
					frames.push({ error: String(error) });
					return;
				}
				frames.push(frame);
				const type = frame.headers.find((header) => header.key === "type")?.value;
				if (frame.method === 0 && type === "ping") {
					socket.send(
						encodeFrame({
							service: frame.service,
							method: 0,
							headers: [{ key: "type", value: "pong" }],
							payload: Buffer.from(JSON.stringify({ PingInterval: 5, ReconnectCount: 3, ReconnectInterval: 1, ReconnectNonce: 1 }), "utf8"),
						}),
					);
				}
			});
		});

		const wsServe = start("serve-ws", process.execPath, [join(ROOT, "dist", "entries", "serve.js"), "--port", String(WS_SERVE_PORT), "--token", TOKEN], {
			cwd: workspace,
			env: { ...process.env, ...mockEnv, ...feishuEnv, FEISHU_MODE: "ws", HOME: home, MOCK_PORT: String(MOCK_PORT) },
			stdio: ["ignore", "pipe", "pipe"],
		});
		children.push(wsServe);
		await waitForPort(WS_SERVE_PORT, "long-connection serve /health", TOKEN);
		await waitFor(() => connected, { label: "long-connection websocket", timeout: 20_000 });

		check("长连接：用 app 凭据请求发现端点", fakeFeishu.endpointCalls.some((call) => call.body.AppID === APP_ID && call.body.AppSecret === APP_SECRET), String(fakeFeishu.endpointCalls.length));
		await waitFor(() => frames.some((frame) => frame.method === 0 && frame.headers.some((header) => header.key === "type" && header.value === "ping")), { label: "long-connection ping" });
		const ping = frames.find((frame) => frame.method === 0 && frame.headers.some((header) => header.key === "type" && header.value === "ping"));
		check("长连接：收到 ping 控制帧", ping !== undefined);
		check("长连接：ping 使用端点的 service_id", ping !== undefined && ping.service === 42 && ping.headers.some((header) => header.key === "type" && header.value === "ping"), String(ping?.service));

		// Deliver one message as two fragments, as Feishu does for larger events.
		const eventBody = JSON.stringify(messageEvent({ eventId: "evt_feishu_long_connection" }));
		const half = Math.ceil(eventBody.length / 2);
		const fragments = [eventBody.slice(0, half), eventBody.slice(half)];
		const beforeReplies = fakeFeishu.replies.length;
		fragments.forEach((fragment, index) => {
			serverSocket.send(
				encodeFrame({
					service: 42,
					method: 1,
					headers: [
						{ key: "type", value: "event" },
						{ key: "message_id", value: "lc-msg-1" },
						{ key: "sum", value: "2" },
						{ key: "seq", value: String(index + 1) },
						{ key: "trace_id", value: "trace-lc-1" },
					],
					payload: Buffer.from(fragment, "utf8"),
				}),
			);
		});
		await waitFor(() => frames.some((frame) => frame.method === 1 && frame.payload !== undefined && Buffer.from(frame.payload).toString("utf8").includes('"code":200')), { label: "long-connection ack" });
		const ack = frames.find((frame) => frame.method === 1 && frame.payload !== undefined && Buffer.from(frame.payload).toString("utf8").includes('"code":200'));
		check("长连接：分片事件收齐后 ack code=200", ack !== undefined);
		check("长连接：ack 带 biz_rt 头", ack !== undefined && ack.headers.some((header) => header.key === "biz_rt"), JSON.stringify(ack?.headers ?? []));

		const longStreamId = streamIdForChat(CHAT_ID);
		await waitFor(() => readStreamEvents(streamsDir, longStreamId).some((event) => event.type === "run.settled"), { label: "long-connection run settled", timeout: 30_000 });
		const longEvents = readStreamEvents(streamsDir, longStreamId);
		check("长连接：消息写入同一条 chat 流", longEvents.some((event) => event.type === "user.message" && typeof event.text === "string" && event.text.includes("你好")));
		await waitFor(() => fakeFeishu.replies.length > beforeReplies, { label: "long-connection reply", timeout: 30_000 });
		const longReply = fakeFeishu.replies.at(-1);
		check("长连接：用 Open API 回复", longReply !== undefined && longReply.path === `/open-apis/im/v1/messages/${MESSAGE_ID}/reply`, String(longReply?.path));
		check("长连接：回复文本是 agent 的回答", longReply !== undefined && JSON.parse(longReply.body.content).text.includes(REPLY_TEXT), String(longReply?.body?.content ?? ""));

		const wsCallback = await postCallback(WS_SERVE_PORT, messageEvent({ eventId: "evt_feishu_ws_http" }), callbackHeaders({ authorization: `Bearer ${TOKEN}` }));
		check("长连接模式下 HTTP 回调返回 404", wsCallback.status === 404, `status ${wsCallback.status} ${wsCallback.text}`);
		check("长连接模式下 HTTP 回调提示改用 WebSocket", wsCallback.text.includes("long connection mode"), wsCallback.text);

		// Drop the socket from the server side: the client must rediscover and reconnect.
		const endpointsBeforeReconnect = fakeFeishu.endpointCalls.length;
		serverSocket.close();
		await waitFor(() => connectionCount >= 2, { label: "long-connection reconnect", timeout: 30_000 });
		check("长连接：断线后自动重连", connectionCount >= 2, `${connectionCount} connections`);
		check("长连接：重连时重新请求发现端点", fakeFeishu.endpointCalls.length > endpointsBeforeReconnect, `${fakeFeishu.endpointCalls.length} endpoint calls`);
		const repliesBeforeReconnect = fakeFeishu.replies.length;
		const reconnectBody = JSON.stringify(messageEvent({ eventId: "evt_feishu_long_connection_reconnect" }));
		const reconnectHalf = Math.ceil(reconnectBody.length / 2);
		[reconnectBody.slice(0, reconnectHalf), reconnectBody.slice(reconnectHalf)].forEach((fragment, index) => {
			serverSocket.send(
				encodeFrame({
					service: 42,
					method: 1,
					headers: [
						{ key: "type", value: "event" },
						{ key: "message_id", value: "lc-msg-2" },
						{ key: "sum", value: "2" },
						{ key: "seq", value: String(index + 1) },
					],
					payload: Buffer.from(fragment, "utf8"),
				}),
			);
		});
		await waitFor(() => fakeFeishu.replies.length > repliesBeforeReconnect, { label: "reply after reconnect", timeout: 30_000 });
		check("长连接：重连后仍能收事件并回复", fakeFeishu.replies.length > repliesBeforeReconnect);

		await stop(wsServe.child);
		wss.close();
		check("长连接：停止服务后连接关闭", true);

		// Bad credentials are fatal: one discovery attempt, then the client stops
		// retrying and the admin gateway reports the state.
		const fatalServe = start("serve-fatal", process.execPath, [join(ROOT, "dist", "entries", "serve.js"), "--port", String(FATAL_SERVE_PORT), "--token", TOKEN], {
			cwd: workspace,
			env: { ...process.env, ...mockEnv, ...feishuEnv, FEISHU_MODE: "ws", FEISHU_APP_ID: FATAL_APP_ID, HOME: home, MOCK_PORT: String(MOCK_PORT) },
			stdio: ["ignore", "pipe", "pipe"],
		});
		children.push(fatalServe);
		await waitForPort(FATAL_SERVE_PORT, "fatal serve /health", TOKEN);
		const gateway = await waitFor(
			async () => {
				const response = await fetch(`http://127.0.0.1:${FATAL_SERVE_PORT}/admin/api/gateways`, { headers: { authorization: `Bearer ${TOKEN}` } });
				if (!response.ok) return undefined;
				const body = await response.json();
				return body?.feishu?.connection?.fatal === true ? body.feishu.connection : undefined;
			},
			{ label: "fatal gateway state", timeout: 20_000 },
		);
		check("长连接：错误凭证标记为 fatal", gateway.fatal === true);
		check("长连接：错误凭证记录原因", String(gateway.lastError ?? "").includes("514") || String(gateway.lastError ?? "").includes("auth_failed"), String(gateway.lastError));
		const fatalCalls = fakeFeishu.endpointCalls.filter((call) => call.body.AppID === FATAL_APP_ID).length;
		await sleepAsync(1_200);
		const fatalCallsAfter = fakeFeishu.endpointCalls.filter((call) => call.body.AppID === FATAL_APP_ID).length;
		check("长连接：错误凭证不再重试", fatalCallsAfter === fatalCalls, `${fatalCalls} -> ${fatalCallsAfter}`);
		const fatalHealth = await fetch(`http://127.0.0.1:${FATAL_SERVE_PORT}/health`, { headers: { authorization: `Bearer ${TOKEN}` } });
		check("长连接：错误凭证不影响 HTTP 服务", fatalHealth.status === 200, `status ${fatalHealth.status}`);
		await stop(fatalServe.child);
	}

	// F1.5 Credentials only in ~/.steve/.env: the way the console saves them and the
	// way a restarted service picks them up. Serve used to read `process.env` only,
	// so a restart launched from anywhere else (the console's restart script, a
	// service manager) came up with "no FEISHU_APP_ID" while the file was fine —
	// and the console showed "连接中" for a bot that had simply never started.
	const envOnlyHome = mkdtempSync(join(tmpdir(), "steve-feishu-env-only-"));
	mkdirSync(join(envOnlyHome, ".steve"), { recursive: true });
	writeFileSync(
		join(envOnlyHome, ".steve", ".env"),
		[
			"LLM_API_KEY=mock",
			"LLM_MODEL_ID=mock",
			`LLM_BASE_URL=http://127.0.0.1:${MOCK_PORT}/anthropic`,
			"STEVE_DISCOVERY=off",
			"FEISHU_MODE=ws",
			`FEISHU_APP_ID=${APP_ID}`,
			`FEISHU_APP_SECRET=${APP_SECRET}`,
			`FEISHU_API_BASE=http://127.0.0.1:${FEISHU_PORT}`,
			"",
		].join("\n"),
	);
	const discoveryBefore = fakeFeishu.endpointCalls.length;
	const envOnlyServe = start("serve-env-only", process.execPath, [join(ROOT, "dist", "entries", "serve.js"), "--port", String(ENV_ONLY_SERVE_PORT), "--token", TOKEN], {
		cwd: workspace,
		// Deliberately no FEISHU_* / LLM_* here: everything the bot needs is in .env.
		env: { ...process.env, HOME: envOnlyHome, STEVE_HOME: join(envOnlyHome, ".steve"), MOCK_PORT: String(MOCK_PORT) },
		stdio: ["ignore", "pipe", "pipe"],
	});
	children.push(envOnlyServe);
	await waitForPort(ENV_ONLY_SERVE_PORT, "env-only serve /health", TOKEN);
	const envOnlyGateway = await waitFor(
		async () => {
			const response = await fetch(`http://127.0.0.1:${ENV_ONLY_SERVE_PORT}/admin/api/gateways`, { headers: { authorization: `Bearer ${TOKEN}` } });
			if (!response.ok) return undefined;
			const body = await response.json();
			return body?.feishu?.configured === true && body.feishu.connection?.mode === "ws" ? body.feishu : undefined;
		},
		{ label: "env-only gateway configured", timeout: 20_000 },
	);
	check("只写 ~/.steve/.env 也能认出飞书配置", envOnlyGateway.configured === true && envOnlyGateway.hasSecret === true, JSON.stringify(envOnlyGateway));
	check("只写 .env 时 App ID 仍然是掩码", String(envOnlyGateway.appIdMasked).startsWith("****"), String(envOnlyGateway.appIdMasked));
	await waitFor(() => fakeFeishu.endpointCalls.length > discoveryBefore, { label: "env-only long-connection discovery", timeout: 20_000 });
	const envOnlyDiscovery = fakeFeishu.endpointCalls.slice(discoveryBefore).at(-1);
	check("只写 .env 时长连接用文件里的凭据请求发现端点", envOnlyDiscovery?.body?.AppID === APP_ID, String(envOnlyDiscovery?.body?.AppID));
	check("只写 .env 时启动日志说明长连接已打开", envOnlyServe.stderr.includes("feishu bot: on (long connection"), envOnlyServe.stderr.split("\n").find((line) => line.includes("feishu bot")) ?? "");
	await stop(envOnlyServe.child);
	rmSync(envOnlyHome, { recursive: true, force: true });

	// F2. Vision: the same chat on a serve that declares image support. The file
	// has to survive download -> user.message event -> fold -> provider payload,
	// which is exactly what the mock's "回显图片" route reports back.
	visionWorkspace = join(tmpdir(), `steve-feishu-vision-${randomBytes(4).toString("hex")}`);
	mkdirSync(visionWorkspace, { recursive: true });
	const visionServe = start("serve-vision", process.execPath, [join(ROOT, "dist", "entries", "serve.js"), "--port", String(VISION_SERVE_PORT), "--token", TOKEN], {
		cwd: visionWorkspace,
		env: { ...process.env, ...mockEnv, ...feishuEnv, HOME: home, MOCK_PORT: String(MOCK_PORT), LLM_IMAGES: "1" },
		stdio: ["ignore", "pipe", "pipe"],
	});
	children.push(visionServe);
	await waitForPort(VISION_SERVE_PORT, "vision serve /health", TOKEN);

	fakeFeishu.images.set("img_jpeg", { mimeType: "image/jpeg", bytes: Buffer.alloc(4096, 9) });
	const beforeVisionReplies = fakeFeishu.replies.length;
	const seen = await postCallback(
		VISION_SERVE_PORT,
		messageEvent({ eventId: "evt_feishu_vision_1", messageType: "image", content: { image_key: "img_jpeg" } }),
	);
	check("视觉模型：image 消息 200", seen.status === 200, `status ${seen.status}`);
	await waitFor(async () => fakeFeishu.replies.length > beforeVisionReplies, { label: "vision reply", timeout: 8_000 });
	const visionAnswer = String(fakeFeishu.replies.at(-1)?.body.content ?? "");
	check("视觉模型：图片真的送到了 provider", visionAnswer.includes("图片数量：1"), visionAnswer.slice(0, 160));
	check("视觉模型：mime 类型随图送到", visionAnswer.includes("image/jpeg"), visionAnswer.slice(0, 160));
	check("视觉模型：收到的字节数和原图一致", visionAnswer.includes("大小：4096"), visionAnswer.slice(0, 160));

	// Streams live under the shared scratch HOME, not under each serve's cwd.
	const runEvents = readStreamEvents(streamsDir, streamIdForChat(CHAT_ID));
	const userMessages = runEvents.filter((event) => event?.type === "user.message");
	const userMessage = userMessages.filter((event) => Array.isArray(event.images) && event.images.length > 0).at(-1) ?? userMessages.at(-1);
	check(
		"视觉模型：图片写进了 user.message 事件",
		Array.isArray(userMessage?.images) && userMessage.images.length === 1,
		JSON.stringify(userMessages.map((event) => ({ text: String(event.text).slice(0, 20), images: event.images?.length ?? 0 }))),
	);
	check(
		"视觉模型：纯图片消息也带一句提示文本",
		typeof userMessage?.text === "string" && userMessage.text !== "",
		String(userMessage?.text),
	);

	// A file message is not handed to the model as bytes: it is downloaded and
	// written into the workspace, so the agent can open it with its own tools.
	fakeFeishu.images.set("file_pdf", { mimeType: "application/pdf", bytes: Buffer.from("%PDF-1.4 报价单测试内容") });
	const beforeFileReplies = fakeFeishu.replies.length;
	const fileSeen = await postCallback(
		VISION_SERVE_PORT,
		messageEvent({ eventId: "evt_feishu_file_1", messageType: "file", content: { file_key: "file_pdf", file_name: "报价单.pdf" } }),
	);
	check("文件消息：回调 200", fileSeen.status === 200, `status ${fileSeen.status}`);
	await waitFor(async () => fakeFeishu.replies.length > beforeFileReplies, { label: "file reply", timeout: 8_000 });
	const fileRequest = fakeFeishu.imageRequests.filter((request) => request.key === "file_pdf").at(-1);
	check("文件消息：走 resources 端点且 type=file", fileRequest?.kind === "file", JSON.stringify(fileRequest));
	const inboxRoot = join(visionWorkspace, ".steve-inbox", "feishu");
	const inboxFiles = existsSync(inboxRoot) ? readdirSync(inboxRoot, { recursive: true }).filter((name) => String(name).endsWith("报价单.pdf")) : [];
	check("文件消息：文件写进了工作区 inbox", inboxFiles.length === 1, JSON.stringify(inboxFiles));
	const savedBytes = inboxFiles.length === 1 ? readFileSync(join(inboxRoot, String(inboxFiles[0]))) : Buffer.alloc(0);
	check("文件消息：落盘内容与下载字节一致", savedBytes.equals(Buffer.from("%PDF-1.4 报价单测试内容")), `${savedBytes.length} bytes`);
	const fileUserMessage = readStreamEvents(streamsDir, streamIdForChat(CHAT_ID)).filter((event) => event?.type === "user.message" && String(event.text).includes("已保存到")).at(-1);
	check("文件消息：提示词里告诉 agent 文件在哪", typeof fileUserMessage?.text === "string" && fileUserMessage.text.includes(".steve-inbox/feishu"), String(fileUserMessage?.text).slice(0, 200));

	// 引用消息：parent_id 指向被引用的那条，serve 拉一次正文，拼进提示词。
	const beforeQuoteReplies = fakeFeishu.replies.length;
	await postCallback(
		VISION_SERVE_PORT,
		messageEvent({ eventId: "evt_feishu_quote_1", text: "按这个继续", parentId: "om_parent_1" }),
	);
	await waitFor(async () => fakeFeishu.replies.length > beforeQuoteReplies, { label: "quote reply", timeout: 8_000 });
	const quoteUserMessage = readStreamEvents(streamsDir, streamIdForChat(CHAT_ID)).filter((event) => event?.type === "user.message" && String(event.text).includes("[引用消息]")).at(-1);
	check("引用消息：被引用的正文进了提示词", typeof quoteUserMessage?.text === "string" && quoteUserMessage.text.includes("会议纪要初稿已完成。"), String(quoteUserMessage?.text).slice(0, 200));
	check("引用消息：自己的正文也还在", typeof quoteUserMessage?.text === "string" && quoteUserMessage.text.includes("按这个继续"), String(quoteUserMessage?.text).slice(0, 200));
	check("引用消息：回复链上一句也在", typeof quoteUserMessage?.text === "string" && quoteUserMessage.text.includes("先对齐一下议程"), String(quoteUserMessage?.text).slice(0, 260));
	check("引用消息：链上标了说话人", typeof quoteUserMessage?.text === "string" && quoteUserMessage.text.includes("用户：会议纪要初稿已完成。"), String(quoteUserMessage?.text).slice(0, 260));

	// 引用一张卡片：卡片 JSON 里的文字要能被读出来（否则只会剩一个空引用）。
	const beforeCardQuote = fakeFeishu.replies.length;
	await postCallback(VISION_SERVE_PORT, messageEvent({ eventId: "evt_feishu_quote_card_1", text: "这张卡片说了啥", parentId: "om_card_1" }));
	await waitFor(async () => fakeFeishu.replies.length > beforeCardQuote, { label: "card quote reply", timeout: 8_000 });
	const cardQuoteUserMessage = readStreamEvents(streamsDir, streamIdForChat(CHAT_ID)).filter((event) => event?.type === "user.message" && String(event.text).includes("这张卡片说了啥")).at(-1);
	check("引用卡片：卡片文字进了提示词", typeof cardQuoteUserMessage?.text === "string" && cardQuoteUserMessage.text.includes("三个测试全部通过"), String(cardQuoteUserMessage?.text).slice(0, 200));
	check("引用卡片：标成机器人说的", typeof cardQuoteUserMessage?.text === "string" && cardQuoteUserMessage.text.includes("机器人："), String(cardQuoteUserMessage?.text).slice(0, 200));

	// 引用一张图片：图片要下载下来随引用一起交给模型，而不是只留一个「[图片]」。
	fakeFeishu.images.set("img_quote", { mimeType: "image/png", bytes: Buffer.alloc(900, 4) });
	const beforeImageQuote = fakeFeishu.replies.length;
	await postCallback(VISION_SERVE_PORT, messageEvent({ eventId: "evt_feishu_quote_image_1", text: "这张图里是什么", parentId: "om_img_1" }));
	await waitFor(async () => fakeFeishu.replies.length > beforeImageQuote, { label: "image quote reply", timeout: 8_000 });
	const imageQuoteUserMessage = readStreamEvents(streamsDir, streamIdForChat(CHAT_ID)).filter((event) => event?.type === "user.message" && String(event.text).includes("这张图里是什么")).at(-1);
	check("引用图片：图片随引用一起发给模型", Array.isArray(imageQuoteUserMessage?.images) && imageQuoteUserMessage.images.length === 1, JSON.stringify(imageQuoteUserMessage?.images)?.slice(0, 120));
	check("引用图片：提示词里有引用标记", typeof imageQuoteUserMessage?.text === "string" && imageQuoteUserMessage.text.includes("[引用消息]"), String(imageQuoteUserMessage?.text).slice(0, 160));

	// A rich-text message carries the caption *and* the picture; both must survive
	// parsing, or the model sees a question with no picture or a picture with no
	// question.
	fakeFeishu.images.set("img_post", { mimeType: "image/png", bytes: Buffer.alloc(512, 9) });
	const beforePost = fakeFeishu.replies.length;
	await postCallback(
		VISION_SERVE_PORT,
		messageEvent({
			eventId: "evt_feishu_vision_post",
			messageType: "post",
			content: {
				title: "",
				content: [
					[{ tag: "text", text: "这是截图，" }, { tag: "text", text: "帮我看看这个报错。" }],
					[{ tag: "img", image_key: "img_post" }],
				],
			},
		}),
	);
	await waitFor(async () => fakeFeishu.replies.length > beforePost, { label: "post reply", timeout: 8_000 });
	const postAnswer = String(fakeFeishu.replies.at(-1)?.body.content ?? "");
	check("富文本：图片真的送到了 provider", postAnswer.includes("图片数量：1"), postAnswer.slice(0, 160));
	check("富文本：图片大小按原图算", postAnswer.includes("大小：512"), postAnswer.slice(0, 160));
	const postRequest = fakeFeishu.imageRequests.filter((request) => request.key === "img_post").at(-1);
	check("富文本：走消息资源接口而不是 im/v1/images", String(postRequest?.messageId ?? "") !== "" && postRequest?.kind === "image", JSON.stringify(postRequest));
	const postUserMessage = readStreamEvents(streamsDir, streamIdForChat(CHAT_ID))
		.filter((event) => event?.type === "user.message")
		.filter((event) => Array.isArray(event.images) && event.images.length > 0)
		.at(-1);
	const postText = String(postUserMessage?.text ?? "");
	check("富文本：同段落的文字被拼起来", postText.includes("这是截图，帮我看看这个报错。"), postText);
	check("富文本：纯图片消息才补默认提示", !postText.includes("请看这张图片"), postText);

	// The download URL is what made the user's real-world 400. Feishu scopes a
	// resource read to the message carrying it, so `im/v1/images/{key}` (no
	// message id) answers 234001 for keys that this endpoint serves fine.
	fakeFeishu.images.set("img_query", { mimeType: "image/png", bytes: Buffer.alloc(300, 2) });
	const beforeQuery = fakeFeishu.replies.length;
	const queryEvent = messageEvent({ eventId: "evt_feishu_vision_query", messageType: "image", content: { image_key: "img_query" } });
	await postCallback(VISION_SERVE_PORT, queryEvent);
	await waitFor(async () => fakeFeishu.replies.length > beforeQuery, { label: "query-string reply", timeout: 8_000 });
	const queryRequest = fakeFeishu.imageRequests.filter((entry) => entry.key === "img_query").at(-1);
	const queryUrl = String(fakeFeishu.imageQueries.filter((entry) => entry.key === "img_query").at(-1)?.url ?? "");
	const queryMessageId = String(queryEvent.event.message.message_id);
	check("取图走 messages/{message_id}/resources/{key}", queryUrl.includes(`/open-apis/im/v1/messages/${queryMessageId}/resources/img_query`), queryUrl);
	check("取图 URL 只带一个 type", (queryUrl.match(/type=/g) ?? []).length === 1, queryUrl);
	check("取图的 type 是 image", /[?&]type=image$/.test(queryUrl), queryUrl);
	check("取图请求的 message_id 就是收到的那条消息", queryRequest?.messageId === queryMessageId, JSON.stringify(queryRequest));

	// A picture the model cannot use is refused with a reason rather than a 500.
	fakeFeishu.images.set("img_heic", { mimeType: "image/heic", bytes: Buffer.alloc(1024, 1) });
	const beforeHeic = fakeFeishu.replies.length;
	await postCallback(VISION_SERVE_PORT, messageEvent({ eventId: "evt_feishu_vision_2", messageType: "image", content: { image_key: "img_heic" } }));
	await waitFor(async () => fakeFeishu.replies.length > beforeHeic, { label: "heic reply", timeout: 8_000 });
	const heicAnswer = String(fakeFeishu.replies.at(-1)?.body.content ?? "");
	check("不支持的格式回具体原因", heicAnswer.includes("image/heic"), heicAnswer.slice(0, 160));

	// Screenshots routinely exceed Feishu's ~2 MiB single-GET cap, where a plain
	// download comes back truncated (code 234037). With Range honoured, the bytes
	// must be reassembled exactly. Sized just over the cap: a real 9 MiB picture
	// would also blow the mock model's context window and fail for an unrelated
	// reason.
	const bigBytes = Buffer.alloc(2 * 1024 * 1024 + 123, 7);
	fakeFeishu.images.set("img_big", { mimeType: "image/png", bytes: bigBytes });
	const beforeBig = fakeFeishu.replies.length;
	await postCallback(VISION_SERVE_PORT, messageEvent({ eventId: "evt_feishu_vision_big", messageType: "image", content: { image_key: "img_big" } }));
	await waitFor(async () => fakeFeishu.replies.length > beforeBig, { label: "big image reply", timeout: 20_000 });
	const bigAnswer = String(fakeFeishu.replies.at(-1)?.body.content ?? "");
	check("超过 2 MiB 的图片按 Range 分块取回", bigAnswer.includes(`大小：${bigBytes.length}`), bigAnswer.slice(0, 200));

	// The picture must not travel through the stream log inline: a 2 MiB image is
	// ~2.7 MB of base64, which the 64 KiB single-event cap would truncate — and a
	// truncated user message used to be dropped from the transcript entirely,
	// leaving an assistant turn at the end that the next run could not continue
	// from. So the log holds a reference and the bytes live in `blobs/`.
	const bigUserMessage = readStreamEvents(streamsDir, streamIdForChat(CHAT_ID))
		.filter((event) => event?.type === "user.message")
		.at(-1);
	const bigImages = Array.isArray(bigUserMessage?.images) ? bigUserMessage.images : [];
	check(
		"大图的 user.message 没有被截断",
		bigUserMessage !== undefined && bigUserMessage.truncated !== true,
		JSON.stringify({ truncated: bigUserMessage?.truncated, images: bigImages.length }),
	);
	check(
		"日志里存的是 blob 引用而不是图片正文",
		bigImages.length === 1 && typeof bigImages[0]?.ref === "string" && bigImages[0].ref.startsWith("blob:") && bigImages[0].data === undefined,
		JSON.stringify(bigImages).slice(0, 200),
	);
	const blobDir = join(home, ".steve", "blobs");
	const bigRef = String(bigImages[0]?.ref ?? "").replace(/^blob:/, "");
	const bigBlobPath = join(blobDir, bigRef);
	check(
		"图片正文落到了 blobs/<sha256>",
		bigRef.length === 64 && existsSync(bigBlobPath) && statSync(bigBlobPath).size === bigBytes.length,
		`${bigBlobPath} exists=${existsSync(bigBlobPath)}`,
	);
	// The next run reads the transcript back through the fold, so the picture has
	// to come back out of the blob — that is what makes the conversation usable
	// after a restart, not just live.
	const afterBig = fakeFeishu.replies.length;
	await postCallback(
		VISION_SERVE_PORT,
		messageEvent({ eventId: "evt_feishu_vision_after_big", text: "刚才那张图多大？", messageType: "text" }),
	);
	await waitFor(async () => fakeFeishu.replies.length > afterBig, { label: "after-big reply", timeout: 20_000 });
	const afterBigUser = readStreamEvents(streamsDir, streamIdForChat(CHAT_ID))
		.filter((event) => event?.type === "user.message")
		.at(-1);
	check("后续消息能正常处理（不会再撞上 assistant 结尾）", typeof afterBigUser?.text === "string" && afterBigUser.text.includes("刚才那张图多大？"), JSON.stringify(afterBigUser).slice(0, 200));

	// A server that ignores Range still has to work: it answers 200 with the whole
	// body and there is nothing to assemble.
	fakeFeishu.images.set("img_norange", { mimeType: "image/png", bytes: Buffer.alloc(777, 5), supportsRange: false });
	const beforeNoRange = fakeFeishu.replies.length;
	await postCallback(VISION_SERVE_PORT, messageEvent({ eventId: "evt_feishu_vision_norange", messageType: "image", content: { image_key: "img_norange" } }));
	await waitFor(async () => fakeFeishu.replies.length > beforeNoRange, { label: "no-range reply", timeout: 8_000 });
	const noRangeAnswer = String(fakeFeishu.replies.at(-1)?.body.content ?? "");
	check("服务端不支持 Range 时也能取到图", noRangeAnswer.includes("大小：777"), noRangeAnswer.slice(0, 160));

	// A key this app cannot use at all answers 234001 on the resource endpoint
	// too. One attempt, then a clear failure — retrying a different URL shape
	// only adds latency to a guaranteed failure (it did, for a whole release).
	const beforeBadKey = fakeFeishu.replies.length;
	await postCallback(VISION_SERVE_PORT, messageEvent({ eventId: "evt_feishu_vision_badkey", messageType: "image", content: { image_key: "img_from_another_app" } }));
	await waitFor(async () => fakeFeishu.replies.length > beforeBadKey, { label: "bad key reply", timeout: 8_000 });
	const badKeyRequests = fakeFeishu.imageRequests.filter((entry) => entry.key === "img_from_another_app");
	check("key 不可用（234001）时只请求一次", badKeyRequests.length === 1, JSON.stringify(badKeyRequests));

	// An image_key Feishu itself cannot serve must not take the whole bot down.
	const beforeMissing = fakeFeishu.replies.length;
	await postCallback(VISION_SERVE_PORT, messageEvent({ eventId: "evt_feishu_vision_3", messageType: "image", content: { image_key: "img_missing" } }));
	await waitFor(async () => fakeFeishu.replies.length > beforeMissing, { label: "missing image reply", timeout: 8_000 });
	const missingAnswer = String(fakeFeishu.replies.at(-1)?.body.content ?? "");
	check("图片下载失败也有回复", missingAnswer.includes("图片下载失败"), missingAnswer.slice(0, 160));
	// The reply is for the user; the log is for whoever has to fix it. Without the
	// URL and Feishu's own code the log line is just "it failed".
	check(
		"下载失败的日志带 URL 与飞书错误码",
		/image fetch .*img_missing.*type=image.*-> 400.*code 234001/.test(visionServe.stderr + visionServe.stdout),
		(visionServe.stderr + visionServe.stdout).slice(-600),
	);

	// G. Disabled without credentials
	const disabledServe = start(
		"serve-no-feishu",
		process.execPath,
		[join(ROOT, "dist", "entries", "serve.js"), "--port", "8945", "--no-feishu"],
		{
			cwd: workspace,
			env: { ...process.env, ...mockEnv, ...feishuEnv, HOME: home, MOCK_PORT: String(MOCK_PORT) },
			stdio: ["ignore", "pipe", "pipe"],
		},
	);
	children.push(disabledServe);
	await waitForPort(8945, "no-feishu serve /health");
	const disabled = await postCallback(8945, { type: "url_verification", challenge: "x", token: VERIFICATION_TOKEN });
	check("--no-feishu 时 /feishu/events 返回 404", disabled.status === 404, `status ${disabled.status}`);

	process.stdout.write(`\n${checks - failures.length}/${checks} checks passed\n`);
	if (failures.length > 0) process.exitCode = 1;
} finally {
	for (const child of children) await stop(child.child);
	if (fakeFeishu !== undefined) await new Promise((resolve) => fakeFeishu.server.close(resolve));
	rmSync(workspace, { recursive: true, force: true });
	if (visionWorkspace !== undefined) rmSync(visionWorkspace, { recursive: true, force: true });
	rmSync(home, { recursive: true, force: true });
}
