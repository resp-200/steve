#!/usr/bin/env node
/**
 * `steve-serve` (§5.7.3): one long-running process that owns streams, a run
 * worker, the watch triggers and an HTTP/SSE surface.
 *
 * A front end can create a stream, post input, watch the projected event flow and
 * answer approvals — without an editor attached. Everything it observes is the
 * same event vocabulary the CLI and ACP speak, so the views stay consistent.
 */
import { randomUUID } from "node:crypto";
import { AsyncLocalStorage } from "node:async_hooks";
import { compactionEventFor } from "../features/context/compaction.js";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, watch, watchFile, unwatchFile, writeFileSync, type FSWatcher } from "node:fs";
import { basename, dirname, extname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import process from "node:process";
import { createApprovalGate } from "../features/policy/approval.js";
import { readAdminConfig, writeAdminConfig } from "../features/config/load.js";
import { createApprovalBroker, type ApprovalChoice, type PendingApproval } from "../features/approval/broker.js";
import {
	ApprovalRoutes,
	approvalMessage,
	createChannelNotifier,
	parseApprovalReply,
	type ApprovalChannel,
} from "../features/approval/channels.js";
import { DEFAULT_PERMISSION_SETTINGS } from "../features/config/load.js";
import { describePolicy, policyFrom, type PermissionPolicy, type PermissionSettings } from "../features/policy/access.js";
import { describeModel, placeholderConfig, publicState, resolveLiveModelConfig, type ModelConfigState, type PublicModelConfigState } from "../features/config/live.js";
import { createMcpManager, type McpManager, type McpReloadResult } from "../features/mcp/manager.js";
import { coerceMcpEntry, mcpConfigPath, readMcpConfig, specsFromConfig, writeMcpConfig, type McpConfigSnapshot, type McpFileEntry } from "../features/mcp/config.js";
import {
	describeSkillCatalog,
	readSkillCatalog,
	removeSkill,
	skillCatalogPrompt,
	skillTreeStamp,
	skillsDir,
	writeSkill,
	type SkillCatalog,
} from "../features/skill/catalog.js";
import { forgetFact, readMemory, rememberFact, setPinned, writeProfile } from "../features/memory/store.js";
import { assembleAgent } from "../features/agent/assembly.js";
import type { AgentTool } from "../features/contract.js";
import { createLogger, defaultLogDir, isLogLevel, type LogLevel } from "../features/logging.js";
import { DEFAULT_POLICIES, project, type Audience, type ProjectionHooks } from "../features/session/projection.js";
import { snapshotEnvironment } from "../features/environment.js";
import {
	REMINDERS_FILE,
	appendReminderRun,
	describeReminder,
	describeReminders,
	noteReminderOutcome,
	parseReminderInput,
	readReminders,
	reminderCounts,
	reminderRunsOf,
	readReminderSentence,
	reminderTrigger,
	removeReminder,
	cronOf,
	addReminder,
	type Reminder,
} from "../features/reminder/schedule.js";
import { deliverReminder, type ReminderDeliverers } from "../features/reminder/delivery.js";
import { createTriggerEngine, type TriggerEngine, type TriggerRegistration } from "../features/trigger/engine.js";
import { nextCronTime, parseCron } from "../features/trigger/schedule.js";
import type { StreamEvent } from "../features/events.js";
import { createSendCardTool } from "../features/tools/feishu-card.js";
import { createSendWechatImageTool } from "../features/tools/wechat-image.js";
import { createSendFileTool } from "../features/tools/send-file.js";
import { startInboxJanitor } from "../features/channel/inbox.js";
import { createRunWorker, type RunTerminal, type RunWorker } from "../features/agent/worker.js";
import { createStreamLog, isStreamId, type StreamLog } from "../features/session/stream-log.js";
import { STREAM_HISTORY_FILE, createStreamHistory } from "../features/channel/stream-history.js";
import { openSessionBindings, parseSurface, surfaceFor, type BindingChannel } from "../features/session/binding.js";
import { modelInfo, workspacePolicy } from "../features/session/policy.js";
import { loadExtensions, type ExtensionHost } from "../extensions/host.js";
import {
	deletePiExtension,
	findPiExtensionFile,
	importPiExtension,
	installPiPackage,
	piExtensionDir,
	piExtensionPaths,
	setPiExtensionEnabled,
} from "../extensions/pi/store.js";
import { envFileCandidates, loadEnvFiles, steveHomeDir, type AppConfig } from "../model/config.js";
import { VERSION } from "../model/version.js";
import { ADMIN_PAGE } from "./admin/page.js";
import {
	ADMIN_PAGE_PATHS,
	createAdminRoutes,
	type MemorySaveRequest,
	type MemoryView,
	type PiExtensionSaveRequest,
	type PiExtensionView,
	type SessionAdminView,
	type SessionSaveRequest,
} from "./admin/routes.js";
import { startHttpServer, type HttpExchange, type HttpRoute } from "../protocols/http/events.js";
import {
	classifyFeishuPayload,
	createFeishuClient,
	FEISHU_API_BASE,
	FeishuError,
	feishuConfigFromEnv,
	parseFeishuCallback,
	streamIdForChat,
	type FeishuCallback,
	type FeishuClient,
	type FeishuConfig,
	type FeishuMessage,
} from "../protocols/feishu/bot.js";
import { checkImages, explainVisionFailure, modelSupportsImages, type ImageInput } from "../model/image.js";
import { createFeishuLongConnection } from "../protocols/feishu/long-connection.js";
import {
	createWechatClient,
	pollWechat,
	readWechatSession,
	WechatSessionExpired,
	wechatSessionPath,
	writeWechatSession,
} from "../features/channel/wechat.js";
import { parseAllowList, sessionWithBotId, wechatAllowed, wechatStreamId, type WechatEvent, type WechatIncoming } from "../model/wechat/client.js";
import { formatServiceRecord, readServiceRecord, servicePidFile } from "../features/service/pidfile.js";
import { RESTART_EXIT_CODE, runSupervised } from "./supervisor.js";
import type { McpServerStatus, WorkspaceAccess } from "../types.js";
import type { SessionAccessors } from "../extensions/api.js";

const HELP = `steve-serve ${VERSION} — 长驻进程：流 + 执行器 + Watch + HTTP/SSE

用法：steve-serve [选项]

选项：
  --port <n>           监听端口（默认 8892）
  --host <addr>        监听地址（默认 127.0.0.1；非回环地址必须给 --token）
  --token <secret>     请求令牌（Authorization: Bearer <token>）
  --audience <user|full>  SSE 投影档位（默认 user）
  --access <none|read|write|exec>  工具可用的本地能力（默认 exec）
  --streams-dir <path> 事件日志目录（默认 ~/.steve/streams）
  --no-watch           不启动 ~/.steve/watch.json 触发器
  --no-wechat          不启用微信 ClawBot 渠道（默认在 ~/.steve/wechat.json 存在时启用；
                       先在本机跑 steve-wechat 扫码登录）
  --no-feishu          不启用飞书机器人（等价 --feishu-mode off）
  --feishu-mode <ws|http|off>  飞书事件传输方式（默认 ws：长连接，无需公网回调；
                       http 兼容旧的回调地址，需要 FEISHU_VERIFICATION_TOKEN）
  --no-admin           不启用管理后台 /admin（默认启用）
  --log-level <debug|info|warn|error>  日志级别（默认读 ~/.steve/admin.json，兜底 info）
  --log-dir <dir>      日志目录（默认 ~/.steve/logs；按小时切分文件）
  --supervised         由父进程看管：退出码 75 时自动重新拉起（steve start 默认这样做，
                       所以后台里的「重启」按钮在 macOS / Linux / Windows 上都生效）
  --no-pidfile         不写 ~/.steve/run/steve-<port>.pid（默认写，供 steve stop 使用）
  --help               显示本帮助
  --version            显示版本

HTTP API：
  GET  /health
  GET  /streams
  POST /streams                     {cwd?, title?}
  GET  /streams/:id/events?from=N   SSE（投影后事件）
  POST /streams/:id/messages        {text, images?} -> {runId}
  POST /streams/:id/cancel          {runId?}
  POST /streams/:id/approvals       {requestId, decision}
  POST /hooks/:name                 Watch webhook
  POST /feishu/events               飞书 HTTP 回调（仅 --feishu-mode http；需 FEISHU_APP_ID /
                                    FEISHU_APP_SECRET / FEISHU_VERIFICATION_TOKEN，可选
                                    FEISHU_ENCRYPT_KEY；FEISHU_API_BASE 仅供测试覆盖）
  长连接模式（默认）不需要回调地址与 Verification Token：只要 FEISHU_APP_ID 与
  FEISHU_APP_SECRET，在飞书开放平台把事件订阅方式选为「长连接」即可。

管理后台（默认启用；页面不需要 token，API 需要 Bearer token）：
  GET  /admin                       控制台页面（概览 / 模型供应商 / 网关 / 定时任务 / 系统）
  GET  /admin/api/overview          GET  /admin/api/providers
  POST /admin/api/providers/save    POST /admin/api/providers/delete
  POST /admin/api/providers/activate
  GET  /admin/api/gateways          POST /admin/api/gateways/save
  GET  /admin/api/schedules         POST /admin/api/schedules/save
  POST /admin/api/schedules/delete  POST /admin/api/schedules/run
  GET  /admin/api/system            POST /admin/api/system/save
  GET  /admin/api/files             POST /admin/api/system/restart
`;

interface ServeOptions {
	host: string;
	port: number;
	token?: string;
	audience: Audience;
	access: WorkspaceAccess;
	streamsDir?: string;
	watch: boolean;
	feishu: boolean;
	feishuMode: "ws" | "http";
	feishuModeExplicit: boolean;
	wechat: boolean;
	admin: boolean;
	logLevel?: LogLevel;
	logDir?: string;
	/** `--supervised`: run under a parent that restarts us on exit code 75. */
	supervised: boolean;
	/** `--no-pidfile`: do not advertise this process to `steve stop`. */
	writePidFile: boolean;
}

function valueFor(argv: readonly string[], index: number, flag: string): string {
	const value = argv[index + 1];
	if (value === undefined || value.startsWith("--")) throw new Error(`${flag} needs a value`);
	return value;
}

function parseArgv(argv: readonly string[]): ServeOptions | "help" | "version" {
	const options: ServeOptions = { host: "127.0.0.1", port: 8892, audience: "user", access: "exec", watch: true, feishu: true, feishuMode: "ws", feishuModeExplicit: false, wechat: true, admin: true, supervised: false, writePidFile: true };
	for (let index = 0; index < argv.length; index += 1) {
		const arg = argv[index] as string;
		switch (arg) {
			case "--help":
				return "help";
			case "--version":
				return "version";
			case "--no-watch":
				options.watch = false;
				break;
			case "--no-wechat":
				options.wechat = false;
				continue;
			case "--no-feishu":
				options.feishu = false;
				break;
			case "--feishu-mode": {
				const value = valueFor(argv, index, arg);
				if (value !== "ws" && value !== "http" && value !== "off") {
					throw new Error(`--feishu-mode must be ws, http or off (got "${value}")`);
				}
				options.feishuMode = value === "off" ? "ws" : value;
				options.feishuModeExplicit = true;
				options.feishu = value !== "off";
				index += 1;
				break;
			}
			case "--no-admin":
				options.admin = false;
				break;
			case "--supervised":
				options.supervised = true;
				options.writePidFile = true;
				break;
			case "--no-pidfile":
				options.writePidFile = false;
				break;
			case "--log-level": {
				const value = valueFor(argv, index, arg);
				if (!isLogLevel(value)) throw new Error(`--log-level must be debug, info, warn or error (got "${value}")`);
				options.logLevel = value;
				index += 1;
				break;
			}
			case "--log-dir":
				options.logDir = valueFor(argv, index, arg);
				index += 1;
				break;
			case "--port": {
				const value = Number(valueFor(argv, index, arg));
				if (!Number.isInteger(value) || value < 0 || value > 65535) throw new Error("--port must be an integer between 0 and 65535");
				options.port = value;
				index += 1;
				break;
			}
			case "--host":
				options.host = valueFor(argv, index, arg);
				index += 1;
				break;
			case "--token":
				options.token = valueFor(argv, index, arg);
				index += 1;
				break;
			case "--streams-dir":
				options.streamsDir = valueFor(argv, index, arg);
				index += 1;
				break;
			case "--audience": {
				const value = valueFor(argv, index, arg);
				if (value !== "user" && value !== "full") throw new Error(`--audience must be user or full (got "${value}")`);
				options.audience = value;
				index += 1;
				break;
			}
			case "--access": {
				const value = valueFor(argv, index, arg);
				if (value !== "none" && value !== "read" && value !== "write" && value !== "exec") throw new Error(`--access must be none, read, write or exec (got "${value}")`);
				options.access = value;
				index += 1;
				break;
			}
			default:
				throw new Error(`unknown argument: ${arg}`);
		}
	}
	return options;
}

/**
 * How long `shutdown` waits for in-flight runs before exiting anyway.
 *
 * Long enough that an ordinary turn gets to finish writing its transcript; short
 * enough to stay well inside the 15s `steve-reload` allows a process to stop.
 */
const SHUTDOWN_DRAIN_MS = 5_000;

const readJson = (exchange: HttpExchange): Record<string, unknown> => {
	if (exchange.request.body.trim() === "") return {};
	try {
		const parsed: unknown = JSON.parse(exchange.request.body);
		if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) throw new Error("body must be a JSON object");
		return parsed as Record<string, unknown>;
	} catch (error) {
		throw new Error(`invalid JSON body: ${error instanceof Error ? error.message : String(error)}`);
	}
};

const isLoopback = (host: string): boolean => host === "127.0.0.1" || host === "::1" || host === "localhost";

function assistantText(message: unknown): string {
	if (message === null || typeof message !== "object") return "";
	const content = (message as { content?: unknown }).content;
	if (typeof content === "string") return content.trim();
	if (!Array.isArray(content)) return "";
	const parts: string[] = [];
	for (const block of content) {
		if (block !== null && typeof block === "object" && (block as { type?: unknown }).type === "text" && typeof (block as { text?: unknown }).text === "string") {
			parts.push((block as { text: string }).text);
		}
	}
	return parts.join("\n").trim();
}

/** What a chat surface should see for one finished run. */
function composeFeishuReply(events: readonly StreamEvent[], terminal: RunTerminal): string {
	const streamed: string[] = [];
	let settled = "";
	for (const event of events) {
		if (event.type === "text_delta") streamed.push(event.text);
		else if (event.type === "run.turn.settled") {
			const text = assistantText(event.message);
			if (text !== "") settled = text;
		}
	}
	const streamedText = streamed.join("").trim();
	if (terminal.status === "failed") return streamedText === "" ? `⚠️ ${terminal.error}` : `${streamedText}\n\n⚠️ ${terminal.error}`;
	if (terminal.status === "cancelled") return streamedText === "" ? "（这次执行被取消了）" : `${streamedText}\n\n（执行被取消）`;
	const text = streamedText === "" ? settled : streamedText;
	return text === "" ? "（没有文本输出）" : text;
}

/**
 * Advertises the running service to `steve stop` / `steve-reload`.
 *
 * Only our own pidfile is removed on the way out — a newer instance on the same
 * port owns it by then, and deleting its record would strand the next `stop`.
 */
function advertiseService(port: number, host: string, log: (message: string) => void): () => void {
	const pidFile = servicePidFile(port);
	const mode = process.env.STEVE_SERVICE_MODE === "supervisord" ? "supervisord" : process.env.STEVE_SUPERVISED === "1" ? "managed" : "manual";
	try {
		mkdirSync(dirname(pidFile), { recursive: true });
		writeFileSync(pidFile, formatServiceRecord({ pid: process.pid, port, host, mode, cwd: process.cwd(), startedAt: Date.now() }));
	} catch (error) {
		// A read-only HOME must not stop the service from running; only `steve stop`
		// loses track of it, which the message says.
		log(`could not write ${pidFile}: ${error instanceof Error ? error.message : String(error)} (steve stop will not find this process)`);
		return () => {};
	}
	return () => {
		const current = readServiceRecord(pidFile);
		if (current?.pid === process.pid) rmSync(pidFile, { force: true });
	};
}

