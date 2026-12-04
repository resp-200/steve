/**
 * Media for the WeChat channel (model layer), in both directions.
 *
 * A picture reaches WeChat in four steps, and only the last of them is
 * `sendmessage`: ask `getuploadurl` for a one-shot CDN slot, encrypt the file with
 * AES-128-ECB, push the ciphertext to the CDN, then reference that blob from an
 * image item. Everything that can be decided offline lives here, so the single
 * live step (the byte upload) is all a test has to fake.
 */
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";

/** Where uploaded media lives. The client may override it so tests hit a local server. */
export const MEDIA_CDN_BASE = "https://novac2c.cdn.weixin.qq.com/c2c";

/** Endpoint that reserves the one-shot CDN slot. */
export const UPLOAD_URL_ENDPOINT = "ilink/bot/getuploadurl";

/** `getuploadurl`'s `media_type` for a picture (2 = video, 3 = file, 4 = voice). */
export const UPLOAD_MEDIA_IMAGE = 1;

/** `item_list` entry type for an image (1 = text, 3 = voice, 4 = file, 5 = video). */
export const ITEM_IMAGE = 2;

/** Hex key plus the raw bytes, because two steps want different encodings of it. */
export interface MediaKey {
	key: Buffer;
	hex: string;
}

/**
 * A fresh 16-byte AES key.
 *
 * `random` exists so a test can pin the key; production always uses `randomBytes`.
 */
export function createMediaKey(random: () => Buffer = () => randomBytes(16)): MediaKey {
	const key = random();
	if (key.length !== 16) {
		throw new Error(`media key must be 16 bytes, got ${key.length}`);
	}
	return { key, hex: key.toString("hex") };
}

/** Random `filekey` the upload-url request and the CDN URL both carry. */
export function mediaFileKey(random: () => Buffer = () => randomBytes(16)): string {
	return random().toString("hex");
}

/**
 * Ciphertext length after AES-128-ECB with PKCS7 padding.
 *
 * `filesize` in the upload request must match what the CDN will receive, and
 * `mid_size` on the image item must match it too: one extra block whenever the
 * plaintext length is already a multiple of 16.
 */
export function mediaCipherSize(rawSize: number): number {
	if (!Number.isSafeInteger(rawSize) || rawSize < 0) {
		throw new Error(`invalid media size ${rawSize}`);
	}
	return Math.ceil((rawSize + 1) / 16) * 16;
}

/** Lower-case MD5 hex of the plaintext, as `rawfilemd5` wants it. */
export function rawFileMd5(bytes: Buffer): string {
	return createHash("md5").update(bytes).digest("hex");
}

/** The bytes that actually go to the CDN. */
export function encryptMedia(plaintext: Buffer, key: Buffer): Buffer {
	const cipher = createCipheriv("aes-128-ecb", key, null);
	return Buffer.concat([cipher.update(plaintext), cipher.final()]);
}

/**
 * The `aes_key` field of the image item: base64 of the key's *text*, not of the
 * key bytes. The receiving client base64-decodes this, then parses the result as hex.
 */
export function aesKeyForItem(hex: string): string {
	return Buffer.from(hex, "utf8").toString("base64");
}

export interface UploadUrlRequestInput {
	filekey: string;
	to: string;
	raw: Buffer;
	keyHex: string;
	/** `1` picture (default), `3` file. */
	mediaType?: number;
}

/** Body of `POST /ilink/bot/getuploadurl`. */
export function buildUploadUrlRequest(input: UploadUrlRequestInput): Record<string, unknown> {
	return {
		filekey: input.filekey,
		media_type: input.mediaType ?? UPLOAD_MEDIA_IMAGE,
		to_user_id: input.to,
		rawsize: input.raw.length,
		rawfilemd5: rawFileMd5(input.raw),
		filesize: mediaCipherSize(input.raw.length),
		no_need_thumb: true,
		aeskey: input.keyHex,
	};
}

/** `upload_param` from a `getuploadurl` reply, or `undefined` when the reply has none. */
export function readUploadParam(payload: unknown): string | undefined {
	if (typeof payload !== "object" || payload === null) return undefined;
	const value = (payload as Record<string, unknown>)["upload_param"];
	return typeof value === "string" && value !== "" ? value : undefined;
}

export interface UploadUrlInput {
	uploadParam: string;
	filekey: string;
	cdnBase?: string;
}

/** The one-shot URL the ciphertext is POSTed to. */
export function buildUploadUrl(input: UploadUrlInput): string {
	const base = (input.cdnBase ?? MEDIA_CDN_BASE).replace(/\/+$/, "");
	const query = `encrypted_query_param=${encodeURIComponent(input.uploadParam)}&filekey=${encodeURIComponent(input.filekey)}`;
	return `${base}/upload?${query}`;
}

export interface ImageItemInput {
	encryptQueryParam: string;
	aesKey: string;
	cipherSize: number;
}

