#!/usr/bin/env node
/**
 * pi extension acceptance test.
 *
 * Steve can host extensions written for pi, and the console can import, list,
 * inspect, enable/disable and delete them. The four claims worth pinning down:
 *
 *   1. **Discovery and loading.** `.mjs` and `.ts` files in `~/.steve/pi-extensions`
 *      load, and a broken file is reported without taking the others down.
 *   2. **The pi surface is adapted, not emulated.** `registerTool`, `registerCommand`
 *      and the `tool_call` hook behave the way a pi extension expects.
 *   3. **Hot reload.** Import, toggle and delete in the console change the running
 *      host on the spot — no restart, same pid.
 *   4. **The console sees what the host sees.** List, source and save go through the
 *      same store/loader, so a page cannot show an extension the host lacks.
 *
 * Ports: serve 8977, mock 8978.
 */
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const SERVE = join(ROOT, "dist", "entries", "serve.js");
const MOCK = join(ROOT, "scripts", "mock-server.mjs");
const SERVE_PORT = 8977;
const MOCK_PORT = 8978;

let checks = 0;
const failures = [];

function check(name, ok, detail = "") {
	checks += 1;
	if (ok) {
		process.stdout.write(`  ✓ ${name}\n`);
		return;
	}
	failures.push(name);
	process.stdout.write(`  ✗ ${name}${detail === "" ? "" : ` — ${detail}`}\n`);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(predicate, { timeout = 25_000, interval = 150, label = "condition" } = {}) {
	const deadline = Date.now() + timeout;
	let last;
	while (Date.now() < deadline) {
		last = await predicate();
		if (last) return last;
		await sleep(interval);
	}
	throw new Error(`timed out waiting for ${label}${last === undefined ? "" : ` (last: ${JSON.stringify(last)})`}`);
}

function start(label, args, options) {
	const child = spawn(process.execPath, args, options);
	const state = { label, child, stdout: "", stderr: "", exited: false, code: null };
	child.stdout.on("data", (chunk) => (state.stdout += chunk.toString()));
	child.stderr.on("data", (chunk) => (state.stderr += chunk.toString()));
	child.on("exit", (code) => {
		state.exited = true;
		state.code = code;
	});
	return state;
}

async function stop(state) {
	if (state === undefined || state.exited) return;
	state.child.kill("SIGTERM");
	await waitFor(() => state.exited, { timeout: 8000, label: `${state.label} to exit` }).catch(() => state.child.kill("SIGKILL"));
}

async function request(method, path, { body, port = SERVE_PORT } = {}) {
	const response = await fetch(`http://127.0.0.1:${port}${path}`, {
		method,
		headers: body === undefined ? {} : { "content-type": "application/json" },
		body: body === undefined ? undefined : JSON.stringify(body),
	});
	const text = await response.text();
	let parsed;
	try {
		parsed = text === "" ? undefined : JSON.parse(text);
	} catch {
		parsed = { raw: text };
	}
	return { status: response.status, body: parsed, text };
}

const workspace = mkdtempSync(join(tmpdir(), "steve-pi-"));
const steveHome = join(workspace, ".steve");
const piDir = join(steveHome, "pi-extensions");
mkdirSync(piDir, { recursive: true });

const HELLO_SOURCE = `export default function (pi) {
	pi.registerTool({
		name: "pi_echo",
		description: "Echo the text back.",
		parameters: pi.Type.Object({ text: pi.Type.String() }),
		execute: async (_toolCallId, params) => ({
			content: [{ type: "text", text: "echo:" + params.text }],
			details: { length: params.text.length },
		}),
	});
	pi.registerCommand("pi-hello", {
		description: "Say hi.",
		handler: (args) => {
			globalThis.__piHelloArgs = args;
		},
	});
	pi.on("tool_call", (event) => {
		if (event.toolName === "danger") return { block: true, reason: "not allowed by the extension" };
		return undefined;
	});
	pi.registerShortcut("ctrl+x", () => {});
}
`;

const TYPED_SOURCE = `import { Type } from "typebox";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

export default function (pi: ExtensionAPI) {
	pi.registerTool({
		name: "pi_typed",
		description: "A tool written in TypeScript.",
		parameters: Type.Object({ count: Type.Number() }),
		execute: async (_toolCallId, params) => ({
			content: [{ type: "text", text: String(params.count * 2) }],
		}),
	});
}
`;

const CONSOLE_SOURCE = `export default function (pi) {
	pi.registerTool({
		name: "pi_console",
		description: "Imported from the console.",
		parameters: pi.Type.Object({}),
		execute: async () => ({ content: [{ type: "text", text: "console" }] }),
	});
}
`;

// `STEVE_HOME` must be in the environment before the store reads it.
process.env.STEVE_HOME = steveHome;
process.env.HOME = workspace;
delete process.env.STEVE_PI_EXTENSIONS;
delete process.env.STEVE_EXTENSIONS;

writeFileSync(join(piDir, "hello.mjs"), HELLO_SOURCE);
writeFileSync(join(piDir, "typed.ts"), TYPED_SOURCE);
writeFileSync(join(piDir, "broken.mjs"), 'export default () => {\n\tthrow new Error("boom at load");\n};\n');

// An npm-installed package: `pi.extensions` points at TypeScript sources that
// import each other with `.js` specifiers, exactly like a published pi package.
const fixtureDir = join(piDir, "node_modules", "pi-fixture-ext");
mkdirSync(join(fixtureDir, "src"), { recursive: true });
writeFileSync(
	join(fixtureDir, "package.json"),
	JSON.stringify({ name: "pi-fixture-ext", version: "1.2.3", type: "module", pi: { extensions: ["./src/index.ts"] } }, null, 2),
);
writeFileSync(
	join(fixtureDir, "src", "util.ts"),
	'export const helper: string = "from-ts";\n',
);
writeFileSync(
	join(fixtureDir, "src", "index.ts"),
	[
		'import { Type } from "@sinclair/typebox";',
		'import { helper } from "./util.js";',
		"",
		"export default function (pi: any) {",
		'\tpi.on("session_start", () => {',
		"\t\tglobalThis.__piFixtureSession = true;",
		"\t});",
		"\tpi.registerTool({",
		'\t\tname: "pi_fixture",',
		'\t\tdescription: "fixture package tool",',
		"\t\tparameters: Type.Object({}),",
		"\t\texecute: async () => ({ content: [{ type: \"text\", text: helper }] }),",
		"\t});",
		"}",
		"",
	].join("\n"),
);


/* ---------- 1. the host loads and adapts ---------- */

const { loadExtensions } = await import(pathToFileURL(join(ROOT, "dist", "extensions", "host.js")).href);
const { deletePiExtension, importPiExtension, readPiExtensionSource, setPiExtensionEnabled } = await import(
	pathToFileURL(join(ROOT, "dist", "extensions", "pi", "store.js")).href
);

const quiet = () => undefined;
const host = await loadExtensions({ cwd: workspace, builtins: false, log: quiet });
const toolNames = () => host.tools.map((tool) => tool.name);
const statusOf = (name) => host.pi.find((entry) => entry.name === name)?.status;

check("管理目录里的扩展都被发现了", host.pi.length === 4, JSON.stringify(host.pi.map((entry) => `${entry.name}:${entry.status}`)));
check("mjs 扩展被加载", statusOf("hello.mjs") === "loaded" && toolNames().includes("pi_echo"), JSON.stringify(toolNames()));
check("ts 扩展被加载（typebox 由 shim 兜住）", statusOf("typed.ts") === "loaded" && toolNames().includes("pi_typed"));
check("坏扩展只失败自己", statusOf("broken.mjs") === "failed" && host.errors.some((error) => error.file.endsWith("broken.mjs")));
check("命令注册进 host", host.commands.some((command) => command.name === "pi-hello"));
check("钩子被记下来", (host.pi.find((entry) => entry.name === "hello.mjs")?.hooks ?? []).includes("tool_call"));
check("未实现的 API 有记录", (host.pi.find((entry) => entry.name === "hello.mjs")?.unsupported ?? []).includes("registerShortcut"));
const fixture = host.pi.find((entry) => entry.name === "pi-fixture-ext");
check("npm 包按 pi.extensions 被发现", fixture?.source === "npm" && fixture?.version === "1.2.3", JSON.stringify(fixture));
check("npm 包的 ts 入口被加载（.js 指到 .ts）", fixture?.status === "loaded" && toolNames().includes("pi_fixture"), JSON.stringify(fixture));
const fixtureTool = host.tools.find((tool) => tool.name === "pi_fixture");
const fixtureResult = await fixtureTool.execute("call-fixture", {});
check("npm 包工具能跑", fixtureResult?.content?.[0]?.text === "from-ts", JSON.stringify(fixtureResult));
check("session_start 在加载后触发一次", globalThis.__piFixtureSession === true && !fixture?.unsupported?.includes('on("session_start")'), JSON.stringify(fixture?.unsupported));

const echo = host.tools.find((tool) => tool.name === "pi_echo");
const echoResult = await echo.execute("call-1", { text: "hi" });
check("工具真的能跑", echoResult?.content?.[0]?.text === "echo:hi", JSON.stringify(echoResult));
check("工具失败语义没被改写", echoResult?.details?.length === 2);

const commandResult = await host.runCommand("pi-hello", "there");
check("命令能跑", commandResult === "" && globalThis.__piHelloArgs === "there", `${JSON.stringify(commandResult)} / ${globalThis.__piHelloArgs}`);

const blocked = await host.runToolCall({ toolName: "danger", toolCallId: "call-2", args: {} });
check("tool_call 能拦截", blocked?.block === true && blocked?.reason === "not allowed by the extension", JSON.stringify(blocked));
const allowed = await host.runToolCall({ toolName: "pi_echo", toolCallId: "call-3", args: {} });
check("普通工具调用不被拦", allowed === undefined);

/* ---------- 2. hot reload in the host ---------- */

setPiExtensionEnabled("hello.mjs", false);
const reload = await host.reloadPi();
check("停用后重载报告了新的加载集合", reload.loaded.includes("typed.ts") && !reload.loaded.includes("hello.mjs"), JSON.stringify(reload.loaded));
check("停用的工具立刻消失", !toolNames().includes("pi_echo") && toolNames().includes("pi_typed"), JSON.stringify(toolNames()));
check("停用状态被记录", statusOf("hello.mjs") === "disabled");
setPiExtensionEnabled("hello.mjs", true);
await host.reloadPi();
check("重新启用后工具回来了", toolNames().includes("pi_echo"), JSON.stringify(toolNames()));
setPiExtensionEnabled("pi-fixture-ext", false);
await host.reloadPi();
check("npm 包也能停用", !toolNames().includes("pi_fixture") && statusOf("pi-fixture-ext") === "disabled", JSON.stringify(toolNames()));
setPiExtensionEnabled("pi-fixture-ext", true);
await host.reloadPi();
check("npm 包重新启用", toolNames().includes("pi_fixture"), JSON.stringify(toolNames()));

const imported = importPiExtension({ filename: "imported.mjs", source: CONSOLE_SOURCE });
check("导入写盘成功", imported.name === "imported.mjs" && existsSync(imported.file), JSON.stringify(imported));
const reloaded = await host.reloadPi();
check("导入后热加载出工具", reloaded.loaded.includes("imported.mjs") && toolNames().includes("pi_console"), JSON.stringify(toolNames()));
const importedSource = readPiExtensionSource("imported.mjs");
check("能读回导入的源码", importedSource.ok === true && importedSource.content.includes("pi_console"));

check("带路径的文件名被拒绝", (() => {
	try {
		importPiExtension({ filename: "../escape.mjs", source: CONSOLE_SOURCE });
		return false;
	} catch {
		return true;
	}
})());
check("没有默认导出的源码被拒绝", (() => {
	try {
		importPiExtension({ filename: "no-default.mjs", source: "export const x = 1;\n" });
		return false;
	} catch {
		return true;
	}
})());
check("读源码不能越出管理目录", readPiExtensionSource("../.env").ok === false);

const goneDir = join(piDir, "node_modules", "pi-uninstall-me");
mkdirSync(goneDir, { recursive: true });
writeFileSync(join(goneDir, "package.json"), JSON.stringify({ name: "pi-uninstall-me", version: "0.0.1", type: "module", pi: { extensions: ["./index.js"] } }));
writeFileSync(join(goneDir, "index.js"), "export default () => {};\n");
check("卸载 npm 包会删掉包目录", deletePiExtension("pi-uninstall-me") && !existsSync(goneDir));

/* ---------- 3. the console sees the same thing ---------- */

const env = { ...process.env, HOME: workspace, STEVE_HOME: steveHome, STEVE_DISCOVERY: "off" };
for (const name of ["LLM_API_KEY", "LLM_MODEL_ID", "LLM_BASE_URL", "LLM_MODEL", "LLM_API"]) delete env[name];

let mock;
let serve;
try {
	mock = start("mock", [MOCK], { cwd: workspace, env: { ...env, MOCK_PORT: String(MOCK_PORT) }, stdio: ["ignore", "pipe", "pipe"] });
	await waitFor(() => (/listening on/.test(mock.stdout + mock.stderr) ? true : undefined), { timeout: 15_000, label: "the mock model to listen" }).catch(() => undefined);
	serve = start("serve", [SERVE, "--port", String(SERVE_PORT), "--no-watch", "--no-feishu", "--no-wechat"], {
		cwd: workspace,
		env: { ...env, LLM_API_KEY: "sk-test", LLM_MODEL_ID: "mock-model", LLM_BASE_URL: `http://127.0.0.1:${MOCK_PORT}/v1` },
		stdio: ["ignore", "pipe", "pipe"],
	});
	await waitFor(() => (/listening on/.test(serve.stdout + serve.stderr) ? true : undefined), { timeout: 25_000, label: "serve to listen" }).catch(() => undefined);
	check("服务启动了", !serve.exited && /listening on/.test(serve.stdout + serve.stderr), (serve.stderr + serve.stdout).slice(-300));
	const bootPid = serve.child.pid;

	const listed = await request("GET", "/admin/api/extensions");
	check("控制台列出了扩展", listed.status === 200 && Array.isArray(listed.body?.extensions), `${listed.status}: ${listed.text.slice(0, 200)}`);
	const entries = listed.body?.extensions ?? [];
	check("目录地址对得上", listed.body?.dir === piDir, `${listed.body?.dir} vs ${piDir}`);
	check("列表里有已加载的扩展", entries.some((entry) => entry.name === "typed.ts" && entry.status === "loaded"), JSON.stringify(entries.map((entry) => `${entry.name}:${entry.status}`)));
	check("加载失败也如实列出", entries.some((entry) => entry.name === "broken.mjs" && entry.status === "failed" && entry.error === "boom at load"));
	const npmEntry = entries.find((entry) => entry.name === "pi-fixture-ext");
	check("npm 包在列表里带版本和来源", npmEntry?.source === "npm" && npmEntry?.version === "1.2.3" && npmEntry?.status === "loaded", JSON.stringify(npmEntry));

	const source = await request("GET", `/admin/api/extensions/source?name=${encodeURIComponent("hello.mjs")}`);
	check("能看见已配置扩展的源码", source.status === 200 && source.body?.content?.includes("pi_echo"), `${source.status}: ${source.text.slice(0, 160)}`);
	check("管理目录里的扩展可编辑", source.body?.editable === true);
	check("读不存在的扩展给 404", (await request("GET", "/admin/api/extensions/source?name=nope.mjs")).status === 404);
	check("路径穿越的 name 被挡下", (await request("GET", "/admin/api/extensions/source?name=..%2F..%2F.env")).status === 404);

	const saved = await request("POST", "/admin/api/extensions/save", {
		body: { action: "import", filename: "console.mjs", source: CONSOLE_SOURCE },
	});
	const afterImport = (saved.body?.extensions ?? []).find((entry) => entry.name === "console.mjs");
	check("后台导入成功并立即加载", saved.status === 200 && saved.body?.ok === true && afterImport?.status === "loaded", `${saved.status}: ${saved.text.slice(0, 200)}`);
	check("导入后工具在列表里", (afterImport?.tools ?? []).includes("pi_console"), JSON.stringify(afterImport));

	const toggled = await request("POST", "/admin/api/extensions/save", { body: { action: "toggle", name: "console.mjs", enabled: false } });
	const afterToggle = (toggled.body?.extensions ?? []).find((entry) => entry.name === "console.mjs");
	check("后台停用立即生效", toggled.status === 200 && toggled.body?.ok === true && afterToggle?.status === "disabled", `${toggled.status}: ${toggled.text.slice(0, 200)}`);
	check("停用后进程没重启", !serve.exited && serve.child.pid === bootPid);

	const removed = await request("POST", "/admin/api/extensions/save", { body: { action: "delete", name: "console.mjs" } });
	check("后台删除立即生效", removed.status === 200 && removed.body?.ok === true, `${removed.status}: ${removed.text.slice(0, 200)}`);
	check("删除后文件也没了", !existsSync(join(piDir, "console.mjs")));
	check("删除后列表里没有它", !(removed.body?.extensions ?? []).some((entry) => entry.name === "console.mjs"));

	const bad = await request("POST", "/admin/api/extensions/save", { body: { action: "import", filename: "../x.mjs", source: CONSOLE_SOURCE } });
	check("后台也拒绝路径穿越", bad.status === 400 && bad.body?.ok === false, `${bad.status}: ${bad.text.slice(0, 160)}`);

	const missingSpec = await request("POST", "/admin/api/extensions/save", { body: { action: "install" } });
	check("安装缺包名给 400", missingSpec.status === 400 && missingSpec.body?.ok === false, `${missingSpec.status}: ${missingSpec.text.slice(0, 160)}`);
	const badSpec = await request("POST", "/admin/api/extensions/save", { body: { action: "install", spec: "file:/etc/passwd" } });
	check("安装只认 npm 包名", badSpec.status === 400 && badSpec.body?.ok === false && /npm package spec/.test(badSpec.body?.error ?? ""), `${badSpec.status}: ${badSpec.text.slice(0, 200)}`);

	const page = await request("GET", "/admin");
	check(
		"后台页面有扩展板块",
		page.status === 200 && page.text.includes("已配置的扩展") && page.text.includes('id="piImportForm"') && page.text.includes('id="piInstallForm"'),
	);

	check("服务还在跑", !serve.exited, (serve.stderr + serve.stdout).slice(-300));
} finally {
	await stop(serve);
	await stop(mock);
}

/* ---------- summary ---------- */

if (failures.length > 0) {
	process.stderr.write(`\n${checks - failures.length}/${checks} checks passed; failed: ${failures.join(", ")}\n`);
	process.exit(1);
}
process.stdout.write(`\n${checks}/${checks} checks passed\n`);
