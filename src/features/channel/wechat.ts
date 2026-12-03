/**
 * WeChat ClawBot client (feature layer).
 *
 * Wraps the iLink protocol into the things the rest of the app needs: log in once
 * (QR code), poll for messages, send a reply. Everything protocol-shaped lives in
 * `model/wechat.ts`; everything here is about being a long-running process —
 * where the token lives, how a poll loop survives a dropped request, and what
 * happens when the login gets revoked.
 */

import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { steveHomeDir } from "../../model/config.js";
import { MAX_IMAGE_BYTES, imageMimeTypeOf, type ImageInput } from "../../model/image.js";
import {
	buildUploadUrlRequest,
	buildUploadUrl,
	createMediaKey,
	aesKeyForItem,
	encryptMedia,
	mediaFileKey,
	readUploadParam,
	uploadMediaToCdn,
	downloadMedia,
	decodeMediaKey,
	mediaDownloadUrl,
	UPLOAD_URL_ENDPOINT,
	UPLOAD_MEDIA_FILE,
} from "../../model/wechat/media.js";
import {
	buildSendFileBody as buildFileBody,
	buildSendImageBody,
	buildSendTextBody,
	callIlink,
	parseWechatSession,
	qrCodeFromLogin,
	readQrStatus,
	readUpdates,
	SEND_MESSAGE_ENDPOINT,
	serializeWechatSession,
	SESSION_EXPIRED_CODE,
	POLL_TIMEOUT_MS,
	QR_STATUS_TIMEOUT_MS,
	WechatError,
	type WechatEvent,
	type WechatFileRef,
	type WechatMediaRef,
	type WechatSession,
} from "../../model/wechat/client.js";
import type { Logger } from "../../types.js";

/** Where the scan result lives. One bot per machine, so one file. */
export function wechatSessionPath(): string {
	return join(steveHomeDir(), "wechat.json");
}

/**
 * Reads the saved login.
 *
 * A corrupt file is treated as "not logged in" rather than an error: the fix is
 * the same either way — run the login again — and a parse error at startup would
 * take down a server that could otherwise keep serving everything else.
 */
export function readWechatSession(file: string = wechatSessionPath()): WechatSession | undefined {
	if (!existsSync(file)) return undefined;
	try {
		return parseWechatSession(JSON.parse(readFileSync(file, "utf8")));
	} catch {
		return undefined;
	}
}

/**
 * Writes the login for later runs.
 *
 * Mode 0600: the token is a full-access credential for the WeChat account, and the
 * default umask would leave it world-readable on a shared machine.
 */
export function writeWechatSession(session: WechatSession, file: string = wechatSessionPath()): void {
	mkdirSync(dirname(file), { recursive: true });
	writeFileSync(file, `${JSON.stringify(serializeWechatSession(session), null, 2)}\n`, { mode: 0o600 });
}

export function clearWechatSession(file: string = wechatSessionPath()): void {
	rmSync(file, { force: true });
}

export interface WechatClient {
	/** Sends a text reply. `contextToken` comes from the message being answered. */
	sendText(input: { to: string; contextToken: string; text: string }): Promise<void>;
	/** Sends a picture: reads the file, uploads the encrypted bytes, then references them. */
	sendImage(input: { to: string; contextToken: string; filePath: string }): Promise<void>;
	/** Shows "正在输入" while a run works. Best effort: failures are logged, not thrown. */
	setTyping(input: { userId: string; contextToken: string; on: boolean }): Promise<void>;
	/** Uploads a local file and sends it to the chat. */
	sendFile(input: { to: string; contextToken: string; filePath: string }): Promise<void>;
	/** Fetches and decrypts a picture attached to an incoming message. */
	downloadImage(input: { ref: WechatMediaRef }): Promise<ImageInput>;
	/** Fetches and decrypts a file attached to an incoming message. */
	downloadFile(input: { ref: WechatFileRef }): Promise<{ name: string; bytes: Buffer }>;
}

/**
 * Upload budget for one picture.
 *
 * The API calls keep the 15s default; pushing several megabytes to the CDN is a
 * different kind of request and routinely exceeds it on a phone hotspot.
 */
const UPLOAD_TIMEOUT_MS = 60_000;

/** One media download (a phone photo is a few MB over a domestic CDN). */
const DOWNLOAD_TIMEOUT_MS = 60_000;

/** One outbound file. 50 MB is the documented ceiling for the file channel. */
const MAX_FILE_BYTES = 50 * 1024 * 1024;

/**
 * Builds the client for one logged-in session.
 *
 * `typing_ticket`s are cached per user for the life of the process. ClawBot hands
 * one out per conversation and they are stable, so re-fetching per message would
 * double the request count for a cosmetic indicator.
 *
 * `options.cdnBase` exists only so tests can point the upload at a local server;
 * production always uses the real CDN.
 */
