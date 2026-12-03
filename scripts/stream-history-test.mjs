#!/usr/bin/env node
// Verifies the channel stream history (the trace page's "which conversation was
// this chat talking to" picker):
//
//   A. remember: the record lands on disk with the shape the page reads
//   B. de-duplication: the same chat pointed at the same stream again only
//      refreshes the timestamp, and moves the entry to the front
//   C. one chat, two streams: `/new` leaving a conversation behind must keep
//      the old one available, not replace it
//   D. trimming: the list is capped, oldest first
//   E. reload: a fresh instance reads back what the previous one wrote, and
//      junk lines are ignored instead of throwing
//
//   npm run build && node scripts/stream-history-test.mjs
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { STREAM_HISTORY_FILE, createStreamHistory } from "../dist/features/channel/stream-history.js";

const checks = [];
const check = (name, passed, detail = "") => {
	checks.push({ name, passed });
	process.stderr.write(`  ${passed ? "✓" : "✗"} ${name}${passed || !detail ? "" : ` — ${detail}`}\n`);
};

const home = mkdtempSync(join(tmpdir(), "steve-history-"));

/* ---------- A. what remember writes ---------- */

const file = join(home, STREAM_HISTORY_FILE);
const history = createStreamHistory(file);
check("一开始是空的", history.list().length === 0);
history.remember({ channel: "feishu", key: "ou_alice", streamId: "stream-a", label: "飞书 Alice", at: 1000 });
check("记住一条", history.list().length === 1);
const first = history.list()[0];
check(
	"字段齐全",
	first.channel === "feishu" && first.key === "ou_alice" && first.streamId === "stream-a" && first.label === "飞书 Alice" && first.at === 1000,
	JSON.stringify(first),
);
const onDisk = JSON.parse(readFileSync(file, "utf8"));
check("落盘格式带版本号", onDisk.version === 1 && Array.isArray(onDisk.entries) && onDisk.entries.length === 1, JSON.stringify(onDisk));

/* ---------- B. same chat, same stream: refresh, do not duplicate ---------- */

history.remember({ channel: "feishu", key: "ou_alice", streamId: "stream-a", label: "飞书 Alice", at: 2000 });
check("同一条不重复", history.list().length === 1);
check("时间被刷新", history.list()[0].at === 2000);

/* ---------- C. `/new`: the old conversation stays ---------- */

history.remember({ channel: "wechat", key: "o9cq", streamId: "stream-b", at: 1500 });
history.remember({ channel: "wechat", key: "o9cq", streamId: "stream-c", at: 3000 });
const wechat = history.list().filter((entry) => entry.channel === "wechat");
check("换过的会话都留着", wechat.length === 2, JSON.stringify(wechat));
check("同一对话的两个会话都在", wechat.some((entry) => entry.streamId === "stream-b") && wechat.some((entry) => entry.streamId === "stream-c"));
check("列表按时间倒序", history.list().every((entry, index) => index === 0 || history.list()[index - 1].at >= entry.at));
check("最新绑定的在最前", history.list()[0].streamId === "stream-c");

/* ---------- D. trimming ---------- */

const capped = createStreamHistory(join(home, "capped.json"), { max: 3 });
for (let index = 0; index < 6; index += 1) {
	capped.remember({ channel: "feishu", key: "chat-" + index, streamId: "s-" + index, at: 100 + index });
}
check("超出上限会裁掉", capped.list().length === 3, `got ${capped.list().length}`);
check("裁掉的是最旧的", capped.list().every((entry) => entry.streamId === "s-5" || entry.streamId === "s-4" || entry.streamId === "s-3"));

/* ---------- E. reload and junk ---------- */

const reloaded = createStreamHistory(file);
check("重启后还读得回来", reloaded.list().length === 3, `got ${reloaded.list().length}`);
check("读回来的还是同样的会话", reloaded.list().some((entry) => entry.streamId === "stream-b"));
check("丢弃不认识的渠道", createStreamHistory(join(home, "junk.json")).list().length === 0);
writeFileSync(join(home, "junk.json"), JSON.stringify({ version: 1, entries: [{ channel: "sms", key: "x", streamId: "s" }, { channel: "feishu", key: "ok", streamId: "good", at: 5 }, { nope: true }] }));
const junk = createStreamHistory(join(home, "junk.json"));
check("坏条目被忽略，好条目留下", junk.list().length === 1 && junk.list()[0].streamId === "good", JSON.stringify(junk.list()));
writeFileSync(join(home, "junk.json"), "not json");
check("文件坏了也不抛异常", createStreamHistory(join(home, "junk.json")).list().length === 0);
check("非法 streamId 不写", (() => {
	const temp = createStreamHistory(join(home, "temp.json"));
	temp.remember({ channel: "feishu", key: "k", streamId: "bad id!" });
	temp.remember({ channel: "feishu", key: "k", streamId: "ok", at: 1 });
	return temp.list().length === 1;
})());

rmSync(home, { recursive: true, force: true });

/* ---------- report ---------- */

const failed = checks.filter((item) => !item.passed);
process.stderr.write(`\n${checks.length - failed.length}/${checks.length} 通过\n`);
if (failed.length > 0) {
	process.stderr.write("失败：\n" + failed.map((item) => "  - " + item.name).join("\n") + "\n");
	process.exit(1);
}
