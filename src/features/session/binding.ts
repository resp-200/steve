/**
 * Session bindings: which conversation a chat surface talks into.
 *
 * A chat address (`feishu:oc_xxx`, `wechat:wxid_yyy`) is a *surface*, not a
 * session. Until this module existed the two were the same thing — the stream
 * id was hashed from the chat id — so "start a new conversation" could only
 * ever mean "pretend for one message", and there was no way to point two
 * channels at one conversation.
 *
 * A binding is the missing indirection: surface -> stream id, written down in
 * `~/.steve/bindings.json` so it survives restarts. `/new` mints a stream and
 * rebinds; `/resume` rebinds to an older one; the console edits the same file.
 * Two surfaces bound to one stream share the conversation and its context.
 *
 * Nothing here knows about chat clients or the worker: this file only parses,
 * reads, writes and validates, which keeps it testable without a server.
 */
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { steveHomeDir } from "../../model/config.js";

/** `~/.steve/bindings.json`, beside `admin.json` and `reminders.json`. */
export const BINDINGS_FILE = "bindings.json";

/** Channels a person can talk through. `console` streams are sessions already. */
export type BindingChannel = "feishu" | "wechat";

export const BINDING_CHANNELS: readonly BindingChannel[] = ["feishu", "wechat"];

/** Stream ids are `[A-Za-z0-9_-]`, matching what the stream log accepts. */
const SAFE_STREAM = /^[A-Za-z0-9_-]{1,128}$/;

/** Chat keys are opaque platform ids; refuse anything with whitespace. */
const SAFE_KEY = /^\S{1,200}$/;

/** One conversation, and where it currently points. */
export interface SessionBinding {
	/** `feishu:oc_xxx` — stable key used by the file and the admin page. */
	surface: string;
	channel: BindingChannel;
	key: string;
	streamId: string;
	updatedAt: number;
}

export interface SessionBindings {
	/** Absolute path of the file this instance reads and writes. */
	readonly file: string;
	list(): SessionBinding[];
	get(surface: string): SessionBinding | undefined;
	streamFor(surface: string): string | undefined;
	bind(surface: string, streamId: string): Promise<SessionBinding>;
	unbind(surface: string): Promise<boolean>;
	reload(): Promise<void>;
}

export function isBindingChannel(value: unknown): value is BindingChannel {
	return value === "feishu" || value === "wechat";
}

/** `feishu` + `oc_xxx` -> `feishu:oc_xxx`; `undefined` when either part is unusable. */
export function surfaceFor(channel: BindingChannel, key: string): string | undefined {
	if (!isBindingChannel(channel)) return undefined;
	if (!SAFE_KEY.test(key)) return undefined;
	return `${channel}:${key}`;
}

/** Splits a surface back into its parts; `undefined` for anything malformed. */
export function parseSurface(surface: string): { channel: BindingChannel; key: string } | undefined {
	const separator = surface.indexOf(":");
	if (separator <= 0) return undefined;
	const channel = surface.slice(0, separator);
	const key = surface.slice(separator + 1);
	if (!isBindingChannel(channel) || !SAFE_KEY.test(key)) return undefined;
	return { channel, key };
}

/** Whether a string can be a stream id (existing or about to be created). */
export function isBindableStream(streamId: string): boolean {
	return SAFE_STREAM.test(streamId);
}

interface StoredBinding {
	streamId: string;
	updatedAt: number;
}

interface StoredFile {
	version: 1;
	bindings: Record<string, StoredBinding>;
}

function isStoredBinding(value: unknown): value is StoredBinding {
	if (value === null || typeof value !== "object") return false;
	const record = value as Record<string, unknown>;
	return typeof record.streamId === "string" && SAFE_STREAM.test(record.streamId) && typeof record.updatedAt === "number";
}

/**
 * Opens the binding file and keeps it in memory.
 *
 * A missing or damaged file is an empty set of bindings, not a startup failure:
 * losing a binding only means the chat falls back to its hashed stream, which
 * is exactly what older versions did.
 */
export async function openSessionBindings(options: { home?: string } = {}): Promise<SessionBindings> {
	const home = options.home ?? steveHomeDir();
	const file = join(home, BINDINGS_FILE);
	const bindings = new Map<string, SessionBinding>();

	const load = async (): Promise<void> => {
		bindings.clear();
		let raw: string;
		try {
			raw = await readFile(file, "utf8");
		} catch {
			return;
		}
		let parsed: unknown;
		try {
			parsed = JSON.parse(raw);
		} catch {
			return;
		}
		const stored = (parsed as { bindings?: unknown }).bindings;
		if (stored === null || typeof stored !== "object") return;
		for (const [surface, value] of Object.entries(stored as Record<string, unknown>)) {
			const parts = parseSurface(surface);
			if (parts === undefined || !isStoredBinding(value)) continue;
			bindings.set(surface, { surface, channel: parts.channel, key: parts.key, streamId: value.streamId, updatedAt: value.updatedAt });
		}
	};

	const persist = async (): Promise<void> => {
		const stored: StoredFile = { version: 1, bindings: {} };
		for (const binding of bindings.values()) {
			stored.bindings[binding.surface] = { streamId: binding.streamId, updatedAt: binding.updatedAt };
		}
		await mkdir(home, { recursive: true });
		const temporary = `${file}.${process.pid}.tmp`;
		await writeFile(temporary, `${JSON.stringify(stored, null, 2)}\n`, "utf8");
		await rename(temporary, file);
	};

	await load();

	return {
		file,
		list: () => [...bindings.values()].sort((left, right) => right.updatedAt - left.updatedAt),
		get: (surface) => bindings.get(surface),
		streamFor: (surface) => bindings.get(surface)?.streamId,
		async bind(surface, streamId) {
			if (parseSurface(surface) === undefined) throw new Error(`not a chat surface: ${surface}`);
			if (!SAFE_STREAM.test(streamId)) throw new Error(`not a stream id: ${streamId}`);
			const parts = parseSurface(surface) as { channel: BindingChannel; key: string };
			const binding: SessionBinding = { surface, channel: parts.channel, key: parts.key, streamId, updatedAt: Date.now() };
			bindings.set(surface, binding);
			await persist();
			return binding;
		},
		async unbind(surface) {
			const removed = bindings.delete(surface);
			if (removed) await persist();
			return removed;
		},
		reload: load,
	};
}
