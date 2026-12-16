#!/usr/bin/env node
// Verifies the WeChat (ClawBot / iLink) channel end to end:
//
//   A. the wire format: request headers, base_info, the send body, the image body,
//      the media helpers (sizes, keys, upload request), and the update parser (own
//      messages, media, missing context tokens, the cursor)
//   B. who may drive the bot: the scanning account, STEVE_WECHAT_ALLOW, and an
//      owner-less session refusing everyone
//   C. a fake iLink server: QR login (including an expired code), long polling that
//      only advances the cursor when the server hands one back, session expiry, a
//      real sendmessage reaching the server with the text the model produced, and a
//      picture going through getuploadurl -> encrypted CDN upload -> sendmessage
//   D. the terminal QR: our encoder against the shapes a login URL takes, and the
//      refusal to silently truncate something that does not fit
//
//   npm run build && node scripts/wechat-test.mjs
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createDecipheriv, createHash } from "node:crypto";
import { createServer } from "node:http";
import { createServer as createNetServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { CHANNEL_VERSION, parseAllowList, readQrStatus, readUpdates, SESSION_EXPIRED_CODE, sessionWithBotId, WechatError, wechatAllowed, wechatStreamId, buildSendTextBody, buildSendImageBody, parseWechatSession, serializeWechatSession } from "../dist/model/wechat/client.js";
import { aesKeyForItem, buildUploadUrlRequest, decodeMediaKey, decryptMedia, encryptMedia, mediaCipherSize, mediaDownloadUrl, UPLOAD_MEDIA_IMAGE } from "../dist/model/wechat/media.js";
import { clearWechatSession, createWechatClient, loginWechat, pollWechat, readWechatSession, WechatSessionExpired, writeWechatSession } from "../dist/features/channel/wechat.js";
import { encodeQr, qrPainter, renderQr, renderQrPng } from "../dist/features/channel/qr.js";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

const checks = [];
const check = (name, passed, detail = "") => {
	checks.push({ name, passed });
	process.stderr.write(`  ${passed ? "✓" : "✗"} ${name}${passed || !detail ? "" : ` — ${detail}`}\n`);
};

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/* ---------- A. wire format and parsing ---------- */

function wire() {
	const sent = buildSendTextBody({ to: "wxid_a", contextToken: "ctx-1", text: "你好", clientId: "steve-1" });
	// iLink nests the message under `msg`, next to the base_info every call carries.
	const body = sent.msg;
	check("send body marks the message as a bot reply", body.message_type === 2 && body.message_state === 2, JSON.stringify(body));
	check("send body carries the context token", body.context_token === "ctx-1");
	check("send body keeps text in a type-1 item", JSON.stringify(body.item_list) === JSON.stringify([{ type: 1, text_item: { text: "你好" } }]), JSON.stringify(body.item_list));
	check("send body carries the idempotency key", body.client_id === "steve-1");
	check("send body leaves the sender blank (the bot is implied)", body.from_user_id === "");

	/* pictures: the half that never needs a network */
	const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
	check("padding adds a block when the file is already aligned", mediaCipherSize(16) === 32 && mediaCipherSize(15) === 16, `${mediaCipherSize(16)} ${mediaCipherSize(15)}`);
	check("an empty file still encrypts to one block", mediaCipherSize(0) === 16, String(mediaCipherSize(0)));
	const uploadRequest = buildUploadUrlRequest({ filekey: "f".repeat(32), to: "wxid_a", raw: png, keyHex: "a".repeat(32) });
	check("the upload request never carries the plaintext", uploadRequest.rawsize === png.length && uploadRequest.filesize === mediaCipherSize(png.length) && !("raw" in uploadRequest), JSON.stringify(uploadRequest));
	const imageBody = buildSendImageBody({ to: "wxid_a", contextToken: "ctx-1", clientId: "steve-2", media: { encryptQueryParam: "q", aesKey: aesKeyForItem("a".repeat(32)), cipherSize: 80 } });
	const imageItems = imageBody.msg.item_list;
	check("the image reply reuses the reply envelope", imageBody.msg.message_type === 2 && imageBody.msg.context_token === "ctx-1" && imageBody.msg.client_id === "steve-2", JSON.stringify(imageBody.msg));
	check("the image reply has exactly one type-2 item", Array.isArray(imageItems) && imageItems.length === 1 && imageItems[0].type === 2, JSON.stringify(imageItems));
	check("the image item carries the opaque query param", imageItems[0].image_item.media.encrypt_query_param === "q" && imageItems[0].image_item.media.encrypt_type === 1, JSON.stringify(imageItems[0]));
	check("the image item wraps the hex key as base64 text", imageItems[0].image_item.media.aes_key === Buffer.from("a".repeat(32), "utf8").toString("base64"), imageItems[0].image_item.media.aes_key);

	/* media coming in: the three key encodings in the wild, and decrypt(encrypt(x)) */
	const rawKey = Buffer.from("00112233445566778899aabbccddeeff", "hex");
	check("a bare 32-char hex key decodes to 16 bytes", decodeMediaKey("00112233445566778899aabbccddeeff").equals(rawKey));
	check("base64 of the hex text decodes to the same key", decodeMediaKey(Buffer.from("00112233445566778899aabbccddeeff", "utf8").toString("base64")).equals(rawKey));
	check("base64 of the raw bytes decodes to the same key", decodeMediaKey(rawKey.toString("base64")).equals(rawKey));
	const cipher = encryptMedia(png, rawKey);
	check("decrypting a ciphertext returns the original bytes", decryptMedia(cipher, rawKey).equals(png), `${cipher.length} bytes`);
	const downloadUrl = mediaDownloadUrl({ encryptedQueryParam: "a b/c", cdnBase: "http://example.test/c2c" });
	check("a download url carries the query param encoded", downloadUrl === "http://example.test/c2c/download?encrypted_query_param=a%20b%2Fc", downloadUrl);

	const parsed = readUpdates({
		get_updates_buf: "buf-2",
		msgs: [
			{ message_id: "m1", from_user_id: "wxid_a", context_token: "ctx", message_type: 1, item_list: [{ type: 1, text_item: { text: "在吗" } }] },
			{ message_id: "m2", from_user_id: "wxid_bot", context_token: "ctx", message_type: 2, item_list: [{ type: 1, text_item: { text: "自己的回复" } }] },
			{ message_id: "m3", from_user_id: "wxid_c", context_token: "ctx", message_type: 1, item_list: [{ type: 2, image_item: {} }] },
			{ message_id: "m4", from_user_id: "wxid_d", context_token: "ctx", message_type: 1, item_list: [{ type: 1, text_item: { text: "一" } }, { type: 1, text_item: { text: "二" } }] },
			{ message_id: "m5", from_user_id: "wxid_e", context_token: "", message_type: 1, item_list: [{ type: 1, text_item: { text: "没有上下文" } }] },
			{ message_id: "m6", from_user_id: "bot@im.bot", context_token: "ctx", message_type: 1, item_list: [{ type: 1, text_item: { text: "镜像" } }] },
		],
	});
	// 实测的 ClawBot 载荷里没有 `message_id`：那时 id 读成空串，空串进了调用方的
	// 去重集合，于是之后**每一条**消息都被当成那一条的重复投递。这里钉住两件事：
	// 能认的 id 字段都认，认不出来时也必须给出一个不会互相碰撞的 key。
	const noId = readUpdates({
		msgs: [
			{ from_user_id: "wxid_a", context_token: "ctx", message_type: 1, create_time: 1700000000, item_list: [{ type: 1, text_item: { text: "第一条" } }] },
			{ from_user_id: "wxid_a", context_token: "ctx", message_type: 1, create_time: 1700000001, item_list: [{ type: 1, text_item: { text: "第二条" } }] },
			{ from_user_id: "wxid_a", context_token: "ctx", message_type: 1, create_time: 1700000002, item_list: [{ type: 1, text_item: { text: "第三条" } }] },
		],
	}).events.filter((event) => event.kind === "message");
	check("没有 message_id 时也不会退化成空串", noId.every((event) => event.messageId !== ""), JSON.stringify(noId.map((event) => event.messageId)));
	check("没有 message_id 时每条消息的 key 互不相同", new Set(noId.map((event) => event.messageId)).size === noId.length, JSON.stringify(noId.map((event) => event.messageId)));
	check("没有 message_id 时三条消息都被交付（不会被当成重复）", noId.length === 3, String(noId.length));

	const alternateIds = readUpdates({
		msgs: [
			{ msg_id: "alt-1", from_user_id: "wxid_a", context_token: "ctx", message_type: 1, item_list: [{ type: 1, text_item: { text: "a" } }] },
			{ new_msg_id: "alt-2", from_user_id: "wxid_a", context_token: "ctx", message_type: 1, item_list: [{ type: 1, text_item: { text: "b" } }] },
			{ seq: 77, from_user_id: "wxid_a", context_token: "ctx", message_type: 1, item_list: [{ type: 1, text_item: { text: "c" } }] },
		],
	}).events.filter((event) => event.kind === "message");
	check("id 在 msg_id / new_msg_id / seq 字段上时也能认出来", alternateIds.map((event) => event.messageId).join(",") === "alt-1,alt-2,77", JSON.stringify(alternateIds.map((event) => event.messageId)));

	// 同一条消息重投时 key 必须稳定，否则去重就失效了。
	const twice = readUpdates({
		msgs: [{ from_user_id: "wxid_a", context_token: "ctx", message_type: 1, create_time: 1700000005, item_list: [{ type: 1, text_item: { text: "重投" } }] }],
	}).events.find((event) => event.kind === "message");
	const twiceAgain = readUpdates({
		msgs: [{ from_user_id: "wxid_a", context_token: "ctx", message_type: 1, create_time: 1700000005, item_list: [{ type: 1, text_item: { text: "重投" } }] }],
	}).events.find((event) => event.kind === "message");
	check("同一个无 id 消息两次解析得到同一个 key（重投仍被去掉）", twice.messageId === twiceAgain.messageId, `${twice.messageId} vs ${twiceAgain.messageId}`);

	check("bot's own messages are dropped", !parsed.events.some((event) => event.kind === "message" && event.messageId === "m2"));
	check("mirror messages from @im.bot are dropped", !parsed.events.some((event) => "messageId" in event && event.messageId === "m6"));
	check("a text message becomes a message event", parsed.events.some((event) => event.kind === "message" && event.text === "在吗" && event.userId === "wxid_a"));
	check("multiple text items in one message are joined", parsed.events.some((event) => event.kind === "message" && event.text === "一二"));
	check("an image item without a CDN reference is reported as unsupported", parsed.events.some((event) => event.kind === "unsupported" && event.label.includes("图片")), JSON.stringify(parsed.events));

	/* a picture and a file with real references become attachments on the event */
	const mediaUpdate = readUpdates({
		msgs: [
			{
				message_id: "m-media-1",
				from_user_id: "wxid_a",
				context_token: "ctx-1",
				to_user_id: "bot-1@im.bot",
				item_list: [
					{ type: 2, image_item: { media: { encrypt_query_param: "q-image", aes_key: "a2V5" }, aeskey: "00112233445566778899aabbccddeeff" } },
					{ type: 4, file_item: { media: { encrypt_query_param: "q-file", aes_key: "a2V5" }, file_name: "报价单.pdf", len: "12" } },
				],
			},
		],
	});
	const mediaEvent = mediaUpdate.events.find((event) => event.kind === "message");
	check("an image item becomes an image ref", mediaEvent?.images?.length === 1 && mediaEvent.images[0].encryptQueryParam === "q-image", JSON.stringify(mediaEvent?.images));
	check("the image's hex aeskey wins over media.aes_key", mediaEvent?.images?.[0]?.key === "00112233445566778899aabbccddeeff", String(mediaEvent?.images?.[0]?.key));
	check("a file item becomes a file ref with its name and size", mediaEvent?.files?.length === 1 && mediaEvent.files[0].name === "报价单.pdf" && mediaEvent.files[0].size === 12, JSON.stringify(mediaEvent?.files));

	/* 引用消息：ref_msg 挂在 item 上，被引用的正文要跟着正文一起交给模型 */
	const quoteUpdate = readUpdates({
		msgs: [
			{
				message_id: "m-quote-1",
				from_user_id: "wxid_a",
				context_token: "ctx-1",
				to_user_id: "bot-1@im.bot",
				item_list: [
					{
						type: 1,
						text_item: { text: "请继续补充这一条。" },
						ref_msg: { title: "引用了一条消息", message_item: { type: 1, text_item: { text: "会议纪要初稿已完成。" } } },
					},
				],
			},
		],
	});
	const quoted = quoteUpdate.events.find((event) => event.kind === "message");
	check("引用消息带出被引用正文", quoted?.quoted?.text === "会议纪要初稿已完成。", JSON.stringify(quoted?.quoted));
	check("引用消息保留自己的正文", quoted?.text === "请继续补充这一条。", String(quoted?.text));
	/* 兼容变体：有的客户端把 ref_msg 嵌在 text_item 里 */
	const nestedQuote = readUpdates({
		msgs: [
			{
				message_id: "m-quote-2",
				from_user_id: "wxid_a",
				context_token: "ctx-1",
				to_user_id: "bot-1@im.bot",
				item_list: [{ type: 1, text_item: { text: "这条呢？", ref_msg: { message_item: { type: 1, text_item: { text: "被引用的旧消息" } } } } }],
			},
		],
	});
	const nested = nestedQuote.events.find((event) => event.kind === "message");
	check("ref_msg 嵌在 text_item 里也能读到", nested?.quoted?.text === "被引用的旧消息", JSON.stringify(nested?.quoted));

	/* 认不出的引用要留下原始载荷，而不是静默丢掉 */
	const mysteryQuote = readUpdates({
		msgs: [
			{
				message_id: "m-quote-3",
				from_user_id: "wxid_a",
				context_token: "ctx-1",
				to_user_id: "bot-1@im.bot",
				item_list: [{ type: 1, text_item: { text: "认得出吗" }, quote: { snapshot: "未知结构" } }],
			},
		],
	});
	const mystery = mysteryQuote.events.find((event) => event.kind === "message");
	check("认不出的引用字段会被记下来", typeof mystery?.rawQuote === "string" && mystery.rawQuote.includes("snapshot"), String(mystery?.rawQuote));

	/* 引用 bot 消息时微信只给 msg_id，没有正文：id 要留下，调用方才能回查 */
	const refOnly = readUpdates({
		msgs: [
			{
				message_id: "m-quote-4",
				from_user_id: "wxid_a",
				context_token: "ctx-1",
				to_user_id: "bot-1@im.bot",
				item_list: [
					{
						type: 1,
						text_item: { text: "这个引用能看到吗" },
						ref_msg: { message_item: { type: 0, msg_id: "7534438148392364936" } },
					},
				],
			},
		],
	});
	const refOnlyEvent = refOnly.events.find((event) => event.kind === "message");
	check("引用只有 msg_id 时也记下引用 id", refOnlyEvent?.quoted?.refId === "7534438148392364936", JSON.stringify(refOnlyEvent?.quoted));
	check("引用只有 msg_id 时不编造正文", refOnlyEvent?.quoted?.text === undefined && refOnlyEvent?.quoted?.title === undefined, JSON.stringify(refOnlyEvent?.quoted));

	/* 引用 bot 消息时还带 create_time_ms：没有正文时靠它按时间回查我们发过的话 */
	const refTimed = readUpdates({
		msgs: [
			{
				message_id: "m-quote-5",
				from_user_id: "wxid_a",
				context_token: "ctx-1",
				to_user_id: "bot-1@im.bot",
				item_list: [{ type: 1, text_item: { text: "再引用一次" }, ref_msg: { message_item: { type: 0, msg_id: "99", create_time_ms: 1796350038000 } } }],
			},
		],
	});
	const refTimedEvent = refTimed.events.find((event) => event.kind === "message");
	check("引用带上被引用消息的创建时间", refTimedEvent?.quoted?.refAt === 1796350038000, String(refTimedEvent?.quoted?.refAt));



	check("a message without context_token is ignored, not answered", parsed.events.some((event) => event.kind === "ignored" && event.reason.includes("m5")), JSON.stringify(parsed.events));
	check("the server cursor is returned", parsed.cursor === "buf-2");

	const noCursor = readUpdates({ msgs: [] });
	check("an empty batch leaves the cursor untouched", noCursor.cursor === undefined);
	check("an empty batch has no events", noCursor.events.length === 0);

	check("a stream id is derived per sender", wechatStreamId("wxid_a") === wechatStreamId("wxid_a") && wechatStreamId("wxid_a") !== wechatStreamId("wxid_b"));
	check("a stream id is short and filesystem-safe", /^[0-9a-f]{12}$/.test(wechatStreamId("wxid_a")), wechatStreamId("wxid_a"));

	/* The bot's own id: the login response usually omits it, so the stream is where
	 * it can be had. Both kinds of event carry it — a photo message reveals it just
	 * as well as a text one. */
	const addressed = readUpdates({
		msgs: [
			{ message_id: "b1", from_user_id: "wxid_a", to_user_id: "bot-1@im.bot", context_token: "ctx", message_type: 1, item_list: [{ type: 1, text_item: { text: "在吗" } }] },
			{ message_id: "b2", from_user_id: "wxid_a", to_user_id: "bot-1@im.bot", context_token: "ctx", message_type: 1, item_list: [{ type: 2, image_item: {} }] },
			{ message_id: "b3", from_user_id: "wxid_a", to_user_id: "not-a-bot", context_token: "ctx", message_type: 1, item_list: [{ type: 1, text_item: { text: "?" } }] },
			{ message_id: "b4", from_user_id: "wxid_a", context_token: "ctx", message_type: 1, item_list: [{ type: 1, text_item: { text: "?" } }] },
		],
	});
	const byId = (id) => addressed.events.find((event) => "messageId" in event && event.messageId === id);
	check("a text message reveals the bot id from to_user_id", byId("b1")?.botId === "bot-1@im.bot", JSON.stringify(byId("b1")));
	check("a media message reveals the bot id too", byId("b2")?.botId === "bot-1@im.bot", JSON.stringify(byId("b2")));
	check("a recipient that is not a bot id is not taken as ours", byId("b3")?.botId === "", JSON.stringify(byId("b3")));
	check("a message without a recipient leaves the bot id blank", byId("b4")?.botId === "", JSON.stringify(byId("b4")));

	const noBot = { botToken: "bot-token-1", loginTime: "2026-01-01T00:00:00.000Z" };
	check("a learned bot id is added to a session that had none", sessionWithBotId(noBot, "bot-9@im.bot")?.botId === "bot-9@im.bot");
	const withBot = sessionWithBotId(noBot, "bot-9@im.bot");
	check("a session that knows its bot id is not rewritten", sessionWithBotId(withBot, "bot-9@im.bot") === undefined);
	check("a different bot id never overwrites the recorded one", sessionWithBotId(withBot, "bot-other@im.bot") === undefined);
	check("an empty bot id is not recorded", sessionWithBotId(noBot, "") === undefined);
	check("the learned bot id survives being written and read back", parseWechatSession(serializeWechatSession(sessionWithBotId(noBot, "bot-9@im.bot")))?.botId === "bot-9@im.bot");
}

/* ---------- B. who may drive the bot ---------- */

function permissions() {
	const owner = { botToken: "t", loginTime: "2026-01-01T00:00:00.000Z", ownerId: "wxid_owner" };
	check("the scanning account is allowed", wechatAllowed("wxid_owner", owner));
	check("a stranger is refused", !wechatAllowed("wxid_other", owner));
	check("an allow-listed stranger is allowed", wechatAllowed("wxid_other", owner, ["wxid_other"]));

	const unknownOwner = { botToken: "t", loginTime: "2026-01-01T00:00:00.000Z" };
	check("a session without an owner refuses everyone", !wechatAllowed("wxid_owner", unknownOwner));
	check("a session without an owner still honours the allow list", wechatAllowed("wxid_owner", unknownOwner, ["wxid_owner"]));

	check("the allow list splits on commas", JSON.stringify(parseAllowList("a, b ,,c")) === JSON.stringify(["a", "b", "c"]), JSON.stringify(parseAllowList("a, b ,,c")));
	check("an unset allow list is empty", parseAllowList(undefined).length === 0 && parseAllowList("  ").length === 0);
}

/* ---------- C. a fake iLink server ---------- */

async function withFakeIlink(run, { confirmed = { bot_token: "bot-token-1", bot_id: "bot-1" } } = {}) {
	const requests = [];
	let codesIssued = 0;
	const server = createServer((request, response) => {
		const chunks = [];
		request.on("data", (chunk) => chunks.push(chunk));
		request.on("end", () => {
			const bodyBytes = Buffer.concat(chunks);
			const raw = bodyBytes.toString("utf8");
			const url = new URL(request.url, "http://127.0.0.1");
			const isJson = String(request.headers["content-type"] ?? "").includes("application/json");
			const body = isJson && raw !== "" ? JSON.parse(raw) : undefined;
			requests.push({ path: url.pathname, query: Object.fromEntries(url.searchParams), headers: request.headers, body, bodyBytes });
			const json = (payload) => {
				response.writeHead(200, { "content-type": "application/json" });
				response.end(JSON.stringify({ ret: 0, ...payload }));
			};
			switch (url.pathname) {
				case "/ilink/bot/get_bot_qrcode": {
					// The first code is never scanned and expires; the second is.
					codesIssued += 1;
					const key = `qr-key-${codesIssued}`;
					json({ qrcode: key, qrcode_img_content: `https://weixin.qq.com/x/${key}` });
					return;
				}
				case "/ilink/bot/get_qrcode_status": {
					const key = url.searchParams.get("qrcode");
					if (key === "qr-key-1") json({ status: "expired" });
					else json({ status: "confirmed", ...confirmed, baseurl: baseUrl });
					return;
				}
				case "/ilink/bot/getconfig":
					json({ typing_ticket: "ticket-1" });
					return;
				case "/ilink/bot/sendtyping":
				case "/ilink/bot/sendmessage":
					json({});
					return;
				case "/ilink/bot/getuploadurl":
					json({ upload_param: "up-param-1" });
					return;
				case "/c2c/upload":
					response.writeHead(200, { "x-encrypted-param": "enc-param-1" });
					response.end();
					return;
				case "/c2c/download": {
					// One encrypted picture, keyed the way a real CDN blob is.
					const key = Buffer.from("00112233445566778899aabbccddeeff", "hex");
					const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
					response.writeHead(200, { "Content-Type": "application/octet-stream" });
					response.end(encryptMedia(png, key));
					return;
				}
				case "/c2c/noheader/upload":
					// A 2xx that forgot the header: the reply cannot be turned into an item.
					response.writeHead(200);
					response.end();
					return;
				case "/ilink/bot/getupdates": {
					const cursor = body?.get_updates_buf ?? "";
					// One batch, then the server keeps handing back the same cursor with nothing new.
					if (cursor === "") {
						json({
							get_updates_buf: "buf-2",
							msgs: [{ message_id: "m10", from_user_id: "wxid_owner", context_token: "ctx-9", message_type: 1, item_list: [{ type: 1, text_item: { text: "几点了" } }] }],
						});
						return;
					}
					json({ get_updates_buf: "buf-2", msgs: [] });
					return;
				}
				default:
					response.writeHead(404).end();
			}
		});
	});
	await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
	const baseUrl = `http://127.0.0.1:${server.address().port}`;
	try {
		await run({ baseUrl, requests });
	} finally {
		server.close();
	}
}

/** An iLink server that hands out a QR code and then never answers a status poll. */
async function withHangingIlink(run) {
	const server = createServer((request, response) => {
		const chunks = [];
		request.on("data", (chunk) => chunks.push(chunk));
		request.on("end", () => {
			const url = new URL(request.url, "http://127.0.0.1");
			if (url.pathname === "/ilink/bot/get_bot_qrcode") {
				response.writeHead(200, { "content-type": "application/json" });
				response.end(JSON.stringify({ ret: 0, qrcode: "hang-key", qrcode_img_content: "https://weixin.qq.com/x/hang-key" }));
				return;
			}
			// Hold the socket open: this is what a long poll in flight looks like.
			request.socket.unref();
		});
	});
	server.unref();
	await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
	const baseUrl = `http://127.0.0.1:${server.address().port}`;
	try {
		await run({ baseUrl });
	} finally {
		server.closeAllConnections?.();
		server.close();
	}
}

async function againstFakeServer() {
	await withFakeIlink(async ({ baseUrl, requests }) => {
		/* login: first code expires, the second is scanned */
		const codes = [];
		const session = await loginWechat({
			baseUrl,
			pollMs: 0,
			sleep: async () => {},
			onQrCode: (qr) => {
				codes.push(qr);
			},
		});
		check("login fetches a QR code", codes.length >= 1 && codes[0].image === "https://weixin.qq.com/x/qr-key-1", JSON.stringify(codes));
		check("a new code is shown after the first expires", codes.length === 2 && codes[1].image === "https://weixin.qq.com/x/qr-key-2", JSON.stringify(codes));
		check("an expired code is replaced by a new one", requests.filter((item) => item.path === "/ilink/bot/get_bot_qrcode").length >= 2, String(requests.filter((item) => item.path === "/ilink/bot/get_bot_qrcode").length));
		check("login returns the bot token and service url", session.botToken === "bot-token-1" && session.baseUrl === baseUrl, JSON.stringify(session));

		const loginCall = requests.find((item) => item.path === "/ilink/bot/get_bot_qrcode");
		check("login asks for bot_type=3", loginCall?.query.bot_type === "3", JSON.stringify(loginCall?.query));
		check("every call carries the channel version", loginCall?.body === undefined ? true : loginCall.body.base_info?.channel_version === CHANNEL_VERSION);
		check("every call carries a stable-ish wechat uin header", typeof loginCall?.headers["x-wechat-uin"] === "string" && loginCall.headers["x-wechat-uin"] !== "", JSON.stringify(loginCall?.headers));
		check("login calls carry no bearer token", loginCall?.headers.authorization === undefined);

		/* Two properties, two budgets. A budget shorter than the poll floor must end
		 * quietly — and above all must not fetch a new QR code and spin. */
		await withHangingIlink(async ({ baseUrl: hangingBase }) => {
			let codes2 = 0;
			const started = Date.now();
			let message = "";
			try {
				await loginWechat({ baseUrl: hangingBase, pollMs: 0, sleep: async () => {}, timeoutMs: 1_200, onQrCode: () => { codes2 += 1; } });
			} catch (error) {
				message = error instanceof Error ? error.message : String(error);
			}
			check("a budget shorter than the poll floor ends at once", Date.now() - started < 900 && codes2 === 1, `${Date.now() - started}ms codes=${codes2}`);
			check("a short budget still explains itself", message.includes("no scan confirmed") && !/aborted/i.test(message), message);
		});

		/* A status poll that never answers must be waited on, not aborted at the
		 * ordinary 15s API timeout — that dead code path was the login bug. */
		await withHangingIlink(async ({ baseUrl: hangingBase }) => {
			const started = Date.now();
			let message = "";
			try {
				await loginWechat({ baseUrl: hangingBase, pollMs: 0, sleep: async () => {}, timeoutMs: 5_000, onQrCode: () => {} });
			} catch (error) {
				message = error instanceof Error ? error.message : String(error);
			}
			const elapsed = Date.now() - started;
			// The budget is 5s and the status poll is held open: a poll capped at the
			// 15s API timeout cannot finish inside it, so overshoot means the poll
			// timeout was not bounded by the login budget.
			check("a status poll that never answers cannot outlast the login budget", elapsed < 6_000, `${elapsed}ms ${message}`);
		});

		/* the QR status reader */
		const confirmed = readQrStatus({ bot_token: "t", baseurl: "http://x", bot_id: "b" });
		check("a confirmed status yields a session", confirmed.session?.botToken === "t" && confirmed.status === "confirmed");
		check("a waiting status yields no session", readQrStatus({ status: "waiting" }).session === undefined);
		// Who scanned the code is what makes the bot answer anyone at all; every name
		// the confirmation might use for it has to land in ownerId.
		for (const [key, expected] of [["ilink_user_id", "u-ilink"], ["user_id", "u-user"], ["openid", "u-open"], ["owner_id", "u-owner"]]) {
			const payload = { bot_token: "t", [key]: expected };
			check(`a confirmed status records the owner from ${key}`, readQrStatus(payload).session?.ownerId === expected, key);
		}
		check("a confirmed status without an owner field leaves ownerId unset", readQrStatus({ bot_token: "t" }).session?.ownerId === undefined);
		check("a confirmed status survives a serialization round trip with its owner", (() => {
			const saved = parseWechatSession(serializeWechatSession(readQrStatus({ bot_token: "t", ilink_user_id: "u1" }).session));
			return saved?.ownerId === "u1";
		})());

		/* polling: one message, then stop */
		const events = [];
		let polls = 0;
		await pollWechat({
			session,
			onEvent: (event) => events.push(event),
			shouldContinue: () => polls < 3,
			fetchUpdates: async (cursor) => {
				const payload = await (async () => {
					const response = await fetch(`${baseUrl}/ilink/bot/getupdates`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${session.botToken}` }, body: JSON.stringify({ get_updates_buf: cursor, base_info: { channel_version: CHANNEL_VERSION } }) });
					return response.json();
				})();
				polls += 1;
				if (polls > 2) return { ret: 0, msgs: [] };
				return payload;
			},
			sleep: async () => {},
		});
		check("polling delivers the incoming message", events.some((event) => event.kind === "message" && event.text === "几点了"), JSON.stringify(events));
		const pollCalls = requests.filter((item) => item.path === "/ilink/bot/getupdates");
		check("the poll sends the bearer token", pollCalls[0]?.headers.authorization === "Bearer bot-token-1", JSON.stringify(pollCalls[0]?.headers));
		check("the poll sends the channel version", pollCalls[0]?.body?.base_info?.channel_version === CHANNEL_VERSION, JSON.stringify(pollCalls[0]?.body));
		check("the first poll starts from an empty cursor", pollCalls[0]?.body?.get_updates_buf === "", JSON.stringify(pollCalls[0]?.body));
		check("later polls carry the cursor the server handed back", pollCalls.at(-1)?.body?.get_updates_buf === "buf-2", JSON.stringify(pollCalls.at(-1)?.body));

		/* expiry: -14 stops the loop with a message that says what to do */
		let expiredError;
		try {
			await pollWechat({
				session,
				onEvent: () => {},
				shouldContinue: () => true,
				fetchUpdates: async () => {
					throw new WechatError(SESSION_EXPIRED_CODE, "getupdates failed: ret=-14 session expired");
				},
				sleep: async () => {},
			});
		} catch (error) {
			expiredError = error;
		}
		check("a -14 poll raises WechatSessionExpired", expiredError instanceof WechatSessionExpired, String(expiredError));
		check("the expiry message tells the user to log in again", String(expiredError?.message).includes("steve-wechat"), String(expiredError?.message));

		/* transient failures are retried, not fatal */
		let attempts = 0;
		const seen = [];
		await pollWechat({
			session,
			onEvent: (event) => seen.push(event),
			shouldContinue: () => attempts < 3,
			fetchUpdates: async () => {
				attempts += 1;
				if (attempts === 1) throw new Error("network down");
				return { ret: 0, get_updates_buf: "buf-2", msgs: [{ message_id: "m11", from_user_id: "wxid_owner", context_token: "ctx", message_type: 1, item_list: [{ type: 1, text_item: { text: "还在吗" } }] }] };
			},
			sleep: async () => {},
			retryDelayMs: 0,
		});
		check("a failed poll is retried instead of killing the channel", seen.some((event) => event.kind === "message" && event.text === "还在吗"), JSON.stringify(seen));

		/* sending: a reply reaches the server with the text and context token */
		const client = createWechatClient(session);
		await client.sendText({ to: "wxid_owner", contextToken: "ctx-9", text: "现在十点" });
		const sendCall = requests.filter((item) => item.path === "/ilink/bot/sendmessage").at(-1);
		check("a reply reaches sendmessage", sendCall !== undefined);
		check("the reply carries the text the model produced", sendCall?.body?.msg?.item_list?.[0]?.text_item?.text === "现在十点", JSON.stringify(sendCall?.body));
		check("the reply goes back to the sender with the context token", sendCall?.body?.msg?.to_user_id === "wxid_owner" && sendCall?.body?.msg?.context_token === "ctx-9", JSON.stringify(sendCall?.body));
		check("the reply is marked as a bot message", sendCall?.body?.msg?.message_type === 2, JSON.stringify(sendCall?.body));
		check("the reply carries a fresh client id", typeof sendCall?.body?.msg?.client_id === "string" && sendCall.body.msg.client_id.startsWith("steve-"), JSON.stringify(sendCall?.body?.msg?.client_id));

		await client.sendText({ to: "wxid_owner", contextToken: "ctx-9", text: "第二条" });
		const second = requests.filter((item) => item.path === "/ilink/bot/sendmessage").at(-1);
		check("each reply gets its own client id", second?.body?.msg?.client_id !== sendCall?.body?.msg?.client_id, `${sendCall?.body?.msg?.client_id} vs ${second?.body?.msg?.client_id}`);

		/* pictures: getuploadurl -> encrypted CDN upload -> type-2 item */
		const dir = mkdtempSync(join(tmpdir(), "steve-wechat-image-"));
		try {
			const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
			const file = join(dir, "one.png");
			writeFileSync(file, png);
			const pictures = createWechatClient(session, undefined, { cdnBase: `${baseUrl}/c2c` });
			await pictures.sendImage({ to: "wxid_owner", contextToken: "ctx-9", filePath: file });

			const uploadCall = requests.filter((item) => item.path === "/ilink/bot/getuploadurl").at(-1);
			check("a picture first asks for a CDN slot", uploadCall !== undefined);
			check("the upload request names a picture and a recipient", uploadCall?.body?.media_type === UPLOAD_MEDIA_IMAGE && uploadCall?.body?.to_user_id === "wxid_owner", JSON.stringify(uploadCall?.body));
			check("the upload request carries the plaintext md5 and size", uploadCall?.body?.rawsize === png.length && uploadCall?.body?.rawfilemd5 === createHash("md5").update(png).digest("hex"), JSON.stringify(uploadCall?.body));
			const expectedCipher = mediaCipherSize(png.length);
			check("the upload request declares the padded size", uploadCall?.body?.filesize === expectedCipher, `${uploadCall?.body?.filesize} vs ${expectedCipher}`);
			check("the upload request carries a 16-byte hex key", /^[0-9a-f]{32}$/.test(uploadCall?.body?.aeskey ?? ""), String(uploadCall?.body?.aeskey));
			check("the upload request carries a hex filekey", /^[0-9a-f]{32}$/.test(uploadCall?.body?.filekey ?? ""), String(uploadCall?.body?.filekey));
			check("the upload request skips the thumbnail", uploadCall?.body?.no_need_thumb === true, JSON.stringify(uploadCall?.body));

			const cdnCall = requests.filter((item) => item.path === "/c2c/upload").at(-1);
			check("the ciphertext goes to the CDN slot it was given", cdnCall?.query.encrypted_query_param === "up-param-1" && cdnCall?.query.filekey === uploadCall?.body?.filekey, JSON.stringify(cdnCall?.query));
			check("the CDN body is the padded ciphertext", cdnCall?.bodyBytes?.length === expectedCipher, String(cdnCall?.bodyBytes?.length));
			const decipher = createDecipheriv("aes-128-ecb", Buffer.from(uploadCall?.body?.aeskey ?? "", "hex"), null);
			const decrypted = Buffer.concat([decipher.update(cdnCall?.bodyBytes ?? Buffer.alloc(0)), decipher.final()]);
			check("the CDN body decrypts back to the file", decrypted.equals(png), `${decrypted.length} bytes`);

			/* the other direction: a picture the user sent, decrypted for the model */
			const incoming = await pictures.downloadImage({ ref: { encryptQueryParam: "enc-param-1", key: "00112233445566778899aabbccddeeff" } });
			check("an incoming picture downloads through the CDN and decrypts", incoming.mimeType === "image/png" && Buffer.from(incoming.data, "base64").equals(png), `${incoming.mimeType} ${incoming.data.length}`);
			const downloadCall = requests.filter((item) => item.path === "/c2c/download").at(-1);
			check("the download asks for the message's query param", downloadCall?.query.encrypted_query_param === "enc-param-1", JSON.stringify(downloadCall?.query));

			const imageSend = requests.filter((item) => item.path === "/ilink/bot/sendmessage").at(-1);
			const imageItem = imageSend?.body?.msg?.item_list?.[0];
			check("the picture is sent as a type-2 item", imageItem?.type === 2 && imageSend?.body?.msg?.context_token === "ctx-9", JSON.stringify(imageItem));
			check("the image item references the CDN blob", imageItem?.image_item?.media?.encrypt_query_param === "enc-param-1" && imageItem?.image_item?.media?.encrypt_type === 1, JSON.stringify(imageItem));
			check("the image item wraps the hex key in base64", imageItem?.image_item?.media?.aes_key === aesKeyForItem(uploadCall?.body?.aeskey ?? ""), String(imageItem?.image_item?.media?.aes_key));
			check("the image item declares the ciphertext size", imageItem?.image_item?.mid_size === expectedCipher, String(imageItem?.image_item?.mid_size));

			/* files: same CDN path, media_type 3 and a type-4 item */
			const document = join(dir, "报价单.pdf");
			writeFileSync(document, Buffer.alloc(2048, 7));
			await pictures.sendFile({ to: "wxid_owner", contextToken: "ctx-9", filePath: document });
			const fileUpload = requests.filter((item) => item.path === "/ilink/bot/getuploadurl").at(-1);
			check("a file asks for a CDN slot as media type 3", fileUpload?.body?.media_type === 3, JSON.stringify(fileUpload?.body));
			const fileSend = requests.filter((item) => item.path === "/ilink/bot/sendmessage").at(-1);
			const fileItem = fileSend?.body?.msg?.item_list?.[0];
			check("the file is sent as a type-4 item", fileItem?.type === 4 && fileItem?.file_item?.file_name === "报价单.pdf", JSON.stringify(fileItem));
			check("the file item declares its plaintext size", fileItem?.file_item?.len === 2048, JSON.stringify(fileItem?.file_item));
			check("the file item references the CDN blob", typeof fileItem?.file_item?.media?.encrypt_query_param === "string" && fileItem.file_item.media.encrypt_query_param !== "", JSON.stringify(fileItem?.file_item?.media));

			// Three ways this step fails, and each has to say which one it was.
			const failure = async (path, cdnBase) => {
				try {
					await createWechatClient(session, undefined, { cdnBase }).sendImage({ to: "wxid_owner", contextToken: "ctx-9", filePath: path });
					return "";
				} catch (error) {
					return error instanceof Error ? error.message : String(error);
				}
			};
			check("a missing file names the path", (await failure(join(dir, "missing.png"), `${baseUrl}/c2c`)).includes("missing.png"), "no error");
			writeFileSync(join(dir, "empty.png"), Buffer.alloc(0));
			check("an empty file says so", (await failure(join(dir, "empty.png"), `${baseUrl}/c2c`)).includes("is empty"), "no error");
			check("a CDN reply without the header is an error, not a blank image", (await failure(file, `${baseUrl}/c2c/noheader`)).includes("x-encrypted-param"), "no error");
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}

		/* typing: best effort, one config fetch then a cached ticket */
		const typing = createWechatClient(session);
		await typing.setTyping({ userId: "wxid_owner", contextToken: "ctx-9", on: true });
		await typing.setTyping({ userId: "wxid_owner", contextToken: "ctx-9", on: false });
		const configs = requests.filter((item) => item.path === "/ilink/bot/getconfig");
		const typings = requests.filter((item) => item.path === "/ilink/bot/sendtyping");
		check("the typing ticket is fetched once per user", configs.length === 1, String(configs.length));
		check("typing toggles on and off with the cached ticket", typings.length === 2 && typings[0].body.status === 1 && typings[1].body.status === 2 && typings[0].body.typing_ticket === "ticket-1", JSON.stringify(typings.map((item) => item.body)));

		check("the poll did not run away after the first batch", requests.filter((item) => item.path === "/ilink/bot/getupdates").length <= 6, String(requests.filter((item) => item.path === "/ilink/bot/getupdates").length));
	});
}

/* ---------- D. the terminal QR ---------- */

function qr() {
	// A login URL with a fixed QR matrix would rot with any encoder change; asserting
	// encoder *behaviour* keeps the test honest without pinning 400 cells.
	const login = "https://weixin.qq.com/x/ABC1234567890abcdefghijklmnopqrstuvwxyz";
	const matrix = encodeQr(login);
	check("the login URL fits a small symbol", matrix.version <= 6 && matrix.size === matrix.version * 4 + 17, `v${matrix.version}`);
	check("finder patterns are drawn in three corners", matrix.modules[0][0] && matrix.modules[0][matrix.size - 1] && matrix.modules[matrix.size - 1][0]);
	check("the bottom-right corner is left open for data", !matrix.modules[matrix.size - 1][matrix.size - 1] || matrix.version > 1);
	check("the timing pattern alternates along row 6", Array.from({ length: matrix.size - 16 }, (_, index) => matrix.modules[6][8 + index]).every((dark, index) => dark === (index % 2 === 0)));
	check("the format area carries a mask number", matrix.modules[8][0] || matrix.modules[8][1] || matrix.modules[8][2]);
	check("the same text always encodes to the same matrix", JSON.stringify(encodeQr(login).modules) === JSON.stringify(matrix.modules));

	const longer = encodeQr(`${login}${"x".repeat(120)}`);
	check("a longer URL grows the symbol", longer.version > matrix.version, `v${longer.version}`);
	let overflow;
	try {
		encodeQr("x".repeat(400));
	} catch (error) {
		overflow = error;
	}
	check("a payload that does not fit is refused, not truncated", overflow instanceof Error && overflow.message.includes("too long"), String(overflow));

	const art = renderQr(login);
	const lines = art.split("\n");
	check("the terminal art has two modules per line", lines.length === Math.ceil(matrix.size / 2), `${lines.length} lines for ${matrix.size} modules`);
	check("the terminal art uses half blocks", /[▀▄█]/.test(art));

	// The console cannot use the terminal art: ClawBot's "image" payload is a web
	// page that draws itself with JavaScript, so an <img> pointed at it shows
	// nothing. The symbol is encoded here into a real PNG instead.
	const png = renderQrPng(login);
	check("the PNG is a data URL an <img> can draw", png.startsWith("data:image/png;base64,"), png.slice(0, 32));
	const bytes = Buffer.from(png.slice(png.indexOf(",") + 1), "base64");
	check("the PNG starts with the PNG signature", bytes.subarray(0, 8).toString("hex") === "89504e470d0a1a0a");
	check("the PNG header declares a square 1-bit grayscale image", bytes.subarray(12, 16).toString("ascii") === "IHDR" && bytes.readUInt32BE(16) === bytes.readUInt32BE(20) && bytes[24] === 1 && bytes[25] === 0, `${bytes.readUInt32BE(16)}x${bytes.readUInt32BE(20)}`);
	check("the PNG is at least big enough to scan", bytes.readUInt32BE(16) >= 200, String(bytes.readUInt32BE(16)));
	// 4 modules of quiet zone each side, the margin scanners rely on.
	const painter = qrPainter(login);
	check("the PNG carries the quiet zone the standard asks for", painter.width === matrix.size + 8 && !painter.isDark(0, 0) && painter.isDark(4, 4), `${painter.width} modules`);
	check("every module of the encoder appears in the painter", painter.isDark(4 + matrix.size - 1, 4 + matrix.size - 1) === matrix.modules[matrix.size - 1][matrix.size - 1]);
}

/* ---------- E. where the login lives ---------- */

function storage() {
	const dir = mkdtempSync(join(tmpdir(), "steve-wechat-test-"));
	const file = join(dir, "wechat.json");
	try {
		check("an absent login file reads as logged out", readWechatSession(file) === undefined);

		writeWechatSession({ botToken: "bot-token-1", baseUrl: "http://127.0.0.1:1", botId: "bot-1", loginTime: "2026-01-01T00:00:00.000Z" }, file);
		const mode = statSync(file).mode & 0o777;
		check("the login file is readable only by its owner", mode === 0o600, mode.toString(8));
		const stored = JSON.parse(readFileSync(file, "utf8"));
		check("the login file is written in snake_case", stored.bot_token === "bot-token-1" && stored.login_time === "2026-01-01T00:00:00.000Z", JSON.stringify(stored));

		const loaded = readWechatSession(file);
		check("a written login reads back", loaded?.botToken === "bot-token-1" && loaded?.baseUrl === "http://127.0.0.1:1", JSON.stringify(loaded));

		writeFileSync(file, "{ not json");
		check("a corrupt login file reads as logged out", readWechatSession(file) === undefined);

		writeFileSync(file, JSON.stringify({ baseurl: "http://x" }));
		check("a login file without a token reads as logged out", readWechatSession(file) === undefined);

		clearWechatSession(file);
		check("logging out removes the file", readWechatSession(file) === undefined);

		const roundTrip = parseWechatSession(serializeWechatSession({ botToken: "t", botId: "b", ownerId: "o", loginTime: "2026-01-01T00:00:00.000Z" }));
		check("a session survives a serialize/parse round trip", roundTrip?.botToken === "t" && roundTrip.botId === "b" && roundTrip.ownerId === "o", JSON.stringify(roundTrip));
		check("an unknown owner field is rejected, not guessed", parseWechatSession({ bot_token: "" }) === undefined);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

/* ---------- F. the serve channel answers a steered run once ---------- */

const sleepMs = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function freePort() {
	const server = createNetServer();
	await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
	const port = server.address().port;
	await new Promise((resolve) => server.close(resolve));
	return port;
}

async function waitFor(predicate, { timeout = 25_000, interval = 100, label = "condition" } = {}) {
	const deadline = Date.now() + timeout;
	while (Date.now() < deadline) {
		const value = await predicate();
		if (value) return value;
		await sleepMs(interval);
	}
	throw new Error(`timed out waiting for ${label}`);
}

async function waitForPort(port, label) {
	await waitFor(
		async () => {
			try {
				await fetch(`http://127.0.0.1:${port}/`);
				return true;
			} catch {
				return false;
			}
		},
		{ label },
	);
}

function startChild(command, args, options) {
	const child = spawn(command, args, options);
	const state = { child, stderr: "" };
	child.stderr?.on("data", (chunk) => {
		state.stderr = `${state.stderr}${chunk.toString()}`.slice(-20_000);
	});
	child.stdout?.on("data", () => {});
	return state;
}

async function stopChild(state) {
	const { child } = state;
	if (child.exitCode !== null || child.signalCode !== null) return;
	child.kill("SIGTERM");
	await Promise.race([new Promise((resolve) => child.once("exit", resolve)), sleepMs(3_000)]);
	if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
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

async function steeredRun() {
	const owner = "wxid_owner";
	const token = "wechat-steer-token";
	const workspace = mkdtempSync(join(tmpdir(), "steve-wechat-serve-"));
	const steveHome = mkdtempSync(join(tmpdir(), "steve-wechat-home-"));
	const streamsDir = join(steveHome, "streams");
	mkdirSync(streamsDir, { recursive: true });

	const sent = [];
	let secondDue = 0;
	let secondDelivered = false;
	const message = (id, text) => ({
		message_id: id,
		from_user_id: owner,
		context_token: "ctx-steer",
		message_type: 1,
		item_list: [{ type: 1, text_item: { text } }],
	});
	const ilink = createServer((request, response) => {
		const chunks = [];
		request.on("data", (chunk) => chunks.push(chunk));
		request.on("end", () => {
			const raw = Buffer.concat(chunks).toString("utf8");
			const body = raw === "" ? {} : JSON.parse(raw);
			const json = (payload) => {
				if (response.writableEnded) return;
				response.writeHead(200, { "content-type": "application/json" });
				response.end(JSON.stringify({ ret: 0, ...payload }));
			};
			switch (new URL(request.url ?? "/", "http://127.0.0.1").pathname) {
				case "/ilink/bot/getupdates": {
					const cursor = body?.get_updates_buf ?? "";
					if (cursor === "") {
						secondDue = Date.now() + 2_000;
						json({ get_updates_buf: "buf-1", msgs: [message("in-1", "第一个问题")] });
					} else if (cursor === "buf-1" && !secondDelivered) {
						secondDelivered = true;
						setTimeout(() => json({ get_updates_buf: "buf-2", msgs: [message("in-2", "第二个问题")] }), Math.max(0, secondDue - Date.now()));
					} else {
						setTimeout(() => json({ get_updates_buf: "buf-2", msgs: [] }), 250);
					}
					return;
				}
				case "/ilink/bot/getconfig":
					json({ typing_ticket: "ticket-1" });
					return;
				case "/ilink/bot/sendtyping":
					json({});
					return;
				case "/ilink/bot/sendmessage": {
					const text = body?.msg?.item_list?.[0]?.text_item?.text;
					if (typeof text === "string") sent.push(text);
					json({});
					return;
				}
				default:
					response.writeHead(404).end();
			}
		});
	});
	await new Promise((resolve) => ilink.listen(0, "127.0.0.1", resolve));
	const ilinkBase = `http://127.0.0.1:${ilink.address().port}`;
	writeFileSync(
		join(steveHome, "wechat.json"),
		`${JSON.stringify({ bot_token: "bot-token-1", baseurl: ilinkBase, bot_id: "bot-1", owner_id: owner, login_time: "2026-01-01T00:00:00.000Z" }, null, 2)}\n`,
		{ mode: 0o600 },
	);

	const mockPort = await freePort();
	const servePort = await freePort();
	const mock = startChild(process.execPath, [join(ROOT, "scripts", "mock-server.mjs")], {
		cwd: ROOT,
		env: { ...process.env, MOCK_PORT: String(mockPort), MOCK_SLOW_FIRST_MS: "3500", MOCK_SLOW_MS: "12" },
		stdio: ["ignore", "ignore", "pipe"],
	});
	const serve = startChild(
		process.execPath,
		[join(ROOT, "dist", "entries", "serve.js"), "--port", String(servePort), "--token", token, "--no-feishu", "--no-watch"],
		{
			cwd: workspace,
			env: {
				...process.env,
				HOME: steveHome,
				STEVE_HOME: steveHome,
				STEVE_DISCOVERY: "off",
				LLM_API_KEY: "mock",
				LLM_MODEL_ID: "mock",
				LLM_BASE_URL: `http://127.0.0.1:${mockPort}/anthropic`,
			},
			stdio: ["ignore", "ignore", "pipe"],
		},
	);
	try {
		await waitForPort(mockPort, "mock server");
		await waitFor(
			async () => {
				try {
					const response = await fetch(`http://127.0.0.1:${servePort}/health`, { headers: { authorization: `Bearer ${token}` } });
					return response.ok;
				} catch {
					return false;
				}
			},
			{ label: "serve /health" },
		);
		const streamId = wechatStreamId(owner);
		await waitFor(() => readStreamEvents(streamsDir, streamId).some((event) => event.type === "run.settled"), { timeout: 35_000, label: "steered run to settle" });
		// Both handlers resume from worker.wait at almost the same moment; give a
		// duplicate send time to land before counting.
		await sleepMs(500);
		const events = readStreamEvents(streamsDir, streamId);
		const users = events.filter((event) => event.type === "user.message");
		const starts = events.filter((event) => event.type === "run.started");
		const ackText = "收到，已经补进正在处理的这轮里了。";
		const acks = sent.filter((text) => text.includes(ackText));
		const finals = sent.filter((text) => text.includes("最小对话 Agent"));
		check("serve 收到两条微信消息", users.length === 2, `${users.length} users: ${JSON.stringify(users.map((event) => ({ text: event.text, steerOf: event.steerOf })))}`);
		check("第二条消息进了正在跑的那次运行", typeof users[1]?.steerOf === "string" && users[1].steerOf !== "" && starts.length === 1, `steerOf=${String(users[1]?.steerOf)} starts=${starts.length}`);
		check("steer 只回执一次", acks.length === 1, `${acks.length} acks: ${JSON.stringify(sent)}`);
		check("steer 后最终回答只发一次", finals.length === 1, `${finals.length} finals: ${JSON.stringify(sent)}`);
	} catch (error) {
		process.stderr.write(`  serve stderr: ${serve.stderr.slice(-2_000)}\n`);
		throw error;
	} finally {
		await stopChild(serve);
		await stopChild(mock);
		ilink.closeAllConnections?.();
		ilink.close();
		rmSync(workspace, { recursive: true, force: true });
		rmSync(steveHome, { recursive: true, force: true });
	}
}

/* ---------- run ---------- */

for (const [label, run] of [
	["发送与解析", wire],
	["谁能使用机器人", permissions],
	["与 iLink 服务端交互", againstFakeServer],
	["终端二维码", qr],
	["登录文件", storage],
	["服务端 steer 只回答一次", steeredRun],
]) {
	process.stderr.write(`${label}\n`);
	await run();
	void sleep;
}

const failed = checks.filter((item) => !item.passed);
process.stderr.write(`\n${checks.length - failed.length}/${checks.length} checks passed\n`);
if (failed.length > 0) {
	process.stderr.write(`失败：${failed.map((item) => item.name).join("; ")}\n`);
	process.exitCode = 1;
}
