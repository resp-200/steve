#!/usr/bin/env node
// Drives the *real* admin console page in headless Chrome over the DevTools
// protocol and saves a search API key through the form a user actually types
// into, then proves the running service grew `web_search` without a restart.
//
// Why a browser test and not just an API test: the console saves through the
// page's own submit handler, and the bug this guards against was a whole-path
// one — the key reached `~/.steve/.env` correctly, but the process kept using
// the source it had resolved at boot, so the setting looked "lost".
//
//   npm run build && node scripts/admin-ui-test.mjs
//
// The mock gateway's `web-search` keyword makes it call `web_search`, and the
// tool result names the provider that answered, which is how the switch becomes
// observable from the outside.
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { createServer } from "node:http";
import WebSocket from "ws";

const ROOT = new URL("..", import.meta.url).pathname;
const CHROME_CANDIDATES = [
	process.env.CHROME_PATH,
	"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
	"/Applications/Chromium.app/Contents/MacOS/Chromium",
	"/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
	"/usr/bin/google-chrome",
	"/usr/bin/chromium",
	"/usr/bin/chromium-browser",
	"/usr/bin/microsoft-edge",
	process.platform === "win32" ? join(process.env.PROGRAMFILES ?? "C:\\Program Files", "Google/Chrome/Application/chrome.exe") : undefined,
	process.platform === "win32"
		? join(process.env["PROGRAMFILES(X86)"] ?? "C:\\Program Files (x86)", "Google/Chrome/Application/chrome.exe")
		: undefined,
].filter(Boolean);

const SURVEY_API_KEY = "tvly-ui-test-1234";

const checks = [];
function check(name, passed, detail = "") {
	checks.push({ name, passed, detail });
	process.stderr.write(`${passed ? "  ✓" : "  ✗"} ${name}${detail ? ` — ${detail}` : ""}\n`);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(predicate, { label = "condition", timeoutMs = 20_000, intervalMs = 100 } = {}) {
	const deadline = Date.now() + timeoutMs;
	let last;
	while (Date.now() < deadline) {
		try {
			last = await predicate();
			if (last) return last;
		} catch (error) {
			last = error;
		}
		await sleep(intervalMs);
	}
	throw new Error(`timed out waiting for ${label}${last instanceof Error ? `: ${last.message}` : ""}`);
}

const children = [];
function start(label, command, args, options) {
	const child = spawn(command, args, { ...options, stdio: ["ignore", "pipe", "pipe"] });
	child.stderrText = "";
	child.stdoutText = "";
	child.stdout.on("data", (chunk) => (child.stdoutText += chunk.toString()));
	child.stderr.on("data", (chunk) => (child.stderrText += chunk.toString()));
	child.label = label;
	children.push(child);
	return child;
}
function stopAll() {
	for (const child of children) {
		try {
			child.kill("SIGTERM");
		} catch {
			/* already gone */
		}
	}
}

function freePort() {
	return new Promise((resolve, reject) => {
		const server = createServer();
		server.once("error", reject);
		server.listen(0, "127.0.0.1", () => {
			const address = server.address();
			const port = typeof address === "object" && address ? address.port : 0;
			server.close(() => resolve(port));
		});
	});
}

/* --------------------------------- Chrome --------------------------------- */

async function launchChrome() {
	const profile = mkdtempSync(join(tmpdir(), "admin-ui-test-"));
	let lastError;

	for (const executable of CHROME_CANDIDATES) {
		const child = spawn(
			executable,
			[
				"--headless=new",
				"--disable-gpu",
				// Headless Chrome on macOS dies with Inspector.targetCrashed when it
				// cannot get shared memory for the renderer; these three keep it alive.
				"--no-sandbox",
				"--disable-dev-shm-usage",
				"--disable-gpu-sandbox",
				"--no-first-run",
				"--no-default-browser-check",
				"--disable-extensions",
				"--disable-background-networking",
				`--user-data-dir=${profile}`,
				"--remote-debugging-port=0",
				"--remote-allow-origins=*",
				"about:blank",
			],
			{ stdio: ["ignore", "ignore", "pipe"] },
		);

		try {
			const endpoint = await new Promise((resolve, reject) => {
				let buffer = "";
				const timer = setTimeout(() => reject(new Error("timed out waiting for the DevTools endpoint")), 20_000);
				child.stderr.on("data", (chunk) => {
					buffer += chunk.toString();
					const match = buffer.match(/DevTools listening on (ws:\/\/\S+)/);
					if (match) {
						clearTimeout(timer);
						resolve(match[1]);
					}
				});
				child.once("exit", (code) => {
					clearTimeout(timer);
					reject(new Error(`chrome exited early with code ${code}`));
				});
			});
			child.unref();
			return { child, endpoint, profile };
		} catch (error) {
			lastError = error;
			child.kill("SIGKILL");
		}
	}

	rmSync(profile, { recursive: true, force: true });
	throw new Error(`could not launch Chrome (${lastError?.message ?? "no candidate found"})`);
}

/** Tiny CDP client: one websocket, one promise per message id. */
class Cdp {
	constructor(socket) {
		this.socket = socket;
		this.nextId = 1;
		this.pending = new Map();
		socket.on("message", (raw) => {
			const message = JSON.parse(raw.toString());
			if (message.id === undefined) return;
			const pending = this.pending.get(message.id);
			if (!pending) return;
			this.pending.delete(message.id);
			if (message.error) pending.reject(new Error(message.error.message));
			else pending.resolve(message.result);
		});
	}

	ready() {
		return new Promise((resolve, reject) => {
			if (this.socket.readyState === 1) return resolve();
			this.socket.once("open", resolve);
			this.socket.once("error", reject);
		});
	}

	send(method, params = {}, sessionId) {
		const id = this.nextId++;
		const payload = { id, method, params, ...(sessionId ? { sessionId } : {}) };
		return new Promise((resolve, reject) => {
			this.pending.set(id, { resolve, reject });
			this.socket.send(JSON.stringify(payload));
		});
	}

	async evaluate(sessionId, expression) {
		const result = await this.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true, userGesture: true }, sessionId);
		if (result.exceptionDetails) {
			throw new Error(`page exception: ${result.exceptionDetails.exception?.description ?? result.exceptionDetails.text}`);
		}
		return result.result?.value;
	}
}

