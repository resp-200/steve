#!/usr/bin/env node
/**
 * 一键回归 —— README「约定与规范 / 测试」里那张表的可执行版本。
 *
 *   npm run verify              # 全部（含 headless 浏览器测试）
 *   npm run verify -- --fast    # 跳过浏览器测试（不需要 Chrome）
 *
 * 顺序固定：类型 → 构建 → 架构契约 → UI 同步 → 各能力测试（自带 mock + ACP server）→ 浏览器端到端。
 * 需要外部服务的只有浏览器测试，所以这里统一负责起停（mock 8899 / ACP 8890）。
 */
import { spawn, spawnSync } from "node:child_process";
import { closeSync, mkdtempSync, openSync, readFileSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const MOCK_PORT = 8899;
const ACP_PORT = 8890;
const fast = process.argv.includes("--fast");

const results = [];
const children = [];

const IS_WINDOWS = process.platform === "win32";

/**
 * npm ships as a shell script (`npm`) and a batch file (`npm.cmd`), and Windows
 * `spawn` does not consult PATHEXT — so the command has to be spelled out there.
 */
function executable(command) {
	return IS_WINDOWS && command === "npm" ? "npm.cmd" : command;
}

function run(label, command, args, options = {}) {
	const started = Date.now();
	const timeoutMs = options.timeoutMs ?? Number(process.env.STEVE_VERIFY_TIMEOUT ?? 420_000);
	// `npm.cmd` on Windows must be spawned through a shell: Node refuses to run
	// batch files directly since CVE-2024-27980.
	// The budget is per suite: a wedged process would otherwise hold the whole CI
	// job open until GitHub kills it hours later, with no clue which suite it was.
	// 输出写文件、不走管道：用例起的后台进程（mock/serve）会继承管道，它们不
	// 退出时 spawnSync 永远等不到 EOF，回归会无声地挂住（CI 上就这么挂过一次）。
	const scratch = join(
		tmpdir(),
		`steve-verify-${process.pid}-${started}-${Math.random().toString(36).slice(2, 8)}.log`,
	);
	// 先打一行再跑：万一整步被外部杀掉，日志里至少留下卡在哪一步。
	process.stdout.write(`\n› ${label} …\n`);
	const fd = openSync(scratch, "w");
	let child;
	let output = "";
	try {
		child = spawnSync(executable(command), args, {
			cwd: ROOT,
			stdio: ["ignore", fd, fd],
			timeout: timeoutMs,
			killSignal: "SIGTERM",
			...(IS_WINDOWS && command === "npm" ? { shell: true } : {}),
		});
	} finally {
		try {
			closeSync(fd);
		} catch {
			/* already closed */
		}
		output = readFileSync(scratch, "utf8");
		unlinkSync(scratch);
	}
	const timedOut = child?.error?.code === "ETIMEDOUT" || child?.signal === "SIGTERM";
	const summary = timedOut
		? `超时（${Math.round(timeoutMs / 1000)}s 未结束）`
		: (output.match(/^.*checks passed.*$/m)?.[0]?.trim() ?? "");
	const ok = !timedOut && child.status === 0;
	results.push({ label, ok, ms: Date.now() - started, summary: summary || (ok ? "" : "见下方输出") });
	console.log(`\n── ${label} ${"─".repeat(Math.max(0, 46 - label.length))}`);
	console.log(output.trimEnd() || "(无输出)");
	return ok;
}

/** 起一个后台进程（带 mock 环境变量，绝不落到真实网关）并等它听上端口。 */
async function boot(command, args, env) {
	children.push(spawn(command, args, { cwd: ROOT, stdio: "ignore", windowsHide: true, env: { ...process.env, ...env } }));
	await new Promise((resolve) => setTimeout(resolve, 1500));
}

/**
 * Windows 没有可发送的 SIGTERM（`kill` 就是强杀），而且强杀父进程带不走它起的
 * 子进程——mock/ACP server 会占着端口留下来，所以走 `taskkill /T`。
 */
function stopAll() {
	for (const child of children) {
		if (!child.pid) continue;
		try {
			if (IS_WINDOWS) spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore" });
			else child.kill("SIGTERM");
		} catch {
			/* 已经退出 */
		}
	}
}

/** 浏览器测试也走离线 mock：覆盖 .env，避免误用真实额度。 */
const mockEnv = {
	LLM_API_KEY: "mock",
	LLM_MODEL_ID: "mock",
	LLM_BASE_URL: `http://127.0.0.1:${MOCK_PORT}/anthropic`,
	// 隔离 ~/.steve（全局插件 / mcp.json / .env）：本机配置不该影响回归结果。
	// Windows 上 `os.homedir()` 读的是 USERPROFILE 而不是 HOME，所以两个都给。
	HOME: mkdtempSync(join(tmpdir(), "steve-verify-home-")),
	STEVE_HOME: mkdtempSync(join(tmpdir(), "steve-verify-home-")),
};

/* ------------------------------------------------------------------ */

run("类型检查", "npm", ["run", "typecheck"]);
run("构建", "npm", ["run", "build"]);
run("架构契约", "node", ["scripts/arch-test.mjs"]);
run("UI 内联客户端同步", "node", ["scripts/sync-ui-client.mjs", "--check"]);
run("配置（.env 链）", "node", ["scripts/config-test.mjs"]);
run("服务商请求头", "node", ["scripts/request-headers-test.mjs"]);
run("微信渠道（wechat）", "node", ["scripts/wechat-test.mjs"]);
run("渠道会话历史（stream history）", "node", ["scripts/stream-history-test.mjs"]);
run("收件目录清理（inbox）", "node", ["scripts/inbox-test.mjs"]);
run("本地工具", "node", ["scripts/local-tools-test.mjs"]);
run("网络工具", "node", ["scripts/web-tools-test.mjs"]);
run("插件", "node", ["scripts/plugin-test.mjs"]);
run("pi 扩展", "node", ["scripts/pi-extensions-test.mjs"]);
run("会话绑定", "node", ["scripts/bindings-test.mjs"]);
run("会话持久化", "node", ["scripts/session-test.mjs"]);
run("事件日志（stream-log + 兼容层）", "node", ["scripts/stream-log-test.mjs"]);
run("状态折叠（state-fold）", "node", ["scripts/state-fold-test.mjs"]);
run("上下文压缩（compaction）", "node", ["scripts/compaction-test.mjs"]);
run("触发器（trigger）", "node", ["scripts/trigger-test.mjs"]);
run("常驻服务（serve）", "node", ["scripts/serve-test.mjs"]);
run("后台服务启停（service）", "node", ["scripts/service-test.mjs"]);
run("模型配置热更新（live-config）", "node", ["scripts/live-config-test.mjs"]);
run("权限与审批（permission）", "node", ["scripts/permission-test.mjs"]);
run("飞书机器人（feishu）", "node", ["scripts/feishu-test.mjs"]);
run("系统提示词（prompt）", "node", ["scripts/prompt-test.mjs"]);
run("提示词热更新（prompt-hot）", "node", ["scripts/prompt-hot-test.mjs"]);
run("图片规则（image）", "node", ["scripts/image-test.mjs"]);
run("飞书卡片构建（feishu-card）", "node", ["scripts/feishu-card-test.mjs"]);
run("飞书卡片工具（feishu-card-tool）", "node", ["scripts/feishu-card-tool-test.mjs"]);
run("飞书消息格式（feishu-markdown）", "node", ["scripts/feishu-markdown-test.mjs"]);
run("管理后台（admin）", "node", ["scripts/admin-test.mjs"]);
run("事件投影（projection）", "node", ["scripts/projection-test.mjs"]);
run("环境快照（environment）", "node", ["scripts/environment-test.mjs"]);
run("运行执行器（worker）", "node", ["scripts/worker-test.mjs"]);
run("MCP", "node", ["scripts/mcp-test.mjs"]);
run("MCP 热加载（mcp-hot）", "node", ["scripts/mcp-hot-test.mjs"]);
run("技能（skill）", "node", ["scripts/skill-test.mjs"]);
run("定时提醒（reminder）", "node", ["scripts/reminder-test.mjs"]);
run("定时任务计划与执行记录（reminder plan）", "node", ["scripts/reminder-plan-test.mjs"]);
run("长期记忆（memory）", "node", ["scripts/memory-test.mjs"]);
run("执行轨迹（trace）", "node", ["scripts/trace-test.mjs"]);

if (!fast) {
	// The console path end to end: real browser, real serve process, no restart —
	// the scenario that used to break when settings were saved after boot.
	run("后台浏览器端到端（admin）", "node", ["scripts/admin-ui-test.mjs"]);

	console.log(`\n── 启动 mock(${MOCK_PORT}) + ACP(${ACP_PORT}) ${"─".repeat(12)}`);
	await boot(process.execPath, ["scripts/mock-server.mjs"], { MOCK_PORT: String(MOCK_PORT) });
	await boot(process.execPath, ["dist/protocols/acp/main.js", "--port", String(ACP_PORT), "--cors", "*"], mockEnv);
	try {
		const page = fileURLToPath(new URL("../test-acp-jsonrpc.html", import.meta.url));
		run("浏览器端到端（http）", "node", ["scripts/acp-ui-test.mjs", "--url", `http://127.0.0.1:${ACP_PORT}/`]);
		run("浏览器端到端（file://）", "node", ["scripts/acp-ui-test.mjs", "--url", `file://${page}`]);
	} finally {
		stopAll();
	}
}

/* ------------------------------------------------------------------ */

console.log(`\n${"═".repeat(56)}`);
for (const { label, ok, ms, summary } of results) {
	console.log(`${ok ? "✓" : "✗"} ${label.padEnd(24)} ${String(ms).padStart(6)}ms  ${summary}`);
}
const failed = results.filter((result) => !result.ok);
console.log(`${results.length - failed.length}/${results.length} 步通过${fast ? "（--fast：已跳过浏览器测试）" : ""}`);
if (failed.length) {
	console.log(`失败：${failed.map((result) => result.label).join("; ")}`);
	process.exit(1);
}