export function createWechatClient(
	session: WechatSession,
	logger?: Logger,
	options: { cdnBase?: string; fetchImpl?: typeof fetch } = {},
): WechatClient {
	const tickets = new Map<string, string>();
	const base = session.baseUrl;
	const token = session.botToken;

	const download = async (ref: { encryptQueryParam: string; key: string }, fetchImpl?: typeof fetch): Promise<Buffer> =>
		downloadMedia({
			url: mediaDownloadUrl({ encryptedQueryParam: ref.encryptQueryParam, ...(options.cdnBase !== undefined ? { cdnBase: options.cdnBase } : {}) }),
			key: decodeMediaKey(ref.key),
			timeoutMs: DOWNLOAD_TIMEOUT_MS,
			...(fetchImpl !== undefined ? { fetchImpl } : {}),
		});

	const post = async (endpoint: string, payload: Record<string, unknown>, timeoutMs?: number): Promise<Record<string, unknown>> =>
		callIlink(endpoint, payload, {
			token,
			...(base !== undefined ? { baseUrl: base } : {}),
			...(timeoutMs !== undefined ? { timeoutMs } : {}),
		});

	let clientCounter = 0;

	return {
		async sendText(input) {
			clientCounter += 1;
			// client_id is ClawBot's idempotency key: a retried send with the same id
			// would be a duplicate message, so each send gets a fresh one.
			const body = buildSendTextBody({ to: input.to, contextToken: input.contextToken, text: input.text, clientId: `steve-${Date.now()}-${clientCounter}` });
			await post(SEND_MESSAGE_ENDPOINT, body);
		},
		async sendImage(input) {
			clientCounter += 1;
			const clientId = `steve-${Date.now()}-${clientCounter}`;
			// Check the size before reading: a stray 2 GB file should fail as a
			// sentence, not as an out-of-memory kill.
			const { size } = statSync(input.filePath);
			if (size === 0) throw new Error(`${input.filePath} is empty`);
			if (size > MAX_IMAGE_BYTES) throw new Error(`${input.filePath} is ${size} bytes, above the ${MAX_IMAGE_BYTES}-byte limit`);
			const raw = readFileSync(input.filePath);

			const key = createMediaKey();
			const filekey = mediaFileKey();
			const upload = await post(UPLOAD_URL_ENDPOINT, buildUploadUrlRequest({ filekey, to: input.to, raw, keyHex: key.hex }));
			const uploadParam = readUploadParam(upload);
			if (uploadParam === undefined) throw new Error("getuploadurl returned no upload_param (protocol changed?)");
			const ciphertext = encryptMedia(raw, key.key);
			const encryptQueryParam = await uploadMediaToCdn({
				url: buildUploadUrl({ uploadParam, filekey, ...(options.cdnBase !== undefined ? { cdnBase: options.cdnBase } : {}) }),
				body: ciphertext,
				timeoutMs: UPLOAD_TIMEOUT_MS,
			});
			await post(
				SEND_MESSAGE_ENDPOINT,
				buildSendImageBody({
					to: input.to,
					contextToken: input.contextToken,
					clientId,
					media: { encryptQueryParam, aesKey: aesKeyForItem(key.hex), cipherSize: ciphertext.length },
				}),
			);
		},
		async sendFile(input) {
			clientCounter += 1;
			const clientId = `steve-${Date.now()}-${clientCounter}`;
			const { size } = statSync(input.filePath);
			if (size === 0) throw new Error(`${input.filePath} is empty`);
			if (size > MAX_FILE_BYTES) throw new Error(`${input.filePath} is ${size} bytes, above the ${MAX_FILE_BYTES}-byte limit`);
			const raw = readFileSync(input.filePath);

			const key = createMediaKey();
			const filekey = mediaFileKey();
			const upload = await post(
				UPLOAD_URL_ENDPOINT,
				buildUploadUrlRequest({ filekey, to: input.to, raw, keyHex: key.hex, mediaType: UPLOAD_MEDIA_FILE }),
			);
			const uploadParam = readUploadParam(upload);
			if (uploadParam === undefined) throw new Error("getuploadurl returned no upload_param (protocol changed?)");
			const ciphertext = encryptMedia(raw, key.key);
			const encryptQueryParam = await uploadMediaToCdn({
				url: buildUploadUrl({ uploadParam, filekey, ...(options.cdnBase !== undefined ? { cdnBase: options.cdnBase } : {}) }),
				body: ciphertext,
				timeoutMs: UPLOAD_TIMEOUT_MS,
			});
			await post(
				SEND_MESSAGE_ENDPOINT,
				buildFileBody({
					to: input.to,
					contextToken: input.contextToken,
					clientId,
					media: { encryptQueryParam, aesKey: aesKeyForItem(key.hex) },
					fileName: basename(input.filePath),
					size,
				}),
			);
		},
		async downloadImage(input) {
			const bytes = await download(input.ref, options.fetchImpl);
			const mimeType = imageMimeTypeOf(bytes);
			if (mimeType === undefined) {
				throw new Error("图片格式无法识别（只支持 png/jpeg/gif/webp）");
			}
			return { mimeType, data: bytes.toString("base64") };
		},
		async downloadFile(input) {
			const bytes = await download(input.ref, options.fetchImpl);
			return { name: input.ref.name, bytes };
		},
		async setTyping(input) {
			const key = `${input.userId}`;
			try {
				let ticket = tickets.get(key);
				if (ticket === undefined) {
					const config = await post("ilink/bot/getconfig", { ilink_user_id: input.userId, context_token: input.contextToken });
					ticket = typeof config.typing_ticket === "string" ? config.typing_ticket : undefined;
					if (ticket === undefined) return;
					tickets.set(key, ticket);
				}
				await post("ilink/bot/sendtyping", { ilink_user_id: input.userId, typing_ticket: ticket, status: input.on ? 1 : 2 });
			} catch (error) {
				// A missing typing indicator is cosmetic; the answer still arrives.
				logger?.(`wechat: typing indicator failed: ${error instanceof Error ? error.message : String(error)}`);
			}
		},
	};
}