/** `item_list` entry that makes the sent message a picture. */
export function buildImageItem(input: ImageItemInput): Record<string, unknown> {
	return {
		type: ITEM_IMAGE,
		image_item: {
			media: {
				encrypt_query_param: input.encryptQueryParam,
				aes_key: input.aesKey,
				encrypt_type: 1,
			},
			mid_size: input.cipherSize,
		},
	};
}

/** `media_type` of `getuploadurl` for a plain file. */
export const UPLOAD_MEDIA_FILE = 3;

/** `MessageItem.type` of a file. */
export const ITEM_FILE = 4;

export interface FileItemInput {
	encryptQueryParam: string;
	aesKey: string;
	fileName: string;
	size: number;
}

/** `item_list` entry that makes the sent message a file. */
export function buildFileItem(input: FileItemInput): Record<string, unknown> {
	return {
		type: ITEM_FILE,
		file_item: {
			media: {
				encrypt_query_param: input.encryptQueryParam,
				aes_key: input.aesKey,
				encrypt_type: 1,
			},
			file_name: input.fileName,
			len: input.size,
		},
	};
}

export interface CdnUpload {
	url: string;
	body: Buffer;
	timeoutMs: number;
	fetchImpl?: typeof fetch;
}

/**
 * POST the ciphertext and return the `x-encrypted-param` response header.
 *
 * That header is the opaque `encrypt_query_param` the image item references; a
 * 2xx reply without it cannot be turned into a message, so it is an error, not a
 * fallback.
 */
export async function uploadMediaToCdn(upload: CdnUpload): Promise<string> {
	const fetchImpl = upload.fetchImpl ?? fetch;
	const abort = new AbortController();
	const timer = setTimeout(() => abort.abort(), upload.timeoutMs);
	try {
		const response = await fetchImpl(upload.url, {
			method: "POST",
			headers: { "Content-Type": "application/octet-stream" },
			body: upload.body,
			signal: abort.signal,
		});
		if (!response.ok) {
			const detail = (await response.text()).slice(0, 200);
			throw new Error(`CDN upload HTTP ${response.status}: ${detail}`);
		}
		const param = response.headers.get("x-encrypted-param");
		if (param === null || param === "") {
			throw new Error("CDN upload returned no x-encrypted-param header");
		}
		return param;
	} finally {
		clearTimeout(timer);
	}
}

/** CDN path that serves the ciphertext an `encrypt_query_param` points at. */
export const MEDIA_DOWNLOAD_PATH = "download";

/** Download URL for a media item's `encrypt_query_param`. */
export function mediaDownloadUrl(input: { encryptedQueryParam: string; cdnBase?: string }): string {
	const base = input.cdnBase ?? MEDIA_CDN_BASE;
	if (input.encryptedQueryParam === "") {
		throw new Error("media download needs an encrypt_query_param");
	}
	return `${base}/${MEDIA_DOWNLOAD_PATH}?encrypted_query_param=${encodeURIComponent(input.encryptedQueryParam)}`;
}

const HEX32 = /^[0-9a-fA-F]{32}$/;

/**
 * Turn a media item's key field into the 16 bytes AES expects.
 *
 * The field's encoding is not consistent across senders: plain base64 of the 16
 * raw bytes, base64 of the 32-character hex string, and (on images) a bare hex
 * string all appear in the wild. Trying base64 first then hex covers all three
 * without guessing from length alone.
 */
export function decodeMediaKey(encoded: string): Buffer {
	const trimmed = encoded.trim();
	if (trimmed === "") {
		throw new Error("media key is empty");
	}
	const base64 = Buffer.from(trimmed, "base64");
	if (base64.length === 32) {
		const text = base64.toString("utf8");
		if (HEX32.test(text)) return Buffer.from(text, "hex");
	}
	if (base64.length === 16) return base64;
	if (HEX32.test(trimmed)) return Buffer.from(trimmed, "hex");
	throw new Error(`media key is not a 16-byte key: ${trimmed.slice(0, 8)}…`);
}

/** AES-128-ECB decrypt with PKCS7 padding, the inverse of `encryptMedia`. */
export function decryptMedia(ciphertext: Buffer, key: Buffer): Buffer {
	if (key.length !== 16) {
		throw new Error(`media key must be 16 bytes, got ${key.length}`);
	}
	const decipher = createDecipheriv("aes-128-ecb", key, null);
	return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
}

export interface CdnDownload {
	url: string;
	key: Buffer;
	timeoutMs: number;
	fetchImpl?: typeof fetch;
}

/** Fetch and decrypt one media blob. */
export async function downloadMedia(download: CdnDownload): Promise<Buffer> {
	const fetchImpl = download.fetchImpl ?? fetch;
	const abort = new AbortController();
	const timer = setTimeout(() => abort.abort(), download.timeoutMs);
	try {
		const response = await fetchImpl(download.url, { signal: abort.signal });
		if (!response.ok) {
			const detail = (await response.text()).slice(0, 200);
			throw new Error(`CDN download HTTP ${response.status}: ${detail}`);
		}
		return decryptMedia(Buffer.from(await response.arrayBuffer()), download.key);
	} finally {
		clearTimeout(timer);
	}
}
