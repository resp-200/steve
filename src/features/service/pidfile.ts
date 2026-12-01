/**
 * Where a background service keeps its pidfile and how it is stopped — the two
 * platform-sensitive facts every entry point shares.
 *
 * `steve serve` (through `steve-serve`) writes the file on boot, `steve start`
 * and `steve stop` read it, and the admin console's restart button uses the same
 * header, so a service started any way is found the same way.
 */
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { steveHomeDir } from "../../model/config.js";

/** Directory `steve start` puts the pidfile in; also where its logs land by default. */
export function serviceDir(): string {
	return join(steveHomeDir(), "run");
}

/**
 * One pidfile per port: two services on 8892 and 9000 are two different things,
 * and `steve stop --port 9000` must not take down the other one.
 */
export function servicePidFile(port: number): string {
	return join(serviceDir(), `steve-${port}.pid`);
}

/** Default port of `steve serve`, shared so the CLI and the entry cannot drift. */
export const SERVE_DEFAULT_PORT = 8892;

/**
 * The header written into the pidfile. It records *how* the process runs, so a
 * restart can reproduce it instead of guessing:
 *
 *   supervisord  started as a background service; exit 75 means "restart me"
 *   managed      started by a supervisor (`steve-serve --supervised`)
 *   manual       someone ran `steve-serve` in a terminal
 */
export interface ServiceRecord {
	pid: number;
	port: number;
	host: string;
	mode: "supervisord" | "managed" | "manual";
	cwd: string;
	/** Wall clock, for "started 3 minutes ago" style messages. */
	startedAt: number;
}

/** `#steve-serve {}` — a single comment line, so a plain `cat` stays readable. */
const RECORD_PREFIX = "#steve-serve ";

export function formatServiceRecord(record: ServiceRecord): string {
	return `${RECORD_PREFIX}${JSON.stringify(record)}\n${record.pid}\n`;
}

/** Reads a pidfile; accepts both the record format and a bare pid. */
export function readServiceRecord(file: string): { pid: number; record?: ServiceRecord } | undefined {
	let text: string;
	try {
		text = readFileSync(file, "utf8");
	} catch {
		return undefined;
	}
	let record: ServiceRecord | undefined;
	for (const line of text.split(/\r?\n/)) {
		if (!line.startsWith(RECORD_PREFIX)) continue;
		try {
			const parsed = JSON.parse(line.slice(RECORD_PREFIX.length)) as ServiceRecord;
			if (Number.isInteger(parsed.pid) && parsed.pid > 0) record = parsed;
		} catch {
			/* a damaged header is not fatal: the pid line below still counts */
		}
	}
	const pid = record?.pid ?? Number.parseInt(text.split(/\r?\n/).find((line) => /^\d+$/.test(line.trim()))?.trim() ?? "", 10);
	if (!Number.isInteger(pid) || pid <= 0) return undefined;
	return record === undefined ? { pid } : { pid, record };
}

/**
 * True when `pid` is running. Asking the OS is the only honest answer: a stale
 * pidfile from a crash describes a process that is gone, or worse, a pid that
 * now belongs to something else entirely.
 */
export function isProcessAlive(pid: number): boolean {
	if (!Number.isInteger(pid) || pid <= 0) return false;
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		// Windows reports EPERM for processes owned by someone else: still alive.
		return (error as NodeJS.ErrnoException | undefined)?.code === "EPERM";
	}
}

/**
 * Asks a process to stop.
 *
 * On POSIX this is SIGTERM, which `steve-serve` handles by shutting down
 * gracefully (closing streams, draining the worker, stopping MCP servers). On
 * Windows there is no deliverable SIGTERM — `process.kill` terminates — and it
 * leaves the children of the service (MCP servers, tool processes) behind, so
 * `taskkill /T` walks the tree instead.
 */
export function stopProcess(pid: number): void {
	if (process.platform === "win32") {
		spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
		return;
	}
	process.kill(pid, "SIGTERM");
}