/** The `steve-reload` binary next to this one (`dist/entries/reload.js`). */
function reloadCommand(): string {
	return join(dirname(fileURLToPath(import.meta.url)), "reload.js");
}

async function main(): Promise<void> {
	let parsed: ServeOptions | "help" | "version";
	try {
		parsed = parseArgv(process.argv.slice(2));
	} catch (error) {
		process.stderr.write(`steve-serve: ${error instanceof Error ? error.message : String(error)}\n`);
		process.exit(2);
	}
	if (parsed === "help") {
		process.stdout.write(HELP);
		return;
	}
	if (parsed === "version") {
		process.stdout.write(`${VERSION}\n`);
		return;
	}
	if (parsed.supervised) {
		// The parent re-launches us on exit 75; the switch tells the child not to
		// supervise itself again (that would be a fork bomb, not a supervisor).
		const mode = process.env.STEVE_SUPERVISED;
		process.env.STEVE_SUPERVISED = "1";
		process.exitCode = await runSupervised(process.argv.slice(2).filter((arg) => arg !== "--supervised"));
		// Put the marker back: this call may be running inside a test or a wrapper
		// that continues afterwards, and leaking our state into it would be rude.
		if (mode === undefined) delete process.env.STEVE_SUPERVISED;
		else process.env.STEVE_SUPERVISED = mode;
		return;
	}

	// Load `~/.steve/.env` into this process before anything reads the environment.
	//
	// Serve is normally started detached (`steve start`) or replaced by a script
	// the console spawns, so what `process.env` holds depends on the shell that
	// happened to launch it. The gateway credentials and most plugin settings live
	// in `~/.steve/.env`, which is why a service restarted from anywhere else used
	// to come up with no FEISHU_APP_ID / TAVILY_API_KEY even though the file was
	// fine. Reading it here — the same loader the CLI uses — makes the file the
	// source of truth for every entry point. A real environment variable still
	// wins over the file, so exporting a value keeps working.
	loadEnvFiles(envFileCandidates());

	const cwd = process.cwd();
	const startedAt = Date.now();
	// The admin file is read before anything else: it carries the logging
	// preferences and the optional provider override.
	const adminConfig = await readAdminConfig((message: string) => process.stderr.write(`${message}\n`));
	// Logs always land in a directory (`~/.steve/logs` by default); the logger
	// creates one file per hour under it.
	const logDir = resolve(parsed.logDir ?? adminConfig.logDir ?? defaultLogDir());
	const logger = createLogger({
		level: parsed.logLevel ?? adminConfig.logLevel,
		dir: logDir,
	});
	const log = (message: string): void => logger.info(message);
	// Restart, three ways, and the console button means the same thing in all of
	// them: give the request its response, then exit 75 and come back.
	//   supervised  the parent we are running under re-launches us (this process)
	//   otherwise   a detached `steve-reload restart` takes over: read the pidfile
	//               back, stop us, write the new one — it must outlive us
	// `server` is created further down; the timer only fires after it exists.
	let listenPort = parsed.port;
	const restart = (): void => {
		const viaSupervisor = parsed.supervised;
		const timer = setTimeout(() => {
			if (viaSupervisor) {
				logger.warn(`restart requested through the admin console; exiting ${RESTART_EXIT_CODE} so the supervisor relaunches us`);
			} else {
				try {
					const child = spawn(process.execPath, [reloadCommand(), "restart", "--port", String(listenPort)], {
						detached: true,
						stdio: "ignore",
						windowsHide: true,
						env: process.env,
					});
					child.unref();
					logger.warn(`restart requested through the admin console; ${child.pid} will stop us and start a new instance`);
				} catch (error) {
					logger.warn(`restart requested but steve-reload could not start: ${error instanceof Error ? error.message : String(error)}`);
					process.exit(0);
				}
			}
			process.exit(RESTART_EXIT_CODE);
		}, 300);
		timer.unref?.();
	};

	const configuredToken = parsed.token ?? process.env.STEVE_SERVE_TOKEN;
	const token = configuredToken === undefined || configuredToken === "" ? undefined : configuredToken;
	if (!isLoopback(parsed.host) && token === undefined) {
		process.stderr.write("steve-serve: --host outside loopback requires --token (or STEVE_SERVE_TOKEN)\n");
		process.exit(2);
	}

	// A provider saved from the console wins over `~/.steve/.env`; without one the
	// environment keeps driving the model exactly as before. The console's persona
	// rides along, so every entry point layers the same user instructions.
	//
	// Nothing here may throw: a machine with no key is exactly the machine that has
	// to be able to open the console and fix it. `modelState` is the "no model yet"
	// case, and every turn re-resolves the config (`liveConfig`) so a provider saved
	// in the console applies to the next message, not the next restart.
	const { admin: bootAdmin, state: bootModel } = await resolveLiveModelConfig({
		admin: adminConfig,
		logger: (message) => logger.warn(message),
	});
	let liveConfig: AppConfig | undefined = bootModel.config;
	let liveModel = bootModel;

	/**
	 * What the next turn uses. Re-read per turn rather than cached: the console can
	 * change the provider at any moment, and the whole point of the feature is that
	 * the change lands on the next message.
	 */
	const refreshModel = async (): Promise<AppConfig | undefined> => {
		try {
			const resolved = await resolveLiveModelConfig({ logger: (message) => logger.warn(message) });
			liveModel = resolved.state;
			liveConfig = resolved.state.config;
		} catch (error) {
			// Read errors were already the "no model" state inside the resolver; this
			// is the belt-and-braces path so a turn never dies on a config read.
			logger.warn(`could not resolve the model config: ${error instanceof Error ? error.message : String(error)}`);
			liveConfig = undefined;
		}
		return liveConfig;
	};

	/**
	 * What the console shows about the model, read fresh on every request so the
	 * page never reports a provider the next message would not use. Never throws:
	 * the console has to stay usable precisely when the config is broken.
	 */
	const configState = async (): Promise<PublicModelConfigState> => {
		try {
			const resolved = await resolveLiveModelConfig({ logger: log });
			liveModel = resolved.state;
			liveConfig = resolved.state.config;
			return publicState(resolved.state);
		} catch (error) {
			const reason = error instanceof Error ? error.message : String(error);
			return { source: "none", reason, providerCount: liveModel.providerCount };
		}
	};

	/**
	 * The config that is in effect right now. Boot needs one to describe the
	 * environment and the plugins; when there is none, this is a neutral stand-in
	 * that never reaches a provider (turns are refused in `worker.ts` before a
	 * request is built), so nothing downstream has to special-case it.
	 */
	const config: AppConfig = liveConfig ?? placeholderConfig();
	const streamsDir = parsed.streamsDir !== undefined ? resolve(parsed.streamsDir) : join(steveHomeDir(), "streams");
	mkdirSync(streamsDir, { recursive: true });

	/**
	 * The chats this process has heard from, per channel.
	 *
	 * A permission request has to reach the person who asked for the work, and the
	 * only addressable place is a conversation that exists — Feishu needs a chat id
	 * and WeChat needs a `context_token` from a real message. Both are learned from
	 * incoming messages, so this is populated by traffic, not by configuration.
	 */
	const knownChats = new Map<string, { id: string; at: number }>();
	const knownWechat = new Map<string, { userId: string; contextToken: string; at: number }>();
	// WeChat can only be sent a message with the context token of a real inbound
	// message. Keep the last one per chat on disk so a reminder that fires after
	// a restart still has somewhere to go.
	const WECHAT_CONTEXT_FILE = join(steveHomeDir(), "wechat-context.json");
	try {
		const saved = JSON.parse(readFileSync(WECHAT_CONTEXT_FILE, "utf8")) as Record<
			string,
			{ contextToken?: unknown; at?: unknown }
		>;
		for (const [userId, entry] of Object.entries(saved)) {
			if (typeof entry?.contextToken !== "string" || entry.contextToken === "") continue;
			knownWechat.set(userId, { userId, contextToken: entry.contextToken, at: Number(entry.at) || 0 });
		}
	} catch {
		// No saved token yet, or it is unreadable: delivery falls back to the one
		// stored on the reminder itself.
	}
	const rememberWechatToken = (userId: string, contextToken: string): void => {
		knownWechat.set(userId, { userId, contextToken, at: Date.now() });
		try {
			const saved: Record<string, { contextToken: string; at: number }> = {};
			for (const [id, entry] of knownWechat) saved[id] = { contextToken: entry.contextToken, at: entry.at };
			writeFileSync(WECHAT_CONTEXT_FILE, JSON.stringify(saved), { mode: 0o600 });
		} catch {
			// Best effort: a lost file only means delivery falls back to old tokens.
		}
	};
	const approvalRoutes = new ApprovalRoutes();
	/**
	 * Denies every request still waiting. Called on shutdown so a run that was
	 * blocked on an answer fails with "denied" instead of hanging forever.
	 */
	const disposeApprovals = (): void => approvals.dispose();

	/**
	 * Pending permission requests. The console and the chat channels both answer
	 * through this one broker, so an approval given in Feishu also clears the card
	 * in the console.
	 */
	const approvals = createApprovalBroker({ logger: log });
	/**
	 * The permission policy in force. Re-read per tool call rather than captured:
	 * changing the level in the console has to land on the next call, not the next
	 * restart — the same reason the model config is re-read.
	 */
	const currentPolicy = async (): Promise<PermissionPolicy> => {
		let settings: PermissionSettings = DEFAULT_PERMISSION_SETTINGS;
		try {
			settings = (await readAdminConfig()).permissions ?? DEFAULT_PERMISSION_SETTINGS;
		} catch {
			// A broken admin.json must not turn into "no policy": the default is the
			// middle level, which is the safe reading of "I could not read the file".
		}
		return policyFrom(settings, cwd);
	};
	// Logged once at boot; every tool call re-reads it.
	log(`permission policy: ${describePolicy(await currentPolicy())}`);

	// The permission gate below asks before a tool touches a path outside the
	// workspace, so the tools must not also refuse: the answer would be "no"
	// before the user ever saw the question.
	const workspace = { ...workspacePolicy({ cwd, access: parsed.access }), outsideApproved: true };
	// Plugins branch on `supportsImages`, so they get the model that is in effect,
	// and a placeholder (never "an image-capable model") while nothing is configured.
	/**
	 * Skills on disk, re-read per run.
	 *
	 * Progressive disclosure in three tiers: this catalog (names + one-line
	 * descriptions) goes into the system prompt, the `skill` tool opens a body,
	 * and a second `file` argument opens the files beside it. Reading the catalog
	 * here rather than at boot is what makes a skill dropped into the folder — or
	 * saved in the console — usable on the very next message, with no restart.
	 */
	let skillCatalog: SkillCatalog = readSkillCatalog();
	const refreshSkills = (reason: string): SkillCatalog => {
		skillCatalog = readSkillCatalog();
		for (const problem of skillCatalog.problems) log(`[skill] ${problem}`);
		log(`[skill] reloaded (${reason}): ${skillCatalog.skills.length} skill(s) in ${skillCatalog.dir}`);
		return skillCatalog;
	};
	const skillsPrompt = (): string => skillCatalogPrompt(skillCatalog);

	const piModels = liveConfig === undefined
		? undefined
		: [{ provider: String(liveConfig.model.provider), id: liveConfig.model.id, input: liveConfig.model.input, apiKey: liveConfig.apiKey, raw: liveConfig.model }];
	const extensions = await loadExtensions({ cwd, mode: "cli", workspace, model: describeModel(liveModel), ...(piModels === undefined ? {} : { piModels }), log });
	const assembly = assembleAgent({
		config,
		liveConfig: () => liveConfig,
		extensions,
		logger: log,
		// The worker owns compaction for service runs: it alone persists the
		// compaction event next to that run's turns. An assembly compactor here
		// would also rewrite requests, but its summary would never reach the log.
		compaction: false,
		permissions: {
			mode: "ask",
			// Real approvals: the broker parks the call until the console or a chat
			// channel answers. Before it existed this was `async () => "cancel"`,
			// which is why a write "asked for permission" and then just failed.
			ask: (request) => approvals.ask(request),
			policy: () => currentPolicy(),
			base: cwd,
		},
	});
	const projection = DEFAULT_POLICIES[parsed.audience];
	const projectionHooks: ProjectionHooks = {
		kindFor: (name) => assembly.registry.kindFor(name),
		titleFor: (name, args) => assembly.registry.titleFor(name, args),
	};

	/**
	 * The live MCP servers, and the one place that decides what happens when the
	 * set changes.
	 *
	 * The CLI connects once and never looks again; a service cannot afford that.
	 * A personal agent is asked to "add that server" and answers on the next
	 * message, so the tools have to appear in the tool list and the statuses in
	 * `/mcp` without a restart. `applyMcp` is that one place: boot, the file
	 * watch and the console all end here, so they cannot disagree.
	 */
	const applyMcp = (result: McpReloadResult): void => {
		// `assembly.tools` is the array the worker publishes, so appending is what
		// makes a new server's tools callable on the next run. Tools that went away
		// are *not* removed from it (a run may still hold one); the environment
		// snapshot stops advertising them, which is what `selectTools` filters on.
		for (const tool of result.tools) {
			if (!assembly.tools.some((existing) => existing.name === tool.name)) assembly.tools.push(tool);
			assembly.registry.add(tool);
		}
		mcpTools = new Set(result.tools.map((tool) => tool.name));
		mcpStatuses = result.servers;
	};
	/** MCP tools currently advertised, so a departed server's tools stop being offered. */
	let mcpTools = new Set<string>();
	/** Current statuses, in declaration order. Same array identity is not required: `/mcp` reads it on demand. */
	let mcpStatuses: McpServerStatus[] = [];

	/**
	 * pi extensions: the same "apply in place" rule as MCP tools.
	 *
	 * `applyPiExtensions` runs after boot and after every console reload: a tool a
	 * pi extension registered becomes callable on the next run, and one whose file
	 * was disabled or deleted stops being advertised (`piKnown` remembers what came
	 * from pi, so a live run's copy is never confused with a steve plugin's tool).
	 */
	const piKnown = new Set<string>();
	let piTools = new Set<string>();
	const applyPiExtensions = (): void => {
		piTools = new Set(extensions.pi.filter((entry) => entry.status === "loaded").flatMap((entry) => entry.tools));
		for (const name of piTools) {
			piKnown.add(name);
			const tool = extensions.tools.find((candidate) => candidate.name === name);
			if (tool === undefined) continue;
			// Same shape `assembleAgent` gives plugin tools: keep the annotations, fill
			// the label pi may omit, and let the registry index it for previews.
			const agentTool: AgentTool<any> = {
				...tool,
				label: tool.label ?? tool.name,
				parameters: tool.parameters as AgentTool<any>["parameters"],
				execute: tool.execute,
			};
			if (!assembly.tools.some((existing) => existing.name === agentTool.name)) assembly.tools.push(agentTool);
			assembly.registry.add(agentTool);
		}
	};
	applyPiExtensions();

	/** What the console's 扩展 section lists. */
	const piExtensionState = async (): Promise<PiExtensionView> => ({
		dir: piExtensionDir(),
		extraPaths: piExtensionPaths(),
		extensions: extensions.pi,
	});

	/**
	 * Imports / toggles / deletes a pi extension, then hot-reloads the set.
	 *
	 * The file work is the store's (path-confined, size-limited); the reload is the
	 * host's. A failed import changes nothing, so the console can show the message
	 * and keep the previous extension running.
	 */
	const piExtensionSave = async (request: PiExtensionSaveRequest): Promise<{ ok: true; view: PiExtensionView } | { ok: false; error: string }> => {
		try {
			if (request.action === "import") {
				if (typeof request.filename !== "string" || request.filename.trim() === "") return { ok: false, error: "导入需要文件名" };
				if (typeof request.source !== "string" || request.source.trim() === "") return { ok: false, error: "导入需要扩展源码" };
				importPiExtension({ filename: request.filename.trim(), source: request.source });
			} else if (request.action === "install") {
				if (typeof request.spec !== "string" || request.spec.trim() === "") return { ok: false, error: "安装需要 npm 包名" };
				const installed = await installPiPackage(request.spec);
				log(`[pi] installed ${installed.name}${installed.version === undefined ? "" : `@${installed.version}`} from npm`);
			} else if (request.action === "toggle") {
				if (typeof request.name !== "string" || request.name.trim() === "") return { ok: false, error: "启停需要扩展名" };
				const entry = findPiExtensionFile(request.name);
				if (entry === undefined) return { ok: false, error: `没有找到扩展 ${request.name}` };
				if (entry.source !== "steve" && entry.source !== "npm") return { ok: false, error: "只有导入的扩展和安装的 npm 包能在后台启停" };
				setPiExtensionEnabled(request.name, request.enabled !== false);
			} else if (request.action === "delete") {
				if (typeof request.name !== "string" || request.name.trim() === "") return { ok: false, error: "删除需要扩展名" };
				const entry = findPiExtensionFile(request.name);
				if (entry === undefined) return { ok: false, error: `没有找到扩展 ${request.name}` };
				if (entry.source !== "steve" && entry.source !== "npm") return { ok: false, error: "只能删除导入的扩展和安装的 npm 包" };
				deletePiExtension(request.name);
			} else {
				return { ok: false, error: `unknown action "${String(request.action)}"` };
			}
		} catch (error) {
			return { ok: false, error: error instanceof Error ? error.message : String(error) };
		}

		const reloaded = await extensions.reloadPi();
		for (const failure of reloaded.errors) log(`[pi] ${failure.file}: ${failure.message}`);
		applyPiExtensions();
		log(`[pi] reloaded after console ${request.action}: ${extensions.pi.filter((entry) => entry.status === "loaded").length} loaded`);
		return { ok: true, view: await piExtensionState() };
	};

	const mcp: McpManager = createMcpManager({
		cwd,
		logger: (message) => log(message),
		onChange: applyMcp,
	});

	/**
	 * Re-reads `mcp.json` and swaps the servers, without a restart.
	 *
	 * Two callers: the file watcher (a hand edit) and the console (a save). Both
	 * want the same thing, so both come through here — and `mcp.reload` is what
	 * keeps the unchanged servers connected, so a save that only adds one server
	 * does not restart the others.
	 */
	const reloadMcpFromFile = async (reason: string): Promise<McpReloadResult> => {
		const snapshot = readMcpConfig();
		for (const problem of snapshot.problems) log(`[mcp] ${problem}`);
		const result = await mcp.reload(specsFromConfig(snapshot));
		log(`[mcp] reloaded from ${snapshot.file} (${reason}): ${result.servers.length} server(s), ${result.tools.length} tool(s)`);
		return result;
	};

	// A hand edit of mcp.json is as much a config change as a console save, and it
	// happens in an editor that saves in bursts (write, rename, chmod). Debounce on
	// the file's mtime instead of debouncing the event, so a save that produces
	// three events reloads once — and only when the content actually changed.
	const mcpFile = mcpConfigPath();
	let mcpStamp = "";
	/** Re-reads the mtime stamp, so our own write does not look like someone's edit. */
	const mcpStampOf = (): string => {
		try {
			const stat = statSync(mcpFile);
			mcpStamp = `${stat.mtimeMs}:${stat.size}`;
		} catch {
			mcpStamp = "missing";
		}
		return mcpStamp;
	};
	mcpStamp = mcpStampOf();

	/** What the console and `/mcp` show: declarations from the file, statuses from the manager. */
	const mcpState = async (): Promise<{ file: string; servers: unknown[]; problems: string[] }> => {
		const snapshot: McpConfigSnapshot = readMcpConfig();
		const statusOf = new Map(snapshot.servers.map((server, index) => [server.name, mcpStatuses[index]]));
		return {
			file: snapshot.file,
			problems: snapshot.problems,
			servers: snapshot.servers.map((server) => ({
				name: server.name,
				entry: server.entry,
				status: statusOf.get(server.name) ?? { name: server.name, source: "global", transport: server.entry.type ?? "stdio", status: "skipped", tools: [] },
			})),
		};
	};

	const environmentFor = (mode: "foreground" | "background") => {
		const requires = new Set(assembly.registry.permissionRequired());
		// An MCP server that went away must stop being advertised, or the next run
		// selects a tool nobody can call.
		const tools = assembly.tools.filter(
			(tool) => (!tool.name.startsWith("mcp__") || mcpTools.has(tool.name)) && (!piKnown.has(tool.name) || piTools.has(tool.name)),
		);
		return snapshotEnvironment({
			cwd,
			workspace,
			model: modelInfo(liveConfig ?? config),
			tools: tools.map((tool) => ({
				name: tool.name,
				permissionRequired: requires.has(tool.name),
				...(assembly.registry.kindFor(tool.name) !== undefined ? { kind: assembly.registry.kindFor(tool.name) as string } : {}),
			})),
			permissionMode: "ask",
			plugins: extensions.files,
			projection,
			mode,
		});
	};

	const log2 = createStreamLog({ dir: streamsDir, logger: log });
	// Which conversation each chat surface talks into, persisted across restarts:
	// `/new` and the console both edit this, and the run path reads it.
	const bindings = await openSessionBindings();
	// Where each chat has pointed over time, so the console can reopen a
	// conversation that `/new` (or the console itself) moved the chat away from.
	// Written whenever a chat is bound; read by the trace page; never consulted
	// while answering a message.
	const streamHistory = createStreamHistory(join(steveHomeDir(), STREAM_HISTORY_FILE));
	// Seed the picker with what is bound right now, so the first visit already
	// lists today's conversations instead of waiting for the next message.
	for (const binding of bindings.list()) {
		if (binding.channel !== "feishu" && binding.channel !== "wechat") continue;
		streamHistory.remember({
			channel: binding.channel,
			key: binding.key,
			streamId: binding.streamId,
			label: `${binding.channel === "feishu" ? "飞书" : "微信"} ${binding.key.slice(0, 8)}`,
			at: binding.updatedAt,
		});
	}
	const worker: RunWorker = createRunWorker({
		// Re-read before every run: saving or switching a provider in the console
		// applies to the next message. `undefined` means "nothing usable yet", and
		// the run is refused with a message that says where to fix it.
		config: async () => await refreshModel(),
		extensions,
		log: log2,
		// Pictures live in blobs; folding a transcript has to put them back.
		readBlob: (reference) => log2.readBlob(reference),
		resolveEnvironment: async (_streamId, mode) => environmentFor(mode),
		tools: () => assembly.tools,
		// The console edits the persona while the service is running; every run
		// must compose its prompt from the file as it is now, not as it was at boot.
		refreshPrompt: async () => {
			const admin = await readAdminConfig();
			return admin.persona === undefined ? undefined : { persona: admin.persona };
		},
		// Names and descriptions only; the bodies stay on disk until the model
		// calls the `skill` tool, which is the whole point of a skill. The catalog
		// is re-read on every file change, so a new skill needs no restart.
		skills: skillsPrompt,
		hooks: assembly.hooks,
		// A background run's compaction has to reach the same log as its turns, or
		// the next run rebuilds the pre-compaction history and overflows again.
		onCompaction: async (context, result, transcript) => {
			await log2.append(context.streamId, [compactionEventFor(transcript, result)]);
		},
		logger: log,
		concurrency: "serial",
		// One run at a time per chat, but a scheduled task does not have to wait for
		// somebody else's long run to finish before it can start.
		maxConcurrent: Math.max(1, Number.parseInt(process.env.STEVE_RUN_CONCURRENCY ?? "2", 10) || 2),
		approvals: async (context, request) => {
			const gate = createApprovalGate({ log: log2, streamId: context.streamId, runId: context.runId, logger: log });
			try {
				const outcome = await gate.ask({ toolName: request.toolName, args: request.args });
				if (outcome.decision === "timeout") return "timeout";
				return outcome.allowed ? "allow" : "deny";
			} finally {
				gate.dispose();
			}
		},
	});

	// The console / .env file may pin the transport; an explicit flag wins.
	const envFeishuMode = (() => {
		const raw = process.env.FEISHU_MODE?.trim().toLowerCase();
		if (raw === "http") return "http" as const;
		if (raw === "off" || raw === "none") return "off" as const;
		return "ws" as const;
	})();
	const requestedFeishuMode: "ws" | "http" | "off" = parsed.feishu === false ? "off" : parsed.feishuModeExplicit ? parsed.feishuMode : envFeishuMode;
	const fromEnv = requestedFeishuMode !== "off" ? feishuConfigFromEnv(process.env, log) : undefined;
	let feishuConfig: FeishuConfig | undefined = fromEnv;
	let feishuMode: "ws" | "http" | "off" = feishuConfig === undefined ? "off" : requestedFeishuMode;
	if (feishuMode === "http" && feishuConfig?.verificationToken === undefined) {
		log("feishu: http callback mode needs FEISHU_VERIFICATION_TOKEN; use --feishu-mode ws for the long connection");
		feishuConfig = undefined;
		feishuMode = "off";
	}
	const feishuClient: FeishuClient | undefined = feishuConfig !== undefined ? createFeishuClient(feishuConfig) : undefined;
	const seenFeishuEvents = new Set<string>();

	/**
	 * Downloads the pictures a message carried and vets them before the run starts.
	 *
	 * Refusing here (and saying why) beats letting the provider reject one image
	 * mid-turn: the user sees a clear answer instead of a run that dies after the
	 * model already read half the conversation.
	 */
	const feishuImages = async (message: FeishuMessage): Promise<{ ok: true; images: ImageInput[] } | { ok: false; reason: string }> => {
		const keys = message.imageKeys ?? [];
		if (keys.length === 0) return { ok: true, images: [] };
		if (feishuClient === undefined) return { ok: false, reason: "图片处理还没准备好，请稍后再发。" };
		if (!modelSupportsImages(config.model.input)) {
			return { ok: false, reason: "当前模型被设置为不支持图片（供应商里关掉了「支持图片」），这张图没有发给模型。确认该模型能看图的话，把这个开关打开再发一次。" };
		}
		const downloaded: { mimeType: string; data: string; label: string }[] = [];
		for (const key of keys) {
			try {
				const fetched = await feishuClient.downloadImage(key, { messageId: message.messageId });
				downloaded.push({ ...fetched, label: keys.length > 1 ? `第 ${downloaded.length + 1} 张图片` : "这张图片" });
			} catch (error) {
				const detail = error instanceof Error ? error.message : String(error);
				// Log as well as reply: the reply tells the user it failed, the log is
				// where the Feishu error code shows up when someone has to work out why.
				log(`feishu: image download failed for ${message.messageId}: ${detail}`);
				return { ok: false, reason: `图片下载失败：${detail}` };
			}
		}
		return checkImages(downloaded);
	};

	/**
	 * Writes an attachment into the workspace so the agent can read it.
	 *
	 * The file lives under `<workspace>/.steve-inbox/<channel>/<date>/`, not under
	 * `~/.steve`: the agent's file tools are rooted at the workspace, and a file
	 * it cannot open is not a file it received.
	 */
	const saveInboundFile = async (channel: "wechat" | "feishu", name: string, bytes: Buffer): Promise<string> => {
		const limit = 50 * 1024 * 1024;
		if (bytes.length > limit) {
			throw new Error(`${name} 有 ${Math.round(bytes.length / 1024 / 1024)} MB，超过 50 MB 上限`);
		}
		const stem = basename(name).replace(/[\\/:*?"<>|\u0000-\u001f]/g, "_").slice(0, 120) || "文件";
		const extension = extname(stem);
		const base = extension === "" ? stem : stem.slice(0, -extension.length);
		const directory = join(cwd, ".steve-inbox", channel, new Date().toISOString().slice(0, 10));
		mkdirSync(directory, { recursive: true });
		let target = join(directory, stem);
		for (let suffix = 2; existsSync(target); suffix += 1) {
			target = join(directory, `${base}-${suffix}${extension}`);
		}
		writeFileSync(target, bytes, { mode: 0o600 });
		return relative(cwd, target);
	};

	// Old attachments are pruned in the background: one walk every six hours,
	// files older than two weeks. Nothing waits on it.
	startInboxJanitor({
		root: join(cwd, ".steve-inbox"),
		onSweep: (sweep) => log(`inbox: pruned ${sweep.files} file(s), ${sweep.directories} folder(s), ${Math.round(sweep.bytes / 1024)} KB`),
	});

	/** Downloads the files a Feishu message carried and saves them for the agent. */
	const feishuFilesNote = async (message: FeishuMessage): Promise<{ ok: true; note: string } | { ok: false; reason: string }> => {
		if (message.fileKey === undefined) return { ok: true, note: "" };
		if (feishuClient === undefined) return { ok: false, reason: "文件处理还没准备好，请稍后再发。" };
		try {
			const downloaded = await feishuClient.downloadFile(message.fileKey, { messageId: message.messageId }, message.fileName);
			const path = await saveInboundFile("feishu", downloaded.name, downloaded.bytes);
			return { ok: true, note: `用户发来文件：${downloaded.name}，已保存到 ${path}，可以用 read_file 读取。` };
		} catch (error) {
			const detail = error instanceof Error ? error.message : String(error);
			log(`feishu: file download failed for ${message.messageId}: ${detail}`);
			return { ok: false, reason: `文件下载失败：${detail}` };
		}
	};

	/**
	 * Answers a pending permission request from a chat message.
	 *
	 * Returns true when the text was an answer, so the channel knows not to start a
	 * run with it: "1" means "allow that write", not "please do the number 1".
	 */
	const answerFromChat = async (channel: string, key: string, text: string): Promise<boolean> => {
		const choice = parseApprovalReply(text);
		if (choice === undefined) return false;
		const id = approvalRoutes.peek(channel, key);
		if (id === undefined) return false;
		if (!approvals.answer({ id, choice })) {
			// Expired or already answered elsewhere; say so rather than leaving the
			// reply looking like it did nothing.
			return true;
		}
		approvalRoutes.take(channel, key);
		log(`[approval] ${id} answered from ${channel} (${choice})`);
		return true;
	};

	/**
	 * Where the conversation being answered right now lives.
	 *
	 * A reminder set from Feishu has to be delivered to that chat, and a tool has
	 * no idea which chat it is running for. The channel handlers set this before
	 * starting a run, and `schedule_reminder` reads it when it saves — which is
	 * also why the tools can stay a built-in plugin with no knowledge of channels.
	 */
	let currentDelivery: { channel: "feishu" | "wechat" | "console"; key: string; contextToken?: string } | undefined;
	/**
	 * The delivery of the run being executed, not of the last chat that spoke.
	 *
	 * Two channels are served by one process, so a single "current" variable is a
	 * last-writer-wins race: a Feishu message arriving mid-run made a reminder set
	 * in WeChat answer in Feishu. A run therefore carries its own delivery through
	 * async context, and the global is only the fallback for callers with no run.
	 */
	const runDelivery = new AsyncLocalStorage<{ channel: "feishu" | "wechat" | "console"; key: string; contextToken?: string }>();
	const deliveries = new Map<string, { channel: "feishu" | "wechat" | "console"; key: string; contextToken?: string; at: number }>();
	const DELIVERY_TTL_MS = 7 * 24 * 60 * 60_000;
	/** The channel a reminder should answer on for a given conversation key. */
	const setDelivery = (key: string, delivery: { channel: "feishu" | "wechat" | "console"; key: string; contextToken?: string }): void => {
		currentDelivery = delivery;
		deliveries.set(key, { ...delivery, at: Date.now() });
		if (deliveries.size > 200) {
			const cutoff = Date.now() - DELIVERY_TTL_MS;
			for (const [existing, entry] of deliveries) if (entry.at < cutoff) deliveries.delete(existing);
		}
	};

	/**
	 * Sets a reminder from a chat, without spending a model turn.
	 *
	 * "10 分钟后提醒我开会" is a sentence a person will type at a chat bot, and
	 * routing it through the model costs a provider call for something a parser
	 * can read. It is only an optimisation: anything this does not recognise goes
	 * to the model, which has the same tool and will write the same reminder.
	 *
	 * Returns the reply when it handled the message, `undefined` when the caller
	 * should start a run.
	 */
	const handleReminderRequest = async (
		text: string,
		route: { channel: "feishu" | "wechat" | "console"; key: string; contextToken?: string },
	): Promise<string | undefined> => {
		const parsed = readReminderSentence(text);
		if (parsed === undefined) return undefined;
		if (parsed.list) {
			const snapshot = await readReminders();
			return describeReminders(snapshot.reminders);
		}
		if (parsed.cancel !== undefined) {
			const removed = await removeReminder(parsed.cancel);
			return removed ? `已取消提醒 ${parsed.cancel}。` : `没有叫「${parsed.cancel}」的提醒，可以发「看提醒」看现有的。`;
		}
		const built = parseReminderInput({
			prompt: parsed.prompt ?? "",
			...(parsed.in !== undefined ? { in: parsed.in } : {}),
			...(parsed.at !== undefined ? { at: parsed.at } : {}),
			...(parsed.cron !== undefined ? { cron: parsed.cron } : {}),
			deliverTo: route,
		});
		if (built.reminder === undefined) return `这条提醒没定成：${built.problem ?? "说不清楚"}`;
		const saved = await addReminder(built.reminder);
		return `已经定好了：${describeReminder(saved)}\n到点会把结果发到这个对话。`;
	};

	/**
	 * Runs a plugin command sent from a chat channel, e.g. `/mcp`.
	 *
	 * Chat is text-only, so a slash command is the only way to ask about the
	 * session without spending a run on it — `/mcp` would otherwise cost a model
	 * turn just to print a table. Returns the reply when the text was a command
	 * (even an unknown one, which gets a list of what exists), `undefined` when it
	 * was ordinary text and the caller should start a run.
	 */
	const runChatCommand = async (text: string): Promise<string | undefined> => {
		const trimmed = text.trim();
		if (!trimmed.startsWith("/")) return undefined;
		const [head, ...rest] = trimmed.slice(1).split(/\s+/);
		const name = head ?? "";
		if (name === "" || !extensions.hasCommand(name)) {
			const names = extensions.commands.map((command) => `/${command.name}`).sort();
			const known = names.length === 0 ? "这个环境里没有注册命令。" : `可用命令：${names.join("、")}`;
			return `没有 /${name} 这条命令。${known}`;
		}
		const output = await extensions.runCommand(name, rest.join(" "));
		return output === undefined || output === "" ? `/${name} 没有输出。` : output;
	};

	/**
	 * The stream a chat currently talks into.
	 *
	 * A chat address is a surface, not a session: the binding decides, so `/new`
	 * can leave the old stream behind and the console can point two channels at
	 * one conversation. A chat that has never been bound keeps the deterministic
	 * id older versions hashed, and that fallback is written down immediately —
	 * otherwise the console would have no row to move.
	 */
	const baseStreamFor = (channel: BindingChannel, key: string): string => (channel === "feishu" ? streamIdForChat(key) : wechatStreamId(key));

	/** Record where a chat points, best-effort: the picker must not break a message. */
	const rememberChat = (channel: BindingChannel, key: string, streamId: string): void => {
		streamHistory.remember({
			channel,
			key,
			streamId,
			label: channel === "feishu" ? `飞书 ${key.slice(0, 8)}` : `微信 ${key.slice(0, 8)}`,
		});
	};

	const resolveChatStream = async (channel: BindingChannel, key: string): Promise<string> => {
		const surface = surfaceFor(channel, key);
		if (surface === undefined) throw new Error(`not a chat key: ${key}`);
		const bound = bindings.streamFor(surface);
		if (bound !== undefined) {
			rememberChat(channel, key, bound);
			return bound;
		}
		const base = baseStreamFor(channel, key);
		await bindings.bind(surface, base);
		rememberChat(channel, key, base);
		return base;
	};

	/** A fresh stream for `/new` or the console's "new conversation" button. */
	const newChatStream = async (channel: BindingChannel, key: string, title?: string): Promise<string> => {
		const base = baseStreamFor(channel, key);
		const known = new Set((await log2.listStreams()).map((stream) => stream.streamId));
		let streamId = `${base}-${Date.now().toString(36)}`;
		for (let suffix = 2; known.has(streamId); suffix += 1) streamId = `${base}-${Date.now().toString(36)}-${suffix}`;
		const label = title !== undefined && title.trim() !== "" ? title.trim() : channel === "feishu" ? "飞书新会话" : "微信新会话";
		await log2.append(streamId, [{ type: "stream.created", streamId, cwd, title: label }]);
		return streamId;
	};

	/** How many streams `/sessions` shows and `/resume <n>` can address. */
	const RECENT_STREAMS = 10;

	const recentStreams = async () => (await log2.listStreams()).sort((left, right) => right.updatedAt - left.updatedAt).slice(0, RECENT_STREAMS);

	/**
	 * `/new`, `/sessions`, `/resume` in a chat.
	 *
	 * These live here rather than as plugin commands because a command does not
	 * know which conversation it came from: the same `/new` must rebind *this*
	 * chat, and `/resume` must list what this person can actually switch to.
	 * Returns `undefined` for ordinary text so the caller starts a run.
	 */
	const handleChatSessionCommand = async (channel: BindingChannel, key: string, text: string): Promise<string | undefined> => {
		const trimmed = text.trim();
		if (!/^\/(?:new|sessions|resume)(?:\s|$)/i.test(trimmed)) return undefined;
		const surface = surfaceFor(channel, key);
		if (surface === undefined) return undefined;
		if (/^\/new(?:\s|$)/i.test(trimmed)) {
			const streamId = await newChatStream(channel, key);
			await bindings.bind(surface, streamId);
			rememberChat(channel, key, streamId);
			return `已新开会话 ${streamId}。旧会话仍保留：发 /sessions 查看，/resume <序号或 ID> 切回。`;
		}
		if (/^\/sessions(?:\s|$)/i.test(trimmed)) {
			const streams = await recentStreams();
			if (streams.length === 0) return "还没有会话。发一句话就会开一个。";
			const current = bindings.streamFor(surface) ?? baseStreamFor(channel, key);
			const lines = streams.map((stream, index) => {
				const when = new Date(stream.updatedAt).toLocaleString("zh-CN", { hour12: false });
				return `${index + 1}. ${stream.streamId}${stream.streamId === current ? "（当前）" : ""} · ${stream.title ?? "未命名"} · ${when}`;
			});
			return `最近的会话：\n${lines.join("\n")}\n切回：/resume <序号或 ID>`;
		}
		const match = /^\/resume(?:\s+(.+))?$/i.exec(trimmed);
		if (match === null) return undefined;
		const argument = (match[1] ?? "").trim();
		if (argument === "") return "用法：/resume <序号或 ID>，序号来自 /sessions。";
		const streams = await recentStreams();
		let streamId: string | undefined;
		if (/^\d+$/.test(argument)) {
			streamId = streams[Number(argument) - 1]?.streamId;
		} else if (isStreamId(argument)) {
			streamId = streams.find((stream) => stream.streamId === argument || stream.streamId.endsWith(`-${argument}`))?.streamId;
			if (streamId === undefined && (await log2.read(argument, 1, 1)).length > 0) streamId = argument;
		}
		if (streamId === undefined) return `没有找到会话 ${argument}。发 /sessions 看看最近的。`;
		await bindings.bind(surface, streamId);
		rememberChat(channel, key, streamId);
		const title = (await log2.listStreams()).find((stream) => stream.streamId === streamId)?.title;
		return `已切回会话 ${streamId}${title === undefined ? "" : `（${title}）`}。`;
	};

	/** The console's view of the bindings: who points where, and what to point at. */
	const bindingView = async (): Promise<SessionAdminView> => {
		const streams = await log2.listStreams();
		const byId = new Map(streams.map((stream) => [stream.streamId, stream]));
		return {
			file: bindings.file,
			bindings: bindings.list().map((binding) => ({
				surface: binding.surface,
				channel: binding.channel,
				key: binding.key,
				streamId: binding.streamId,
				updatedAt: binding.updatedAt,
				stream: byId.get(binding.streamId) ?? null,
			})),
			streams,
		};
	};

	/**
	 * Rebinds, unbinds, or starts a conversation on the console's behalf.
	 *
	 * The same `bindings` instance the chats read, so a save applies to the very
	 * next message — and two surfaces pointed at one stream are one conversation,
	 * which is the whole reason this is data instead of a hash.
	 */
	const sessionAdminSave = async (request: SessionSaveRequest): Promise<{ ok: true; view: SessionAdminView } | { ok: false; error: string }> => {
		try {
			const surface =
				request.surface ?? (request.channel !== undefined && request.key !== undefined ? surfaceFor(request.channel, request.key) : undefined);
			if (surface === undefined) return { ok: false, error: "surface 不合法（应形如 feishu:oc_xxx 或 wechat:wxid_xxx）" };
			if (request.action === "unbind") {
				const removed = await bindings.unbind(surface);
				if (!removed) return { ok: false, error: `没有 ${surface} 的绑定` };
			} else if (request.action === "bind") {
				if (request.streamId === undefined || !isStreamId(request.streamId)) return { ok: false, error: "streamId 不合法" };
				if ((await log2.read(request.streamId, 1, 1)).length === 0) return { ok: false, error: `没有叫 ${request.streamId} 的会话` };
				await bindings.bind(surface, request.streamId);
			} else {
				const parts = parseSurface(surface);
				if (parts === undefined) return { ok: false, error: "surface 不合法" };
				const streamId = await newChatStream(parts.channel, parts.key, request.title);
				await bindings.bind(surface, streamId);
			}
			const parts = parseSurface(surface);
			const boundStream = bindings.streamFor(surface);
			if (parts !== undefined && boundStream !== undefined) rememberChat(parts.channel, parts.key, boundStream);
			return { ok: true, view: await bindingView() };
		} catch (error) {
			return { ok: false, error: error instanceof Error ? error.message : String(error) };
		}
	};

	const replyToFeishu = async (message: FeishuMessage): Promise<void> => {
		if (feishuClient === undefined) return;
		knownChats.set(message.chatId, { id: message.chatId, at: Date.now() });
		// `/new` and friends come first: they must work even while an approval or
		// a "pick a number" prompt is waiting for an answer.
		const sessionReply = await handleChatSessionCommand("feishu", message.chatId, message.plainText);
		if (sessionReply !== undefined) {
			await feishuClient.replyText(message.messageId, sessionReply);
			return;
		}
		if (await answerFromChat("feishu", message.chatId, message.plainText)) {
			await feishuClient.replyText(message.messageId, "收到，已按你的选择处理。");
			return;
		}
		const commandReply = await runChatCommand(message.plainText);
		if (commandReply !== undefined) {
			await feishuClient.replyText(message.messageId, commandReply);
			return;
		}
		const reminderReply = await handleReminderRequest(message.plainText, { channel: "feishu", key: message.chatId });
		if (reminderReply !== undefined) {
			await feishuClient.replyText(message.messageId, reminderReply);
			return;
		}
		setDelivery(`feishu:${message.chatId}`, { channel: "feishu", key: message.chatId });
		const streamId = await resolveChatStream("feishu", message.chatId);
		const existing = await log2.read(streamId);
		if (existing.length === 0) {
			await log2.append(streamId, [{ type: "stream.created", streamId, cwd, title: `Feishu ${message.chatType}` }]);
		}
		const from = (await log2.read(streamId)).at(-1)?.seq ?? 0;
		// A card is a reply too: once the model sent one, the run must not also post
		// the same content as text. The flag lives per run, not per chat.
		let cardSent = false;
		let imageSent = false;
		const cardTool = createSendCardTool({
			reply: async (card) => await feishuClient.replyCard(message.messageId, card),
			onSent: () => {
				cardSent = true;
			},
		});
		/** Vets quoted pictures the same way as the message's own: cap, format, model support. */
		const quoteImages = (downloaded: { mimeType: string; data: string }[]): ImageInput[] => {
			if (!modelSupportsImages(config.model.input)) {
				log("feishu: quoted images skipped: the model is configured as text-only");
				return [];
			}
			const checked = checkImages(downloaded.map((image, index) => ({ ...image, label: downloaded.length > 1 ? `引用里的第 ${index + 1} 张图片` : "引用里的图片" })));
			if (!checked.ok) {
				log(`feishu: quoted images refused: ${checked.reason}`);
				return [];
			}
			return checked.images;
		};

		/**
		 * Reads the quoted message and the reply chain behind it.
		 *
		 * Pictures inside the quote are fetched too: a user who quotes a screenshot
		 * expects the model to look at it, not read "[图片]". A quote that cannot
		 * be read must never break the turn.
		 */
		const feishuQuoted = async (quoted: FeishuMessage): Promise<{ text: string; images: ImageInput[] }> => {
			if (quoted.parentId === undefined || feishuClient === undefined) return { text: "", images: [] };
			try {
				const context = await feishuClient.getQuotedContext(quoted.parentId);
				const images = context.images.length === 0 ? [] : quoteImages(context.images);
				return { text: context.text, images };
			} catch (error) {
				log(`feishu: quote ${quoted.parentId} not readable: ${error instanceof Error ? error.message : String(error)}`);
				return { text: "", images: [] };
			}
		};

		// Feishu shows no read receipt; an OK reaction is the cheapest honest signal
		// that the bot has the message. It must never slow the answer down.
		void feishuClient.addReaction(message.messageId);

		const pictures = await feishuImages(message);
		if (!pictures.ok) {
			log(`feishu: refused message ${message.messageId}: ${pictures.reason}`);
			await feishuClient.replyText(message.messageId, pictures.reason);
			return;
		}
		const files = await feishuFilesNote(message);
		if (!files.ok) {
			log(`feishu: refused file ${message.messageId}: ${files.reason}`);
			await feishuClient.replyText(message.messageId, files.reason);
			return;
		}
		const quote = await feishuQuoted(message);
		// An image or file message has no text of its own; the attachment carries the question.
		const spoken = message.text !== "" ? message.text : pictures.images.length > 0 ? "请看这张图片。" : files.note !== "" ? "请处理我发的文件。" : "";
		const text = [
			message.senderId === undefined ? "" : `[发送者 open_id: ${message.senderId}]`,
			quote.text === "" ? "" : `[引用消息] ${quote.text}`,
			files.note === "" ? spoken : `${spoken}\n\n${files.note}`,
		]
			.filter((part) => part !== "")
			.join("\n\n");
		let fileSent = false;
		const feishuFileTool = createSendFileTool({
			name: "send_feishu_file",
			label: "Send Feishu file",
			description:
				"Send a file from this machine to the Feishu chat you are talking in. Use it when the user asked for a document, report, script or archive, and the file already exists in the workspace. The path must be inside the workspace and the file at most 30 MB. Put the sentence you want them to read in `caption`; after this tool succeeds, do not repeat that sentence as text.",
			cwd,
			roots: workspace.roots,
			maxBytes: 30 * 1024 * 1024,
			send: async (file) => {
				if (file.caption !== undefined) await feishuClient.sendText(message.messageId, file.caption);
				await feishuClient.sendFile(message.chatId, file.path);
			},
			onSent: () => {
				fileSent = true;
			},
		});
		const feishuImageTool = createSendWechatImageTool({
			name: "send_feishu_image",
			label: "Send Feishu image",
			description:
				"Send a picture file from this machine to the Feishu chat you are talking in. Use it when the user asked for an image, or when a chart, screenshot or report file on disk is the answer. The path must be inside the workspace and the file must be png/jpg/gif/webp and at most 10 MB. Put the sentence you want them to read in `caption`; after this tool succeeds, do not repeat the same thing as text.",
			cwd,
			roots: workspace.roots,
			send: async (image) => {
				if (image.caption !== undefined) await feishuClient.sendText(message.messageId, image.caption);
				await feishuClient.sendImage(message.chatId, image.path);
			},
			onSent: () => {
				imageSent = true;
			},
		});
		const runImages = [...pictures.images, ...quote.images];
		const submitted = await runDelivery.run({ channel: "feishu", key: message.chatId }, () =>
			worker.submit(
				streamId,
				{
					// `/new` is handled before this point, so the input is the message.
					text,
					...(runImages.length > 0 ? { images: runImages } : {}),
					scene: "feishu",
					extraTools: [cardTool, feishuImageTool, feishuFileTool],
					onBusy: "steer",
				},
				"foreground",
			),
		);
		if (!submitted.accepted) {
			await feishuClient.replyText(message.messageId, `现在不能开始执行：${submitted.reason ?? "busy"}`);
			return;
		}
		if (submitted.steered === true) {
			// The answer the person is waiting for is the one already in flight; say
			// the detail landed so they are not left wondering whether it was read.
			// The handler for that in-flight run owns the final reply; sending one
			// here too would answer the same run twice.
			await feishuClient.replyText(message.messageId, "收到，已经补进正在处理的这轮里了。");
			return;
		}
		const terminal = await worker.wait(submitted.runId);
		// A run that died because the model cannot see is worth explaining: the raw
		// gateway error names a field, not the checkbox that fixes it.
		const visionNote = pictures.images.length > 0 && terminal.status === "failed" ? explainVisionFailure(terminal.error) : undefined;
		if (cardSent) {
			// The card answered the question; a failure after it still needs saying.
			if (terminal.status === "failed") {
				await feishuClient.replyText(message.messageId, `⚠️ ${visionNote ?? terminal.error}`);
			}
			return;
		}
		if (imageSent || fileSent) {
			// The attachment was the answer; a text copy would say it twice.
			if (terminal.status === "failed") {
				await feishuClient.replyText(message.messageId, `⚠️ ${visionNote ?? terminal.error ?? "执行失败"}`);
			}
			return;
		}
		const events = await log2.read(streamId, from + 1);
		await feishuClient.replyText(message.messageId, visionNote === undefined ? composeFeishuReply(events, terminal) : `⚠️ ${visionNote}`);
	};

	// Both transports end here: dedupe by event id, then answer asynchronously.
	const handleFeishuCallback = (callback: FeishuCallback): void => {
		if (callback.kind === "ignored") {
			log(`feishu: ignored event (${callback.reason})`);
			return;
		}
		if (callback.kind !== "message") return;
		if (callback.eventId !== "") {
			if (seenFeishuEvents.has(callback.eventId)) {
				log(`feishu: duplicate event ${callback.eventId} ignored`);
				return;
			}
			seenFeishuEvents.add(callback.eventId);
			if (seenFeishuEvents.size > 1_000) {
				const oldest = seenFeishuEvents.values().next().value;
				if (oldest !== undefined) seenFeishuEvents.delete(oldest);
			}
		}
		void replyToFeishu(callback).catch((error: unknown) => {
			log(`feishu: could not answer ${callback.messageId}: ${error instanceof Error ? error.message : String(error)}`);
		});
	};

	const longConnection =
		feishuMode === "ws" && feishuConfig !== undefined
			? createFeishuLongConnection({
					appId: feishuConfig.appId,
					appSecret: feishuConfig.appSecret,
					...(feishuConfig.apiBase !== undefined ? { apiBase: feishuConfig.apiBase } : {}),
					logger: log,
					onEvent: (payload) => {
						let callback: FeishuCallback;
						try {
							callback = classifyFeishuPayload(payload);
						} catch (error) {
							log(`feishu: could not read long-connection event: ${error instanceof Error ? error.message : String(error)}`);
							return;
						}
						handleFeishuCallback(callback);
					},
				})
			: undefined;
	longConnection?.start();
	if (feishuMode !== "off" && feishuConfig !== undefined) {
		const transport = feishuMode === "ws" ? "long connection" : "http callback";
		log(`feishu bot: on (${transport}, ${feishuConfig.apiBase ?? FEISHU_API_BASE})`);
	} else if (parsed.feishu === false) {
		log("feishu bot: off (--no-feishu)");
	} else {
		// Say it out loud: "the console shows 连接中" is much harder to diagnose
		// than a log line naming the missing configuration.
		log("feishu bot: off (no usable FEISHU_APP_ID/FEISHU_APP_SECRET in the environment or ~/.steve/.env; configure it in the console → 网关, then restart)");
	}

	// ---- WeChat ClawBot -------------------------------------------------------
	// A separate channel with its own login: `steve-wechat` writes the token,
	// and serve only picks it up. Login is not done here on purpose — a server that
	// blocks on someone scanning a QR code is a server that hangs on restart.
	const wechatSession = parsed.wechat ? readWechatSession() : undefined;
	if (parsed.wechat && wechatSession === undefined) {
		log("wechat: off (no ~/.steve/wechat.json; run \"steve-wechat\" to connect an account)");
	}
	const wechatClient = wechatSession !== undefined ? createWechatClient(wechatSession, log) : undefined;
	// ClawBot is at-least-once, exactly like the Feishu callback: without this, a
	// redelivered message would start a second run and answer the user twice.
	const seenWechatMessages = new Set<string>();
	const wechatAllowList = parseAllowList(process.env.STEVE_WECHAT_ALLOW);
	if (wechatSession !== undefined && wechatSession.ownerId === undefined && wechatAllowList.length === 0) {
		// Refusing everything is deliberate: without an owner there is no way to tell
		// the account holder from a stranger, and a silent empty bot looks broken.
		log("wechat: on but refusing every message — the saved login has no owner; run \"steve-wechat\" again");
	}
	let wechatRunning = true;

	/**
	 * Where a permission request is sent: every conversation the bot has heard
	 * from recently, on every channel that is on.
	 *
	 * Not "the chat that started the run": the approval may arrive while the user
	 * is on another channel, and refusing to ask anywhere is exactly the bug this
	 * feature exists to fix. Recency keeps it sane after a restart — a chat nobody
	 * has touched in a day is unlikely to be watching, and the console still has it.
	 */
	const CHAT_TTL_MS = 24 * 60 * 60_000;
	const freshChats = (): { id: string }[] => {
		const cutoff = Date.now() - CHAT_TTL_MS;
		return [...knownChats.values()].filter((chat) => chat.at >= cutoff);
	};
	const freshWechat = (): { userId: string; contextToken: string }[] => {
		const cutoff = Date.now() - CHAT_TTL_MS;
		return [...knownWechat.values()].filter((chat) => chat.at >= cutoff);
	};

	/**
	 * Which stream each known conversation talks into. The trace page opens from
	 * "this Feishu chat" by asking here instead of making a person compute a hash
	 * they cannot see — the same mapping the run path is built on, read once.
	 */
	const channelsForTrace = (): { channel: BindingChannel; key: string; label: string; streamId: string; at: number }[] => {
		// Bindings are the source of truth and survive restarts; chats seen this
		// boot but not bound yet (older state) get their fallback stream.
		const seen = new Map<string, { channel: BindingChannel; key: string; label: string; streamId: string; at: number }>();
		for (const binding of bindings.list()) {
			seen.set(binding.surface, {
				channel: binding.channel,
				key: binding.key,
				label: `${binding.channel === "feishu" ? "飞书" : "微信"} ${binding.key.slice(0, 8)}`,
				streamId: binding.streamId,
				at: binding.updatedAt,
			});
		}
		for (const chat of freshChats()) {
			const surface = surfaceFor("feishu", chat.id);
			if (surface === undefined || seen.has(surface)) continue;
			seen.set(surface, {
				channel: "feishu" as const,
				key: chat.id,
				label: `飞书 ${chat.id.slice(0, 8)}`,
				streamId: streamIdForChat(chat.id),
				at: knownChats.get(chat.id)?.at ?? 0,
			});
		}
		for (const chat of freshWechat()) {
			const surface = surfaceFor("wechat", chat.userId);
			if (surface === undefined || seen.has(surface)) continue;
			seen.set(surface, {
				channel: "wechat" as const,
				key: chat.userId,
				label: `微信 ${chat.userId.slice(0, 8)}`,
				streamId: wechatStreamId(chat.userId),
				at: knownWechat.get(chat.userId)?.at ?? 0,
			});
		}
		return [...seen.values()].sort((left, right) => right.at - left.at);
	};

	const approvalChannels: ApprovalChannel[] = [
		{
			name: "feishu",
			notify: async (_approval, text) => {
				if (feishuClient === undefined) return [];
				const chats = freshChats();
				const reached: string[] = [];
				for (const chat of chats) {
					try {
						await feishuClient.sendText(chat.id, text);
						reached.push(chat.id);
					} catch (error) {
						log(`feishu: could not ask in ${chat.id}: ${error instanceof Error ? error.message : String(error)}`);
					}
				}
				return reached;
			},
		},
		{
			name: "wechat",
			notify: async (_approval, text) => {
				if (wechatClient === undefined) return [];
				const users = freshWechat();
				const reached: string[] = [];
				for (const user of users) {
					try {
						await wechatClient.sendText({ to: user.userId, contextToken: user.contextToken, text });
						reached.push(user.userId);
					} catch (error) {
						log(`wechat: could not ask ${user.userId}: ${error instanceof Error ? error.message : String(error)}`);
					}
				}
				return reached;
			},
		},
	];
	const channelNotifier = createChannelNotifier({ broker: approvals, logger: log, channels: approvalChannels, routes: approvalRoutes });

	// A reminder answers in the chat that asked for it. The clients are captured
	// here rather than declared up front because whether a channel is on is only
	// known once its login has been read.
	const reminderDeliverers: ReminderDeliverers = {
		feishu: async (delivery, text) => {
			if (feishuClient === undefined) throw new Error("feishu is not on");
			await feishuClient.sendText(delivery.key, text);
		},
		wechat: async (delivery, text) => {
			if (wechatClient === undefined) throw new Error("wechat is not on");
			// The token saved when the reminder was created goes stale; the one from
			// the latest inbound message is the one WeChat still accepts.
			const contextToken = knownWechat.get(delivery.key)?.contextToken ?? delivery.contextToken;
			if (contextToken === undefined) {
				throw new Error("no context token for that chat yet (message the bot once to refresh it)");
			}
			await wechatClient.sendText({ to: delivery.key, contextToken, text });
		},
	};

	/**
	 * Downloads the pictures and files a WeChat message carried.
	 *
	 * Pictures go into the turn itself (the model looks at them); files are saved
	 * into the workspace and announced in the prompt, because a file is only
	 * useful to the agent when it can open it with its own tools.
	 */
	const wechatAttachments = async (
		event: Extract<WechatEvent, { kind: "message" }>,
	): Promise<{ ok: true; images: ImageInput[]; note: string } | { ok: false; reason: string }> => {
		const client = wechatClient;
		if (client === undefined) return { ok: false, reason: "微信还没准备好，请稍后再发。" };
		const references = event.images ?? [];
		const files = event.files ?? [];
		if (references.length === 0 && files.length === 0) return { ok: true, images: [], note: "" };
		if (references.length > 0 && !modelSupportsImages(config.model.input)) {
			return { ok: false, reason: "当前模型被设置为不支持图片（供应商里关掉了「支持图片」），这张图没有发给模型。确认该模型能看图的话，把这个开关打开再发一次。" };
		}
		const notes: string[] = [];
		const images: ImageInput[] = [];
		try {
			for (const ref of references) {
				images.push(await client.downloadImage({ ref }));
			}
			for (const ref of files) {
				const downloaded = await client.downloadFile({ ref });
				const path = await saveInboundFile("wechat", downloaded.name, downloaded.bytes);
				notes.push(`用户发来文件：${downloaded.name}，已保存到 ${path}，可以用 read_file 读取。`);
			}
		} catch (error) {
			const detail = error instanceof Error ? error.message : String(error);
			log(`wechat: attachment download failed for ${event.messageId}: ${detail}`);
			return { ok: false, reason: `附件下载失败：${detail}` };
		}
		const checked = images.length === 0 ? { ok: true as const, images: [] as ImageInput[] } : checkImages(images);
		if (!checked.ok) return checked;
		return { ok: true, images: checked.images, note: notes.join("\n") };
	};

	const replyToWechat = async (event: WechatEvent): Promise<void> => {
		if (wechatClient === undefined) return;
		if (event.kind === "ignored") {
			log(`wechat: ignored event (${event.reason})`);
			return;
		}
		if (wechatClient !== undefined) void wechatClient.setTyping({ userId: event.userId, contextToken: event.contextToken, on: true });
		if (event.kind === "unsupported") {
			// The channel is text-only for now, and saying so beats silence: a user
			// who sent a photo would otherwise conclude the bot is broken.
			log(`wechat: unsupported ${event.label} from ${event.userId}`);
			await wechatClient.sendText({ to: event.userId, contextToken: event.contextToken, text: `暂时只能处理文字、图片和文件，这条${event.label}没有处理。` });
			return;
		}
		// ClawBot can only be replied to with the context token of a message that
		// arrived, so remembering it is what makes an unprompted message possible.
		rememberWechatToken(event.userId, event.contextToken);
		const sessionReply = await handleChatSessionCommand("wechat", event.userId, event.text);
		if (sessionReply !== undefined) {
			await wechatClient.sendText({ to: event.userId, contextToken: event.contextToken, text: sessionReply });
			return;
		}
		if (await answerFromChat("wechat", event.userId, event.text)) {
			await wechatClient.sendText({ to: event.userId, contextToken: event.contextToken, text: "收到，已按你的选择处理。" });
			return;
		}
		const commandReply = await runChatCommand(event.text);
		if (commandReply !== undefined) {
			await wechatClient.sendText({ to: event.userId, contextToken: event.contextToken, text: commandReply });
			return;
		}
		const reminderReply = await handleReminderRequest(event.text, { channel: "wechat", key: event.userId, contextToken: event.contextToken });
		if (reminderReply !== undefined) {
			await wechatClient.sendText({ to: event.userId, contextToken: event.contextToken, text: reminderReply });
			return;
		}
		setDelivery(`wechat:${event.userId}`, { channel: "wechat", key: event.userId, contextToken: event.contextToken });
		const streamId = await resolveChatStream("wechat", event.userId);
		const existing = await log2.read(streamId);
		if (existing.length === 0) {
			await log2.append(streamId, [{ type: "stream.created", streamId, cwd, title: "WeChat" }]);
		}
		const from = (await log2.read(streamId)).at(-1)?.seq ?? 0;
		// A run started by a WeChat message can answer with a picture. The tool closes
		// over this conversation's context token, so it has no way to post elsewhere.
		let imageSent = false;
		let fileSent = false;
		const imageTool = createSendWechatImageTool({
			cwd,
			roots: workspace.roots,
			send: async (image) => {
				const client = wechatClient;
				if (client === undefined) throw new Error("wechat is not on");
				if (image.caption !== undefined && image.caption.trim() !== "") {
					// Text first, then the picture: two message bubbles, in reading order.
					await client.sendText({ to: event.userId, contextToken: event.contextToken, text: image.caption });
				}
				await client.sendImage({ to: event.userId, contextToken: event.contextToken, filePath: image.path });
			},
			onSent: () => {
				imageSent = true;
			},
		});
		const wechatFileTool = createSendFileTool({
			name: "send_wechat_file",
			label: "Send WeChat file",
			description:
				"Send any file from this machine (PDF, Word, Excel, zip, code…) to the user you are chatting with on WeChat. The path must be inside the workspace and the file at most 50 MB. Put the sentence you want them to read in `caption`; after this tool succeeds, do not repeat the same thing as text.",
			cwd,
			roots: workspace.roots,
			maxBytes: 50 * 1024 * 1024,
			send: async (file) => {
				const client = wechatClient;
				if (client === undefined) throw new Error("wechat is not on");
				if (file.caption !== undefined && file.caption.trim() !== "") {
					await client.sendText({ to: event.userId, contextToken: event.contextToken, text: file.caption });
				}
				await client.sendFile({ to: event.userId, contextToken: event.contextToken, filePath: file.path });
			},
			onSent: () => {
				fileSent = true;
			},
		});
		const attachments = await wechatAttachments(event);
		if (!attachments.ok) {
			log(`wechat: refused message ${event.messageId}: ${attachments.reason}`);
			await wechatClient.sendText({ to: event.userId, contextToken: event.contextToken, text: attachments.reason });
			return;
		}
		const spoken = event.text !== "" ? event.text : attachments.images.length > 0 ? "请看这张图片。" : attachments.note !== "" ? "请处理我发的文件。" : "";
		// Read the quote the way cc-connect does: title plus the quoted item, straight
		// out of ref_msg. When the quoted message is the bot's own reply, iLink sends
		// only an id and a timestamp — nothing to read — so say that instead of
		// dropping the reference silently.
		const quoted =
			event.quoted === undefined
				? ""
				: event.quoted.text !== undefined && event.quoted.text !== ""
					? `[引用消息] ${event.quoted.text}`
					: event.quoted.title !== undefined && event.quoted.title !== ""
						? `[引用消息] ${event.quoted.title}`
						: "[引用消息（微信只传来引用指针，没带被引用内容）]";
		const text = [quoted, attachments.note === "" ? spoken : `${spoken}\n\n${attachments.note}`].filter((part) => part !== "").join("\n\n");
		const submitted = await runDelivery.run({ channel: "wechat", key: event.userId, contextToken: event.contextToken }, () =>
			worker.submit(
				streamId,
				{
					text,
					...(attachments.images.length > 0 ? { images: attachments.images } : {}),
					scene: "wechat",
					onBusy: "steer",
					extraTools: [imageTool, wechatFileTool],
				},
				"foreground",
			),
		);
		if (!submitted.accepted) {
			await wechatClient.sendText({ to: event.userId, contextToken: event.contextToken, text: `现在不能开始执行：${submitted.reason ?? "busy"}` });
			return;
		}
		if (submitted.steered === true) {
			await wechatClient.sendText({ to: event.userId, contextToken: event.contextToken, text: "收到，已经补进正在处理的这轮里了。" });
			// The handler for the run already in flight sends its final answer. Keep
			// waiting here only so the typing indicator stays on until it finishes.
			await worker.wait(submitted.runId);
			return;
		}
		const terminal = await worker.wait(submitted.runId);
		if (imageSent || fileSent) {
			// The attachment was the answer; a text copy of it would be a second message
			// saying the same thing. A failed run still owes an explanation.
			if (terminal.status === "failed") {
				await wechatClient.sendText({ to: event.userId, contextToken: event.contextToken, text: `⚠️ ${terminal.error ?? "执行失败"}` });
			}
			return;
		}
		const events = await log2.read(streamId, from + 1);
		await wechatClient.sendText({ to: event.userId, contextToken: event.contextToken, text: composeFeishuReply(events, terminal) });
	};

	// ClawBot splits one WeChat send into separate updates: the text and the file
	// attached to it arrive a second apart. Submitting each on its own runs the
	// agent twice for one intent and sends two answers, so a short window merges
	// them before the run starts. Long enough to catch the split, short enough
	// that a deliberate follow-up still feels like a follow-up.
	const WECHAT_MERGE_MS = 1_200;
	let pendingWechat: WechatIncoming | undefined;
	let pendingWechatTimer: ReturnType<typeof setTimeout> | undefined;

	const mergeWechatEvent = (first: WechatIncoming, next: WechatIncoming): WechatIncoming => {
		const images = [...(first.images ?? []), ...(next.images ?? [])];
		const files = [...(first.files ?? []), ...(next.files ?? [])];
		return {
			...first,
			text: [first.text, next.text].filter((part) => part !== "").join("\n"),
			...(images.length > 0 ? { images } : {}),
			...(files.length > 0 ? { files } : {}),
			...(first.quoted !== undefined ? { quoted: first.quoted } : next.quoted !== undefined ? { quoted: next.quoted } : {}),
			...(first.rawQuote !== undefined ? { rawQuote: first.rawQuote } : next.rawQuote !== undefined ? { rawQuote: next.rawQuote } : {}),
		};
	};

	const answerWechat = (event: WechatIncoming): void => {
		void replyToWechat(event)
			.catch((error: unknown) => {
				log(`wechat: could not answer ${event.messageId}: ${error instanceof Error ? error.message : String(error)}`);
			})
			.finally(() => {
				if (wechatClient !== undefined) void wechatClient.setTyping({ userId: event.userId, contextToken: event.contextToken, on: false });
			});
	};

	const scheduleWechat = (event: WechatIncoming): void => {
		pendingWechat = pendingWechat === undefined ? event : mergeWechatEvent(pendingWechat, event);
		if (pendingWechatTimer !== undefined) clearTimeout(pendingWechatTimer);
		pendingWechatTimer = setTimeout(() => {
			pendingWechatTimer = undefined;
			const merged = pendingWechat;
			pendingWechat = undefined;
			if (merged !== undefined) answerWechat(merged);
		}, WECHAT_MERGE_MS);
	};

	const handleWechatEvent = (event: WechatEvent): void => {
		if (event.kind === "message" || event.kind === "unsupported") {
			// The bot's own id only appears on the wire, never in the login response
			// (`bot_id` is usually missing), so the first message that names it is
			// where the session file gets it. Written once, then never again.
			const learned = wechatSession === undefined ? undefined : sessionWithBotId(wechatSession, event.botId);
			if (learned !== undefined && wechatSession !== undefined) {
				try {
					writeWechatSession(learned);
					wechatSession.botId = learned.botId;
					log(`wechat: learned the bot id ${learned.botId} from the stream (saved to ${wechatSessionPath()})`);
				} catch (error) {
					log(`wechat: could not save the bot id: ${error instanceof Error ? error.message : String(error)}`);
				}
			}
		}
		if (event.kind === "message") {
			if (wechatSession !== undefined && wechatSession.ownerId === undefined && !wechatAllowed(event.userId, wechatSession, wechatAllowList)) {
				// The login did not say who scanned it in, so there is no owner to compare
				// against. The code was scanned by the account holder before this process
				// started, so the first person to message the bot is taken as them — the
				// alternative is a bot that answers nobody, which is what a failed login
				// report was leaving behind. Written down, and logged, not held in memory.
				const claimed = { ...wechatSession, ownerId: event.userId };
				try {
					writeWechatSession(claimed);
					wechatSession.ownerId = event.userId;
					log(`wechat: login carried no owner; treating ${event.userId} as the account owner (saved to ${wechatSessionPath()})`);
				} catch (error) {
					log(`wechat: could not record the owner: ${error instanceof Error ? error.message : String(error)}`);
					void wechatClient?.sendText({ to: event.userId, contextToken: event.contextToken, text: "这台机器还没记下主人是谁，回复暂时不能开始。" });
					return;
				}
			}
			if (wechatSession !== undefined && !wechatAllowed(event.userId, wechatSession, wechatAllowList)) {
				// The bot is reachable by anyone who can message the account; the account
				// owner is the only one who scanned it in, so only they drive the agent.
				log(`wechat: ignored message from ${event.userId} (not the account owner)`);
				void wechatClient?.sendText({ to: event.userId, contextToken: event.contextToken, text: "这个机器人只服务它的主人。" });
				return;
			}
			// Never dedupe on an empty key: "" would match every message that also
			// failed to carry an id, silently dropping all but the first. The parser
			// already substitutes one, so this is the belt to that braces.
			if (event.messageId === "") {
				log(`wechat: message from ${event.userId} carried no id; delivering without dedupe`);
			} else if (seenWechatMessages.has(event.messageId)) {
				log(`wechat: duplicate message ${event.messageId} ignored`);
				return;
			} else {
				seenWechatMessages.add(event.messageId);
			}
			if (seenWechatMessages.size > 1_000) {
				const oldest = seenWechatMessages.values().next().value;
				if (oldest !== undefined) seenWechatMessages.delete(oldest);
			}
		}
		if (event.kind === "message") {
			if (event.rawQuote !== undefined) log(`wechat: quote payload not recognised: ${event.rawQuote}`);
			scheduleWechat(event);
			return;
		}
		void replyToWechat(event)
			.catch((error: unknown) => {
				log(`wechat: could not answer ${event.kind === "ignored" ? "event" : event.messageId}: ${error instanceof Error ? error.message : String(error)}`);
			})
			.finally(() => {
				if (event.kind !== "ignored" && wechatClient !== undefined) void wechatClient.setTyping({ userId: event.userId, contextToken: event.contextToken, on: false });
			});
	};

	const wechatLoop =
		wechatSession === undefined
			? undefined
			: pollWechat({
					session: wechatSession,
					logger: log,
					shouldContinue: () => wechatRunning,
					onEvent: handleWechatEvent,
				}).catch((error: unknown) => {
					if (error instanceof WechatSessionExpired) {
						log(`wechat: ${error.message}`);
						return;
					}
					log(`wechat: stopped polling: ${error instanceof Error ? error.message : String(error)}`);
				});
	if (wechatSession !== undefined) log(`wechat bot: on (${wechatSession.baseUrl ?? "default"})`);

	// Holds the listener; without it a failed poll would be an unhandled rejection.
	void wechatLoop;


	// ---- watch triggers and reminders -----------------------------------------
	//
	// A trigger (or a reminder, which is a cron trigger with a delivery target)
	// fires by appending `[watch:<name>] …` to a stream. This is where that
	// message becomes a run — and, for a reminder, where the run's answer finds
	// its way back to the chat that asked for it.
	//
	// The engine used to exist only with `--watch`, which meant a personal agent
	// that was started normally had no scheduler at all. Reminders need it
	// always, so it is always created; the plugin triggers are still gated by the
	// flag because they can come from anywhere the workspace names.
	// Keyed by stream, not by sequence alone: every stream numbers its events
	// from 1, so a bare sequence would let one reminder's fired message claim the
	// same position in a different reminder's stream and swallow its run.
	const claims = new Set<string>();
	const triggerUnsubscribes: (() => void)[] = [];
	const subscribedTargets = new Set<string>();
	// A reminder fires through whichever engine is here, so `--no-watch` no longer
	// turns scheduling off wholesale; it keeps `/hooks/*` closed, which is the flag's
	// documented meaning (nothing outside the workspace can start a run).
	const engine: TriggerEngine = createTriggerEngine({ log: log2, cwd, roots: workspace.roots, logger: log });
	const reminderByName = new Map<string, Reminder>();
	const reminderArmed = new Set<string>();
	const pluginArmed = new Set<string>();
	/** The engine's own unregister handle, one per armed registration. */
	const armedDisposers = new Map<string, () => void>();
	const remindersFileForLog = join(steveHomeDir(), REMINDERS_FILE);
	/** The next instant a reminder will fire, for the console's "when" column. */
	const nextReminderAt = (reminder: Reminder): number | undefined => {
		if (reminder.kind === "once") return reminder.at;
		try {
			const spec = parseCron(cronOf(reminder));
			return nextCronTime(spec, Date.now(), reminder.timezone);
		} catch {
			return undefined;
		}
	};

	/** `${mtime}:${size}` of the reminder file, recording it as the last seen stamp. */
	const remindersStampOf = (): string => {
		try {
			const info = statSync(remindersFileForLog);
			return `${info.mtimeMs}:${info.size}`;
		} catch {
			return "missing";
		}
	};
	let remindersLoading: Promise<void> | undefined;
	let remindersStamp = "";
	/** Armed while the file watcher is set up; releases it on shutdown. */
	let remindersRewatch: (() => void) | undefined;

	/**
	 * Starts the run a fired trigger asked for, and delivers its answer back where
	 * the trigger came from. `delivery` is only set for reminders.
	 */
	/**
	 * What a finished run touched, read from its events: the tools it used and
	 * the files it said it wrote. The model's own closing text is the summary —
	 * asking it again in a second turn would cost more than it tells anyone.
	 */
	const describeFinishedRun = (events: readonly StreamEvent[]): { tools: string[]; files: string[]; failedTools: number } => {
		const tools: string[] = [];
		const files: string[] = [];
		const failedIds = new Set<string>();
		// Any tool the runner marked as an error means the task did not do what it
		// was approved to do — a blocked write lands here, not in "completed".
		for (const event of events) if (event.type === "tool_end" && event.isError === true) failedIds.add(String(event.id ?? ""));
		for (const event of events) {
			if (event.type !== "tool_start") continue;
			const name = String(event.name ?? "");
			if (name !== "" && !tools.includes(name)) tools.push(name);
			// "write" is the built-in name; write_file/edit_file are what MCP and the
			// coding preset expose for the same act.
			if (!/^(write|edit|write_file|edit_file|apply_patch)$/.test(name)) continue;
			const args = event.args as { path?: unknown; file_path?: unknown } | undefined;
			const path = typeof args?.path === "string" ? args.path : typeof args?.file_path === "string" ? args.file_path : "";
			if (path !== "" && !files.includes(path)) files.push(path);
		}
		return { tools, files, failedTools: failedIds.size };
	};

	const startWatchRun = async (
		registration: TriggerRegistration,
		event: StreamEvent,
		options: { append?: boolean } = {},
	): Promise<void> => {
		const streamId = event.streamId;
		const reminder = reminderByName.get(registration.name);
		const text = event.type === "user.message" ? event.text : "";
		// A reminder's plan was approved when it was created, and it is a closed
		// whitelist: an empty plan still means "no tools", never "ask someone".
		// Plugin and webhook triggers have no plan, so they keep the host's normal
		// approval path.
		// Scheduled tasks run headless: every tool is allowed, and what the run did
		// is captured in its record and trace instead of being approved in advance.
		const submitted = await worker.submit(
			streamId,
			{ text, append: options.append === true, ...(reminder !== undefined ? { approvedTools: "*" as const } : {}) },
			registration.mode,
		);
		if (!submitted.accepted) {
			const detail = `could not start the run: ${submitted.reason ?? "busy"}`;
			if (reminder === undefined) {
				log(`[watch ${registration.name}] ${detail}`);
				return;
			}
			log(`[reminder ${reminder.name}] ${detail}`);
			await noteReminderOutcome(reminder.name, { error: detail });
			await appendReminderRun({ name: reminder.name, at: Date.now(), status: "failed", summary: "", files: [], tools: [], error: detail, streamId, from: event.seq });
			return;
		}
		const terminal = await worker.wait(submitted.runId);
		// Plugin triggers end here: their own delivery is already wired elsewhere.
		if (reminder === undefined) return;
		const events = await log2.read(streamId, event.seq + 1);
		const body = composeFeishuReply(events, terminal);
		const { tools, files, failedTools } = describeFinishedRun(events);
		const surface = reminder.deliverTo.channel === "feishu" || reminder.deliverTo.channel === "wechat";
		// Silent tasks (console/local) keep their answer on the stream; only the
		// record below reaches a person.
		const outcome = surface
			? await deliverReminder(reminder, body, reminderDeliverers)
			: { delivered: true, channel: reminder.deliverTo.channel, detail: `kept on stream ${reminder.deliverTo.key}` };
		const failed = terminal.status !== "settled" || failedTools > 0;
		const status: "delivered" | "kept" | "failed" = failed ? "failed" : surface ? (outcome.delivered ? "delivered" : "failed") : "kept";
		const summary = body.trim().slice(0, 2_000);
		log(`[reminder ${reminder.name}] ${terminal.status} · ${status} (${outcome.detail}) · ${files.length} file(s)`);
		await appendReminderRun({
			name: reminder.name,
			at: Date.now(),
			status,
			summary,
			files,
			tools,
			detail: outcome.detail,
			streamId,
			runId: submitted.runId,
			from: event.seq,
			...(failed && terminal.status === "failed" ? { error: terminal.error } : {}),
		});
		await noteReminderOutcome(
			reminder.name,
			status === "failed" ? { firedAt: Date.now(), error: failed ? terminal.status : outcome.detail } : { firedAt: Date.now() },
		);
	};

	/**
	 * Watches a reminder's target stream for the message its own trigger wrote.
	 *
	 * Subscribing for the whole lifetime of the service (instead of only while a
	 * trigger is registered) is what makes a reminder work the moment it is saved:
	 * the stream exists as soon as the run starts, and the engine registers the
	 * trigger a moment later.
	 */
	const subscribeTarget = async (registration: TriggerRegistration): Promise<void> => {
		if (typeof registration.targetStream !== "string") return;
		const streamId = registration.targetStream;
		if (subscribedTargets.has(streamId)) return;
		subscribedTargets.add(streamId);
		{
			const events = await log2.read(streamId);
			const from = (events.at(-1)?.seq ?? 0) + 1;
			const unsubscribe = log2.subscribe(streamId, from, (event) => {
				if (event.type !== "user.message") return;
				if ((event as { manual?: boolean }).manual === true) return;
				if (!String(event.text).startsWith("[watch:")) return;
				const claim = streamId + ":" + event.seq;
				if (claims.has(claim)) return;
				claims.add(claim);
				const name = /^\[watch:([^\]]+)\]/.exec(String(event.text))?.[1] ?? "";
				const reminder = reminderByName.get(name);
				const owner: TriggerRegistration | undefined =
					reminder !== undefined ? reminderTrigger(reminder) : extensions.triggers.find((entry) => entry.name === name);
				if (owner === undefined) {
					log(`[watch] ${name} fired but is no longer registered; ignoring`);
					return;
				}
				void startWatchRun(owner, event).catch((error: unknown) => {
					log(`[watch] ${name} failed: ${error instanceof Error ? error.message : String(error)}`);
				});
			});
			triggerUnsubscribes.push(unsubscribe);
		}
	};

	/** Arms every registered trigger; called once and again after a reminder save. */
	const armRegistrations = (registrations: readonly TriggerRegistration[], kind: "reminder" | "plugin"): void => {
		if (engine === undefined) return;
		const armed = kind === "reminder" ? reminderArmed : pluginArmed;
		for (const registration of registrations) {
			if (armed.has(registration.name)) continue;
			try {
				armedDisposers.set(registration.name, engine.register(registration));
			} catch (error) {
				log(`skipping trigger "${registration.name}": ${error instanceof Error ? error.message : String(error)}`);
				continue;
			}
			armed.add(registration.name);
			void subscribeTarget(registration);
		}
	};

	/** Drops a registration the engine no longer has a use for. */
	const disarmRegistration = (name: string): void => {
		if (!armedDisposers.has(name)) {
			reminderArmed.delete(name);
			pluginArmed.delete(name);
			return;
		}
		const dispose = armedDisposers.get(name);
		armedDisposers.delete(name);
		reminderArmed.delete(name);
		pluginArmed.delete(name);
		try {
			dispose?.();
		} catch {
			// Already gone, which is the same end state.
		}
	};

	/**
	 * Reads `~/.steve/reminders.json` and makes the engine match it.
	 *
	 * This is the single path both writers go through — the model's
	 * `schedule_reminder` tool and the console's 「定时任务」 page — so either way
	 * the change is live on the next minute, with no restart.
	 */
	const loadReminders = async (reason: string): Promise<void> => {
		if (engine === undefined) return;
		const snapshot = await readReminders();
		for (const problem of snapshot.problems) log(`[reminder] ${problem}`);
		const next = new Map<string, Reminder>();
		for (const reminder of snapshot.reminders) {
			try {
				const registration = reminderTrigger(reminder);
				next.set(reminder.name, reminder);
				const before = reminderByName.get(reminder.name);
				// A changed schedule has to replace the armed timer: keeping the old
				// one would fire at the time the person just edited away.
				if (before !== undefined && (before.cron !== reminder.cron || before.timezone !== reminder.timezone)) {
					disarmRegistration(reminder.name);
				}
				armRegistrations([registration], "reminder");
			} catch (error) {
				log(`[reminder] skipping "${reminder.name}": ${error instanceof Error ? error.message : String(error)}`);
				disarmRegistration(reminder.name);
			}
		}
		for (const name of [...reminderArmed]) {
			if (!next.has(name)) disarmRegistration(name);
		}
		reminderByName.clear();
		for (const [name, reminder] of next) reminderByName.set(name, reminder);
		log(`[reminder] ${reason}: ${next.size} reminder(s) armed (${remindersFileForLog})`);
	};

	/** Serialises reloads: a file change and a console save can land together. */
	const reloadReminders = (reason: string): Promise<void> => {
		const next = (remindersLoading ?? Promise.resolve()).then(() => loadReminders(reason)).catch((error: unknown) => {
			log(`[reminder] could not reload: ${error instanceof Error ? error.message : String(error)}`);
		});
		remindersLoading = next;
		return next;
	};

	const routes: HttpRoute[] = [
		{
			method: "GET",
			path: "/health",
			handle: (exchange) => {
				exchange.json(200, { ok: true, version: VERSION, uptime: Math.round(process.uptime()) });
			},
		},
		{
			method: "GET",
			path: "/streams",
			handle: async (exchange) => {
				exchange.json(200, { streams: await log2.listStreams() });
			},
		},
		{
			method: "POST",
			path: "/streams",
			handle: async (exchange) => {
				const body = readJson(exchange);
				const streamCwd = typeof body.cwd === "string" ? body.cwd : cwd;
				const streamId = randomUUID().replace(/-/g, "").slice(0, 12);
				await log2.append(streamId, [
					{ type: "stream.created", streamId, cwd: streamCwd, ...(typeof body.title === "string" ? { title: body.title } : {}) },
				]);
				exchange.json(201, { streamId, cwd: streamCwd, ...(typeof body.title === "string" ? { title: body.title } : {}) });
			},
		},
		{
			method: "GET",
			path: "/streams/:id/events",
			handle: async (exchange) => {
				const streamId = exchange.params.id as string;
				if (!isStreamId(streamId)) {
					exchange.json(400, { error: "invalid stream id" });
					return;
				}
				const existing = await log2.read(streamId);
				if (existing.length === 0) {
					exchange.json(404, { error: "unknown stream" });
					return;
				}
				const from = Number(exchange.request.query.get("from") ?? "1");
				const start = Number.isFinite(from) && from >= 1 ? Math.floor(from) : 1;
				const sink = exchange.sse();
				const forward = (event: unknown): void => {
					for (const projected of project(event as never, projection, projectionHooks)) {
						if (projected.audience === "user" || projected.audience === "full") sink.send({ seq: (event as { seq?: number }).seq, project: projected.audience, event: projected.event });
					}
				};
				for (const event of existing.filter((item) => item.seq >= start)) forward(event);
				const fromSeq = (existing.at(-1)?.seq ?? 0) + 1;
				const unsubscribe = log2.subscribe(streamId, fromSeq, forward);
				sink.onClose(unsubscribe);
			},
		},
		{
			method: "POST",
			path: "/streams/:id/messages",
			handle: async (exchange) => {
				const streamId = exchange.params.id as string;
				if (!isStreamId(streamId)) {
					exchange.json(400, { error: "invalid stream id" });
					return;
				}
				const body = readJson(exchange);
				if (typeof body.text !== "string" || body.text.trim() === "") {
					exchange.json(400, { error: "text must be a non-empty string" });
					return;
				}
				const images = Array.isArray(body.images) ? (body.images as { mimeType: string; data: string }[]) : undefined;
				// Narrowing does not survive into the callback below, so keep the text here.
				const consoleText = body.text;
				// A slash command is answered here, not by a run: sending `/mcp` to the
				// model would spend a turn on a table the plugin already knows, and on a
				// machine with no provider it would fail outright.
				// Conversation switching is a chat concept: a console message already
				// names its stream, so `/new` explains where the controls are instead of
				// silently doing something to a different stream.
				const consoleHint = /^\/(?:new|sessions|resume)(?:\s|$)/i.test(body.text.trim())
					? "控制台里每条流就是一个会话：发 /new 不会换流。开新会话、把两个渠道接到同一条流，请到「会话」页操作；聊天里发 /new 才会给那个聊天换会话。"
					: undefined;
				const commandReply = consoleHint ?? (await runChatCommand(body.text));
				if (commandReply !== undefined) {
					const appended = await log2.append(streamId, [
						{ type: "user.message", text: body.text },
						{ type: "run.turn.settled", runId: `command-${Date.now().toString(36)}`, message: { role: "assistant", content: [{ type: "text", text: commandReply }] } },
					]);
					exchange.json(202, { runId: `command-${appended.first}`, command: true, reply: commandReply });
					return;
				}
				setDelivery(`console:${streamId}`, { channel: "console", key: streamId });
				// Same shortcut as the chats: "1 分钟后提醒我开会" is a sentence the
				// API and the console also send, and it needs no model turn.
				const reminderReply = await handleReminderRequest(body.text, { channel: "console", key: streamId });
				if (reminderReply !== undefined) {
					const appended = await log2.append(streamId, [
						{ type: "user.message", text: body.text },
						{ type: "run.turn.settled", runId: `command-${Date.now().toString(36)}`, message: { role: "assistant", content: [{ type: "text", text: reminderReply }] } },
					]);
					exchange.json(202, { runId: `command-${appended.first}`, command: true, reply: reminderReply });
					return;
				}
				const submitted = await runDelivery.run({ channel: "console", key: streamId }, () =>
					worker.submit(
						streamId,
						{ text: consoleText, ...(images !== undefined ? { images } : {}), ...(body.onBusy === "new" ? { onBusy: "new" as const } : {}) },
						"foreground",
					),
				);
				if (!submitted.accepted) {
					exchange.json(400, { error: submitted.reason ?? "not accepted" });
					return;
				}
				exchange.json(202, {
					runId: submitted.runId,
					...(submitted.reason !== undefined ? { reason: submitted.reason } : {}),
					...(submitted.steered === true ? { steered: true } : {}),
				});
			},
		},
		{
			method: "POST",
			path: "/streams/:id/cancel",
			handle: async (exchange) => {
				const streamId = exchange.params.id as string;
				if (!isStreamId(streamId)) {
					exchange.json(400, { error: "invalid stream id" });
					return;
				}
				const body = readJson(exchange);
				const runId = typeof body.runId === "string" ? body.runId : worker.active().find((run) => run.streamId === streamId)?.runId;
				if (runId === undefined) {
					exchange.json(404, { error: "no active run" });
					return;
				}
				const known = await worker.cancel(streamId, runId);
				if (!known) {
					exchange.json(404, { error: "no active run" });
					return;
				}
				exchange.json(202, { cancelled: true, runId });
			},
		},
		{
			method: "POST",
			path: "/streams/:id/approvals",
			handle: async (exchange) => {
				const streamId = exchange.params.id as string;
				if (!isStreamId(streamId)) {
					exchange.json(400, { error: "invalid stream id" });
					return;
				}
				const body = readJson(exchange);
				if (typeof body.requestId !== "string") {
					exchange.json(400, { error: "requestId is required" });
					return;
				}
				const decision = body.decision === "allow_always" || body.decision === "allow_once" || body.decision === "deny" ? body.decision : "deny";
				await log2.append(streamId, [{ type: "approval.granted", requestId: body.requestId, toolName: typeof body.toolName === "string" ? body.toolName : "unknown", decision }]);
				exchange.json(202, { granted: decision !== "deny", decision });
			},
		},
		{
			method: "POST",
			path: "/hooks/:name",
			handle: async (exchange) => {
				if (!parsed.watch) {
					exchange.json(404, { error: "watch disabled" });
					return;
				}
				const path = `/hooks/${exchange.params.name as string}`;
				const headers: Record<string, string | undefined> = {};
				for (const [key, value] of Object.entries(exchange.request.headers)) {
					if (typeof value === "string") headers[key.toLowerCase()] = value;
				}
				const accepted = await engine.handleWebhook(path, exchange.request.body, headers);
				if (!accepted) {
					exchange.json(404, { error: "no trigger accepted this hook" });
					return;
				}
				exchange.json(202, { accepted: true });
			},
		},
		{
			method: "POST",
			path: "/feishu/events",
			handle: async (exchange) => {
				if (feishuMode !== "http" || feishuConfig === undefined) {
					const error = feishuMode === "ws" ? "feishu long connection mode; use the WebSocket transport" : "feishu disabled";
					exchange.json(404, { error });
					return;
				}
				const headers: Record<string, string | string[] | undefined> = {};
				for (const [key, value] of Object.entries(exchange.request.headers)) {
					if (typeof value === "string") headers[key.toLowerCase()] = value;
				}
				let callback: FeishuCallback;
				try {
					callback = parseFeishuCallback({ body: exchange.request.body, headers, config: feishuConfig });
				} catch (error) {
					const status = error instanceof FeishuError ? error.status : 400;
					exchange.json(status, { error: error instanceof Error ? error.message : String(error) });
					return;
				}
				if (callback.kind === "challenge") {
					exchange.json(200, { challenge: callback.challenge });
					return;
				}
				// Feishu retries unless the callback is acknowledged within 3 seconds.
				exchange.json(200, {});
				handleFeishuCallback(callback);
			},
		},
	];

	/**
	 * The console's view of memory. Read on demand: a fact added by a run a second
	 * ago must be visible here, and a fact saved here must be in the next prompt.
	 */
	const memoryView = async (): Promise<MemoryView> => {
		const snapshot = await readMemory();
		return {
			dir: snapshot.dir,
			file: snapshot.file,
			profileFile: snapshot.profileFile,
			profile: snapshot.profile,
			facts: snapshot.facts,
			problems: snapshot.problems,
		};
	};

	if (parsed.admin) {
		routes.push(
			...createAdminRoutes({
				cwd,
				adminPage: ADMIN_PAGE,
				startedAt,
				streamsDir,
				watchEnabled: parsed.watch,
				log: log2,
				worker,
				logger,
				restart,
				permissions: async () => (await readAdminConfig()).permissions ?? DEFAULT_PERMISSION_SETTINGS,
				savePermissions: async (settings) => {
					const config = await readAdminConfig();
					await writeAdminConfig({ ...config, permissions: settings });
					return settings;
				},
				pendingApprovals: () => approvals.pending(),
				answerApproval: (id, choice) => approvals.answer({ id, choice: choice as ApprovalChoice }),
				// Reminders: the console edits the same file the model's tools write,
				// and every save goes through the same re-arm the file watcher uses —
				// so a reminder typed here fires on the next minute, not the next boot.
				remindersState: async () => {
					const snapshot = await readReminders();
					const reminders = await Promise.all(
						snapshot.reminders.map(async (reminder) => ({
							name: reminder.name,
							kind: reminder.kind,
							cron: reminder.cron,
							timezone: reminder.timezone,
							prompt: reminder.prompt,
							...(reminder.at !== undefined ? { at: reminder.at } : {}),
							targetStream: reminder.targetStream ?? `reminder-${reminder.name}`,
							plan: reminder.plan ?? [],
							channel: reminder.deliverTo.channel,
							key: reminder.deliverTo.key,
							deliver:
								(reminder.deliverTo.channel === "feishu" || reminder.deliverTo.channel === "wechat"
									? "surface"
									: "none") as "surface" | "none",
							...(reminder.lastFiredAt !== undefined ? { lastFiredAt: reminder.lastFiredAt } : {}),
							...(reminder.lastError !== undefined ? { lastError: reminder.lastError } : {}),
							nextAt: nextReminderAt(reminder),
							description: describeReminder(reminder),
							// The record is the whole point of a silent task: without it the
							// page can only say "it fired", not "it did this".
							runs: await reminderRunsOf(reminder.name, 20),
						})),
					);
					return {
						file: snapshot.file,
						problems: snapshot.problems,
						counts: reminderCounts(snapshot.reminders),
						reminders,
					};
				},
				runReminder: async (name: string) => {
					const reminder = reminderByName.get(name);
					if (reminder === undefined) return { ok: false as const, error: `unknown schedule "${name}"` };
					const registration = reminderTrigger(reminder);
					const streamId = reminder.targetStream ?? `reminder-${reminder.name}`;
					// The run needs the prompt in its transcript, but this message must not
					// be mistaken for an engine fire: the subscription only starts runs for
					// "[watch:...]", so a manual trigger writes "[manual:...]" and starts
					// the run here, exactly once, with the plan approved.
					const appended = await log2.append(streamId, [
						{
							type: "user.message",
							text: reminder.prompt,
							ts: Date.now(),
							// Marks a console "run now": the subscription starts runs for
							// "[watch:...]" only, so this message must not look like one.
							manual: true,
						} as unknown as StreamEvent,
					]);
					const event = appended.events[0];
					if (event === undefined) return { ok: false as const, error: "could not write the trigger message" };
					void startWatchRun(registration, event).catch((error: unknown) => {
						log(`[reminder ${reminder.name}] manual run failed: ${error instanceof Error ? error.message : String(error)}`);
					});
					// The run starts asynchronously; the console wants to show its id.
					const deadline = Date.now() + 5_000;
					let runId: string | undefined;
					while (runId === undefined && Date.now() < deadline) {
						const started = (await log2.read(streamId, event.seq + 1)).find((entry) => entry.type === "run.started");
						runId = typeof started?.runId === "string" ? started.runId : undefined;
						if (runId === undefined) await new Promise((resolve) => setTimeout(resolve, 50));
					}
					return { ok: true as const, streamId, ...(runId !== undefined ? { runId } : {}) };
				},
				saveReminder: async (operation) => {
					if (operation.action === "delete") {
						const removed = await removeReminder(operation.name);
						if (!removed) return { ok: false as const, error: `没有叫「${operation.name}」的提醒` };
						remindersStamp = remindersStampOf();
						await reloadReminders("console delete");
						return { ok: true as const };
					}
					const existing = (await readReminders()).reminders.find((reminder) => reminder.name === operation.name);
					// The console is one form for every reminder: a new one keeps its
					// answer on the stream unless the person points it at a chat, and
					// editing keeps whatever the old one did.
					const requestedDelivery = operation.deliverTo ?? existing?.deliverTo ?? { channel: "console", key: `reminder-${operation.name}` };
					const liveToken = requestedDelivery.channel === "wechat" ? knownWechat.get(requestedDelivery.key)?.contextToken : undefined;
					const built = parseReminderInput({
						name: operation.name,
						prompt: operation.prompt ?? "",
						cron: operation.cron ?? "",
						...(operation.timezone !== undefined ? { timezone: operation.timezone } : {}),
						deliverTo: liveToken !== undefined ? { ...requestedDelivery, contextToken: liveToken } : requestedDelivery,
						...(operation.plan !== undefined ? { plan: operation.plan } : existing?.plan !== undefined ? { plan: existing.plan } : {}),
					});
					if (built.reminder === undefined) return { ok: false as const, error: built.problem ?? "这条提醒不成立" };
					await addReminder({
						...built.reminder,
						...(existing !== undefined ? { createdAt: existing.createdAt } : {}),
					});
					remindersStamp = remindersStampOf();
					await reloadReminders("console save");
					return { ok: true as const };
				},
				// MCP: the console lists what the file declares plus what the manager
				// actually connected, and a save goes through the same reload the file
				// watcher uses — so "saved" and "took effect" are the same moment.
				mcpState,
				// pi extensions: the console imports/reads/toggles them, and every change
				// goes through the same reload the boot path used.
				piState: piExtensionState,
				piSave: piExtensionSave,
				// Chat bindings: `/new` in a chat and this panel edit the same file.
				sessionState: bindingView,
				sessionSave: sessionAdminSave,
				// The trace page needs two things only this process knows: which stream
				// a chat talks into, and what each tool calls itself in the console.
				channels: channelsForTrace,
				streamHistory: () => streamHistory.list(),
				toolDisplay: {
					kindFor: (name) => assembly.registry.kindFor(name),
					titleFor: (name, args) => assembly.registry.titleFor(name, args),
				},
				saveMcpServers: async (servers) => {
					const snapshot = readMcpConfig();
					const next: { name: string; entry: Record<string, unknown> }[] = [];
					for (const server of servers) {
						const name = String(server.name ?? "").trim();
						if (name === "") return { ok: false as const, error: "服务器名不能为空" };
						const coerced = coerceMcpEntry(server.entry);
						if ("problem" in coerced) return { ok: false as const, error: `${name}: ${coerced.problem}` };
						next.push({ name, entry: coerced.entry as unknown as Record<string, unknown> });
					}
					await writeMcpConfig(next as { name: string; entry: McpFileEntry }[], snapshot.raw);
					// Our own write must not look like an edit: stamp the file first so
					// the watcher stays quiet and this reload happens exactly once.
					mcpStampOf();
					await reloadMcpFromFile("console save");
					return { ok: true as const };
				},
				// Skills: the console lists what is on disk and saves into the same
				// folder the tool reads, so "saved" and "the model can use it" are the
				// same moment. The stamp is refreshed before publishing so the watcher
				// does not fire a second reload for our own write.
				skillsState: async () => skillCatalog,
				saveSkills: async (operation) => {
					if (operation.kind === "delete") {
						const removed = await removeSkill(operation.name);
						if (!removed.ok) return { ok: false as const, error: removed.error };
						refreshSkills("console delete");
						skillsStampOf();
						return { ok: true as const, catalog: skillCatalog };
					}
					const written = await writeSkill(operation);
					if (!written.ok) return { ok: false as const, error: written.error };
					refreshSkills("console save");
					skillsStampOf();
					return { ok: true as const, catalog: skillCatalog };
				},
				// Memory: the page edits the same files the model's tools use, so a
				// remembered fact is in the next prompt without a restart — and a
				// fact deleted here is gone from the next prompt too.
				memoryState: memoryView,
				memorySave: async (request: MemorySaveRequest) => {
					try {
						if (request.action === "save") {
							await rememberFact({
								text: request.text,
								...(request.tags !== undefined ? { tags: request.tags } : {}),
								...(request.pinned !== undefined ? { pinned: request.pinned } : {}),
								...(request.id !== undefined ? { id: request.id } : {}),
							});
						} else if (request.action === "delete") {
							await forgetFact({ id: request.id });
						} else if (request.action === "pin") {
							await setPinned(request.id, request.pinned);
						} else {
							await writeProfile(request.profile);
						}
						return { ok: true as const, memory: await memoryView() };
					} catch (error) {
						return { ok: false as const, error: error instanceof Error ? error.message : String(error) };
					}
				},
				// The console's view of the model, read on demand: saving a provider has
				// to show up immediately, and "nothing configured yet" is a state the
				// page draws rather than a reason the service could not start.
				configState,
				// Taken from the plugin that owns the capability, never imported from it:
				// the console asks for the setting, the capability decides what it means.
				search: extensions.adminSettings.get("search"),
				feishuStatus: () => ({
					mode: feishuMode,
					configured: feishuConfig !== undefined,
					...(longConnection !== undefined
						? {
								connected: longConnection.status().connected,
								attempts: longConnection.status().attempts,
								fatal: longConnection.status().fatal,
								...(longConnection.status().lastError !== undefined ? { lastError: longConnection.status().lastError } : {}),
							}
						: {}),
				}),
				// Only set when a deployment talks to a non-standard ClawBot host.
				...(process.env.STEVE_WECHAT_API_BASE?.trim() ? { wechatBaseUrl: process.env.STEVE_WECHAT_API_BASE.trim() } : {}),
				wechatStatus: () => {
					// Read the file, not the boot-time session: a login made from the
					// console must show up as "logged in, restart pending" without a
					// restart, and the boot session is exactly what is stale by then.
					const current = readWechatSession();
					const willAnswer = current !== undefined && (current.ownerId !== undefined || wechatAllowList.length > 0);
					return {
						enabled: current !== undefined,
						loginConfigured: parsed.wechat && wechatSession !== undefined,
						...(current?.ownerId !== undefined ? { ownerId: current.ownerId } : {}),
						...(current?.botId !== undefined ? { botId: current.botId } : {}),
						...(current?.baseUrl !== undefined ? { baseUrl: current.baseUrl } : {}),
						...(current?.loginTime !== undefined ? { loginTime: current.loginTime } : {}),
						willAnswer,
						allowList: wechatAllowList,
						sessionFile: wechatSessionPath(),
						...(!parsed.wechat
							? { note: "这一进程是用 --no-wechat 启动的，微信消息不会被处理。" }
							: current !== undefined && !willAnswer
								? { note: "登录记录里没有扫码人的身份，这台机器会拒绝所有微信消息；重新扫码登录一次即可。" }
								: {}),
					};
				},
			}),
		);
	}

	// A service has no `AgentRuntime`, so nothing would call `attachSession` and
	// every plugin would keep the empty placeholder view — which is why `/mcp`
	// answered "no servers" in the only place a person actually runs steve. This
	// view is what plugins read; it is refreshed on every question rather than
	// snapshotted, so `/mcp` after a hot reload tells the truth.
	const sessionView: SessionAccessors = {
		tools: assembly.tools.map((tool) => ({ name: tool.name, description: tool.description })),
		commands: extensions.commands.map((command) => ({ name: command.name, description: command.description })),
		get model() {
			return modelInfo(liveConfig ?? config);
		},
		get contextWindow() {
			return modelInfo(liveConfig ?? config).contextWindow ?? 0;
		},
		get mcp() {
			return mcpStatuses;
		},
		get delivery() {
			return runDelivery.getStore() ?? currentDelivery;
		},
		stats: () => ({
			turns: 0,
			userMessages: 0,
			toolCalls: 0,
			inputTokens: 0,
			outputTokens: 0,
		}),
		reset: () => {},
	};
	extensions.attachSession(sessionView);

	// ---- reminders: arm what is on disk, then follow the file -----------------
	//
	// The engine is started unconditionally: a reminder set from a chat has to
	// fire whether or not `--watch` was passed, because "remind me" is the most
	// ordinary thing a personal agent is asked to do. Plugin triggers keep their
	// own gate below.
	await engine.start();
	if (parsed.watch) {
		const webhookNeedsSecret = !isLoopback(parsed.host);
		const pluginRegistrations: TriggerRegistration[] = [];
		for (const registration of extensions.triggers) {
			if (webhookNeedsSecret && registration.spec.kind === "webhook" && registration.spec.secret === undefined) {
				process.stderr.write(`steve-serve: trigger "${registration.name}" needs a secret when listening outside loopback\n`);
				process.exit(2);
			}
			pluginRegistrations.push(registration);
		}
		armRegistrations(pluginRegistrations, "plugin");
	}
	await reloadReminders("boot");
	{
		const remindersPath = remindersFileForLog;
		remindersStamp = remindersStampOf();
		watchFile(remindersPath, { interval: 1_000, persistent: false }, () => {
			// Saving from the console or from the tools updates the stamp itself, so
			// the watcher stays quiet about a change this process just made.
			const stamp = remindersStampOf();
			if (stamp === remindersStamp) return;
			remindersStamp = stamp;
			void reloadReminders("file changed");
		});
		remindersRewatch = () => unwatchFile(remindersPath);
	}

	// Started only once the first load is done, so an edit that lands during boot
	// waits rather than racing the initial connect.
	watchFile(mcpFile, { interval: 1_000, persistent: false }, () => {
		// Compare before recording: `mcpStampOf` also refreshes the cache, so asking
		// it for the stamp and then comparing to `mcpStamp` compares it with itself.
		const previous = mcpStamp;
		const stamp = mcpStampOf();
		if (stamp === previous) return;
		void reloadMcpFromFile("file changed").catch((error: unknown) => {
			log(`[mcp] reload after an edit failed: ${error instanceof Error ? error.message : String(error)}`);
		});
	});

	// Skills are a tree, and the file that matters is one level down: editing
	// `SKILL.md` does not change the parent directory's mtime, and `stat` polling
	// on a directory does not notice changes to its children. `fs.watch` with
	// `recursive` does — on macOS and Windows natively, and on Linux since Node 20
	// — so that is what runs here, with the stamp deciding whether a burst of
	// events (write, rename, chmod) is worth one reload.
	const skillsRoot = skillsDir();
	let skillsStamp = "";
	const skillsStampOf = (): string => {
		skillsStamp = skillTreeStamp(skillsRoot);
		return skillsStamp;
	};
	skillsStamp = skillsStampOf();
	refreshSkills("startup");
	let skillsWatcher: FSWatcher | undefined;
	try {
		skillsWatcher = watch(skillsRoot, { recursive: true, persistent: false }, () => {
			const previous = skillsStamp;
			const stamp = skillsStampOf();
			if (stamp === previous) return;
			refreshSkills("file changed");
		});
		skillsWatcher.on("error", (error: unknown) => {
			log(`[skill] watcher stopped: ${error instanceof Error ? error.message : String(error)}; edit skills then call /skills or restart`);
		});
	} catch (error) {
		// A missing directory is the normal first-run case, not a failure: the
		// catalog is re-read on every run anyway, so only the live reload is lost.
		log(`[skill] live reload off: ${error instanceof Error ? error.message : String(error)}`);
	}
	const closeSkillsWatcher = (): void => skillsWatcher?.close();

	// MCP servers are connected alongside the other plugins, not after them: a
	// server declared in `mcp.json` is exactly as much part of the tool list as a
	// built-in tool, and connecting is what makes `/mcp` and the console show
	// something other than an empty table.
	void mcp
		.reload(extensions.mcpServers)
		.then((result) => {
			if (result.servers.length === 0) return;
			const failed = result.servers.filter((status) => status.status !== "connected");
			log(`mcp: ${result.servers.length - failed.length}/${result.servers.length} server(s) connected, ${result.tools.length} tool(s)`);
		})
		.catch((error: unknown) => {
			log(`mcp: could not connect the declared servers: ${error instanceof Error ? error.message : String(error)}`);
		});

	const publicPaths: string[] = [];
	if (feishuMode === "http") publicPaths.push("/feishu/events");
	if (parsed.admin) publicPaths.push(...ADMIN_PAGE_PATHS);

	const server = await startHttpServer({
		host: parsed.host,
		port: parsed.port,
		...(token !== undefined ? { token } : {}),
		...(publicPaths.length > 0 ? { publicPaths } : {}),
		logger: log,
		routes,
	});
	log(`listening on http://${server.host}:${server.port} (streams: ${streamsDir}, watch: ${parsed.watch ? "on" : "off"}, admin: ${parsed.admin ? "on" : "off"})`);
	// A fresh machine has no key yet. That is a normal first state now, not a
	// crash — but the log must say where to go, because the person reading it will
	// otherwise think the service is broken.
	if (liveModel.config === undefined) {
		logger.warn(`no model configured yet: the service is running and the console works. Open http://${server.host}:${server.port}/admin → 「模型供应商」, add one and activate it — the next message uses it, no restart needed.`);
	}

	listenPort = server.port;
	const releaseService = parsed.writePidFile ? advertiseService(server.port, server.host, log) : () => {};
	let closing = false;
	const shutdown = async (reason: string): Promise<void> => {
		if (closing) return;
		closing = true;
		log(`shutting down (${reason})`);
		// Before draining: a run blocked on an approval would otherwise hold the
		// drain open until the broker's timeout.
		channelNotifier.stop();
		disposeApprovals();
		closeSkillsWatcher();
		remindersRewatch?.();
		remindersRewatch = undefined;
		longConnection?.stop();
		// The poll only checks this between requests, so it can lag by one long poll
		// (up to 40s). It is not awaited: a shutdown must not wait on ClawBot.
		wechatRunning = false;
		await engine?.stop();
		for (const unsubscribe of triggerUnsubscribes.splice(0)) unsubscribe();
		await mcp.close();
		// Bounded on purpose. The run that asked for this restart is *itself* in
		// flight, so an unbounded drain waits for a run that can only finish after
		// the process it is waiting on goes away — the restart then died at
		// `steve-reload`'s 15s mark and the service never came back.
		const abandoned = await worker.drain({ timeoutMs: SHUTDOWN_DRAIN_MS });
		if (abandoned.length > 0) {
			const list = abandoned.map((run) => `${run.runId}(${run.mode}, ${Date.now() - run.startedAt}ms)`).join(", ");
			log(`shutting down with ${abandoned.length} run(s) still in flight after ${SHUTDOWN_DRAIN_MS}ms: ${list}`);
		}
		await server.close();
		releaseService();
		log2.close();
		process.exit(0);
	};
	process.on("SIGINT", () => void shutdown("SIGINT"));
	process.on("SIGTERM", () => void shutdown("SIGTERM"));
}

main().catch((error: unknown) => {
	process.stderr.write(`steve-serve: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`);
	process.exit(1);
});