/** The one wording for "nobody scanned in time", wherever the budget ran out. */
function timeoutMessage(timeoutMs: number): never {
	throw new Error(`wechat login timed out after ${Math.round(timeoutMs / 1000)}s (no scan confirmed)`);
}

/** Below this much time left, polling for a status that cannot arrive is skipped. */
const POLL_FLOOR_MS = 2_000;

/** A QR code waiting to be scanned, as the login endpoints hand it out. */
export interface WechatQrCode {
	/** URL of the QR image; the console renders it, the terminal encodes it. */
	image: string;
	/** Opaque key the status endpoint expects back. */
	key: string;
}

export interface QrCodeRequestOptions {
	/** Injected for tests; defaults to the real endpoint. */
	baseUrl?: string;
}

/**
 * Fetches a fresh QR code without waiting for it to be scanned.
 *
 * Split out of `loginWechat` for callers that have to show the code somewhere
 * before the scan happens — the console returns it to the browser and polls
 * separately, so a single blocking call would leave the page unable to show
 * anything until the user had already scanned it.
 */
export async function requestWechatQrCode(options: QrCodeRequestOptions = {}): Promise<WechatQrCode> {
	const payload = await callIlink("ilink/bot/get_bot_qrcode?bot_type=3", undefined, {
		...(options.baseUrl !== undefined ? { baseUrl: options.baseUrl } : {}),
	});
	const qr = qrCodeFromLogin(payload);
	if (qr === undefined) throw new Error("ClawBot did not return a QR code (login endpoint changed?)");
	return qr;
}

export interface QrCodeStatusOptions {
	/** Injected for tests; defaults to the real endpoint. */
	baseUrl?: string;
	/** How long this single poll may wait; it is a long poll. */
	timeoutMs?: number;
}

/**
 * Asks once whether a code has been scanned.
 *
 * `waiting` covers both "not yet" and an unrecognised status: treating an
 * unknown answer as failure would break the login on a harmless server-side
 * addition. `expired` means this key is dead and a new code is needed.
 */
export async function readWechatQrCodeStatus(key: string, options: QrCodeStatusOptions = {}): Promise<{ status: string; session?: WechatSession }> {
	const payload = await callIlink(`ilink/bot/get_qrcode_status?qrcode=${encodeURIComponent(key)}`, undefined, {
		// Long poll: a 15s timeout here aborted every login before the user could
		// finish scanning.
		timeoutMs: options.timeoutMs ?? QR_STATUS_TIMEOUT_MS,
		...(options.baseUrl !== undefined ? { baseUrl: options.baseUrl } : {}),
	});
	return readQrStatus(payload);
}

export interface LoginOptions {
	/** Called once with the QR payload so the caller can render it however it likes. */
	onQrCode: (qr: { image: string; key: string }) => void;
	/** How long to wait for the scan before giving up. */
	timeoutMs?: number;
	/** How often to ask whether the code has been scanned. */
	pollMs?: number;
	/** Injected for tests; defaults to the real endpoint. */
	baseUrl?: string;
	sleep?: (ms: number) => Promise<void>;
}

/**
 * Runs the QR login to completion and returns the session.
 *
 * A QR code expires — typically within minutes — and the server reports it as
 * `expired` rather than failing. The code is fetched again at that point so a
 * user who was slow to pick up their phone gets a working code, instead of a
 * command that died while they were reaching for it.
 */