/* ---------------------------------- test ---------------------------------- */

const MOCK_PORT = await freePort();
const SERVE_PORT = await freePort();
const AUTH = { authorization: "Bearer ui-test-token" };

async function api(path, options = {}) {
	const response = await fetch(`http://127.0.0.1:${SERVE_PORT}${path}`, {
		...options,
		headers: { ...AUTH, ...(options.body ? { "content-type": "application/json" } : {}), ...(options.headers ?? {}) },
	});
	const text = await response.text();
	let body;
	try {
		body = JSON.parse(text);
	} catch {
		body = text;
	}
	return { status: response.status, body };
}

/**
 * Run one turn on a fresh stream and return every event the log recorded.
 *
 * Reads the on-disk event log rather than the SSE endpoint: the endpoint stays
 * open after the last event (it is a live subscription), so a plain fetch would
 * never resolve.
 */
async function runTurn(text) {
	const created = await api("/streams", { method: "POST", body: JSON.stringify({ title: "ui-test" }) });
	if (created.status !== 201) throw new Error(`create stream failed: ${created.status} ${JSON.stringify(created.body)}`);
	const streamId = created.body.streamId;
	const posted = await api(`/streams/${streamId}/messages`, { method: "POST", body: JSON.stringify({ text }) });
	if (posted.status !== 202) throw new Error(`message not accepted: ${posted.status} ${JSON.stringify(posted.body)}`);
	const events = await waitFor(
		() => {
			const all = readStreamEvents(streamId);
			return all.some((event) => event.type === "run.settled" || event.type === "run.failed") ? all : undefined;
		},
		{ label: "run.settled", timeoutMs: 40_000 },
	);
	return events;
}

/** Every event written for one stream, oldest first, across rotation files. */
function readStreamEvents(streamId) {
	const dir = join(steveHome, "streams", streamId);
	let names;
	try {
		names = readdirSync(dir).filter((name) => name.endsWith(".jsonl")).sort();
	} catch {
		return [];
	}
	const events = [];
	for (const name of names) {
		let content;
		try {
			content = readFileSync(join(dir, name), "utf8");
		} catch {
			continue;
		}
		for (const line of content.split("\n")) {
			if (!line.trim().startsWith("{")) continue;
			try {
				const parsed = JSON.parse(line);
				if (parsed && typeof parsed.type === "string") events.push(parsed);
			} catch {
				/* a torn tail line while it is being written */
			}
		}
	}
	return events;
}

