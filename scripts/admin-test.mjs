#!/usr/bin/env node
/**
 * Admin console acceptance test: the page, the JSON API and the files it owns.
 *
 * Everything runs offline: `scripts/mock-server.mjs` is the model, the console
 * writes into the HOMed state directory (`admin.json`, `.env`, `watch.json`
 * under `$HOME/.steve`) and the restart endpoint is checked by observing the
 * process exit code a supervisor would act on.
 */
import { execFile, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createStreamLog } from "../dist/features/session/stream-log.js";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const VERSION = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")).version;

const MOCK_PORT = 8951;
const SERVE_PORT = 8952;
const MODELS_PORT = 8953;
const ENV_LESS_PORT = 8954;
const TOKEN = "admin-test-token";
const RAW_KEY = "sk-admin-test-1234567890";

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

async function waitFor(predicate, { timeout = 20_000, interval = 100, label = "condition" } = {}) {
	const deadline = Date.now() + timeout;
	while (Date.now() < deadline) {
		const value = await predicate();
		if (value) return value;
		await sleep(interval);
	}
	throw new Error(`timed out waiting for ${label}`);
}

function describe(error) {
	return error instanceof Error ? error.message : String(error);
}

function start(label, command, args, options) {
	const child = spawn(command, args, options);
	const state = { child, stderr: "", stdout: "", exited: false, code: null };
	child.stderr.on("data", (chunk) => {
		state.stderr += chunk.toString();
	});
	child.stdout.on("data", (chunk) => {
		state.stdout += chunk.toString();
	});
	child.on("exit", (code) => {
		state.exited = true;
		state.code = code;
	});
	void label;
	return state;
}

/** PID listening on `port` (via lsof), or undefined. `ps` is unavailable here. */
async function listeningPid(port) {
	return new Promise((resolve) => {
		execFile("lsof", ["-nP", `-iTCP:${port}`, "-sTCP:LISTEN", "-t"], (error, stdout) => {
			if (error) {
				resolve(undefined);
				return;
			}
			const pid = Number.parseInt(String(stdout).trim().split("\n")[0] ?? "", 10);
			resolve(Number.isFinite(pid) ? pid : undefined);
		});
	});
}

async function stop(child) {
	if (child.exitCode === null && child.signalCode === null) {
		child.kill("SIGTERM");
		await Promise.race([new Promise((resolve) => child.once("exit", resolve)), sleep(3000).then(() => child.kill("SIGKILL"))]);
	}
}

const auth = { authorization: `Bearer ${TOKEN}` };

const modelsRequests = [];

/** A minimal OpenAI-compatible `/v1/models` endpoint for the fetch-models button. */
const modelsServer = createServer((req, res) => {
	const send = (status, payload) => {
		res.writeHead(status, { "content-type": "application/json" });
		res.end(JSON.stringify(payload));
	};
	if (req.method !== "GET" || req.url !== "/v1/models") {
		send(404, { error: "not found" });
		return;
	}
	if (req.headers.authorization !== `Bearer ${RAW_KEY}`) {
		send(401, { error: "unauthorized" });
		return;
	}
	// Recorded so the header tests can prove the listing carries them.
	modelsRequests.push({ ...req.headers });
	send(200, {
		object: "list",
		data: [
			{ id: "zeta-model", owned_by: "zeta-labs", context_window: 1000000 },
			{ id: "alpha-model", owned_by: "alpha-labs", context_length: 200000, max_output_tokens: 8192 },
		],
	});
});
await new Promise((resolve) => modelsServer.listen(MODELS_PORT, "127.0.0.1", resolve));

// A fake ClawBot: the console's scan login is exercised without touching the
// real WeChat endpoints, so this test passes offline and cannot be rate-limited.
// Port 0: the OS picks a free one. A fixed port collided with a server still
// shutting down from an earlier run and failed an unrelated assertion.
const WECHAT_PORT = 0;
let wechatStatusReads = 0;
let wechatQrCodes = 0;
const wechatServer = createServer((req, res) => {
	const url = new URL(req.url, "http://127.0.0.1");
	const send = (payload) => {
		res.writeHead(200, { "content-type": "application/json" });
		res.end(JSON.stringify({ ret: 0, ...payload }));
	};
	if (url.pathname === "/ilink/bot/get_bot_qrcode") {
		wechatQrCodes += 1;
		send({ qrcode: `fake-key-${wechatQrCodes}`, qrcode_img_content: `${wechatBaseUrl}/qr/${wechatQrCodes}.png` });
		return;
	}
	if (url.pathname === "/ilink/bot/get_qrcode_status") {
		wechatStatusReads += 1;
		send({ status: "waiting" });
		return;
	}
	res.writeHead(404).end();
});
await new Promise((resolve) => wechatServer.listen(WECHAT_PORT, "127.0.0.1", resolve));
const wechatBaseUrl = `http://127.0.0.1:${wechatServer.address().port}`;

async function request(method, path, { body, headers = auth, port = SERVE_PORT } = {}) {
	const response = await fetch(`http://127.0.0.1:${port}${path}`, {
		method,
		headers: body === undefined ? headers : { ...headers, "content-type": "application/json" },
		body: body === undefined ? undefined : JSON.stringify(body),
	});
	const text = await response.text();
	let parsed;
	try {
		parsed = JSON.parse(text);
	} catch {
		parsed = text;
	}
	return { status: response.status, body: parsed, headers: response.headers };
}

const workspace = mkdtempSync(join(tmpdir(), "steve-admin-"));
mkdirSync(join(workspace, ".steve"), { recursive: true });
// Every entry point reads the same global directory: point it at the scratch
// workspace so the test never touches the developer's real ~/.steve.
const steveHome = join(workspace, ".steve");
const adminFile = join(workspace, ".steve", "admin.json");
const envFile = join(workspace, ".steve", ".env");

const mock = start("mock", process.execPath, [join(ROOT, "scripts", "mock-server.mjs")], {
	cwd: ROOT,
	env: { ...process.env, MOCK_PORT: String(MOCK_PORT) },
	stdio: ["ignore", "pipe", "pipe"],
});
const serve = start("serve", process.execPath, [join(ROOT, "dist", "entries", "serve.js"), "--port", String(SERVE_PORT), "--token", TOKEN, "--no-watch"], {
	cwd: workspace,
	env: {
		...process.env,
		HOME: workspace,
		STEVE_HOME: steveHome,
		STEVE_DISCOVERY: "off",
		LLM_API_KEY: "mock",
		LLM_MODEL_ID: "mock-model",
		LLM_BASE_URL: `http://127.0.0.1:${MOCK_PORT}/anthropic`,
		FEISHU_APP_ID: "cli_admin_test",
		FEISHU_APP_SECRET: "feishu-secret-1234",
		FEISHU_VERIFICATION_TOKEN: "feishu-verify-1234",
		STEVE_WECHAT_API_BASE: wechatBaseUrl,
	},
	stdio: ["ignore", "pipe", "pipe"],
});
const extraChildren = [];

