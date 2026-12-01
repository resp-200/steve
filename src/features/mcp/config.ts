/**
 * Reads and writes `~/.steve/mcp.json` — the file the `mcp-config` plugin loads.
 *
 * The console edits MCP servers the same way the person edits them by hand: as
 * JSON on disk, in one place. Keeping the file the single source of truth is what
 * lets the two agree — there is no second store to drift, and a hand edit is
 * picked up by the same reload path as a console save.
 *
 * Two rules are inherited from the plugin and enforced here as well, so that what
 * the console accepts and what the service loads cannot differ:
 *
 *   1. **No `${ENV}` interpolation** — a value is literal text. Keys live in this
 *      file (under the user's home), which is what makes that safe.
 *   2. **A bad entry is skipped, never fatal** — one typo must not keep the other
 *      servers from loading.
 */
import { readFileSync } from "node:fs";
import { mkdir, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { steveHomeDir } from "../../model/config.js";
import type { McpServerLike } from "./client.js";

/** The one config file. Exported so the console can tell the user which file it edits. */
export function mcpConfigPath(): string {
	return join(steveHomeDir(), "mcp.json");
}

/** One server as the file stores it (the Claude Desktop / Cursor shape). */
export interface McpFileEntry {
	command?: string;
	args?: string[];
	env?: Record<string, string>;
	timeoutMs?: number;
	type?: string;
}

/** What the console shows: the file's entries plus what could not be read. */
export interface McpConfigSnapshot {
	/** Every usable entry, in file order. */
	servers: { name: string; entry: McpFileEntry }[];
	/** Entries that were present but unusable, with the reason. */
	problems: string[];
	/** The raw JSON text, so a client can round-trip fields this module does not model. */
	raw: Record<string, unknown>;
	file: string;
}

const INTERPOLATION = /\$\{[^}]+\}/;

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

function describe(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

/**
 * Validates one entry. Returns the cleaned entry, or a reason it cannot be used.
 * Mirrors the plugin's `toServer` on purpose: the console must not save something
 * the service will then refuse to load.
 */
export function coerceMcpEntry(raw: unknown): { entry: McpFileEntry } | { problem: string } {
	if (!isObject(raw)) return { problem: "expected an object" };
	const type = typeof raw.type === "string" ? raw.type : undefined;
	const command = typeof raw.command === "string" ? raw.command.trim() : "";
	if (!command && (type === undefined || type === "stdio")) return { problem: `missing "command"` };

	const entry: McpFileEntry = {};
	if (type !== undefined) entry.type = type;
	if (command !== "") entry.command = command;

	if (raw.args !== undefined) {
		if (!Array.isArray(raw.args) || raw.args.some((value) => typeof value !== "string")) {
			return { problem: `"args" must be an array of strings` };
		}
		entry.args = raw.args as string[];
	}

	if (raw.env !== undefined) {
		if (!isObject(raw.env)) return { problem: `"env" must be an object` };
		const env: Record<string, string> = {};
		for (const [key, value] of Object.entries(raw.env)) {
			if (typeof value !== "string" && typeof value !== "number" && typeof value !== "boolean") {
				return { problem: `env ${key} must be a string` };
			}
			if (INTERPOLATION.test(String(value))) {
				// Saved literally: say so rather than silently storing something the
				// user will read as a variable reference.
				return { problem: `env ${key} looks like \${...} — interpolation is not supported, write the value itself` };
			}
			env[key] = String(value);
		}
		entry.env = env;
	}

	if (raw.timeoutMs !== undefined) {
		const timeoutMs = raw.timeoutMs;
		if (typeof timeoutMs !== "number" || !Number.isFinite(timeoutMs) || timeoutMs <= 0) {
			return { problem: `"timeoutMs" must be a positive number` };
		}
		entry.timeoutMs = timeoutMs;
	}

	return { entry };
}

/**
 * Reads the file. A missing file is not a problem — it is the normal first state —
 * but a malformed one is reported rather than thrown: the console has to be able
 * to show "your file is broken" and offer to fix it.
 */
export function readMcpConfig(): McpConfigSnapshot {
	const file = mcpConfigPath();
	let text: string;
	try {
		text = readFileSync(file, "utf8");
	} catch (error) {
		const code = (error as NodeJS.ErrnoException).code;
		if (code === "ENOENT") return { servers: [], problems: [], raw: { mcpServers: {} }, file };
		return { servers: [], problems: [`could not read ${file}: ${describe(error)}`], raw: { mcpServers: {} }, file };
	}

	let parsed: unknown;
	try {
		parsed = JSON.parse(text);
	} catch (error) {
		return { servers: [], problems: [`${file} is not valid JSON: ${describe(error)}`], raw: { mcpServers: {} }, file };
	}
	if (!isObject(parsed)) return { servers: [], problems: [`${file} must contain a JSON object`], raw: { mcpServers: {} }, file };

	const declared = parsed.mcpServers;
	if (declared !== undefined && !isObject(declared)) {
		return { servers: [], problems: [`${file}: "mcpServers" must be an object`], raw: parsed, file };
	}

	const servers: { name: string; entry: McpFileEntry }[] = [];
	const problems: string[] = [];
	for (const [name, value] of Object.entries(isObject(declared) ? declared : {})) {
		const trimmed = name.trim();
		if (trimmed === "") {
			problems.push(`a server has an empty name`);
			continue;
		}
		const coerced = coerceMcpEntry(value);
		if ("problem" in coerced) {
			problems.push(`${trimmed}: ${coerced.problem}`);
			continue;
		}
		servers.push({ name: trimmed, entry: coerced.entry });
	}
	return { servers, problems, raw: parsed, file };
}

/**
 * Writes the servers back, preserving every unrelated key in the file (a `"//"`
 * comment, a `type` this version does not model). Atomic: a crash mid-write leaves
 * the old file, not half of the new one.
 */
export async function writeMcpConfig(servers: readonly { name: string; entry: McpFileEntry }[], raw: Record<string, unknown> = {}): Promise<void> {
	const mcpServers: Record<string, McpFileEntry> = {};
	for (const server of servers) mcpServers[server.name] = server.entry;
	const body = { ...raw, mcpServers };
	const file = mcpConfigPath();
	await mkdir(dirname(file), { recursive: true });
	const temporary = `${file}.${process.pid}.tmp`;
	await writeFile(temporary, `${JSON.stringify(body, null, 2)}\n`, "utf8");
	await rename(temporary, file);
}

/** One entry as the console sends it: the same shape inside the form. */
export function normalizeMcpName(name: string): string {
	return name.trim();
}

/**
 * The file's entries as connect-ready specs for `connectMcpServers`.
 *
 * A single place that maps `{ "name": { command, args, env } }` onto the shape
 * the manager takes, so the plugin's startup load and the console's hot reload
 * cannot drift apart.
 */
export function specsFromConfig(snapshot: McpConfigSnapshot, source: McpServerLikeSource = "global"): McpServerLike[] {
	return snapshot.servers.map(({ name, entry }) => ({
		name,
		source,
		...(entry.type !== undefined ? { type: entry.type } : {}),
		...(entry.command !== undefined ? { command: entry.command } : {}),
		...(entry.args !== undefined ? { args: entry.args } : {}),
		...(entry.env !== undefined ? { env: Object.entries(entry.env).map(([key, value]) => ({ name: key, value })) } : {}),
		...(entry.timeoutMs !== undefined ? { timeoutMs: entry.timeoutMs } : {}),
	}));
}

type McpServerLikeSource = NonNullable<McpServerLike["source"]>;
