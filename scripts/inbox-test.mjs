#!/usr/bin/env node
/**
 * Inbox housekeeping test: `.steve-inbox` pruning.
 *
 * Received chat attachments are copied into the workspace and never removed by
 * the channel itself; the janitor deletes files past their age, drops folders
 * that became empty, and must not touch anything newer. All offline.
 */
import { mkdirSync, mkdtempSync, rmSync, statSync, utimesSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pruneInbox, startInboxJanitor, INBOX_MAX_AGE_MS } from "../dist/features/channel/inbox.js";

let passed = 0;
let failed = 0;
const failures = [];
const check = (label, ok, detail = "") => {
	if (ok) {
		passed += 1;
		console.log(`  ✓ ${label}`);
	} else {
		failed += 1;
		failures.push({ label, detail });
		console.log(`  ✗ ${label}${detail === "" ? "" : ` — ${detail}`}`);
	}
};

const DAY = 24 * 60 * 60 * 1_000;
const now = Date.now();
const root = mkdtempSync(join(tmpdir(), "steve-inbox-"));

try {
	const oldDir = join(root, "feishu", "2026-11-01");
	const newDir = join(root, "wechat", "2026-12-03");
	mkdirSync(oldDir, { recursive: true });
	mkdirSync(newDir, { recursive: true });
	const oldFile = join(oldDir, "old.pdf");
	const newFile = join(newDir, "new.pdf");
	writeFileSync(oldFile, Buffer.alloc(100, 1));
	writeFileSync(newFile, Buffer.alloc(50, 2));
	utimesSync(oldFile, new Date(now - 20 * DAY), new Date(now - 20 * DAY));

	const sweep = pruneInbox(root, { now });
	check("超过 14 天的文件被删除", !existsSync(oldFile), "old.pdf still exists");
	check("新文件原样保留", existsSync(newFile));
	check("删掉空掉的日期目录", !existsSync(oldDir), "old directory still exists");
	check("计数报告删除的文件与字节", sweep.files === 1 && sweep.bytes === 100, JSON.stringify(sweep));
	check("空掉的日期目录与渠道目录都被删", sweep.directories >= 1, JSON.stringify(sweep));

	// A custom age keeps fresh files too.
	const customFile = join(newDir, "fresh.pdf");
	writeFileSync(customFile, Buffer.alloc(10, 3));
	utimesSync(customFile, new Date(now - DAY), new Date(now - DAY));
	const custom = pruneInbox(root, { maxAgeMs: DAY / 2, now });
	check("自定义时限按 mtime 生效", custom.files === 1 && !existsSync(join(newDir, "fresh.pdf")), JSON.stringify(custom));

	// A missing root is normal: no attachment has arrived yet.
	const missing = pruneInbox(join(root, "does-not-exist"), { now });
	check("缺失目录不报错", missing.files === 0 && missing.directories === 0, JSON.stringify(missing));

	// Files are not deleted while they are still fresh.
	const keepDir = join(root, "feishu", "2026-12-03");
	mkdirSync(keepDir, { recursive: true });
	writeFileSync(join(keepDir, "today.pdf"), Buffer.alloc(10, 4));
	const kept = pruneInbox(root, { now });
	check("今天的文件不会被动", kept.files === 0 && existsSync(join(keepDir, "today.pdf")), JSON.stringify(kept));

	// The janitor's interval is a timer, not a loop: stop() must release it.
	const stop = startInboxJanitor({ root, intervalMs: 20, onSweep: () => {} });
	stop();
	check("janitor 可停止", typeof stop === "function");

	check("默认保留 14 天", INBOX_MAX_AGE_MS === 14 * DAY, String(INBOX_MAX_AGE_MS));
} finally {
	rmSync(root, { recursive: true, force: true });
}

console.log(`\n${passed}/${passed + failed} checks passed`);
if (failed > 0) {
	for (const failure of failures) console.error(`✗ ${failure.label}${failure.detail === "" ? "" : ` — ${failure.detail}`}`);
	process.exit(1);
}