const workspace = mkdtempSync(join(tmpdir(), "steve-admin-ui-"));
mkdirSync(join(workspace, ".steve"), { recursive: true });
const steveHome = join(workspace, ".steve");
const envFile = join(steveHome, ".env");
let chrome;

try {
	// The developer's shell may carry its own search keys; the scenario here is a
	// fresh machine, so the service must start with none of them.
	delete process.env.TAVILY_API_KEY;
	delete process.env.EXA_API_KEY;
	delete process.env.BRAVE_API_KEY;
	delete process.env.WEB_SEARCH_PROVIDER;

	// The mock gateway answers `web-search` prompts with a web_search call.
	const mock = start("mock", process.execPath, [join(ROOT, "scripts", "mock-server.mjs")], {
		cwd: ROOT,
		env: { ...process.env, MOCK_PORT: String(MOCK_PORT) },
	});
	await waitFor(() => mock.stdoutText.includes("[mock] listening on"), { label: "mock gateway", timeoutMs: 15_000 });

	// Boot with *no* search key at all: the scenario that used to be permanent.
	const serve = start("serve", process.execPath, [join(ROOT, "dist", "entries", "serve.js"), "--port", String(SERVE_PORT), "--token", "ui-test-token", "--no-watch"], {
		cwd: workspace,
		env: {
			...process.env,
			HOME: workspace,
			STEVE_HOME: steveHome,
			STEVE_DISCOVERY: "off",
			LLM_API_KEY: "mock",
			LLM_MODEL_ID: "mock-model",
			LLM_BASE_URL: `http://127.0.0.1:${MOCK_PORT}/anthropic`,
		},
	});
	await waitFor(() => serve.stderrText.includes("listening on"), { label: "serve boot" });

	check("无 key 启动时日志如实报告搜索源", serve.stderrText.includes("web tools: duckduckgo search + fetch"), serve.stderrText.split("\n").find((line) => line.includes("web tools")) ?? "");
	const before = await api("/admin/api/search");
	check("启动时联网搜索回落到 DuckDuckGo", before.body.active === "duckduckgo", String(before.body.active));

	/* ---- 用浏览器走一遍真实的控制台表单 ---- */
	const { child, endpoint, profile } = await launchChrome();
	chrome = child;
	// `Target.createTarget` over the browser socket silently stalls on some builds,
	// and the page it makes closes right away. The DevTools HTTP endpoint hands
	// back a ready page target with its own socket instead.
	const origin = endpoint.split("/devtools/browser/")[0];
	const httpOrigin = origin.replace("ws://", "http://");
	const opened = await fetch(`${httpOrigin}/json/new?${encodeURIComponent("about:blank")}`, { method: "PUT" });
	if (!opened.ok) throw new Error(`could not open a page target: HTTP ${opened.status}`);
	const pageTarget = await opened.json();
	const pageSocket = new WebSocket(pageTarget.webSocketDebuggerUrl, { perMessageDeflate: false });
	const page = new Cdp(pageSocket);
	await page.ready();
	await page.send("Page.enable");
	await page.send("Runtime.enable");

	const goto = async (url) => {
		await page.send("Page.navigate", { url });
		await waitFor(() => page.evaluate(undefined, "document.readyState"), { label: `load ${url}` });
		await sleep(400);
	};

	await goto(`http://127.0.0.1:${SERVE_PORT}/admin`);
	const loginVisible = await page.evaluate(undefined, `(() => { const el = document.getElementById("loginToken"); return !!(el && el.offsetParent !== null); })()`).catch(() => false);
	check("未登录时页面要求输入 Token", loginVisible !== false, String(loginVisible));

	// Log in through the page's own form, so `state.token` is set the same way it
	// is for a person (writing localStorage alone leaves the live state empty).
	await page.evaluate(
		undefined,
		`(() => {
			const input = document.getElementById("loginToken");
			input.value = "ui-test-token";
			input.dispatchEvent(new Event("input", { bubbles: true }));
			document.getElementById("loginForm").requestSubmit();
			return true;
		})()`,
	);
	const loggedIn = await waitFor(
		() =>
			page.evaluate(
				undefined,
				`(() => {
					const wrap = document.getElementById("loginWrap");
					return !!(wrap && wrap.hidden);
				})()`,
			),
		{ label: "登录表单提交", timeoutMs: 10_000 },
	);
	check("用页面登录表单登录成功", loggedIn === true);

	// The 扩展 view is the one place a person installs pi extensions from npm, so
	// it has to render and keep its install control reachable without a reload.
	await goto(`http://127.0.0.1:${SERVE_PORT}/admin#extensions`);
	const extensionsPane = await waitFor(
		() =>
			page.evaluate(
				undefined,
				`(() => {
					const form = document.getElementById("piInstallForm");
					const pane = form && form.closest(".view");
					return !!(form && pane && !pane.hidden && document.getElementById("piList") && document.getElementById("piImportForm"));
				})()`,
			),
		{ label: "扩展开面板渲染", timeoutMs: 15_000 },
	);
	check("浏览器里打开「扩展」面板", extensionsPane === true);
	const installEntry = await page.evaluate(
		undefined,
		`(() => {
			const input = document.getElementById("piSpec");
			const button = document.getElementById("piInstallBtn");
			return input ? (input.getAttribute("placeholder") || "") + "|" + (button ? button.textContent.trim() : "") : "";
		})()`,
	);
	check("扩展面板有 npm 安装入口", installEntry.includes("pi-computer-use") && installEntry.includes("安装并加载"), String(installEntry));

	// The 会话 view edits the same bindings file the chats read; it has to render
	// after its first request, including the "new conversation" and rebind forms.
	await goto(`http://127.0.0.1:${SERVE_PORT}/admin#sessions`);
	const sessionsPane = await waitFor(
		() =>
			page.evaluate(
				undefined,
				`(() => {
					const form = document.getElementById("sessionNewForm");
					const pane = form && form.closest(".view");
					const badge = document.getElementById("sessionBadge");
					return !!(form && pane && !pane.hidden && document.getElementById("sessionList") && document.getElementById("sessionRebindForm") && badge && badge.textContent.trim() !== "");
				})()`,
			),
		{ label: "会话面板渲染", timeoutMs: 15_000 },
	);
	check("浏览器里打开「会话」面板", sessionsPane === true);
	const sessionEntry = await page.evaluate(
		undefined,
		`(() => {
			const input = document.getElementById("sessionKey");
			const button = document.getElementById("sessionNewBtn");
			return input ? (input.getAttribute("placeholder") || "") + "|" + (button ? button.textContent.trim() : "") : "";
		})()`,
	);
	check("会话面板有新建入口", sessionEntry.includes("oc_xxx") && sessionEntry.includes("新建会话"), String(sessionEntry));

	await goto(`http://127.0.0.1:${SERVE_PORT}/admin#search`);

	const searchPane = await waitFor(
		() =>
			page.evaluate(
				undefined,
				`(() => {
					const form = document.getElementById("searchForm");
					const pane = form && form.closest(".view");
					return !!(form && pane && !pane.hidden && document.getElementById("search-tavily"));
				})()`,
			),
		{ label: "联网搜索面板渲染", timeoutMs: 15_000 },
	);
	check("浏览器里打开「联网搜索」面板", searchPane === true);

	const typed = await page.evaluate(
		undefined,
		`(async () => {
			const input = document.getElementById("search-tavily");
			input.value = ${JSON.stringify(SURVEY_API_KEY)};
			input.dispatchEvent(new Event("change", { bubbles: true }));
			// Record the page's own save response, so a refusal names itself instead of
			// surfacing as a bare timeout three checks later.
			const originalFetch = window.fetch;
			window.__saveOutcome = "pending";
			window.fetch = function (path, init) {
				const pending = originalFetch.apply(this, arguments);
				if (String(path).includes("/admin/api/search/save")) {
					pending.then(
						(response) => response.clone().text().then((text) => (window.__saveOutcome = "HTTP " + response.status + " " + text.slice(0, 200))),
						(error) => (window.__saveOutcome = "network error: " + String(error)),
					);
				}
				return pending;
			};
			document.getElementById("searchSaveBtn").click();
			return input.value;
		})()`,
	);
	check("在页面里填入 Tavily key 并提交", typed === SURVEY_API_KEY, String(typed));

	const saveOutcome = await waitFor(
		async () => {
			const outcome = await page.evaluate(undefined, "window.__saveOutcome");
			return outcome && outcome !== "pending" ? outcome : undefined;
		},
		{ label: "页面保存请求返回", timeoutMs: 15_000 },
	).catch((error) => `（没有拿到响应：${error.message}）`);
	check("页面保存请求成功", String(saveOutcome).startsWith("HTTP 200"), String(saveOutcome));

	const saved = await waitFor(
		() => (existsSyncSafe(envFile) && readFileSync(envFile, "utf8").includes(`TAVILY_API_KEY=${SURVEY_API_KEY}`) ? true : undefined),
		{ label: "key 落盘", timeoutMs: 8_000 },
	).catch(() => false);
	check("页面提交后 key 写进 ~/.steve/.env", saved === true);

	const after = await waitFor(async () => {
		const view = await api("/admin/api/search");
		return view.body.active === "tavily" ? view.body : undefined;
	}, { label: "控制台回显 Tavily", timeoutMs: 10_000 });
	check("控制台立刻显示 Tavily 为当前源", after.active === "tavily", String(after.active));

	/* ---- 关键断言：进程没重启，工具已经换了源 ---- */
	const firstEvents = await runTurn("web-search 看下最新情况");
	const providerCalls = firstEvents.filter((event) => event.type === "tool_start" && event.name === "web_search");
	check("同一条会话里 web_search 工具可用", providerCalls.length === 1, `${providerCalls.length} 次`);
	const toolEnd = firstEvents.find((event) => event.type === "tool_end" && event.name === "web_search");
	// The fake key cannot authenticate, so Tavily answers 401 — which is exactly the
	// proof that matters: the call left for Tavily with the key saved a second ago.
	check("web_search 立刻改用 Tavily（不需要重启）", /Tavily returned HTTP 401|api\.tavily\.com/i.test(String(toolEnd?.text ?? "")), String(toolEnd?.text ?? "").slice(0, 200));
	check("没有退回无 key 源", !/DuckDuckGo|duckduckgo/i.test(String(toolEnd?.text ?? "")), String(toolEnd?.text ?? "").slice(0, 120));

	const systemAfter = await api("/admin/api/system");
	check("服务进程没有重启", typeof systemAfter.body.pid === "number" && systemAfter.body.pid === Number(serve.pid), `pid ${systemAfter.body.pid}`);

	/* ---- 网关面板：没启动的飞书不能画成「连接中」 ---- */
	await goto(`http://127.0.0.1:${SERVE_PORT}/admin#gateways`);
	const gatewayPane = await waitFor(
		() =>
			page.evaluate(
				undefined,
				`(() => {
					const details = document.getElementById("feishuDetails");
					const status = document.getElementById("feishuStatus");
					if (!details || !status || !details.textContent) return undefined;
					return { details: details.textContent, status: status.textContent };
				})()`,
			),
		{ label: "网关面板渲染", timeoutMs: 15_000 },
	);
	check("网关面板显示飞书未配置", String(gatewayPane.status).includes("未配置"), String(gatewayPane.status));
	check("网关没启动时不显示「连接中」", !String(gatewayPane.details).includes("连接中"), String(gatewayPane.details).slice(0, 200));
	check("网关没启动时说明是未启动", String(gatewayPane.details).includes("未启动"), String(gatewayPane.details).slice(0, 200));

	pageSocket.close();
	rmSync(profile, { recursive: true, force: true });
} catch (error) {
	check("测试运行没有抛出异常", false, error instanceof Error ? error.message : String(error));
} finally {
	stopAll();
	if (chrome) chrome.kill("SIGKILL");
	rmSync(workspace, { recursive: true, force: true });
}

const failed = checks.filter((item) => !item.passed);
process.stdout.write(`${checks.length - failed.length}/${checks.length} checks passed\n`);
for (const item of failed) process.stdout.write(`FAILED: ${item.name}${item.detail ? ` — ${item.detail}` : ""}\n`);
process.exitCode = failed.length === 0 ? 0 : 1;

function existsSyncSafe(file) {
	try {
		readFileSync(file, "utf8");
		return true;
	} catch {
		return false;
	}
}