try {
	await waitFor(() => serve.stderr.includes("listening on"), { label: "serve boot" });

	/* ---------------------------------------------------------------- */
	/* A. 页面与鉴权                                                     */
	/* ---------------------------------------------------------------- */
	const page = await request("GET", "/admin", { headers: {} });
	check("GET /admin 不需要 token", page.status === 200, `status ${page.status}`);
	check("GET /admin 返回 HTML 页面", String(page.headers.get("content-type")).includes("text/html"));
	check("页面包含管理后台标记", typeof page.body === "string" && page.body.includes("Steve 管理后台"));
	check(
		"页面包含模型选择弹窗与可用模型行",
		typeof page.body === "string" && page.body.includes('id="modelPicker"') && page.body.includes('id="pv-modelRows"') && page.body.includes('id="pv-pickModels"'),
	);

	// The page ships its JS inline. A syntax error there leaves every API healthy
	// while the browser silently shows "连接中" forever, so compile what we serve.
	// The page is one big template literal, and an escape such as /\r?\n/ inside it
	// arrives here as a real CR/LF, turning the regex into an unterminated one.
	const inlineScripts = [...String(page.body).matchAll(/<script>([\s\S]*?)<\/script>/g)].map((match) => match[1]);
	check("页面带内联脚本", inlineScripts.length > 0, `${inlineScripts.length} scripts`);
	const scriptErrors = [];
	for (const [index, source] of inlineScripts.entries()) {
		try {
			new Function(source);
		} catch (error) {
			scriptErrors.push(`script #${index}: ${error.message}`);
		}
	}
	check("页面内联脚本都能编译（语法错误会让页面永远停在「连接中」）", scriptErrors.length === 0, scriptErrors.join("; "));

	// `api()` stringifies `options.body` itself, so handing it a pre-stringified
	// payload sends a JSON *string* and every POST route answers
	// "body must be a JSON object". Caught once in the permission page.
	const pageSource = inlineScripts.join("\n");
	const doubleStringified = [...pageSource.matchAll(/body:\s*JSON\.stringify\(/g)];
	check("页面不重复序列化请求体（api() 已经 stringify）", doubleStringified.length === 0, `${doubleStringified.length} 处`);
	check(
		"页面内联脚本不含裸转义序列（模板字符串里会被还原成真字符）",
		inlineScripts.every((source) => !/\\[a-zA-Z]/.test(source.replace(/\\\\/g, ""))),
	);

	const unauthorized = await request("GET", "/admin/api/overview", { headers: {} });
	check("管理 API 缺少 token 返回 401", unauthorized.status === 401, `status ${unauthorized.status}`);

	const overview = await request("GET", "/admin/api/overview");
	check("概览返回版本号", overview.status === 200 && overview.body.version === VERSION, describe(overview.body));
	check("概览返回运行时间与进程信息", typeof overview.body.uptimeMs === "number" && overview.body.uptimeMs >= 0 && typeof overview.body.pid === "number");
	check("概览反映 watch 关闭", overview.body.watchEnabled === false);
	check("概览初始无供应商", overview.body.providerCount === 0 && overview.body.activeProvider === null);

	/* ---------------------------------------------------------------- */
	/* B. 模型供应商                                                     */
	/* ---------------------------------------------------------------- */
	const emptyProviders = await request("GET", "/admin/api/providers");
	check("供应商列表初始为空", emptyProviders.status === 200 && emptyProviders.body.providers.length === 0);

	const saved = await request("POST", "/admin/api/providers/save", {
		body: {
			provider: {
				name: "Test Provider",
				baseUrl: "https://api.example.com/v1",
				apiKey: RAW_KEY,
				defaultModel: "test-model",
				models: ["test-model", "test-model-2"],
				reasoning: true,
				images: true,
			},
		},
	});
	// Saving a provider reaches the running service on the next message, so the
	// console must be told so — `restartRequired: false` is the contract the page
	// reads to decide whether to nag about a restart it no longer needs.
	check("新增供应商成功且不需要重启", saved.status === 200 && saved.body.restartRequired === false, describe(saved.body));
	check("新增响应不包含明文 apiKey", saved.body.provider.apiKeyMasked !== RAW_KEY && String(saved.body.provider.apiKeyMasked).endsWith("7890"));

	const listed = await request("GET", "/admin/api/providers");
	const first = listed.body.providers[0];
	check("供应商列表包含新增项", listed.body.providers.length === 1 && first.name === "Test Provider" && first.models.length === 2);
	check("供应商默认未激活", first.active === false && first.hasApiKey === true);
	check("「支持图片」显式勾选后读回 true", first.images === true, JSON.stringify(first.images));

	const textOnly = await request("POST", "/admin/api/providers/save", {
		body: {
			provider: {
				name: "Text Only",
				baseUrl: "https://api2.example.com/v1",
				apiKey: RAW_KEY,
				defaultModel: "text-model",
				models: ["text-model"],
			},
		},
	});
	check("未传 images 时保存成功", textOnly.status === 200, describe(textOnly.body));
	const textListed = await request("GET", "/admin/api/providers");
	const textOnlyProvider = textListed.body.providers.find((provider) => provider.name === "Text Only");
	// Vision is the default now: a provider only leaves it behind on purpose.
	check("未传 images 时按支持图片处理", textOnlyProvider.images === true, JSON.stringify(textOnlyProvider?.images));
	const disabled = await request("POST", "/admin/api/providers/save", {
		body: {
			provider: {
				name: "Vision Off",
				baseUrl: "https://api2.example.com/v1",
				apiKey: RAW_KEY,
				defaultModel: "text-model",
				models: ["text-model"],
				images: false,
			},
		},
	});
	check("显式关掉图片时保存成功", disabled.status === 200, describe(disabled.body));
	const disabledListed = await request("GET", "/admin/api/providers");
	const disabledProvider = disabledListed.body.providers.find((provider) => provider.name === "Vision Off");
	check("显式关掉后读回 false", disabledProvider.images === false, JSON.stringify(disabledProvider?.images));
	// Rename it without sending `images` at all: absence must keep the opt-out,
	// otherwise any unrelated save silently turns vision back on.
	await request("POST", "/admin/api/providers/save", {
		body: {
			provider: {
				id: disabledProvider.id,
				name: "Vision Off Renamed",
				baseUrl: "https://api2.example.com/v1",
				defaultModel: "text-model",
				models: ["text-model"],
			},
		},
	});
	const afterOmitted = (await request("GET", "/admin/api/providers")).body.providers.find((provider) => provider.id === disabledProvider.id);
	check("编辑时不传 images 会保留关闭状态", afterOmitted.images === false, JSON.stringify(afterOmitted?.images));
	await request("POST", "/admin/api/providers/delete", { body: { id: disabledProvider.id } });
	await request("POST", "/admin/api/providers/delete", { body: { id: textOnlyProvider.id } });

	const activated = await request("POST", "/admin/api/providers/activate", { body: { id: first.id } });
	check("激活供应商成功", activated.status === 200 && activated.body.activeProviderId === first.id);
	const afterActivate = await request("GET", "/admin/api/providers");
	check("激活标记出现在列表", afterActivate.body.providers[0].active === true);
	const activeOverview = await request("GET", "/admin/api/overview");
	check("概览显示激活供应商", activeOverview.body.activeProvider === "Test Provider");

	const persisted = JSON.parse(readFileSync(adminFile, "utf8"));
	check("admin.json 持久化供应商与激活项", persisted.providers.length === 1 && persisted.providers[0].apiKey === RAW_KEY && persisted.activeProviderId === first.id);

	const edited = await request("POST", "/admin/api/providers/save", {
		body: {
			provider: {
				id: first.id,
				name: "Test Provider Renamed",
				baseUrl: `http://127.0.0.1:${MODELS_PORT}`,
				apiKey: "",
				defaultModel: "test-model",
				models: ["test-model"],
				reasoning: false,
			},
		},
	});
	check("编辑供应商成功", edited.status === 200 && edited.body.provider.name === "Test Provider Renamed");
	const afterEdit = JSON.parse(readFileSync(adminFile, "utf8"));
	check("编辑留空 apiKey 时保留原值", afterEdit.providers[0].apiKey === RAW_KEY);

	const fetchedModels = await request("POST", "/admin/api/providers/models", { body: { baseUrl: `http://127.0.0.1:${MODELS_PORT}`, apiKey: RAW_KEY } });
	check("一键获取模型成功", fetchedModels.status === 200 && fetchedModels.body.count === 2, describe(fetchedModels.body));
	check("模型列表去重排序", JSON.stringify(fetchedModels.body.models) === JSON.stringify(["alpha-model", "zeta-model"]));
	check("baseUrl 无 /v1 后缀时补 /v1/models", String(fetchedModels.body.url).endsWith("/v1/models"));
	const alpha = fetchedModels.body.items.find((item) => item.id === "alpha-model");
	const zeta = fetchedModels.body.items.find((item) => item.id === "zeta-model");
	check("返回模型规格（上下文/最大输出/厂商）", alpha !== undefined && alpha.contextWindow === 200000 && alpha.maxTokens === 8192 && alpha.ownedBy === "alpha-labs", describe(alpha));
	check("兼容 context_window 字段名", zeta !== undefined && zeta.contextWindow === 1000000);

	const fetchedWithV1 = await request("POST", "/admin/api/providers/models", { body: { baseUrl: `http://127.0.0.1:${MODELS_PORT}/v1`, apiKey: RAW_KEY } });
	check("baseUrl 已含 /v1 时不再重复拼接", fetchedWithV1.status === 200 && fetchedWithV1.body.url === `http://127.0.0.1:${MODELS_PORT}/v1/models`);

	const fetchedWithStoredKey = await request("POST", "/admin/api/providers/models", { body: { id: first.id } });
	check("编辑时用已存 baseUrl 与 apiKey 获取模型", fetchedWithStoredKey.status === 200 && fetchedWithStoredKey.body.count === 2);

	const modelsUnknownProvider = await request("POST", "/admin/api/providers/models", { body: { id: "nope", baseUrl: `http://127.0.0.1:${MODELS_PORT}` } });
	check("未知供应商获取模型返回 404", modelsUnknownProvider.status === 404);
	const modelsBadUrl = await request("POST", "/admin/api/providers/models", { body: { baseUrl: "ftp://example.com" } });
	check("非法 baseUrl 获取模型返回 400", modelsBadUrl.status === 400);
	const modelsNoUrl = await request("POST", "/admin/api/providers/models", { body: {} });
	check("缺少 baseUrl 获取模型返回 400", modelsNoUrl.status === 400);
	const modelsBadKey = await request("POST", "/admin/api/providers/models", { body: { baseUrl: `http://127.0.0.1:${MODELS_PORT}`, apiKey: "wrong-key" } });
	check("上游鉴权失败时返回 502", modelsBadKey.status === 502 && String(modelsBadKey.body.error).includes("HTTP 401"), describe(modelsBadKey.body));

	// Unsaved edits in the console must reach the listing request: a gateway that
	// routes on the session header answers 400 otherwise and the picker would be
	// unusable exactly when the user is trying to fix that gateway.
	modelsRequests.length = 0;
	const modelsWithEditedHeaders = await request("POST", "/admin/api/providers/models", {
		body: { id: first.id, baseUrl: `http://127.0.0.1:${MODELS_PORT}`, apiKey: RAW_KEY, headers: { "x-opencode-session": "${sessionId}" } },
	});
	const listingHeaders = modelsRequests.at(-1) ?? {};
	check("获取模型带上表单里未保存的请求头", modelsWithEditedHeaders.status === 200 && listingHeaders["x-opencode-session"] !== undefined, JSON.stringify(listingHeaders));
	check("获取模型时占位符已展开（不是字面量）", typeof listingHeaders["x-opencode-session"] === "string" && !listingHeaders["x-opencode-session"].includes("${"), String(listingHeaders["x-opencode-session"]));

	modelsRequests.length = 0;
	await request("POST", "/admin/api/providers/models", { body: { id: first.id, baseUrl: `http://127.0.0.1:${MODELS_PORT}`, apiKey: RAW_KEY } });
	check("未配置请求头时不额外发送", (modelsRequests.at(-1) ?? {})["x-opencode-session"] === undefined, JSON.stringify(modelsRequests.at(-1)));

	const deletedUnknown = await request("POST", "/admin/api/providers/delete", { body: { id: "nope" } });
	check("删除未知供应商返回 404", deletedUnknown.status === 404);
	const deleted = await request("POST", "/admin/api/providers/delete", { body: { id: first.id } });
	check("删除供应商成功且不需要重启", deleted.status === 200 && deleted.body.restartRequired === false, describe(deleted.body));
	const afterDelete = await request("GET", "/admin/api/providers");
	check("删除后供应商列表为空且无激活项", afterDelete.body.providers.length === 0 && afterDelete.body.activeProviderId === null);

	/* ---------------------------------------------------------------- */
	/* C. 网关（飞书）                                                   */
	/* ---------------------------------------------------------------- */
	const gateways = await request("GET", "/admin/api/gateways");
	check("网关显示飞书已配置", gateways.status === 200 && gateways.body.feishu.configured === true && gateways.body.feishu.hasSecret === true);
	check("网关 App ID 已掩码", String(gateways.body.feishu.appIdMasked).startsWith("****"));
	check("网关仅飞书可用，其它为规划中", gateways.body.available.includes("feishu") && gateways.body.planned.includes("wecom"));

	const gatewaySaved = await request("POST", "/admin/api/gateways/save", {
		body: { feishu: { appSecret: "new-secret-5678", encryptKey: "enc-key-9999", apiBase: "http://127.0.0.1:8951" } },
	});
	check("保存网关配置成功并要求重启", gatewaySaved.status === 200 && gatewaySaved.body.restartRequired === true);
	const envText = readFileSync(envFile, "utf8");
	check("~/.steve/.env 写入新的 secret", envText.includes('FEISHU_APP_SECRET="new-secret-5678"') || envText.includes("FEISHU_APP_SECRET=new-secret-5678"));
	check("~/.steve/.env 写入 encryptKey 与 apiBase", /FEISHU_ENCRYPT_KEY=/.test(envText) && /FEISHU_API_BASE=/.test(envText));
	check("~/.steve/.env 保留未修改的 App ID 不在文件里（留空=保持不变）", !envText.includes("FEISHU_APP_ID"));
	const echoed = await request("GET", "/admin/api/gateways");
	check("保存后网关状态立即回显 secret", echoed.body.feishu.hasSecret === true);
	check("保存后网关状态立即回显 encryptKey 与 apiBase", echoed.body.feishu.hasEncryptKey === true && echoed.body.feishu.apiBase === "http://127.0.0.1:8951");
	check("保存后网关仍处于已配置", echoed.body.feishu.configured === true);

	const gatewayCleared = await request("POST", "/admin/api/gateways/save", { body: { clear: true } });
	check("清空网关配置成功", gatewayCleared.status === 200);
	const afterClear = await request("GET", "/admin/api/gateways");
	check("清空后网关状态立即回显为未配置", afterClear.body.feishu.configured === false && afterClear.body.feishu.hasSecret === false && afterClear.body.feishu.hasEncryptKey === false);
	const envAfterClear = readFileSync(envFile, "utf8");
	check("清空后 .env 移除飞书配置", !envAfterClear.includes("FEISHU_APP_SECRET") && !envAfterClear.includes("FEISHU_API_BASE"));
	// Restore the gateway values the later system/file checks expect in .env.
	const gatewayRestored = await request("POST", "/admin/api/gateways/save", {
		body: { feishu: { appId: "cli_admin_test", appSecret: "new-secret-5678", encryptKey: "enc-key-9999", apiBase: "http://127.0.0.1:8951" } },
	});
	check("恢复网关配置成功", gatewayRestored.status === 200 && gatewayRestored.body.restartRequired === true);

	/* ---------------------------------------------------------------- */
	/* C1. 微信 ClawBot 网关                                             */
	/* ---------------------------------------------------------------- */
	// 没有登录文件时是「未登录」，并且不允许登录态冒充。
	const wechatFile = join(steveHome, "wechat.json");
	const wechatInitial = await request("GET", "/admin/api/gateways/wechat");
	check("微信网关未登录时状态为未登录", wechatInitial.status === 200 && wechatInitial.body.status.enabled === false && wechatInitial.body.status.willAnswer === false);
	check("微信网关在网关列表里可见", Array.isArray(gateways.body.available) && gateways.body.available.includes("wechat"));
	check("微信网关不回传 token", !JSON.stringify(wechatInitial.body).includes("botToken"));

	// 一个没有 owner 的登录：能连上，但谁都不答——这正是控制台要说明的那种状态。
	writeFileSync(
		wechatFile,
		JSON.stringify({ botToken: "test-bot-token", loginTime: "2026-11-27T00:00:00.000Z" }),
		{ mode: 0o600 },
	);
	const wechatOwnerless = await request("GET", "/admin/api/gateways");
	check("有登录但没有 owner 时状态是「登录了但不答」", wechatOwnerless.body.wechat.enabled === true && wechatOwnerless.body.wechat.willAnswer === false);
	check("没有 owner 时给出解释", typeof wechatOwnerless.body.wechat.note === "string" && wechatOwnerless.body.wechat.note.length > 0);

	// 带上扫码人身份：这是真正的可用状态。
	writeFileSync(
		wechatFile,
		JSON.stringify({ botToken: "test-bot-token", ownerId: "wxid_owner", botId: "bot-1", loginTime: "2026-11-27T00:00:00.000Z" }),
		{ mode: 0o600 },
	);
	const wechatReady = await request("GET", "/admin/api/gateways/wechat");
	check("有 owner 时微信网关回答该号", wechatReady.body.status.enabled === true && wechatReady.body.status.willAnswer === true);
	check("微信网关显示扫码的号与机器人 ID", wechatReady.body.status.ownerId === "wxid_owner" && wechatReady.body.status.botId === "bot-1");
	check("微信网关显示登录文件路径", String(wechatReady.body.status.sessionFile).endsWith("wechat.json"));
	check("可用状态下不再提示拒绝", wechatReady.body.status.note === undefined);

	// 退出登录：文件被删，状态回到未登录；再次执行也不报错（幂等）。
	const wechatLogout = await request("POST", "/admin/api/gateways/wechat/logout", { body: {} });
	check("微信退出登录成功并要求重启", wechatLogout.status === 200 && wechatLogout.body.restartRequired === true);
	check("退出登录后文件消失", !existsSync(wechatFile));
	const wechatAfterLogout = await request("GET", "/admin/api/gateways/wechat");
	check("退出登录后状态回到未登录", wechatAfterLogout.body.status.enabled === false);
	const wechatLogoutAgain = await request("POST", "/admin/api/gateways/wechat/logout", { body: {} });
	check("重复退出登录不报错", wechatLogoutAgain.status === 200);

	// 扫码登录是多步的：先拿二维码（立即返回图片），再轮询状态。旧版把它做成
	// 一个阻塞请求，页面永远停在「正在获取二维码…」，关掉弹窗后锁也不释放。
	const wechatStart = await request("POST", "/admin/api/gateways/wechat/login", { body: {} });
	// The image must be something an <img> can draw. ClawBot hands back a web page
	// that draws itself with JavaScript, so the server encodes the URL into a PNG.
	const wechatStartBusy = String(wechatStart.body?.qr?.image ?? "").startsWith("data:image/png;base64,") && String(wechatStart.body?.qr?.key ?? "") !== "";
	check("扫码登录立刻返回二维码图片而不是等扫码完成", wechatStart.status === 200 && wechatStartBusy, JSON.stringify(wechatStart.body).slice(0, 200));
	check("扫码登录告诉页面要等多久", typeof wechatStart.body?.expiresInMs === "number" && wechatStart.body.expiresInMs > 0);
	const wechatStartAgain = await request("POST", "/admin/api/gateways/wechat/login", { body: {} });
	check("已经有一次登录在进行时拒绝第二次", wechatStartAgain.status === 409);
	const wechatWaiting = await request("GET", "/admin/api/gateways/wechat/login/status");
	check("轮询状态返回 waiting 且带回同一张二维码", wechatWaiting.status === 200 && wechatWaiting.body.state === "waiting" && wechatWaiting.body.qr?.key === wechatStart.body?.qr?.key, JSON.stringify(wechatWaiting.body).slice(0, 200));
	const wechatCancel = await request("POST", "/admin/api/gateways/wechat/login/cancel", { body: {} });
	check("取消登录释放锁", wechatCancel.status === 200 && wechatCancel.body.cancelled === true);
	const wechatAfterCancel = await request("GET", "/admin/api/gateways/wechat/login/status");
	check("取消后没有进行中的登录", wechatAfterCancel.status === 409);
	const wechatRestart = await request("POST", "/admin/api/gateways/wechat/login", { body: {} });
	check("取消后可以重新发起登录", wechatRestart.status === 200);
	await request("POST", "/admin/api/gateways/wechat/login/cancel", { body: {} });

	/* ---------------------------------------------------------------- */
	/* C2. 联网搜索                                                      */
	/* ---------------------------------------------------------------- */
	const searchInitial = await request("GET", "/admin/api/search");
	check("搜索列出全部 provider", searchInitial.status === 200 && searchInitial.body.providers.length === 5, JSON.stringify(searchInitial.body.providers?.map((item) => item.id)));
	check("无 key 时默认走无 key 源", searchInitial.body.active === "duckduckgo", String(searchInitial.body.active));
	check("无 key 时未点名", searchInitial.body.pinned === false && searchInitial.body.requested === null);
	check("无 key 源标注为无需 key", searchInitial.body.providers.filter((item) => item.keyless).map((item) => item.id).join(",") === "duckduckgo,wikipedia");
	check("响应不回传 key 本身", !JSON.stringify(searchInitial.body).includes("tvly-"));

	const searchSaved = await request("POST", "/admin/api/search/save", {
		body: { tavily: "tvly-test-1234" },
	});
	check("保存搜索 key 成功", searchSaved.status === 200 && searchSaved.body.ok === true);
	check("保存搜索 key 不需要重启", searchSaved.body.restartRequired === false);
	const envSearch = readFileSync(envFile, "utf8");
	check("~/.steve/.env 写入 TAVILY_API_KEY", /TAVILY_API_KEY=tvly-test-1234/.test(envSearch), envSearch.split("\n").filter((line) => line.includes("TAVILY")).join("|"));
	const searchAfterKey = await request("GET", "/admin/api/search");
	check("配了 key 后自动切到 Tavily", searchAfterKey.body.active === "tavily", String(searchAfterKey.body.active));
	check("配了 key 后 provider 标记为已配置", searchAfterKey.body.providers.find((item) => item.id === "tavily")?.hasKey === true);

	const pinned = await request("POST", "/admin/api/search/save", { body: { provider: "brave" } });
	check("点名 provider 保存成功", pinned.status === 200);
	const pinnedState = await request("GET", "/admin/api/search");
	check("点名但缺 key 时搜索关闭而不是降级", pinnedState.body.active === null && pinnedState.body.pinned === true, JSON.stringify(pinnedState.body.active));
	const unpinned = await request("POST", "/admin/api/search/save", { body: { provider: "" } });
	check("清空点名恢复自动", unpinned.status === 200);
	const autoAgain = await request("GET", "/admin/api/search");
	check("清空点名后回到有 key 的源", autoAgain.body.active === "tavily" && autoAgain.body.pinned === false);

	const clearedKey = await request("POST", "/admin/api/search/save", { body: { clear: "tavily" } });
	check("清除单个 provider 的 key 成功", clearedKey.status === 200);
	const afterClearKey = await request("GET", "/admin/api/search");
	check("清除 key 后回落到无 key 源", afterClearKey.body.active === "duckduckgo", String(afterClearKey.body.active));
	check("清除 key 后 .env 不再有该行", !readFileSync(envFile, "utf8").includes("TAVILY_API_KEY"));

	const unknownProvider = await request("POST", "/admin/api/search/save", { body: { provider: "nope" } });
	check("未知 provider 被拒绝", unknownProvider.status === 400);
	const clearMissing = await request("POST", "/admin/api/search/save", { body: { clear: "exa" } });
	check("清除不存在的 key 返回 400", clearMissing.status === 400);
	const emptySave = await request("POST", "/admin/api/search/save", { body: {} });
	check("空提交被拒绝", emptySave.status === 400);
	const badTest = await request("POST", "/admin/api/search/test", { body: { provider: "exa" } });
	check("测试未配 key 的 provider 时提示先填 key", badTest.status === 400, JSON.stringify(badTest.body));
	const unknownTest = await request("POST", "/admin/api/search/test", { body: { provider: "nope" } });
	check("测试未知 provider 返回 400", unknownTest.status === 400);

	// The console renders the payload above; check the states it has to survive, using the
	// page's own renderSearch lifted out of the inline script.
	const pageScript = inlineScripts.join("\n");
	const renderSource = (() => {
		const start = pageScript.indexOf("function renderSearch(");
		if (start < 0) return "";
		let depth = 0;
		const open = pageScript.indexOf("{", start);
		for (let index = open; index < pageScript.length; index += 1) {
			if (pageScript[index] === "{") depth += 1;
			else if (pageScript[index] === "}" && --depth === 0) return pageScript.slice(start, index + 1);
		}
		return "";
	})();
	const renderWith = (search) => {
		const nodes = new Map();
		const byId = (id) => {
			if (!nodes.has(id)) nodes.set(id, { id, innerHTML: "", textContent: "", value: "" });
			return nodes.get(id);
		};
		const scope = {
			byId,
			state: { search },
			escapeHtml: (value) => String(value).replace(/[&<>"]/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[character]),
			badge: (text, tone) => `<span class="badge ${tone}">${text}</span>`,
			kvRow: (label, value) => `<div class="kv"><span class="kv-key">${label}</span><span class="kv-val">${value}</span></div>`,
		};
		new Function(...Object.keys(scope), `${renderSource}\nrenderSearch();`)(...Object.values(scope));
		return byId;
	};
	check("控制台渲染函数可从页面里提取", renderSource !== "");
	const autoView = await request("GET", "/admin/api/search");
	const rendered = renderWith(autoView.body);
	check("控制台渲染出每个 provider 一行", rendered("searchProviders").innerHTML.split('class="kv"').length - 1 === 5);
	check("控制台渲染出活跃源徽标", rendered("searchActive").innerHTML.includes("DuckDuckGo"), rendered("searchActive").innerHTML);
	check("控制台为无 key 源标注不稳定", rendered("searchActive").innerHTML.includes("无 key"));
	const pinnedView = renderWith({ ...autoView.body, active: null, requested: "brave", pinned: true });
	check("点名缺 key 时控制台说清搜索不会注册", pinnedView("searchActiveNote").innerHTML.includes("不会注册"));
	check("点名缺 key 时徽标显示已关闭", pinnedView("searchActive").innerHTML.includes("已关闭"));
	const offView = renderWith({ ...autoView.body, active: null, requested: "none", pinned: false });
	check("关闭搜索时提示只留 web_fetch", offView("searchActiveNote").textContent.includes("web_fetch"));

	/* ---------------------------------------------------------------- */
	/* D. 定时提醒                                                       */
	/* ---------------------------------------------------------------- */
	const emptySchedules = await request("GET", "/admin/api/schedules");
	check("定时提醒列表初始为空", emptySchedules.status === 200 && Array.isArray(emptySchedules.body.reminders) && emptySchedules.body.reminders.length === 0);

	const scheduleSaved = await request("POST", "/admin/api/schedules/save", {
		body: {
			name: "daily-report",
			cron: "0 9 * * 1",
			timezone: "Asia/Shanghai",
			prompt: "整理上周的会议纪要",
		},
	});
	check("新增定时提醒成功且不用重启", scheduleSaved.status === 200 && scheduleSaved.body.restartRequired === false, describe(scheduleSaved.body));
	const remindersFile = join(workspace, ".steve", "reminders.json");
	const rawReminders = readFileSync(remindersFile, "utf8");
	// reminders.json is a bare array; older builds wrote an object with a
	// "reminders" key, and staying tolerant keeps the check readable.
	const parsedReminders = JSON.parse(rawReminders);
	const savedReminders = Array.isArray(parsedReminders) ? parsedReminders : (parsedReminders.reminders ?? []);
	const savedOne = savedReminders.find((item) => item.name === "daily-report");
	check("reminders.json 写入提醒", savedOne !== undefined && savedOne.cron === "0 9 * * 1", String(rawReminders).slice(0, 400));
	const listedSchedules = await request("GET", "/admin/api/schedules");
	check(
		"定时提醒列表返回字段完整",
		listedSchedules.body.reminders.length === 1 &&
			listedSchedules.body.reminders[0].prompt === "整理上周的会议纪要" &&
			listedSchedules.body.reminders[0].kind === "cron" &&
			typeof listedSchedules.body.reminders[0].nextAt === "number",
		JSON.stringify(listedSchedules.body.reminders),
	);

	const badCron = await request("POST", "/admin/api/schedules/save", { body: { name: "bad", cron: "99 9 * * *", prompt: "x" } });
	check("非法 cron 返回 400", badCron.status === 400);
	check("非法 cron 的响应体不是成功载荷", badCron.body.ok === false, describe(badCron.body));

	const ran = await request("POST", "/admin/api/schedules/run", { body: { name: "daily-report" } });
	check("立即运行定时任务返回 runId", ran.status === 202 && typeof ran.body.runId === "string", describe(ran.body));
	// A reminder runs on its own stream (reminder-<name>); the console "run now"
	// button submits to that same stream, so watch it rather than an old target.
	const targetStream = String(ran.body.streamId ?? "");
	const streamLog = createStreamLog({ dir: join(workspace, ".steve", "streams") });
	const raced = await waitFor(
		async () => {
			const events = await streamLog.read(targetStream);
			return events.some((event) => event.type === "run.settled") ? events : undefined;
		},
		{ label: "scheduled background run" },
	);
	check("定时任务产生后台 run", raced.some((event) => event.type === "run.started" && event.mode === "background"));
	check("定时任务投递了提示词", raced.some((event) => event.type === "user.message" && event.text === "整理上周的会议纪要"));
	streamLog.close();

	const scheduleDeleted = await request("POST", "/admin/api/schedules/delete", { body: { name: "daily-report" } });
	check("删除定时任务成功", scheduleDeleted.status === 200);
	const afterDeleteRaw = JSON.parse(readFileSync(remindersFile, "utf8"));
	const remainingReminders = Array.isArray(afterDeleteRaw) ? afterDeleteRaw : (afterDeleteRaw.reminders ?? []);
	check("删除后 reminders.json 里不再有它", remainingReminders.every((item) => item.name !== "daily-report"));
	const deletedMissing = await request("POST", "/admin/api/schedules/delete", { body: { name: "daily-report" } });
	check("删不存在的提醒返回 ok:false", deletedMissing.body.ok === false, describe(deletedMissing.body));

	/* ---------------------------------------------------------------- */
	/* E. 系统：信息 / 日志 / 文件 / 重启                                 */
	/* ---------------------------------------------------------------- */
	const system = await request("GET", "/admin/api/system");
	check("系统信息返回版本与日志级别", system.status === 200 && system.body.version === VERSION && system.body.logLevel === "info");
	check("系统信息列出配置文件", Array.isArray(system.body.files) && system.body.files.some((file) => file.path === adminFile && file.exists === true));
	// The state dir moved to ~/.steve; a leftover <cwd>/.steve/admin.json must not
	// be read. Reporting the path is how a user with an empty provider list finds
	// out which file the process actually uses.
	check("系统信息报出实际读取的 admin.json 路径", system.body.adminFile === adminFile, String(system.body.adminFile));

	const logsaved = await request("POST", "/admin/api/system/save", { body: { logLevel: "debug" } });
	check("保存日志级别成功", logsaved.status === 200 && logsaved.body.logLevel === "debug");
	const systemAfter = await request("GET", "/admin/api/system");
	check("日志级别已生效", systemAfter.body.logLevel === "debug");
	const adminAfter = JSON.parse(readFileSync(adminFile, "utf8"));
	check("日志级别持久化到 admin.json", adminAfter.logLevel === "debug");

	const personaSaved = await request("POST", "/admin/api/system/save", { body: { persona: "  回答用中文，先给结论。  " } });
	check("保存角色设定成功", personaSaved.status === 200 && personaSaved.body.persona === "回答用中文，先给结论。", JSON.stringify(personaSaved.body));
	const personaBack = await request("GET", "/admin/api/system");
	check("角色设定可读回（已去首尾空白）", personaBack.body.persona === "回答用中文，先给结论。", JSON.stringify(personaBack.body.persona));
	const overviewPersona = await request("GET", "/admin/api/overview");
	check("概览也带角色设定", overviewPersona.body.persona === "回答用中文，先给结论。", JSON.stringify(overviewPersona.body.persona));
	const personaPersisted = JSON.parse(readFileSync(adminFile, "utf8"));
	check("角色设定持久化到 admin.json", personaPersisted.persona === "回答用中文，先给结论。", JSON.stringify(personaPersisted.persona));
	const personaBad = await request("POST", "/admin/api/system/save", { body: { persona: 42 } });
	check("角色设定拒绝非字符串", personaBad.status === 400);
	const personaKeptLevel = await request("GET", "/admin/api/system");
	check("只改角色设定不动日志级别", personaKeptLevel.body.logLevel === "debug");
	const personaCleared = await request("POST", "/admin/api/system/save", { body: { persona: "   " } });
	check("清空角色设定返回空串", personaCleared.status === 200 && personaCleared.body.persona === "");
	const personaGone = JSON.parse(readFileSync(adminFile, "utf8"));
	check("清空后 admin.json 不再保留该字段", personaGone.persona === undefined, JSON.stringify(personaGone.persona));

	/* ---------------------------------------------------------------- */
	/* E2. MCP：控制台能看、能改、改完不用重启                            */
	/* ---------------------------------------------------------------- */
	// The console is the only place a person adds an MCP server, and a personal
	// agent cannot afford a restart per server. What matters is that a save is
	// *the same* change as editing the file, and that the page has the controls.
	const mcpEmpty = await request("GET", "/admin/api/mcp");
	check("MCP 面板能读到配置（空文件也不报错）", mcpEmpty.status === 200 && Array.isArray(mcpEmpty.body.servers), describe(mcpEmpty.body));
	check("MCP 面板报出配置文件路径", String(mcpEmpty.body.file).endsWith("mcp.json"), String(mcpEmpty.body.file));

	const mcpSaved = await request("POST", "/admin/api/mcp/save", {
		body: { servers: [{ name: "demo", entry: { command: process.execPath, args: ["-e", "0"] } }] },
	});
	check("控制台保存 MCP 成功", mcpSaved.status === 200 && mcpSaved.body.ok === true, describe(mcpSaved.body));
	check("保存 MCP 明确说不用重启", mcpSaved.body.restartRequired === false, JSON.stringify(mcpSaved.body.restartRequired));
	const mcpFile = JSON.parse(readFileSync(join(steveHome, "mcp.json"), "utf8"));
	check("保存写进了 mcp.json", mcpFile.mcpServers?.demo?.command === process.execPath, JSON.stringify(mcpFile));

	const mcpBad = await request("POST", "/admin/api/mcp/save", { body: { servers: [{ name: "bad", entry: { args: ["-e", "0"] } }] } });
	check("控制台拒绝没有命令的 MCP 条目", mcpBad.status === 400 && String(mcpBad.body.error ?? "").includes("command"), describe(mcpBad.body));
	const mcpBadName = await request("POST", "/admin/api/mcp/save", { body: { servers: [{ name: "  ", entry: { command: "x" } }] } });
	check("控制台拒绝空名字", mcpBadName.status === 400, describe(mcpBadName.body));

	const mcpRemoved = await request("POST", "/admin/api/mcp/save", { body: { servers: [] } });
	check("控制台能删掉 MCP 条目", mcpRemoved.status === 200 && mcpRemoved.body.servers.length === 0, describe(mcpRemoved.body));

	// The page must actually offer this: a route nobody can reach is not a feature.
	check("控制台有 MCP 页签", String(page.body).includes('id="view-mcp"') && String(page.body).includes('data-view="mcp"'));
	check("MCP 页签有添加表单与列表", String(page.body).includes('id="mcpForm"') && String(page.body).includes('id="mcpList"'));
	check("MCP 页签说明保存后不用重启", String(page.body).includes("不用重启"));
	const mcpSource = inlineScripts.join("\n");
	check("MCP 面板走同一套保存接口", mcpSource.includes("/admin/api/mcp/save"));

	/* ---------------------------------------------------------------- */
	/* E4. 技能：名单、正文、保存/删除都走同一条路                         */
	/* ---------------------------------------------------------------- */
	// A skill is a folder with a SKILL.md that the model opens only when it needs
	// it. The console is where a person writes one, so what matters here is that
	// the page can list what is installed, show the body it would hand the model,
	// write a new one in the same layout, and say the change needs no restart.
	const skillsEmpty = await request("GET", "/admin/api/skills");
	check("技能面板能读到目录（没有技能也不报错）", skillsEmpty.status === 200 && Array.isArray(skillsEmpty.body.skills), describe(skillsEmpty.body));
	check("技能面板报出目录路径", String(skillsEmpty.body.dir).endsWith(join(".steve", "skills")), String(skillsEmpty.body.dir));

	const skillSaved = await request("POST", "/admin/api/skills/save", {
		body: { action: "save", name: "release-notes", description: "把提交整理成发布说明", body: "# 步骤\n1. 跑 git log。" },
	});
	check("控制台保存技能成功", skillSaved.status === 200 && skillSaved.body.ok === true, describe(skillSaved.body));
	check("保存技能明确说不用重启", skillSaved.body.restartRequired === false, JSON.stringify(skillSaved.body.restartRequired));
	check("保存后列表里就有它", (skillSaved.body.skills ?? []).some((skill) => skill.name === "release-notes"), JSON.stringify(skillSaved.body.skills));
	const skillFile = readFileSync(join(steveHome, "skills", "release-notes", "SKILL.md"), "utf8");
	check("按约定写成带 front matter 的 SKILL.md", skillFile.startsWith("---\nname: release-notes\ndescription: 把提交整理成发布说明\n---\n"), skillFile.slice(0, 160));

	const skillBody = await request("GET", "/admin/api/skills/body?name=release-notes");
	check("详情接口给出模型会看到的正文", skillBody.status === 200 && String(skillBody.body.body).includes("跑 git log"), describe(skillBody.body));
	const skillMissing = await request("GET", "/admin/api/skills/body?name=nope");
	check("问不存在的技能是 404 且 ok:false", skillMissing.status === 404 && skillMissing.body.ok === false, describe(skillMissing.body));
	const skillBadName = await request("POST", "/admin/api/skills/save", { body: { action: "save", name: "Bad Name", description: "x", body: "y" } });
	check("控制台拒绝非法技能名", skillBadName.status === 400 && skillBadName.body.ok === false, describe(skillBadName.body));
	const skillNoDescription = await request("POST", "/admin/api/skills/save", { body: { action: "save", name: "no-desc", description: " ", body: "y" } });
	check("控制台拒绝缺描述（模型靠它判断何时打开）", skillNoDescription.status === 400 && String(skillNoDescription.body.error).includes("description"), describe(skillNoDescription.body));
	const skillRemoved = await request("POST", "/admin/api/skills/save", { body: { action: "delete", name: "release-notes" } });
	check("控制台能删掉技能", skillRemoved.status === 200 && !(skillRemoved.body.skills ?? []).some((skill) => skill.name === "release-notes"), describe(skillRemoved.body));

	check("控制台有技能页签", String(page.body).includes('id="view-skills"') && String(page.body).includes('data-view="skills"'));
	check("技能页签有新增表单、列表与详情", String(page.body).includes('id="skillForm"') && String(page.body).includes('id="skillList"') && String(page.body).includes('id="skillDetailBody"'));
	const skillSource = inlineScripts.join("\n");
	check("技能面板走同一套接口", skillSource.includes("/admin/api/skills/save") && skillSource.includes("/admin/api/skills/body"));

	/* ---------------------------------------------------------------- */
	/* E5. 定时提醒：控制台与聊天共用 reminders.json                        */
	/* ---------------------------------------------------------------- */
	// A reminder set from a chat and one saved here are the same row in
	// ~/.steve/reminders.json, so the page must read and write that file — it used
	// to read a different one, which is why "10 分钟后提醒我" never showed up.
	const remindersEmpty = await request("GET", "/admin/api/schedules");
	check("定时提醒面板读的是 reminders.json", remindersEmpty.status === 200 && remindersEmpty.body.ok === true && String(remindersEmpty.body.file).endsWith("reminders.json"), describe(remindersEmpty.body));
	check("定时提醒面板报出条数而不是只有列表", remindersEmpty.body.counts !== undefined && Array.isArray(remindersEmpty.body.reminders), describe(remindersEmpty.body));

	const reminderSaved = await request("POST", "/admin/api/schedules/save", { body: { name: "weekly", cron: "30 8 * * 1", prompt: "整理上周的提交" } });
	check("控制台能新增提醒", reminderSaved.status === 200 && reminderSaved.body.ok === true, describe(reminderSaved.body));
	check("新增提醒明确说不用重启", reminderSaved.body.restartRequired === false, JSON.stringify(reminderSaved.body.restartRequired));
	const reminderRaw = JSON.parse(readFileSync(join(steveHome, "reminders.json"), "utf8"));
	const reminderRows = Array.isArray(reminderRaw) ? reminderRaw : (reminderRaw.reminders ?? []);
	check("新增的提醒写进 reminders.json", reminderRows.some((item) => item.name === "weekly" && item.cron === "30 8 * * 1"), JSON.stringify(reminderRows));
	const reminderListed = await request("GET", "/admin/api/schedules");
	const listedWeekly = (reminderListed.body.reminders ?? []).find((item) => item.name === "weekly");
	check("列表里能算出下次触发时间", Number(listedWeekly?.nextAt) > Date.now(), JSON.stringify(listedWeekly));
	check("列表里写着推送到哪个渠道", typeof listedWeekly?.channel === "string" && listedWeekly.channel.length > 0, JSON.stringify(listedWeekly));

	const reminderBadCron = await request("POST", "/admin/api/schedules/save", { body: { name: "bad", cron: "nope", prompt: "x" } });
	check("控制台拒绝坏 cron", reminderBadCron.status === 400 && reminderBadCron.body.ok === false, describe(reminderBadCron.body));
	const reminderNoPrompt = await request("POST", "/admin/api/schedules/save", { body: { name: "empty", cron: "0 9 * * *", prompt: " " } });
	check("控制台拒绝空内容", reminderNoPrompt.status === 400 && reminderNoPrompt.body.ok === false, describe(reminderNoPrompt.body));
	const reminderRemoved = await request("POST", "/admin/api/schedules/delete", { body: { name: "weekly" } });
	check("控制台能删除提醒", reminderRemoved.status === 200 && reminderRemoved.body.ok === true, describe(reminderRemoved.body));
	const reminderMissing = await request("POST", "/admin/api/schedules/delete", { body: { name: "weekly" } });
	check("删不存在的提醒会明确报错", reminderMissing.body.ok === false && String(reminderMissing.body.error).includes("没有叫"), describe(reminderMissing.body));

	check("控制台有定时提醒页签", String(page.body).includes('id="view-schedules"') && String(page.body).includes('data-view="schedules"'));
	check("定时提醒页说明了与聊天共用一份数据", String(page.body).includes("同一份数据"));
	const reminderSource = inlineScripts.join("\n");
	check("定时提醒面板走同一套接口", reminderSource.includes("/admin/api/schedules/save") && reminderSource.includes("data.reminders"));

	/* ---------------------------------------------------------------- */
	/* F. 只靠控制台也能启动（没有 .env）                                  */
	/* ---------------------------------------------------------------- */
	// The console writes providers; an entry point must then start from that
	// alone, otherwise a fresh machine can never be configured from the UI.
	// Earlier sections delete the only provider, so save and activate one again:
	// this is the state a real user is in after configuring the console.
	const consoleProvider = await request("POST", "/admin/api/providers/save", {
		body: {
			provider: {
				name: "Console Only",
				baseUrl: `http://127.0.0.1:${MODELS_PORT}/v1`,
				apiKey: "sk-console-only",
				defaultModel: "console-model",
				models: ["console-model"],
				reasoning: false,
			},
		},
	});
	check("为启动检查保存一个供应商", consoleProvider.status === 200, describe(consoleProvider.body));
	await request("POST", "/admin/api/providers/activate", { body: { id: consoleProvider.body.provider.id } });
	const savedProvider = JSON.parse(readFileSync(adminFile, "utf8"));
	check("控制台里留着激活的供应商", savedProvider.activeProviderId !== undefined && savedProvider.providers.length >= 1, JSON.stringify(savedProvider.activeProviderId));
	// Keep the contents: the file viewer below checks masking against this file.
	const envBackup = readFileSync(envFile, "utf8");
	rmSync(envFile, { force: true });
	const noEnv = start("serve-noenv", process.execPath, [join(ROOT, "dist", "entries", "serve.js"), "--port", String(ENV_LESS_PORT)], {
		cwd: workspace,
		env: {
			...process.env,
			HOME: workspace,
			STEVE_HOME: steveHome,
			STEVE_DISCOVERY: "off",
			LLM_API_KEY: "",
			LLM_MODEL_ID: "",
			LLM_BASE_URL: "",
		},
		stdio: ["ignore", "pipe", "pipe"],
	});
	extraChildren.push(noEnv.child);
	const booted = await waitFor(() => (noEnv.stderr.includes("listening on") ? true : undefined), { timeout: 10_000, label: "serve boot without .env" }).catch(() => false);
	check("没有 .env 时用控制台里的供应商启动", booted === true, noEnv.stderr.slice(-300));
	// Without `.env` but with an active provider the service is fully configured, so
	// there is no warning to print: the env half of the config is simply unused.
	check("控制台供应商在用时不必再抱怨 .env", !noEnv.stderr.includes("no model configured yet"), noEnv.stderr.slice(-200));
	await stop(noEnv.child);
	writeFileSync(envFile, envBackup);

	const maskedFile = await request("GET", `/admin/api/files?path=${encodeURIComponent(envFile)}&reveal=0`);
	check("文件查看默认掩码", maskedFile.status === 200 && maskedFile.body.masked === true && String(maskedFile.body.content).includes("****5678"), describe(maskedFile.body));
	check("掩码内容不含明文 secret", !String(maskedFile.body.content).includes("new-secret-5678"));
	const revealed = await request("GET", `/admin/api/files?path=${encodeURIComponent(envFile)}&reveal=1`);
	check("显式 reveal=1 返回原文", revealed.body.masked === false && String(revealed.body.content).includes("new-secret-5678"));
	const badFile = await request("GET", "/admin/api/files?path=..%2F..%2Fetc%2Fpasswd");
	check("文件查看拒绝白名单外路径", badFile.status === 400);
	const unknownApi = await request("GET", "/admin/api/nope");
	check("未知管理 API 返回 404", unknownApi.status === 404);

	check("重启前服务仍在运行", !serve.exited);
	const restarted = await request("POST", "/admin/api/system/restart");
	check("重启接口返回 202", restarted.status === 202 && restarted.body.restarting === true);
	const exited = await waitFor(() => (serve.exited ? true : undefined), { timeout: 6000, label: "restart exit" });
	check("重启接口让进程以 75 退出（交给 supervisor）", exited && serve.code === 75, `code ${serve.code}`);
	// No supervisor here, so serve hands the job to a detached `steve-reload restart`,
	// which stops us and starts a SECOND serve on this port. If that replacement
	// outlives the test it holds the port, the next run's serve never prints
	// "listening on" (it dies on EADDRINUSE), and everything after looks unrelated —
	// that cascade is what made this script fail with "timed out waiting for serve boot".
	// So: catch it once it is up, then stop it and wait for the port to be free.
	const replacement = await waitFor(() => listeningPid(SERVE_PORT), { timeout: 15_000, label: "steve-reload to start the replacement" })
		.catch(() => undefined);
	if (replacement !== undefined) {
		try {
			process.kill(replacement, "SIGKILL");
		} catch {
			/* already gone */
		}
	}
	await waitFor(async () => ((await listeningPid(SERVE_PORT)) === undefined ? true : undefined), {
		timeout: 10_000,
		label: "the port to be free again",
	}).catch(() => undefined);
	check("重启后的新进程已被清理，端口重新空闲", (await listeningPid(SERVE_PORT)) === undefined);
} catch (error) {
	check("测试执行未抛异常", false, describe(error));
} finally {
	modelsServer.close();
	wechatServer.closeAllConnections?.();
	wechatServer.close();
	for (const child of extraChildren) await stop(child);
	await stop(serve.child);
	await stop(mock.child);
	if (existsSync(workspace)) rmSync(workspace, { recursive: true, force: true });
}

process.stdout.write(`\n${checks - failures.length}/${checks} checks passed\n`);
if (failures.length > 0) {
	process.stdout.write(`failed: ${failures.join(", ")}\n`);
	process.exit(1);
}
