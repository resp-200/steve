/**
 * Housekeeping for files received from chat channels.
 *
 * Inbound attachments are copied into `<workspace>/.steve-inbox/<channel>/<date>/`
 * so the agent's file tools — which are rooted at the workspace — can open them.
 * Nothing ever deletes them on its own, so a chat used for a few weeks turns into
 * gigabytes of stale PDFs that also show up in `glob`/`grep`.
 *
 * The sweep is deliberately simple: one directory walk every few hours, `stat`
 * per file, delete what is past its age. No watcher, no queue, no per-message
 * bookkeeping — the cost is proportional to the files received, not to runs.
 */
import { readdirSync, rmdirSync, statSync, unlinkSync } from "node:fs";
import { join } from "node:path";

/** Two weeks of received files is plenty; older ones are the user's backup's job. */
export const INBOX_MAX_AGE_MS = 14 * 24 * 60 * 60 * 1_000;

/** Six hours between sweeps: frequent enough to keep the folder small, rare enough to be free. */
export const INBOX_SWEEP_INTERVAL_MS = 6 * 60 * 60 * 1_000;

export interface InboxSweep {
	/** Files removed. */
	files: number;
	/** Bytes removed, as reported by `stat` before deletion. */
	bytes: number;
	/** Date directories removed because they became empty. */
	directories: number;
}

/**
 * Deletes files under `root` older than `maxAgeMs`.
 *
 * Errors are swallowed per entry: a file another process holds open, or one that
 * vanished between `readdir` and `unlink`, must not abort the sweep or the
 * process. A missing `root` is normal (no attachment has arrived yet).
 */
export function pruneInbox(root: string, options: { maxAgeMs?: number; now?: number } = {}): InboxSweep {
	const maxAgeMs = options.maxAgeMs ?? INBOX_MAX_AGE_MS;
	const now = options.now ?? Date.now();
	const result: InboxSweep = { files: 0, bytes: 0, directories: 0 };

	const walk = (directory: string): boolean => {
		let entries: import("node:fs").Dirent[];
		try {
			entries = readdirSync(directory, { withFileTypes: true });
		} catch {
			// Not a directory we can read: leave it and whatever is inside alone.
			return true;
		}
		let kept = 0;
		for (const entry of entries) {
			const path = join(directory, entry.name);
			if (entry.isDirectory()) {
				if (walk(path)) kept += 1;
				continue;
			}
			if (!entry.isFile()) {
				kept += 1;
				continue;
			}
			try {
				const stat = statSync(path);
				if (now - stat.mtimeMs > maxAgeMs) {
					unlinkSync(path);
					result.files += 1;
					result.bytes += stat.size;
					continue;
				}
			} catch {
				// A file we cannot stat is left alone; it may be mid-download.
			}
			kept += 1;
		}
		if (kept === 0 && directory !== root) {
			try {
				rmdirSync(directory);
				result.directories += 1;
				return false;
			} catch {
				// Not empty after all (a concurrent write) — leave it.
			}
			return true;
		}
		return true;
	};

	walk(root);
	return result;
}

/**
 * Runs one sweep now and then every `intervalMs`, returning a stop function.
 *
 * The first sweep is deferred a few seconds so startup is not competing with
 * chat login and the first answer for the disk.
 */
export function startInboxJanitor(options: {
	root: string;
	maxAgeMs?: number;
	intervalMs?: number;
	onSweep?: (sweep: InboxSweep) => void;
}): () => void {
	const maxAgeMs = options.maxAgeMs ?? INBOX_MAX_AGE_MS;
	const intervalMs = options.intervalMs ?? INBOX_SWEEP_INTERVAL_MS;
	const sweep = (): void => {
		const result = pruneInbox(options.root, { maxAgeMs });
		if (result.files > 0) options.onSweep?.(result);
	};
	const first = setTimeout(sweep, 10_000);
	first.unref?.();
	const timer = setInterval(sweep, intervalMs);
	timer.unref?.();
	return () => {
		clearTimeout(first);
		clearInterval(timer);
	};
}