export async function loginWechat(options: LoginOptions): Promise<WechatSession> {
	const timeoutMs = options.timeoutMs ?? 120_000;
	const pollMs = options.pollMs ?? 2_000;
	const sleep = options.sleep ?? ((ms) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
	const baseUrl = options.baseUrl;
	const started = Date.now();

	while (Date.now() - started < timeoutMs) {
		const qrPayload = await callIlink("ilink/bot/get_bot_qrcode?bot_type=3", undefined, { ...(baseUrl !== undefined ? { baseUrl } : {}) });
		const qr = qrCodeFromLogin(qrPayload);
		if (qr === undefined) throw new Error("ClawBot did not return a QR code (login endpoint changed?)");
		options.onQrCode(qr);

		// One budget for the whole login: a per-round deadline restarted the clock
		// and could run 45s over a 45s timeout (the status poll alone can hold 30s).
		const deadline = started + timeoutMs;
		while (Date.now() < deadline) {
			await sleep(pollMs);
			const remaining = deadline - Date.now();
			// Too little time left for a real answer: ending the login is honest, a
			// timeout here would be our own deadline reported as a network failure.
			// This has to leave the outer loop too, or the login would fetch a fresh
			// QR code and spin until the budget runs out (thousands of requests).
			if (remaining < POLL_FLOOR_MS) return timeoutMessage(timeoutMs);
			let status: Record<string, unknown>;
			try {
				status = await callIlink(`ilink/bot/get_qrcode_status?qrcode=${encodeURIComponent(qr.key)}`, undefined, {
					// Long poll: a 15s timeout here aborted every login before the user
					// could finish scanning.
					timeoutMs: Math.min(QR_STATUS_TIMEOUT_MS, remaining),
					...(baseUrl !== undefined ? { baseUrl } : {}),
				});
			} catch (error) {
				// The clock ran out while this poll was in flight; that is the same
				// event as the deadline below, not a failure to report.
				if (Date.now() >= deadline - 1_000) break;
				throw error;
			}
			const read = readQrStatus(status);
			if (read.session !== undefined) return read.session;
			if (read.status === "expired") break;
		}
	}
	return timeoutMessage(timeoutMs);
}

export interface PollOptions {
	client?: WechatClient & { poll?: never };
	session: WechatSession;
	onEvent: (event: WechatEvent) => void;
	logger?: Logger;
	/** Return false to stop the loop (used on shutdown). */
	shouldContinue?: () => boolean;
	/** Injected for tests. */
	fetchUpdates?: (cursor: string) => Promise<Record<string, unknown>>;
	sleep?: (ms: number) => Promise<void>;
	/** Backoff after a failed poll; 0 in tests. */
	retryDelayMs?: number;
}

export class WechatSessionExpired extends Error {
	constructor() {
		super("wechat session expired (-14): run `steve-wechat` again");
		this.name = "WechatSessionExpired";
	}
}

/**
 * Long-polls for messages until stopped or the login is revoked.
 *
 * ClawBot is at-least-once: the cursor only advances when the server hands back a
 * new buffer, so a failed poll re-fetches the same batch rather than losing it.
 * Duplicates are the caller's problem (it dedupes by message id, like the Feishu
 * channel does with event ids) — dropping a message is unrecoverable, seeing one
 * twice is not.
 */
export async function pollWechat(options: PollOptions): Promise<void> {
	const { session, onEvent, logger } = options;
	const sleep = options.sleep ?? ((ms) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
	const retryDelayMs = options.retryDelayMs ?? 3_000;
	const fetchUpdates =
		options.fetchUpdates ??
		(async (cursor: string) =>
			callIlink(
				"ilink/bot/getupdates",
				{ get_updates_buf: cursor },
				{
					token: session.botToken,
					...(session.baseUrl !== undefined ? { baseUrl: session.baseUrl } : {}),
					timeoutMs: POLL_TIMEOUT_MS,
				},
			));

	let cursor = "";
	for (;;) {
		if (options.shouldContinue !== undefined && !options.shouldContinue()) return;
		try {
			const payload = await fetchUpdates(cursor);
			const { cursor: next, events } = readUpdates(payload);
			if (next !== undefined) cursor = next;
			for (const event of events) onEvent(event);
			// The long poll already waited server-side; only a failed poll needs a pause.
			if (events.length === 0) continue;
		} catch (error) {
			if (error instanceof WechatError && error.code === SESSION_EXPIRED_CODE) {
				throw new WechatSessionExpired();
			}
			if (error instanceof Error && error.name === "AbortError") continue;
			logger?.(`wechat: poll failed: ${error instanceof Error ? error.message : String(error)}`);
			await sleep(retryDelayMs);
		}
	}
}
