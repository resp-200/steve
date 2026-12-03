/**
 * Which streams a chat has talked into, remembered across restarts.
 *
 * A binding says where a chat points *now* (`~/.steve/bindings.json`). `/new`
 * moves that pointer, and the old conversation then has no address the console
 * can offer — unless somewhere kept a list of where the chat has been. That is
 * this file: a small, append-mostly log of `(channel, key, streamId)` pairs so
 * "open yesterday's WeChat conversation" stays one click.
 *
 * Nothing here drives a run. It is a reading aid, so a write failure is
 * swallowed: losing a picker entry is annoying, but failing a person's message
 * over maintenance metadata would be worse.
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { BindingChannel } from "../session/binding.js";

/** `~/.steve/stream-history.json`, beside `bindings.json` and `admin.json`. */
export const STREAM_HISTORY_FILE = "stream-history.json";

/** Old streams fall off the end; the console only ever shows a recent window. */
const MAX_ENTRIES = 200;

const VERSION = 1;

/** Stream ids are `[A-Za-z0-9_-]`, the same shape the stream log accepts. */
const SAFE_STREAM = /^[A-Za-z0-9_-]{1,128}$/;

/** Chat keys are opaque platform ids; refuse anything with whitespace. */
const SAFE_KEY = /^\S{1,200}$/;

/** One place a chat has talked into, and when it did. */
export interface StreamHistoryEntry {
	channel: BindingChannel;
	key: string;
	streamId: string;
	/** A readable name for the picker ("微信 o9cq80wu…"), when the caller has one. */
	label?: string;
	at: number;
}

export interface StreamHistoryOptions {
	/** How many entries to keep (tests use a small cap). */
	max?: number;
}

export interface StreamHistory {
	/** Absolute path of the file this instance reads and writes. */
	readonly file: string;
	remember(entry: { channel: BindingChannel; key: string; streamId: string; label?: string; at?: number }): void;
	/** Newest first. */
	list(): StreamHistoryEntry[];
}

function isValidEntry(value: unknown): value is StreamHistoryEntry {
	if (value === null || typeof value !== "object") return false;
	const entry = value as Partial<StreamHistoryEntry>;
	if (entry.channel !== "feishu" && entry.channel !== "wechat") return false;
	if (typeof entry.key !== "string" || !SAFE_KEY.test(entry.key)) return false;
	if (typeof entry.streamId !== "string" || !SAFE_STREAM.test(entry.streamId)) return false;
	if (typeof entry.at !== "number" || !Number.isFinite(entry.at)) return false;
	return true;
}

function read(file: string): StreamHistoryEntry[] {
	try {
		const parsed = JSON.parse(readFileSync(file, "utf8")) as { entries?: unknown };
		if (!Array.isArray(parsed.entries)) return [];
		return parsed.entries.filter(isValidEntry).sort((left, right) => right.at - left.at);
	} catch {
		// Missing or unreadable: an empty history is a valid state.
		return [];
	}
}

export function createStreamHistory(file: string, options: StreamHistoryOptions = {}): StreamHistory {
	const max = options.max ?? MAX_ENTRIES;
	let entries = read(file);

	const persist = (): void => {
		const temporary = `${file}.tmp`;
		try {
			mkdirSync(dirname(file), { recursive: true });
			writeFileSync(temporary, `${JSON.stringify({ version: VERSION, entries }, null, 2)}\n`, { mode: 0o600 });
			renameSync(temporary, file);
		} catch {
			// A picker entry is not worth failing a message over.
		}
	};

	return {
		file,
		remember(input) {
			const entry: StreamHistoryEntry = {
				channel: input.channel,
				key: input.key,
				streamId: input.streamId,
				...(input.label !== undefined && input.label !== "" ? { label: input.label } : {}),
				at: input.at ?? Date.now(),
			};
			if (!isValidEntry(entry)) return;
			const existing = entries.find(
				(item) => item.channel === entry.channel && item.key === entry.key && item.streamId === entry.streamId,
			);
			if (existing !== undefined) {
				existing.at = entry.at;
				if (entry.label !== undefined) existing.label = entry.label;
			} else {
				entries.unshift(entry);
			}
			entries.sort((left, right) => right.at - left.at);
			entries = entries.slice(0, max);
			persist();
		},
		list() {
			return entries.map((entry) => ({ ...entry }));
		},
	};
}
