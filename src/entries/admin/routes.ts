/**
 * Admin console backend: the `/admin` page and the JSON API behind it.
 *
 * It is deliberately a thin host-level surface: providers and logging live in
 * `~/.steve/admin.json`, the Feishu gateway in `~/.steve/.env`, schedules in
 * `~/.steve/watch.json` — the same files a hand edit would change. Nothing here
 * re-implements stream, run or trigger semantics; the console drives the same
 * worker and log the HTTP API already uses.
 *
 * Everything except the page itself sits behind the server's bearer token. The
 * page has to be reachable by a plain browser navigation (which cannot send an
 * Authorization header), so it is exempt and stores the token in localStorage.
 */
import { mkdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import process from "node:process";
import {
	activeProvider,
	adminConfigPath,
	configContextWindow,
	configMaxTokens,
	coerceContextWindow,
	describe,
	coerceHeaderFields,
	envFilePath,
	normalizeProviderInput,
	providerView,
	readAdminConfig,
	updateEnvFile,
	writeAdminConfig,
	envContextWindow,
	envMaxTokens,
	MAX_CONTEXT_WINDOW,
	MIN_CONTEXT_WINDOW,
	type AdminConfig,
	type ProviderEntry,
} from "../../features/config/load.js";
import { isLogLevel, type LeveledLogger } from "../../features/logging.js";
import { isSessionId } from "../../features/session/session-store.js";
import { buildTrace, describeTrace, redactSecrets } from "../../features/session/trace.js";
import {
	clearWechatSession,
	createWechatClient,
	readWechatQrCodeStatus,
	readWechatSession,
	requestWechatQrCode,
	wechatSessionPath,
	writeWechatSession,
	type WechatQrCode,
} from "../../features/channel/wechat.js";
import { parseAllowList, QR_STATUS_TIMEOUT_MS, type WechatSession } from "../../model/wechat/client.js";
import { renderQrPng } from "../../features/channel/qr.js";
import type { StreamLog } from "../../features/session/stream-log.js";
import { isValidTimezone, parseCron } from "../../features/trigger/schedule.js";
import type { RunWorker } from "../../features/agent/worker.js";
import type { SearchSettingsApi } from "../../extensions/settings.js";
import type { PiExtensionInfo } from "../../extensions/pi/loader.js";
import { readPiExtensionSource } from "../../extensions/pi/store.js";
import {
	PERMISSION_LEVELS,
	destructiveRules,
	normalizeRoots,
	type PermissionLevel,
	type PermissionSettings,
} from "../../features/policy/access.js";
import type { ApprovalChoice, PendingApproval } from "../../features/approval/broker.js";
import { publicState, type PublicModelConfigState } from "../../features/config/live.js";
import { freshEnv, resolveApi, steveHomeDir } from "../../model/config.js";
import { applyHeaders, hostOf, providerHeaders } from "../../model/request-headers.js";
import { VERSION } from "../../model/version.js";
import { readSkillDocument, type SkillCatalog } from "../../features/skill/catalog.js";
import type { StreamSummary } from "../../features/session/stream-log.js";
import type { HttpExchange, HttpRoute } from "../../protocols/http/events.js";

/** What the console shows for pi extensions (one section, one source of truth). */
export interface PiExtensionView {
	/** The managed directory the console imports into. */
	dir: string;
	/** Files or directories added through `STEVE_PI_EXTENSIONS`. */
	extraPaths: string[];
	extensions: PiExtensionInfo[];
}

/** What the console asks the host to do with a pi extension. */
export interface PiExtensionSaveRequest {
	action: "import" | "install" | "toggle" | "delete";
	/** File or package name for toggle/delete (`hello.ts`, `pi-computer-use`). */
	name?: string;
	/** Toggle target when `action` is "toggle". */
	enabled?: boolean;
	/** Import: file name to write into the managed directory. */
	filename?: string;
	/** Import: the module source. */
	source?: string;
	/** Install: npm spec (`pi-computer-use`, `pkg@1.2.3`, `@scope/pkg`). */
	spec?: string;
}

/** One chat surface and the conversation it currently talks into. */
export interface SessionBindingView {
	surface: string;
	channel: "feishu" | "wechat";
	key: string;
	streamId: string;
	updatedAt: number;
	/** The stream summary, or null when the bound id has no log yet. */
	stream: StreamSummary | null;
}

/** Everything the console needs to show and move the bindings. */
export interface SessionAdminView {
	/** `~/.steve/bindings.json`. */
	file: string;
	bindings: SessionBindingView[];
	/** Newest streams, offered as rebind targets. */
	streams: StreamSummary[];
}

/** What the console asks the server to do with a binding. */
export interface SessionSaveRequest {
	action: "new" | "bind" | "unbind";
	/** Existing surface (`feishu:oc_x`). */
	surface?: string;
	/** Target stream for `bind`; `new` creates one and ignores this. */
	streamId?: string;
	/** Chat identity for `new`/`bind` when the surface is not known yet. */
	channel?: "feishu" | "wechat";
	key?: string;
	/** Title for a stream created by `new`. */
	title?: string;
}

/** What the console asks for: write a skill, or remove one. */
export type SkillSaveRequest =
	| { kind: "save"; name: string; description: string; body: string }
	| { kind: "delete"; name: string };

/** One remembered fact, as the memory page draws it. */
export interface MemoryFactView {
	id: string;
	text: string;
	tags: string[];
	pinned: boolean;
	createdAt: number;
	updatedAt: number;
}

/** The memory store, flattened for the page (no functions, no source objects). */
export interface MemoryView {
	dir: string;
	file: string;
	profileFile: string;
	profile: string;
	facts: MemoryFactView[];
	problems: string[];
}

/** What the console asks memory to do. */
export type MemorySaveRequest =
	| { action: "save"; text: string; tags?: string[]; pinned?: boolean; id?: string }
	| { action: "delete"; id: string }
	| { action: "pin"; id: string; pinned: boolean }
	| { action: "profile"; profile: string };

export interface AdminDeps {
	cwd: string;
	adminPage: string;
	startedAt: number;
	streamsDir: string;
	watchEnabled: boolean;
	log: StreamLog;
	worker: RunWorker;
	logger: LeveledLogger;
	/** Called after the response for POST /admin/api/system/restart has flushed. */
	restart: () => void;
	/**
	 * The model configuration in effect right now ("nothing configured yet" is a
	 * state, not an error). The server entry re-reads the files on every call, so
	 * the page and the next turn never disagree — which is what makes saving or
	 * activating a provider take effect without a restart.
	 */
	configState: () => Promise<PublicModelConfigState>;
	/**
	 * The permission level and directories in force, and the setter the console
	 * writes through. Live on purpose: raising the level has to land on the next
	 * tool call, not the next restart.
	 */
	permissions: () => Promise<PermissionSettings>;
	savePermissions: (settings: PermissionSettings) => Promise<PermissionSettings>;
	/** Requests waiting for an answer, waiting list oldest first. */
	pendingApprovals: () => PendingApproval[];
	/** Answers one; false when it is already gone (answered elsewhere or expired). */
	answerApproval: (id: string, choice: ApprovalChoice) => boolean;
	/**
	 * MCP servers as `~/.steve/mcp.json` declares them, joined with what the
	 * manager actually connected. Absent when the entry did not wire MCP.
	 */
	mcpState?: () => Promise<{ file: string; servers: unknown[]; problems: string[] }>;
	/**
	 * Writes the whole set and reloads it. The same reload the file watcher uses,
	 * so a save takes effect before the response says it did.
	 */
	saveMcpServers?: (servers: { name: string; entry: unknown }[]) => Promise<{ ok: true } | { ok: false; error: string }>;
	/**
	 * Reminders as `~/.steve/reminders.json` holds them, plus what each one did
	 * last time it fired. The page and the model's `schedule_reminder` tool read
	 * the same file, which is why a reminder set in chat shows up here instantly.
	 */
	remindersState?: () => Promise<{
		file: string;
		reminders: {
			name: string;
			kind: "once" | "cron";
			cron: string;
			timezone: string;
			prompt: string;
			at?: number;
			targetStream: string;
			/** Tools approved when the task was created; a run may use them without asking again. */
			plan: string[];
			channel: string;
			key: string;
			/** `surface`: send the answer to a chat. `none`: keep it on the stream. */
			deliver: "surface" | "none";
			lastFiredAt?: number;
			lastError?: string;
			nextAt?: number;
			description: string;
			runs: { at: number; status: "delivered" | "kept" | "failed"; summary: string; files: string[]; tools: string[]; detail?: string; error?: string }[];
		}[];
		problems: string[];
		counts: { total: number; upcoming: number; past: number };
	}>;
	/**
	 * Runs one task now, through the same path a fired trigger takes, so the
	 * plan applies and the run gets a record like any other.
	 */
	runReminder?: (name: string) => Promise<{ ok: true; runId?: string; streamId: string } | { ok: false; error: string }>;
	/** Saves or deletes one reminder and re-arms the engine; live, not on restart. */
	saveReminder?: (operation: {
		action: "save" | "delete";
		name: string;
		prompt?: string;
		cron?: string;
		timezone?: string;
		plan?: string[];
		deliverTo?: { channel: "feishu" | "wechat" | "console" | "local"; key: string };
	}) => Promise<{ ok: true } | { ok: false; error: string }>;
	/**
	 * Skills on disk. The console shows the catalog (the same list the model gets
	 * in its prompt, plus sizes and file counts) and writes into the same folder,
	 * so a skill added here is usable on the next message — no restart, and no
	 * second copy of the truth.
	 */
	skillsState?: () => Promise<SkillCatalog>;
	/** Saves or deletes one skill; returns the fresh catalog so the page redraws once. */
	saveSkills?: (operation: SkillSaveRequest) => Promise<{ ok: true; catalog: SkillCatalog } | { ok: false; error: string }>;
	/**
	 * Long-term memory: facts and the user profile. The page and the model's
	 * `remember`/`recall`/`forget` tools read and write the same files under
	 * `~/.steve/memory`, so a fact added here is in the next prompt.
	 */
	memoryState?: () => Promise<MemoryView>;
	/** Adds, updates, deletes or pins one fact, or rewrites the profile. */
	memorySave?: (request: MemorySaveRequest) => Promise<{ ok: true; memory: MemoryView } | { ok: false; error: string }>;
	/**
	 * pi extensions and their load status. Absent when the entry does not host
	 * them; the console then shows why instead of an empty list that looks broken.
	 */
	piState?: () => Promise<PiExtensionView>;
	/**
	 * Imports, enables/disables or deletes one pi extension and reloads the set,
	 * so the page's next GET shows what the next message will run.
	 */
	piSave?: (request: PiExtensionSaveRequest) => Promise<{ ok: true; view: PiExtensionView } | { ok: false; error: string }>;
	/**
	 * Chat surface -> stream bindings. Absent in entries that never host chats
	 * (the CLI), where the console says so instead of showing an empty table.
	 */
	sessionState?: () => Promise<SessionAdminView>;
	/** Rebinds a chat, starts a new conversation, or forgets a binding. */
	sessionSave?: (request: SessionSaveRequest) => Promise<{ ok: true; view: SessionAdminView } | { ok: false; error: string }>;
	/**
	 * Web search settings, handed over by the plugin that owns the capability.
	 * Absent when that plugin failed to load, in which case the console says so
	 * instead of drawing a form that cannot save.
	 */
	search?: SearchSettingsApi;
	/** Live Feishu transport state supplied by the server entry. */
	feishuStatus?: () => {
		mode?: "ws" | "http" | "off";
		configured?: boolean;
		connected?: boolean;
		attempts?: number;
		fatal?: boolean;
		lastError?: string;
	};
	/** Live WeChat ClawBot state: the saved login plus whether the poll is running. */
	wechatStatus?: () => WechatStatus;
	/** Where the ClawBot login endpoints live; tests point this at a fake server. */
	wechatBaseUrl?: string;
	/**
	 * Resolves the stream a chat is bound to, so the trace page can be opened
	 * from "this Feishu conversation" without anyone knowing a hash.
	 *
	 * Absent on entry points that have no chats (the CLI), in which case the page
	 * only offers the manual stream id.
	 */
	channels?: () => { channel: "feishu" | "wechat"; key: string; label: string; streamId: string; at: number }[];
	/**
	 * Every stream the known chats have talked into, newest first, including
	 * ones `/new` moved away from. The traces page groups it by chat so an old
	 * conversation stays one click away.
	 */
	streamHistory?: () => { channel: "feishu" | "wechat"; key: string; streamId: string; label?: string; at: number }[];
	/**
	 * Turns a tool name into the presentation the console shows for it. The live
	 * tool registry knows this; without it a trace shows names and arguments.
	 */
	toolDisplay?: { kindFor?(toolName: string): string | undefined; titleFor?(toolName: string, args: unknown): string | undefined };
}

/** What the console shows for ClawBot. Secrets never leave the server. */
export interface WechatStatus {
	/** A login file exists and the channel is enabled. */
	enabled: boolean;
	/** The channel is turned on for this process (`--no-wechat` turns it off). */
	loginConfigured: boolean;
	ownerId?: string;
	botId?: string;
	baseUrl?: string;
	loginTime?: string;
	/** The owner may drive the agent. False when the file has no owner and no allow list. */
	willAnswer: boolean;
	allowList: readonly string[];
	sessionFile: string;
	/** Why the channel is refusing everyone, when it is. */
	note?: string;
}

export const ADMIN_PAGE_PATHS = ["/admin", "/admin/"] as const;
export const ADMIN_API = "/admin/api";
export const WATCH_FILE = "watch.json";
export const FEISHU_API_BASE_DEFAULT = "https://open.feishu.cn";
/** How long a console-driven QR login stays open waiting for a scan. */
export const WECHAT_LOGIN_TIMEOUT_MS = 120_000;

/** Raw configuration files the console may display (all inside `~/.steve`). */
const RAW_FILE_NAMES = [".env", "admin.json", "watch.json", "mcp.json"] as const;

/** Absolute path of a raw configuration file (`~/.steve/<name>`). */
function rawFilePath(name: string): string {
	return join(steveHomeDir(), name);
}

/** Keys whose values are always masked in the file viewer. */
const SECRET_ENV_KEYS = new Set([
	"LLM_API_KEY",
	"FEISHU_APP_SECRET",
	"FEISHU_VERIFICATION_TOKEN",
	"FEISHU_ENCRYPT_KEY",
	"AMAP_MAPS_API_KEY",
]);

const SCHEDULE_NAME = /^[A-Za-z0-9_-]{1,64}$/;

export interface ScheduleEntry {
	name: string;
	cron: string;
	timezone?: string;
	prompt: string;
	targetStream: string;
	mode: "foreground" | "background";
}

/**
 * Every failure carries `ok: false` as well as the message.
 *
 * The status code is the contract; `ok` is what the console checks before it
 * reads anything else, because a page that only looks at `data.ok` would
 * otherwise treat a 400 as a fresh payload — which is exactly how a rejected
 * save once looked like a successful one.
 */
function fail(exchange: HttpExchange, status: number, message: string): void {
	exchange.json(status, { ok: false, error: message });
}

/**
 * The web-tools plugin owns the search config; when it is not loaded (disabled
 * build, or it threw while loading) there is nothing to read or write. Answered
 * as a plain 503 so the console can say "not available" instead of showing an
 * empty form whose save would silently do nothing.
 */
function requireSearch(exchange: HttpExchange, search: SearchSettingsApi | undefined): SearchSettingsApi | undefined {
	if (search) return search;
	fail(exchange, 503, "web-tools plugin not loaded: web search settings are unavailable");
	return undefined;
}

function parseBody(exchange: HttpExchange): Record<string, unknown> {
	if (exchange.request.body.trim() === "") return {};
	let parsed: unknown;
	try {
		parsed = JSON.parse(exchange.request.body);
	} catch (error) {
		throw new Error(`invalid JSON body: ${describe(error)}`);
	}
	if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("body must be a JSON object");
	return parsed as Record<string, unknown>;
}

/** Parses the console's extension action; problems are 400s, not exceptions. */
function readPiExtensionRequest(body: Record<string, unknown>): PiExtensionSaveRequest | { error: string } {
	const action = body.action;
	if (action !== "import" && action !== "install" && action !== "toggle" && action !== "delete") {
		return { error: "action 必须是 import、install、toggle 或 delete" };
	}
	const request: PiExtensionSaveRequest = { action };
	if (typeof body.name === "string" && body.name.trim() !== "") request.name = body.name.trim();
	if (typeof body.filename === "string" && body.filename.trim() !== "") request.filename = body.filename.trim();
	if (typeof body.source === "string" && body.source !== "") request.source = body.source;
	if (typeof body.spec === "string" && body.spec.trim() !== "") request.spec = body.spec.trim();
	if (typeof body.enabled === "boolean") request.enabled = body.enabled;
	if (action === "import" && request.filename === undefined) return { error: "导入需要 filename" };
	if (action === "import" && request.source === undefined) return { error: "导入需要 source" };
	if (action === "install" && request.spec === undefined) return { error: "安装需要 spec（npm 包名，可带版本）" };
	if (action === "toggle") {
		if (request.name === undefined) return { error: "启停需要 name" };
		if (request.enabled === undefined) request.enabled = true;
	}
	if (action === "delete" && request.name === undefined) return { error: "删除需要 name" };
	return request;
}

/** Parses the console's binding action; problems are 400s, not exceptions. */
function readSessionRequest(body: Record<string, unknown>): SessionSaveRequest | { error: string } {
	const action = body.action;
	if (action !== "new" && action !== "bind" && action !== "unbind") {
		return { error: "action 必须是 new、bind 或 unbind" };
	}
	const request: SessionSaveRequest = { action };
	const surface = asString(body.surface);
	if (surface !== "") request.surface = surface;
	const channel = asString(body.channel);
	if (channel === "feishu" || channel === "wechat") request.channel = channel;
	const key = asString(body.key);
	if (key !== "") request.key = key;
	const streamId = asString(body.streamId);
	if (streamId !== "") request.streamId = streamId;
	const title = asString(body.title);
	if (title !== "") request.title = title;
	const hasIdentity = request.surface !== undefined || (request.channel !== undefined && request.key !== undefined);
	if (!hasIdentity) return { error: "需要 surface，或 channel + key" };
	if (action === "bind" && request.streamId === undefined) return { error: "绑定需要 streamId" };
	if (action === "unbind" && request.surface === undefined) return { error: "解除绑定需要 surface" };
	return request;
}

function asObject(value: unknown): Record<string, unknown> | undefined {
	if (value === null || typeof value !== "object" || Array.isArray(value)) return undefined;
	return value as Record<string, unknown>;
}

function asString(value: unknown): string {
	return typeof value === "string" ? value.trim() : "";
}

/**
 * One POST body → either a save or a delete.
 *
 * Shape validation lives here rather than in the skill module because the module
 * is also called by the tool path, where a `delete` makes no sense. Everything
 * about *what a skill is* (name rules, size limits) stays in the module, so the
 * console and a hand-written `SKILL.md` are held to the same standard.
 */
function readSkillOperation(body: Record<string, unknown>): { request: SkillSaveRequest } | { error: string } {
	const action = asString(body.action) === "" ? "save" : asString(body.action);
	if (action === "delete") {
		const name = asString(body.name);
		if (name === "") return { error: "要删除哪个技能：name 不能为空" };
		return { request: { kind: "delete", name } };
	}
	if (action !== "save") return { error: `不认识的 action：${action}（只有 save 和 delete）` };
	return {
		request: {
			kind: "save",
			name: asString(body.name),
			description: typeof body.description === "string" ? body.description : "",
			body: typeof body.body === "string" ? body.body : "",
		},
	};
}

/** Parses the memory page's action; problems are 400s, not exceptions. */
function readMemoryOperation(body: Record<string, unknown>): { request: MemorySaveRequest } | { error: string } {
	const action = asString(body.action);
	if (action === "save") {
		const text = asString(body.text);
		if (text === "") return { error: "text 不能为空" };
		const rawTags = Array.isArray(body.tags)
			? body.tags.filter((tag): tag is string => typeof tag === "string")
			: typeof body.tags === "string"
				? body.tags.split(/[,，、]/).map((tag) => tag.trim()).filter((tag) => tag !== "")
				: undefined;
		const id = asString(body.id);
		return {
			request: {
				action: "save",
				text,
				...(rawTags !== undefined ? { tags: rawTags } : {}),
				...(typeof body.pinned === "boolean" ? { pinned: body.pinned } : {}),
				...(id !== "" ? { id } : {}),
			},
		};
	}
	if (action === "delete" || action === "pin") {
		const id = asString(body.id);
		if (id === "") return { error: "id 不能为空" };
		if (action === "pin") return { request: { action: "pin", id, pinned: body.pinned !== false } };
		return { request: { action: "delete", id } };
	}
	if (action === "profile") {
		if (typeof body.profile !== "string") return { error: "profile 必须是字符串" };
		return { request: { action: "profile", profile: body.profile } };
	}
	return { error: "action 必须是 save、delete、pin 或 profile" };
}

/** The trigger table lives next to the other global config: `~/.steve/watch.json`. */
const watchFilePath = (): string => join(steveHomeDir(), WATCH_FILE);

async function readWatchFile(logger: LeveledLogger): Promise<Record<string, unknown>> {
	try {
		const text = await readFile(watchFilePath(), "utf8");
		const parsed: unknown = JSON.parse(text);
		return asObject(parsed) ?? {};
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") logger.warn(`[admin] could not read ${WATCH_FILE}: ${describe(error)}`);
		return {};
	}
}

async function writeWatchFile(value: Record<string, unknown>): Promise<void> {
	const file = watchFilePath();
	await mkdir(dirname(file), { recursive: true });
	const temporary = `${file}.${process.pid}.tmp`;
	await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, "utf8");
	await rename(temporary, file);
}

function scheduleFromTrigger(name: string, raw: unknown): ScheduleEntry | undefined {
	const entry = asObject(raw);
	if (entry === undefined || entry.kind !== "cron") return undefined;
	const cron = asString(entry.cron);
	const prompt = typeof entry.prompt === "string" ? entry.prompt : "";
	const targetStream = asString(entry.targetStream);
	if (cron === "" || prompt === "" || targetStream === "") return undefined;
	const timezone = asString(entry.timezone);
	return {
		name,
		cron,
		...(timezone !== "" ? { timezone } : {}),
		prompt,
		targetStream,
		mode: entry.mode === "foreground" ? "foreground" : "background",
	};
}

function schedulesFromWatch(watch: Record<string, unknown>): ScheduleEntry[] {
	const triggers = asObject(watch.triggers);
	if (triggers === undefined) return [];
	const schedules: ScheduleEntry[] = [];
	for (const [name, value] of Object.entries(triggers)) {
		const schedule = scheduleFromTrigger(name, value);
		if (schedule !== undefined) schedules.push(schedule);
	}
	return schedules.sort((left, right) => left.name.localeCompare(right.name));
}

function text(value: string, max: number): string {
	return value.length <= max ? value : `${value.slice(0, max)}…`;
}

function maskEnv(content: string): string {
	return content
		.split(/\r?\n/)
		.map((line) => {
			const match = /^(\s*)([A-Za-z_][A-Za-z0-9_]*)(\s*=\s*)(.*)$/.exec(line);
			if (match === null) return line;
			const key = match[2] as string;
			if (!SECRET_ENV_KEYS.has(key)) return line;
			const value = (match[4] as string).trim().replace(/^["']|["']$/g, "");
			return `${match[1]}${key}${match[3]}${maskSecretValue(value)}`;
		})
		.join("\n");
}

function maskSecretValue(value: string): string {
	if (value === "") return "";
	return value.length <= 4 ? "****" : `****${value.slice(-4)}`;
}

function maskJson(value: unknown): unknown {
	if (Array.isArray(value)) return value.map(maskJson);
	const object = asObject(value);
	if (object === undefined) return value;
	const masked: Record<string, unknown> = {};
	for (const [key, item] of Object.entries(object)) {
		if (typeof item === "string" && /apikey|secret|token|encryptkey/i.test(key)) masked[key] = maskSecretValue(item);
		else masked[key] = maskJson(item);
	}
	return masked;
}

function maskFileContent(path: string, content: string): string {
	if (path.endsWith(".env")) return maskEnv(content);
	if (path.endsWith(".json")) {
		try {
			return `${JSON.stringify(maskJson(JSON.parse(content)), null, 2)}\n`;
		} catch {
			return content;
		}
	}
	return content;
}

function feishuMode(): "ws" | "http" {
	return freshEnv().FEISHU_MODE?.trim().toLowerCase() === "http" ? "http" : "ws";
}

/**
 * Keep the running process' view in sync with what was just written to
 * `~/.steve/.env`, so the console echoes saved values before a restart.
 * (Changes still need a restart to affect the live bot/connection.)
 */
function applyEnvUpdates(updates: Record<string, string | undefined>): void {
	for (const [key, value] of Object.entries(updates)) {
		if (value === undefined || value === "") delete process.env[key];
		else process.env[key] = value;
	}
}

/** The ClawBot view when the server entry wired nothing (tests, standalone admin). */
function defaultWechatStatus(): WechatStatus {
	const session = readWechatSession();
	const allowList = parseAllowList(process.env.STEVE_WECHAT_ALLOW);
	const willAnswer = session !== undefined && (session.ownerId !== undefined || allowList.length > 0);
	return {
		enabled: session !== undefined,
		loginConfigured: session !== undefined,
		...(session?.ownerId !== undefined ? { ownerId: session.ownerId } : {}),
		...(session?.botId !== undefined ? { botId: session.botId } : {}),
		...(session?.baseUrl !== undefined ? { baseUrl: session.baseUrl } : {}),
		...(session?.loginTime !== undefined ? { loginTime: session.loginTime } : {}),
		willAnswer,
		allowList,
		sessionFile: wechatSessionPath(),
		...(session !== undefined && !willAnswer
			? {
					note: "登录记录里没有扫码人的身份，这台机器会拒绝所有微信消息；重新扫码登录一次即可。",
				}
			: {}),
	};
}

function feishuState(): { mode: "ws" | "http"; configured: boolean; appId: string; appSecret: string; verificationToken: string; encryptKey: string; apiBase: string } {
	// Read `~/.steve/.env` per request, not the boot-time environment: the file is
	// the gateway's source of truth (it is what serve loads at startup), and the
	// console has to show what will be in effect after the restart it is about to
	// ask for. A real environment variable still wins, exactly like serve's boot.
	const env = freshEnv();
	const mode = feishuMode();
	const appId = env.FEISHU_APP_ID?.trim() ?? "";
	const appSecret = env.FEISHU_APP_SECRET?.trim() ?? "";
	const verificationToken = env.FEISHU_VERIFICATION_TOKEN?.trim() ?? "";
	const encryptKey = env.FEISHU_ENCRYPT_KEY?.trim() ?? "";
	const apiBase = env.FEISHU_API_BASE?.trim() || FEISHU_API_BASE_DEFAULT;
	const configured = appId !== "" && appSecret !== "" && (mode === "ws" || verificationToken !== "");
	return { mode, configured, appId, appSecret, verificationToken, encryptKey, apiBase };
}

/** Standard OpenAI-compatible listing path; tolerate a base that already has /v1. */
/**
 * The request headers a provider would send, as the save response reports them.
 * `sample-session` stands in for the conversation id so the console can show the
 * expansion; it is never sent to the provider from here.
 */
function sentHeadersFor(provider: ProviderEntry): Record<string, string> {
	const headers = providerHeaders(provider, hostOf(provider.baseUrl), { sessionId: "sample-session" });
	// The console's explicit opt-out also applies to the preview, or the preview
	// would show a header the request then does not send.
	if (provider.requestSessionHeader === false) delete headers["x-opencode-session"];
	return headers;
}

function modelsEndpoint(baseUrl: string): string {
	const trimmed = baseUrl.replace(/\/+$/, "");
	return /\/v\d+$/.test(trimmed) ? `${trimmed}/models` : `${trimmed}/v1/models`;
}

interface ModelCandidate {
	id: string;
	ownedBy?: string;
	type?: string;
	contextWindow?: number;
	maxTokens?: number;
}

function positiveNumber(value: unknown): number | undefined {
	const parsed = typeof value === "number" ? value : typeof value === "string" && value.trim() !== "" ? Number(value) : Number.NaN;
	return Number.isFinite(parsed) && parsed > 0 ? Math.round(parsed) : undefined;
}

/** Pull the model id plus the spec fields providers commonly publish on /v1/models. */
function extractModels(payload: unknown): ModelCandidate[] {
	const record = asObject(payload);
	const list = Array.isArray(record?.data) ? record.data : Array.isArray(record?.models) ? record.models : [];
	const byId = new Map<string, ModelCandidate>();
	for (const item of list) {
		if (typeof item === "string") {
			if (item !== "" && !byId.has(item)) byId.set(item, { id: item });
			continue;
		}
		const model = asObject(item);
		if (model === undefined) continue;
		const id = asString(model.id);
		if (id === "" || byId.has(id)) continue;
		const ownedBy = asString(model.owned_by) || asString(model.ownedBy) || asString(model.provider) || asString(model.organization);
		const type = asString(model.type) || asString(model.object);
		const contextWindow =
			positiveNumber(model.context_window) ??
			positiveNumber(model.context_length) ??
			positiveNumber(model.max_context_length) ??
			positiveNumber(model.max_input_tokens) ??
			positiveNumber(model.input_token_limit);
		const maxTokens =
			positiveNumber(model.max_tokens) ?? positiveNumber(model.max_output_tokens) ?? positiveNumber(model.output_token_limit);
		byId.set(id, {
			id,
			...(ownedBy !== "" ? { ownedBy } : {}),
			...(type !== "" ? { type } : {}),
			...(contextWindow !== undefined ? { contextWindow } : {}),
			...(maxTokens !== undefined ? { maxTokens } : {}),
		});
	}
	return [...byId.values()].sort((left, right) => left.id.localeCompare(right.id));
}

/** A console-driven QR login between "code shown" and "scanned or given up". */
interface WechatLoginState {
	/** The code currently on screen; replaced when the previous one expired. */
	qr: WechatQrCode;
	/** When the whole login (not just this code) stops waiting. */
	deadline: number;
}

/** How the console labels each level; kept next to the routes that serve it. */
const LEVEL_TEXT: Record<PermissionLevel, { name: string; hint: string }> = {
	readonly: { name: "仅查看", hint: "可以读工作区，改不了任何东西。" },
	workspace: { name: "工作区内可修改", hint: "工作区内直接读写；工作区外的写操作和命令会发申请，读不受影响。" },
	full: { name: "完全权限", hint: "不再询问写操作，但会毁灭机器的命令永远拒绝。" },
};

export function createAdminRoutes(deps: AdminDeps): HttpRoute[] {
	const { cwd, logger } = deps;
	// One QR login at a time: a second scan would overwrite the first token, and the
	// poll loop that starts on the next boot reads exactly one file.
	//
	// The session lives in the route table rather than in the request that started
	// it, because showing a QR code and waiting for a scan are two separate steps:
	// a single blocking call left the page unable to render anything until the scan
	// was already done.
	let wechatLogin: WechatLoginState | undefined;

	const baseUrlOption = (): { baseUrl?: string } => (deps.wechatBaseUrl === undefined ? {} : { baseUrl: deps.wechatBaseUrl });

	/**
	 * The QR as the page should show it.
	 *
	 * ClawBot's `qrcode_img_content` is a web page that draws the code with its
	 * own JavaScript, not an image — putting it in an `<img>` shows nothing. The
	 * payload to encode is that page's URL, which is what the README documents for
	 * the terminal flow too, so we encode it ourselves and hand over a data URL.
	 */
	const qrView = (qr: WechatQrCode): { image: string; key: string } => ({ image: renderQrPng(qr.image), key: qr.key });

	/** Every way the console can see the login end; all of them drop the lock. */
	const finishWechatLogin = (): void => {
		wechatLogin = undefined;
	};

	const readConfig = (): Promise<AdminConfig> => readAdminConfig((message) => logger.warn(message));

	return [
		{
			method: "GET",
			path: "/admin",
			handle: (exchange) => {
				exchange.text(200, deps.adminPage, "text/html; charset=utf-8");
			},
		},
		{
			method: "GET",
			path: "/admin/",
			handle: (exchange) => {
				exchange.text(200, deps.adminPage, "text/html; charset=utf-8");
			},
		},
		{
			method: "GET",
			path: `${ADMIN_API}/overview`,
			handle: async (exchange) => {
				const config = await readConfig();
				const provider = activeProvider(config);
				const feishu = feishuState();
				const streams = await deps.log.listStreams();
				exchange.json(200, {
					version: VERSION,
					node: process.version,
					uptimeMs: Math.round(process.uptime() * 1_000),
					startedAt: deps.startedAt,
					pid: process.pid,
					cwd,
					streamsDir: deps.streamsDir,
					watchEnabled: deps.watchEnabled,
					feishu: { configured: feishu.configured, apiBase: feishu.apiBase },
					activeProvider: provider?.name ?? null,
					providerCount: config.providers.length,
					// What the next message would actually use. `source: "none"` is the
					// fresh-machine state: the service runs, the console works, and the
					// page says what to do about it.
					configState: await deps.configState(),
					logLevel: config.logLevel,
					logDir: config.logDir ?? deps.logger.dir ?? "",
					persona: config.persona ?? "",
					// What the running process plans against, and where each number came
					// from — a value in the file that the environment overrides would
					// otherwise look like it is in effect when it is not.
					contextWindow: configContextWindow(config),
					contextWindowSource: envContextWindow() !== undefined ? "env" : config.contextWindow !== undefined ? "admin" : "default",
					contextWindowEnv: envContextWindow() ?? null,
					contextWindowMin: MIN_CONTEXT_WINDOW,
					contextWindowMax: MAX_CONTEXT_WINDOW,
					maxTokens: configMaxTokens(config),
					maxTokensSource: envMaxTokens() !== undefined ? "env" : config.maxTokens !== undefined ? "admin" : "default",
					maxTokensEnv: envMaxTokens() ?? null,
					streams: streams.length,
				});
			},
		},
		{
			method: "GET",
			path: `${ADMIN_API}/providers`,
			handle: async (exchange) => {
				const config = await readConfig();
				exchange.json(200, {
					providers: config.providers.map((provider) => providerView(provider, config.activeProviderId)),
					activeProviderId: config.activeProviderId ?? null,
				});
			},
		},
		{
			method: "POST",
			path: `${ADMIN_API}/providers/models`,
			handle: async (exchange) => {
				let body: Record<string, unknown>;
				try {
					body = parseBody(exchange);
				} catch (error) {
					fail(exchange, 400, describe(error));
					return;
				}
				const config = await readConfig();
				const id = asString(body.id);
				const known = id !== "" ? config.providers.find((provider) => provider.id === id) : undefined;
				if (id !== "" && known === undefined) {
					fail(exchange, 404, `unknown provider "${id}"`);
					return;
				}
				const baseUrl = asString(body.baseUrl) || known?.baseUrl || "";
				if (!/^https?:\/\//i.test(baseUrl)) {
					fail(exchange, 400, "baseUrl must be an http(s) URL");
					return;
				}
				// Editing an existing provider: a blank key means "use the stored one".
				const apiKey = asString(body.apiKey) || known?.apiKey || "";
				if (apiKey === "") {
					fail(exchange, 400, "API key is required to list models");
					return;
				}
				const url = modelsEndpoint(baseUrl);
				const api = resolveApi(baseUrl);
				const headers: Record<string, string> =
					api === "anthropic-messages"
						? { "x-api-key": apiKey, "anthropic-version": "2023-06-01", accept: "application/json" }
						: { authorization: `Bearer ${apiKey}`, accept: "application/json" };
				// The provider's own request headers apply here too: a gateway that needs
				// x-opencode-session for routing rejects the key with a 400 otherwise,
				// and this listing would report "provider returned HTTP 400" forever.
				// The edit form's unsaved values win over the stored entry, so adding a
				// header to fix a 400 gateway works before the first save.
				const edited = body.headers === undefined && body.hosts === undefined ? undefined : coerceHeaderFields(body);
				const headerSource = known === undefined ? undefined : { ...known, ...(edited ?? { headers: known.headers ?? {} }) };
				if (headerSource !== undefined) {
					applyHeaders(headers, sentHeadersFor(headerSource));
				}
				let response: Response;
				try {
					response = await fetch(url, { headers, signal: AbortSignal.timeout(15_000) });
				} catch (error) {
					fail(exchange, 502, `could not reach ${url}: ${describe(error)}`);
					return;
				}
				const text = await response.text();
				if (!response.ok) {
					fail(exchange, 502, `provider returned HTTP ${response.status}: ${text.slice(0, 200).trim()}`);
					return;
				}
				let payload: unknown;
				try {
					payload = JSON.parse(text);
				} catch {
					fail(exchange, 502, "provider did not return JSON; /v1/models may be unsupported");
					return;
				}
				const items = extractModels(payload);
				if (items.length === 0) {
					fail(exchange, 502, "no models found; the provider may not support /v1/models");
					return;
				}
				const models = items.map((model) => model.id);
				exchange.json(200, { ok: true, models, items, count: models.length, url });
			},
		},
		{
			method: "POST",
			path: `${ADMIN_API}/providers/save`,
			handle: async (exchange) => {
				let body: Record<string, unknown>;
				let config: AdminConfig;
				try {
					body = parseBody(exchange);
					config = await readConfig();
				} catch (error) {
					fail(exchange, 400, describe(error));
					return;
				}
				const raw = asObject(body.provider);
				if (raw === undefined) {
					fail(exchange, 400, "provider must be an object");
					return;
				}
				const incomingId = asString(raw.id);
				const existing: ProviderEntry | undefined = incomingId === "" ? undefined : config.providers.find((provider) => provider.id === incomingId);
				if (incomingId !== "" && existing === undefined) {
					fail(exchange, 404, `unknown provider "${incomingId}"`);
					return;
				}
				let provider: ProviderEntry;
				try {
					provider = normalizeProviderInput(raw, existing);
				} catch (error) {
					fail(exchange, 400, describe(error));
					return;
				}
				const providers = existing === undefined ? [...config.providers, provider] : config.providers.map((item) => (item.id === existing.id ? provider : item));
				const next: AdminConfig = { ...config, providers };
				await writeAdminConfig(next);
				logger.info(`[admin] saved provider "${provider.name}" (${provider.id})`);
				exchange.json(200, {
					ok: true,
					provider: providerView(provider, config.activeProviderId),
					// What would actually be sent: placeholders expanded with a sample id,
					// so "did my ${sessionId} survive the save" is answered on the spot.
					sentHeaders: sentHeadersFor(provider),
					// A saved provider is read again on the next turn, so a restart is not
					// what makes it take effect — only activating it (if it is not) does.
					restartRequired: false,
					configState: await deps.configState(),
				});
			},
		},
		{
			method: "POST",
			path: `${ADMIN_API}/providers/delete`,
			handle: async (exchange) => {
				let body: Record<string, unknown>;
				let config: AdminConfig;
				try {
					body = parseBody(exchange);
					config = await readConfig();
				} catch (error) {
					fail(exchange, 400, describe(error));
					return;
				}
				const id = asString(body.id);
				if (id === "") {
					fail(exchange, 400, "id is required");
					return;
				}
				if (!config.providers.some((provider) => provider.id === id)) {
					fail(exchange, 404, `unknown provider "${id}"`);
					return;
				}
				const providers = config.providers.filter((provider) => provider.id !== id);
				const next: AdminConfig = {
					providers,
					logLevel: config.logLevel,
					...(config.logDir !== undefined ? { logDir: config.logDir } : {}),
					...(config.persona !== undefined ? { persona: config.persona } : {}),
					...(config.contextWindow !== undefined ? { contextWindow: config.contextWindow } : {}),
					...(config.maxTokens !== undefined ? { maxTokens: config.maxTokens } : {}),
					...(config.activeProviderId !== undefined && config.activeProviderId !== id ? { activeProviderId: config.activeProviderId } : {}),
				};
				await writeAdminConfig(next);
				logger.info(`[admin] deleted provider ${id}`);
				exchange.json(200, { ok: true, restartRequired: false, configState: await deps.configState() });
			},
		},
		{
			method: "POST",
			path: `${ADMIN_API}/providers/activate`,
			handle: async (exchange) => {
				let body: Record<string, unknown>;
				let config: AdminConfig;
				try {
					body = parseBody(exchange);
					config = await readConfig();
				} catch (error) {
					fail(exchange, 400, describe(error));
					return;
				}
				const id = asString(body.id);
				if (!config.providers.some((provider) => provider.id === id)) {
					fail(exchange, 404, `unknown provider "${id}"`);
					return;
				}
				await writeAdminConfig({ ...config, activeProviderId: id });
				logger.info(`[admin] activated provider ${id}`);
				// The switch is live: the next turn resolves the config again.
				exchange.json(200, { ok: true, activeProviderId: id, restartRequired: false, configState: await deps.configState() });
			},
		},
		{
			method: "GET",
			path: `${ADMIN_API}/search`,
			handle: (exchange) => {
				if (!deps.search) {
					exchange.json(200, { unavailable: "web-tools plugin not loaded" });
					return;
				}
				exchange.json(200, deps.search.view());
			},
		},
		{
			method: "POST",
			path: `${ADMIN_API}/search/save`,
			handle: async (exchange) => {
				let body: Record<string, unknown>;
				try {
					body = parseBody(exchange);
				} catch (error) {
					fail(exchange, 400, describe(error));
					return;
				}
				const search = requireSearch(exchange, deps.search);
				if (!search) return;
				try {
					if (typeof body.clear === "string") {
						const envKey = await search.clear(body.clear);
						logger.info(`[admin] cleared ${envKey} from ~/.steve/.env`);
					} else {
						const keys: Record<string, string> = {};
						for (const id of Object.keys(search.keyEnv)) {
							if (body[id] !== undefined) keys[id] = asString(body[id]);
						}
						const changed = await search.save({
							keys,
							...(body.provider !== undefined ? { provider: asString(body.provider) } : {}),
						});
						logger.info(`[admin] saved web search settings (${changed.join(", ")})`);
					}
				} catch (error) {
					// A bad value is the caller's fault; a write failure is ours.
					const message = describe(error);
					fail(exchange, /unknown search provider|no stored key|must not contain|nothing to update|enter a/.test(message) ? 400 : 500, message);
					return;
				}
				// No restart: the plugin resolves its provider when a session starts, so the next
				// conversation picks the new key up while this one keeps the old one.
				exchange.json(200, { ok: true, restartRequired: false });
			},
		},
		{
			method: "POST",
			path: `${ADMIN_API}/search/test`,
			handle: async (exchange) => {
				let body: Record<string, unknown>;
				try {
					body = parseBody(exchange);
				} catch (error) {
					fail(exchange, 400, describe(error));
					return;
				}
				const search = requireSearch(exchange, deps.search);
				if (!search) return;
				try {
					exchange.json(
						200,
						await search.probe(asString(body.provider), {
							...(body.query !== undefined ? { query: asString(body.query) } : {}),
							...(body.key !== undefined ? { key: asString(body.key) } : {}),
						}),
					);
				} catch (error) {
					fail(exchange, 400, describe(error));
				}
			},
		},
		{
			method: "GET",
			path: `${ADMIN_API}/gateways`,
			handle: (exchange) => {
				const feishu = feishuState();
				const live = deps.feishuStatus?.() ?? {};
				exchange.json(200, {
					feishu: {
						mode: feishu.mode,
						configured: feishu.configured,
						verificationTokenRequired: feishu.mode === "http",
						appIdMasked: maskSecretValue(feishu.appId),
						hasSecret: feishu.appSecret !== "",
						hasVerificationToken: feishu.verificationToken !== "",
						hasEncryptKey: feishu.encryptKey !== "",
						apiBase: feishu.apiBase,
						connection: {
							mode: live.mode ?? feishu.mode,
							connected: live.connected ?? false,
							attempts: live.attempts ?? 0,
							fatal: live.fatal ?? false,
							...(live.lastError !== undefined ? { lastError: live.lastError } : {}),
						},
					},
					wechat: deps.wechatStatus?.() ?? defaultWechatStatus(),
					available: ["feishu", "wechat"],
					planned: ["wecom", "qq"],
				});
			},
		},
		{
			method: "POST",
			path: `${ADMIN_API}/gateways/save`,
			handle: async (exchange) => {
				let body: Record<string, unknown>;
				try {
					body = parseBody(exchange);
				} catch (error) {
					fail(exchange, 400, describe(error));
					return;
				}
				const feishu = asObject(body.feishu);
				if (feishu === undefined && body.clear !== true) {
					fail(exchange, 400, "feishu must be an object");
					return;
				}
				const updates: Record<string, string | undefined> = {};
				if (body.clear === true) {
					updates.FEISHU_APP_ID = "";
					updates.FEISHU_APP_SECRET = "";
					updates.FEISHU_VERIFICATION_TOKEN = "";
					updates.FEISHU_ENCRYPT_KEY = "";
					updates.FEISHU_API_BASE = "";
					updates.FEISHU_MODE = "";
				} else if (feishu !== undefined) {
					let nextMode: "ws" | "http" = feishuMode();
					if (feishu.mode !== undefined) {
						const mode = asString(feishu.mode).toLowerCase();
						if (mode !== "ws" && mode !== "http") {
							fail(exchange, 400, 'feishu.mode must be "ws" or "http"');
							return;
						}
						nextMode = mode;
						updates.FEISHU_MODE = mode;
					}
					const mapping: [string, unknown][] = [
						["FEISHU_APP_ID", feishu.appId],
						["FEISHU_APP_SECRET", feishu.appSecret],
						["FEISHU_VERIFICATION_TOKEN", feishu.verificationToken],
						["FEISHU_ENCRYPT_KEY", feishu.encryptKey],
						["FEISHU_API_BASE", feishu.apiBase],
					];
					for (const [key, raw] of mapping) {
						if (raw === undefined) continue;
						const value = asString(raw);
						if (value !== "") updates[key] = value;
					}
					if (nextMode === "http") {
						const token = updates.FEISHU_VERIFICATION_TOKEN ?? freshEnv().FEISHU_VERIFICATION_TOKEN?.trim() ?? "";
						if (token === "") {
							fail(exchange, 400, "http callback mode needs a verification token");
							return;
						}
					}
				}
				if (Object.keys(updates).length === 0) {
					fail(exchange, 400, "nothing to update; leave a field blank to keep it");
					return;
				}
				try {
					await updateEnvFile(updates);
				} catch (error) {
					fail(exchange, 500, `could not write ${envFilePath()}: ${describe(error)}`);
					return;
				}
				applyEnvUpdates(updates);
				logger.info(`[admin] updated Feishu gateway settings in ~/.steve/.env`);
				exchange.json(200, { ok: true, restartRequired: true });
			},
		},
		{
			method: "POST",
			path: `${ADMIN_API}/gateways/wechat/login`,
			handle: async (exchange) => {
				// Step one: hand the page a QR code and return at once. The scan is
				// picked up by GET .../wechat/login/status below, so the modal can show
				// the code instead of spinning on a request that only ends once the user
				// has already scanned it.
				//
				// The login is one-shot — two tabs scanning at once would each overwrite
				// the other's token — so a second start is refused rather than queued.
				if (wechatLogin !== undefined) {
					fail(exchange, 409, "已经有一次扫码登录在进行，等它结束再试");
					return;
				}
				let qr: WechatQrCode;
				try {
					qr = await requestWechatQrCode(baseUrlOption());
				} catch (error) {
					fail(exchange, 502, `获取二维码失败：${describe(error)}`);
					return;
				}
				wechatLogin = { qr, deadline: Date.now() + WECHAT_LOGIN_TIMEOUT_MS };
				logger.info("[admin] WeChat login started; waiting for a scan");
				exchange.json(200, { ok: true, qr: qrView(qr), expiresInMs: WECHAT_LOGIN_TIMEOUT_MS });
			},
		},
		{
			method: "GET",
			path: `${ADMIN_API}/gateways/wechat/login/status`,
			handle: async (exchange) => {
				// Step two: one long poll. The browser repeats it until the login ends.
				// Every outcome that ends the login also drops the lock, or a closed tab
				// would leave the console refusing to try again forever.
				const current = wechatLogin;
				if (current === undefined) {
					fail(exchange, 409, "没有正在进行的扫码登录");
					return;
				}
				const remaining = current.deadline - Date.now();
				if (remaining <= 0) {
					finishWechatLogin();
					fail(exchange, 410, "扫码登录超时，已停止等待；需要的话重新点一次扫码登录");
					return;
				}
				let read: Awaited<ReturnType<typeof readWechatQrCodeStatus>>;
				try {
					read = await readWechatQrCodeStatus(current.qr.key, {
						timeoutMs: Math.min(QR_STATUS_TIMEOUT_MS, remaining),
						...baseUrlOption(),
					});
				} catch (error) {
					// A poll that died with the clock is the timeout above, not a fault.
					if (Date.now() >= current.deadline - 1_000) {
						finishWechatLogin();
						fail(exchange, 410, "扫码登录超时，已停止等待；需要的话重新点一次扫码登录");
						return;
					}
					fail(exchange, 502, `查询扫码状态失败：${describe(error)}`);
					return;
				}
				if (read.session !== undefined) {
					finishWechatLogin();
					const saved: WechatSession = read.session;
					try {
						writeWechatSession(saved);
					} catch (error) {
						fail(exchange, 500, `保存登录失败：${describe(error)}`);
						return;
					}
					const allowList = parseAllowList(process.env.STEVE_WECHAT_ALLOW);
					logger.info(`[admin] WeChat login saved to ${wechatSessionPath()} (owner ${saved.ownerId ?? "unknown"})`);
					exchange.json(200, {
						ok: true,
						state: "confirmed",
						login: {
							ownerId: saved.ownerId ?? "",
							loginTime: saved.loginTime,
							// A saved login only takes effect on the next start: the poll loop
							// was built from the session read at boot, and swapping it live
							// would leave two loops competing for the same cursor.
							restartRequired: true,
							willAnswer: saved.ownerId !== undefined || allowList.length > 0,
						},
						status: deps.wechatStatus?.() ?? defaultWechatStatus(),
					});
					return;
				}
				if (read.status === "expired") {
					// A code nobody scanned in time: show a fresh one, same login session.
					// Slow phone-users get a working code instead of a dead dialog.
					try {
						const qr = await requestWechatQrCode(baseUrlOption());
						wechatLogin = { qr, deadline: current.deadline };
						exchange.json(200, { ok: true, state: "expired", qr: qrView(qr) });
					} catch (error) {
						finishWechatLogin();
						fail(exchange, 502, `二维码过期后重新获取失败：${describe(error)}`);
					}
					return;
				}
				exchange.json(200, { ok: true, state: "waiting", qr: qrView(current.qr) });
			},
		},
		{
			method: "POST",
			path: `${ADMIN_API}/gateways/wechat/login/cancel`,
			handle: (exchange) => {
				// Closing the dialog must free the lock; otherwise the next click gets 409
				// for a login nobody is looking at any more.
				const wasRunning = wechatLogin !== undefined;
				finishWechatLogin();
				if (wasRunning) logger.info("[admin] WeChat login cancelled from the console");
				exchange.json(200, { ok: true, cancelled: wasRunning });
			},
		},
		{
			method: "POST",
			path: `${ADMIN_API}/gateways/wechat/logout`,
			handle: (exchange) => {
				try {
					clearWechatSession();
				} catch (error) {
					fail(exchange, 500, `删除登录文件失败：${describe(error)}`);
					return;
				}
				logger.info(`[admin] WeChat login cleared (${wechatSessionPath()})`);
				exchange.json(200, { ok: true, restartRequired: true, status: deps.wechatStatus?.() ?? defaultWechatStatus() });
			},
		},
		{
			method: "GET",
			path: `${ADMIN_API}/gateways/wechat`,
			handle: (exchange) => {
				exchange.json(200, { ok: true, status: deps.wechatStatus?.() ?? defaultWechatStatus() });
			},
		},
		{
			method: "GET",
			path: `${ADMIN_API}/schedules`,
			handle: async (exchange) => {
				if (deps.remindersState !== undefined) {
					const state = await deps.remindersState();
					exchange.json(200, { ok: true, ...state, restartRequired: false });
					return;
				}
				// Entries that did not wire reminders still show the trigger file.
				const watch = await readWatchFile(logger);
				exchange.json(200, { ok: true, schedules: schedulesFromWatch(watch), watchFile: WATCH_FILE, restartRequired: true });
			},
		},
		{
			method: "POST",
			path: `${ADMIN_API}/schedules/save`,
			handle: async (exchange) => {
				let body: Record<string, unknown>;
				try {
					body = parseBody(exchange);
				} catch (error) {
					fail(exchange, 400, describe(error));
					return;
				}
				const name = asString(body.name);
				if (!SCHEDULE_NAME.test(name)) {
					fail(exchange, 400, "name must be 1-64 letters, digits, underscores or dashes");
					return;
				}
				const cron = asString(body.cron);
				if (cron === "") {
					fail(exchange, 400, "cron is required (5 fields: minute hour day-of-month month day-of-week)");
					return;
				}
				try {
					parseCron(cron);
				} catch (error) {
					fail(exchange, 400, `invalid cron: ${describe(error)}`);
					return;
				}
				const timezone = asString(body.timezone);
				if (timezone !== "" && !isValidTimezone(timezone)) {
					fail(exchange, 400, `unknown timezone "${timezone}"`);
					return;
				}
				const prompt = typeof body.prompt === "string" ? body.prompt.trim() : "";
				if (prompt === "") {
					fail(exchange, 400, "prompt is required");
					return;
				}
				// Scheduled tasks run with every tool allowed; the plan is a note of what
				// the task is expected to use, so its record and trace can be read back.
				const plan = Array.isArray(body.plan)
					? body.plan.filter((entry): entry is string => typeof entry === "string" && entry.trim() !== "").map((entry) => entry.trim())
					: [];
				if (body.confirm === false) {
					fail(exchange, 400, "定时任务会直接执行，不需要逐次确认；要取消请删除任务");
					return;
				}
				const deliverRaw = asObject(body.deliverTo);
				let deliverTo: { channel: "feishu" | "wechat" | "console" | "local"; key: string } | undefined;
				if (deliverRaw !== undefined) {
					const channel = deliverRaw.channel;
					const key = asString(deliverRaw.key);
					if (channel !== "feishu" && channel !== "wechat" && channel !== "console" && channel !== "local") {
						fail(exchange, 400, "deliverTo.channel must be feishu, wechat, console or local");
						return;
					}
					if (channel !== "console" && channel !== "local" && key === "") {
						fail(exchange, 400, "deliverTo.key is required when the answer goes to a chat");
						return;
					}
					deliverTo = { channel, key: key === "" ? `reminder-${name}` : key };
				}
				if (deps.saveReminder !== undefined) {
					const saved = await deps.saveReminder({
						action: "save",
						name,
						prompt,
						cron,
						...(timezone !== "" ? { timezone } : {}),
						...(plan.length > 0 ? { plan } : {}),
						...(deliverTo !== undefined ? { deliverTo } : {}),
					});
					if (!saved.ok) {
						fail(exchange, 400, saved.error);
						return;
					}
					logger.info(`[admin] saved reminder "${name}" (${cron}), live without a restart`);
					exchange.json(200, { ok: true, restartRequired: false });
					return;
				}
				const targetStream = asString(body.targetStream);
				if (!isSessionId(targetStream)) {
					fail(exchange, 400, "targetStream must be a valid stream id (1-128 letters, digits, underscores or dashes)");
					return;
				}
				const mode = body.mode === "foreground" ? "foreground" : "background";
				const watch = await readWatchFile(logger);
				const triggers = asObject(watch.triggers) ?? {};
				triggers[name] = {
					kind: "cron",
					cron,
					...(timezone !== "" ? { timezone } : {}),
					targetStream,
					mode,
					prompt,
				};
				watch.triggers = triggers;
				try {
					await writeWatchFile(watch);
				} catch (error) {
					fail(exchange, 500, `could not write ${WATCH_FILE}: ${describe(error)}`);
					return;
				}
				logger.info(`[admin] saved schedule "${name}" (${cron})`);
				exchange.json(200, { ok: true, restartRequired: true });
			},
		},
		{
			method: "POST",
			path: `${ADMIN_API}/schedules/delete`,
			handle: async (exchange) => {
				let body: Record<string, unknown>;
				try {
					body = parseBody(exchange);
				} catch (error) {
					fail(exchange, 400, describe(error));
					return;
				}
				const name = asString(body.name);
				if (deps.saveReminder !== undefined) {
					const deleted = await deps.saveReminder({ action: "delete", name });
					if (!deleted.ok) {
						fail(exchange, 404, deleted.error);
						return;
					}
					logger.info(`[admin] deleted reminder "${name}"`);
					exchange.json(200, { ok: true, restartRequired: false });
					return;
				}
				const watch = await readWatchFile(logger);
				const triggers = asObject(watch.triggers);
				if (triggers === undefined || triggers[name] === undefined) {
					fail(exchange, 404, `unknown schedule "${name}"`);
					return;
				}
				delete triggers[name];
				watch.triggers = triggers;
				try {
					await writeWatchFile(watch);
				} catch (error) {
					fail(exchange, 500, `could not write ${WATCH_FILE}: ${describe(error)}`);
					return;
				}
				logger.info(`[admin] deleted schedule "${name}"`);
				exchange.json(200, { ok: true, restartRequired: true });
			},
		},
		{
			method: "POST",
			path: `${ADMIN_API}/schedules/run`,
			handle: async (exchange) => {
				let body: Record<string, unknown>;
				try {
					body = parseBody(exchange);
				} catch (error) {
					fail(exchange, 400, describe(error));
					return;
				}
				const name = asString(body.name);
				// Run it through the reminder path when the host offers one: that is
				// where the plan is approved and where the run record is written.
				if (deps.runReminder !== undefined) {
					const ran = await deps.runReminder(name);
					if (!ran.ok) {
						fail(exchange, ran.error.startsWith("unknown") ? 404 : 400, ran.error);
						return;
					}
					exchange.json(202, { ok: true, ...(ran.runId !== undefined ? { runId: ran.runId } : {}), streamId: ran.streamId });
					return;
				}
				const state = deps.remindersState === undefined ? undefined : await deps.remindersState();
				const schedule =
					state === undefined
						? schedulesFromWatch(await readWatchFile(logger)).find((entry) => entry.name === name)
						: state.reminders.find((entry) => entry.name === name);
				if (schedule === undefined) {
					fail(exchange, 404, `unknown schedule "${name}"`);
					return;
				}
				// A reminder runs like its own trigger does: in the background, with the
				// same prompt the trigger would have written.
				const mode = "mode" in schedule ? schedule.mode : "background";
				const submitted = await deps.worker.submit(schedule.targetStream, { text: schedule.prompt }, mode);
				if (!submitted.accepted) {
					fail(exchange, 409, submitted.reason ?? "the worker is busy");
					return;
				}
				logger.info(`[admin] ran schedule "${name}" as ${submitted.runId}`);
				exchange.json(202, { ok: true, runId: submitted.runId, streamId: schedule.targetStream });
			},
		},
		{
			method: "GET",
			path: `${ADMIN_API}/system`,
			handle: async (exchange) => {
				const config = await readConfig();
				const files: { path: string; exists: boolean; size?: number; mtime?: string }[] = [];
				for (const name of RAW_FILE_NAMES) {
					const path = rawFilePath(name);
					try {
						const info = await stat(path);
						files.push({ path, exists: true, size: info.size, mtime: info.mtime.toISOString() });
					} catch {
						files.push({ path, exists: false });
					}
				}
				exchange.json(200, {
					version: VERSION,
					node: process.version,
					pid: process.pid,
					cwd,
					streamsDir: deps.streamsDir,
					logLevel: config.logLevel,
					logDir: config.logDir ?? deps.logger.dir ?? "",
					persona: config.persona ?? "",
					watchEnabled: deps.watchEnabled,
					adminFile: adminConfigPath(),
					envFile: envFilePath(),
					watchFile: rawFilePath(WATCH_FILE),
					files,
				});
			},
		},
		{
			method: "POST",
			path: `${ADMIN_API}/system/save`,
			handle: async (exchange) => {
				let body: Record<string, unknown>;
				try {
					body = parseBody(exchange);
				} catch (error) {
					fail(exchange, 400, describe(error));
					return;
				}
				const config = await readConfig();
				const rawLevel = body.logLevel;
				if (rawLevel !== undefined && !isLogLevel(rawLevel)) {
					fail(exchange, 400, "logLevel must be debug, info, warn or error");
					return;
				}
				let logDir: string | undefined = config.logDir;
				if (body.logDir !== undefined) {
					if (typeof body.logDir !== "string") {
						fail(exchange, 400, "logDir must be a string");
						return;
					}
					logDir = asString(body.logDir) === "" ? undefined : asString(body.logDir);
				}
				// The window and the reply cap are read once, when the agent is assembled,
				// so accepting them here only schedules the change. Refusing an
				// out-of-range value now beats silently using the default after a restart.
				let contextWindow: number | undefined = config.contextWindow;
				if (body.contextWindow !== undefined) {
					const coerced = coerceContextWindow(body.contextWindow);
					if (coerced === undefined) {
						fail(exchange, 400, `contextWindow must be a number of tokens between ${MIN_CONTEXT_WINDOW} and ${MAX_CONTEXT_WINDOW}`);
						return;
					}
					contextWindow = coerced;
				}
				let maxTokens: number | undefined = config.maxTokens;
				if (body.maxTokens !== undefined) {
					const coerced = coerceContextWindow(body.maxTokens, undefined, "maxTokens");
					if (coerced === undefined) {
						fail(exchange, 400, `maxTokens must be a number of tokens between ${MIN_CONTEXT_WINDOW} and ${MAX_CONTEXT_WINDOW}`);
						return;
					}
					maxTokens = coerced;
				}
				let persona: string | undefined = config.persona;
				if (body.persona !== undefined) {
					if (typeof body.persona !== "string") {
						fail(exchange, 400, "persona must be a string");
						return;
					}
					const trimmed = asString(body.persona).trim();
					persona = trimmed === "" ? undefined : trimmed;
				}
				const next: AdminConfig = {
					...config,
					...(isLogLevel(rawLevel) ? { logLevel: rawLevel } : {}),
					...(logDir !== undefined ? { logDir } : {}),
					...(persona !== undefined ? { persona } : {}),
					...(contextWindow !== undefined ? { contextWindow } : {}),
					...(maxTokens !== undefined ? { maxTokens } : {}),
				};
				if (logDir === undefined) delete next.logDir;
				if (persona === undefined) delete next.persona;
				await writeAdminConfig(next);
				deps.logger.setLevel(next.logLevel);
				deps.logger.setDir(next.logDir);
				logger.info(`[admin] logging set to ${next.logLevel} -> ${next.logDir ?? "default"}`);
				// Live sessions refresh the prompt at the start of every turn, so the
				// next message picks this up without a restart or a new session.
				if ((next.persona ?? "") !== (config.persona ?? "")) logger.info("[admin] persona updated; the next turn will use it");
				const restartRequired =
					configContextWindow(next) !== configContextWindow(config) || configMaxTokens(next) !== configMaxTokens(config);
				if (restartRequired) {
					logger.info(
						`[admin] context window ${configContextWindow(config)} -> ${configContextWindow(next)}, max tokens ${configMaxTokens(config)} -> ${configMaxTokens(next)}; restart required to apply`,
					);
				}
				exchange.json(200, {
					ok: true,
					logLevel: next.logLevel,
					logDir: next.logDir ?? "",
					persona: next.persona ?? "",
					contextWindow: configContextWindow(next),
					contextWindowSource: envContextWindow() !== undefined ? "env" : next.contextWindow !== undefined ? "admin" : "default",
					contextWindowEnv: envContextWindow() ?? null,
					maxTokens: configMaxTokens(next),
					maxTokensSource: envMaxTokens() !== undefined ? "env" : next.maxTokens !== undefined ? "admin" : "default",
					maxTokensEnv: envMaxTokens() ?? null,
					restartRequired,
				});
			},
		},
		{
			method: "GET",
			path: `${ADMIN_API}/files`,
			handle: async (exchange) => {
				// Accept the absolute path (what /system returns) and the bare name
				// (`.env`, `admin.json`, …), so the console can use either.
				const requested = (exchange.request.query.get("path") ?? "").trim();
				const name = requested.startsWith("/")
					? requested.slice(steveHomeDir().length + 1)
					: requested.replace(/^\.?\//, "").replace(/^\.steve\//, "");
				const matched = (RAW_FILE_NAMES as readonly string[]).find((candidate) => candidate === name);
				if (matched === undefined) {
					fail(exchange, 400, `path must be one of ${RAW_FILE_NAMES.map((entry) => rawFilePath(entry)).join(", ")}`);
					return;
				};
				const matchedPath = rawFilePath(matched);
				const reveal = exchange.request.query.get("reveal") === "1" || exchange.request.query.get("reveal") === "true";
				let content: string;
				try {
					content = await readFile(matchedPath, "utf8");
				} catch (error) {
					fail(exchange, 404, `could not read ${matchedPath}: ${describe(error)}`);
					return;
				}
				exchange.json(200, {
					path: matchedPath,
					content: reveal ? text(content, 512 * 1024) : maskFileContent(matched, text(content, 512 * 1024)),
					masked: !reveal,
				});
			},
		},
		{
			method: "GET",
			path: `${ADMIN_API}/traces`,
			handle: async (exchange) => {
				// Who the frame belongs to is the only thing that varies, so the page
				// asks for a stream id; the frames of every remaining stream are
				// announced separately, which is what makes the picker work.
				const requested = (exchange.request.query.get("streamId") ?? "").trim();
				if (requested === "") {
					exchange.json(200, {
						ok: true,
						streams: await deps.log.listStreams(),
						channels: deps.channels?.() ?? [],
						history: deps.streamHistory?.() ?? [],
					});
					return;
				}
				if (!isSessionId(requested) && !/^[A-Za-z0-9_-]{1,128}$/.test(requested)) {
					fail(exchange, 400, "streamId 只能由字母、数字、下划线和短横线组成");
					return;
				}
				const raw = await deps.log.read(requested);
				if (raw.length === 0) {
					fail(exchange, 404, `没有叫 ${requested} 的会话`);
					return;
				}
				const reveal = exchange.request.query.get("reveal") === "1" || exchange.request.query.get("reveal") === "true";
				const runId = (exchange.request.query.get("runId") ?? "").trim();
				let start = 1;
				let end = Number.POSITIVE_INFINITY;
				if (runId !== "") {
					// One run of a reminder, opened from its execution record: slice the
					// stream from run.started to run.settled so the page shows exactly
					// that run's tools and operations.
					// Narrow through a guard: only run events carry runId.
					const started = raw.find((event) => event.type === "run.started" && event.runId === runId);
					const finished = raw.find(
						(event) =>
							(event.type === "run.settled" || event.type === "run.cancelled") && event.runId === runId,
					);
					if (started === undefined) {
						fail(exchange, 404, `这个流里没有 runId ${runId} 的运行`);
						return;
					}
					// Stop at this run's end, or at the next run's start when the trace of
					// a run that never settled would otherwise swallow later events.
					const nextStarted = raw.find(
						(event) => event.type === "run.started" && event.runId !== runId && event.seq > started.seq,
					);
					const runEnd = finished === undefined ? Number.POSITIVE_INFINITY : finished.seq;
					start = started.seq;
					end = nextStarted === undefined ? runEnd : Math.min(runEnd, nextStarted.seq - 1);
				} else {
					const fromSeq = Number(exchange.request.query.get("from") ?? "1");
					start = Number.isFinite(fromSeq) && fromSeq >= 1 ? Math.floor(fromSeq) : 1;
				}
				const slice = raw.filter((event) => event.seq >= start && event.seq <= end);
				const trace = buildTrace(slice);
				// Redaction happens here, not in the builder: the builder reports what
				// happened, and who is allowed to read it is a decision the front end
				// (this route) makes. `reveal=1` is the explicit opt-in.
				if (!reveal) {
					for (const run of [...trace.requests.flatMap((item) => item.runs), ...trace.background]) {
						for (const turn of run.turns) {
							for (const call of turn.tools) {
								if (call.args !== undefined) call.args = redactSecrets(call.args);
								if (call.details !== undefined) call.details = redactSecrets(call.details);
							}
						}
					}
				}
				const hooks = deps.toolDisplay;
				if (hooks !== undefined) {
					for (const run of [...trace.requests.flatMap((item) => item.runs), ...trace.background]) {
						for (const turn of run.turns) {
							for (const call of turn.tools) {
								const kind = hooks.kindFor?.(call.name);
								const title = hooks.titleFor?.(call.name, call.args);
								if (kind !== undefined) call.kind = kind;
								if (title !== undefined) call.title = title;
							}
						}
					}
				}
				exchange.json(200, {
					ok: true,
					...trace,
					masked: !reveal,
					events: raw.length,
					summaryLine: describeTrace(trace),
				});
			},
		},
		{
			method: "GET",
			path: `${ADMIN_API}/permissions`,
			handle: async (exchange) => {
				const settings = await deps.permissions();
				exchange.json(200, {
					ok: true,
					level: settings.level,
					directories: settings.directories,
					levels: PERMISSION_LEVELS.map((level) => ({ id: level, ...LEVEL_TEXT[level] })),
					// The page shows exactly what the gate enforces, so "why was this
					// blocked" never has to be answered from memory.
					blockedCommands: destructiveRules(),
					cwd: cwd,
				});
			},
		},
		{
			method: "POST",
			path: `${ADMIN_API}/permissions/save`,
			handle: async (exchange) => {
				let body: Record<string, unknown>;
				try {
					body = parseBody(exchange);
				} catch (error) {
					fail(exchange, 400, describe(error));
					return;
				}
				const level = asString(body.level);
				if (!PERMISSION_LEVELS.includes(level as PermissionLevel)) {
					fail(exchange, 400, `level must be one of ${PERMISSION_LEVELS.join(", ")}`);
					return;
				}
				const rawDirectories = Array.isArray(body.directories) ? body.directories : [];
				const directories: { path: string; enabled: boolean }[] = [];
				for (const item of rawDirectories) {
					const entry = typeof item === "string" ? { path: item, enabled: true } : asObject(item);
					if (entry === undefined) continue;
					const path = asString(entry.path);
					if (path === "") continue;
					directories.push({ path, enabled: entry.enabled !== false });
				}
				const settings: PermissionSettings = { level: level as PermissionLevel, directories };
				try {
					await deps.savePermissions(settings);
				} catch (error) {
					fail(exchange, 500, describe(error));
					return;
				}
				const saved = await deps.permissions();
				logger.info(`[admin] permission level ${saved.level}, ${saved.directories.length} director${saved.directories.length === 1 ? "y" : "ies"}`);
				exchange.json(200, {
					ok: true,
					restartRequired: false,
					level: saved.level,
					directories: saved.directories,
					// The absolute roots the policy will actually use: a relative entry
					// means something different here than it does in the form.
					roots: normalizeRoots(saved.directories.filter((entry) => entry.enabled).map((entry) => entry.path)),
				});
			},
		},
		{
			method: "GET",
			path: `${ADMIN_API}/skills`,
			handle: async (exchange) => {
				if (deps.skillsState === undefined) {
					exchange.json(200, { ok: true, unavailable: "this entry point does not manage skills", skills: [], problems: [], dir: "" });
					return;
				}
				try {
					const catalog = await deps.skillsState();
					exchange.json(200, { ok: true, ...catalog, restartRequired: false });
				} catch (error) {
					fail(exchange, 500, describe(error));
				}
			},
		},
		{
			method: "GET",
			path: `${ADMIN_API}/skills/body`,
			handle: async (exchange) => {
				if (deps.skillsState === undefined) {
					fail(exchange, 503, "this entry point does not manage skills");
					return;
				}
				// The list is the catalog (what the model sees in its prompt); the body
				// is the second tier, fetched only when someone opens a skill.
				const name = exchange.request.query.get("name")?.trim() ?? "";
				if (name === "") {
					fail(exchange, 400, "name 不能为空");
					return;
				}
				try {
					const catalog = await deps.skillsState();
					const skill = readSkillDocument(catalog, name);
					if (skill === undefined) {
						fail(exchange, 404, `没有叫 ${name} 的技能，或者它的 SKILL.md 读不了`);
						return;
					}
					exchange.json(200, { ok: true, ...skill });
				} catch (error) {
					fail(exchange, 500, describe(error));
				}
			},
		},
		{
			method: "POST",
			path: `${ADMIN_API}/skills/save`,
			handle: async (exchange) => {
				if (deps.saveSkills === undefined) {
					fail(exchange, 503, "this entry point does not manage skills");
					return;
				}
				let body: Record<string, unknown>;
				try {
					body = parseBody(exchange);
				} catch (error) {
					fail(exchange, 400, describe(error));
					return;
				}
				const operation = readSkillOperation(body);
				if ("error" in operation) {
					fail(exchange, 400, operation.error);
					return;
				}
				let result: { ok: true; catalog: SkillCatalog } | { ok: false; error: string };
				try {
					result = await deps.saveSkills(operation.request);
				} catch (error) {
					fail(exchange, 500, describe(error));
					return;
				}
				if (!result.ok) {
					fail(exchange, 400, result.error);
					return;
				}
				logger.info(
					operation.request.kind === "delete"
						? `[admin] skill ${operation.request.name} removed, the next message sees ${result.catalog.skills.length} skill(s)`
						: `[admin] skill ${operation.request.name} saved, the next message sees ${result.catalog.skills.length} skill(s)`,
				);
				exchange.json(200, { ok: true, restartRequired: false, ...result.catalog });
			},
		},
		{
			method: "GET",
			path: `${ADMIN_API}/memory`,
			handle: async (exchange) => {
				if (deps.memoryState === undefined) {
					exchange.json(200, { ok: true, unavailable: "this entry point does not manage memory", facts: [], profile: "", problems: [], dir: "", file: "", profileFile: "" });
					return;
				}
				try {
					exchange.json(200, { ok: true, ...(await deps.memoryState()), restartRequired: false });
				} catch (error) {
					fail(exchange, 500, describe(error));
				}
			},
		},
		{
			method: "POST",
			path: `${ADMIN_API}/memory/save`,
			handle: async (exchange) => {
				if (deps.memorySave === undefined) {
					fail(exchange, 503, "this entry point does not manage memory");
					return;
				}
				let body: Record<string, unknown>;
				try {
					body = parseBody(exchange);
				} catch (error) {
					fail(exchange, 400, describe(error));
					return;
				}
				const operation = readMemoryOperation(body);
				if ("error" in operation) {
					fail(exchange, 400, operation.error);
					return;
				}
				let result: { ok: true; memory: MemoryView } | { ok: false; error: string };
				try {
					result = await deps.memorySave(operation.request);
				} catch (error) {
					fail(exchange, 500, describe(error));
					return;
				}
				if (!result.ok) {
					fail(exchange, 400, result.error);
					return;
				}
				logger.info(
					`[admin] memory ${operation.request.action}: ${result.memory.facts.length} fact(s), profile ${result.memory.profile.trim() === "" ? "empty" : `${result.memory.profile.length} chars`}`,
				);
				exchange.json(200, { ok: true, restartRequired: false, ...result.memory });
			},
		},
		{
			method: "GET",
			path: `${ADMIN_API}/extensions`,
			handle: async (exchange) => {
				if (deps.piState === undefined) {
					exchange.json(200, { ok: true, unavailable: "this entry point does not host pi extensions", dir: "", extraPaths: [], extensions: [] });
					return;
				}
				try {
					exchange.json(200, { ok: true, ...(await deps.piState()) });
				} catch (error) {
					fail(exchange, 500, describe(error));
				}
			},
		},
		{
			method: "GET",
			path: `${ADMIN_API}/extensions/source`,
			handle: async (exchange) => {
				if (deps.piState === undefined) {
					fail(exchange, 503, "this entry point does not host pi extensions");
					return;
				}
				const name = exchange.request.query.get("name")?.trim() ?? "";
				if (name === "") {
					fail(exchange, 400, "name 不能为空");
					return;
				}
				// Reading is confined by the store: only files discovery already found,
				// so `?name=../../.ssh/id_rsa` cannot walk out of the extension dirs.
				const read = readPiExtensionSource(name);
				if (!read.ok) {
					fail(exchange, read.reason.includes("no pi extension") ? 404 : 400, read.reason);
					return;
				}
				exchange.json(200, {
					ok: true,
					name: read.entry.name,
					source: read.entry.source,
					file: read.entry.file,
					bytes: read.entry.bytes,
					editable: read.entry.source === "steve",
					content: read.content,
				});
			},
		},
		{
			method: "POST",
			path: `${ADMIN_API}/extensions/save`,
			handle: async (exchange) => {
				if (deps.piSave === undefined) {
					fail(exchange, 503, "this entry point does not host pi extensions");
					return;
				}
				let body: Record<string, unknown>;
				try {
					body = parseBody(exchange);
				} catch (error) {
					fail(exchange, 400, describe(error));
					return;
				}
				const request = readPiExtensionRequest(body);
				if ("error" in request) {
					fail(exchange, 400, request.error);
					return;
				}
				let result: { ok: true; view: PiExtensionView } | { ok: false; error: string };
				try {
					result = await deps.piSave(request);
				} catch (error) {
					fail(exchange, 500, describe(error));
					return;
				}
				if (!result.ok) {
					fail(exchange, 400, result.error);
					return;
				}
				logger.info(`[admin] pi extension ${request.action} ${request.filename ?? request.name ?? ""}, ${result.view.extensions.filter((entry) => entry.status === "loaded").length} loaded`);
				exchange.json(200, { ok: true, restartRequired: false, ...result.view });
			},
		},
		{
			method: "GET",
			path: `${ADMIN_API}/bindings`,
			handle: async (exchange) => {
				if (deps.sessionState === undefined) {
					exchange.json(200, { ok: true, unavailable: "this entry point does not host chat sessions", file: "", bindings: [], streams: [] });
					return;
				}
				try {
					exchange.json(200, { ok: true, ...(await deps.sessionState()) });
				} catch (error) {
					fail(exchange, 500, describe(error));
				}
			},
		},
		{
			method: "POST",
			path: `${ADMIN_API}/bindings/save`,
			handle: async (exchange) => {
				if (deps.sessionSave === undefined) {
					fail(exchange, 503, "this entry point does not host chat sessions");
					return;
				}
				let body: Record<string, unknown>;
				try {
					body = parseBody(exchange);
				} catch (error) {
					fail(exchange, 400, describe(error));
					return;
				}
				const request = readSessionRequest(body);
				if ("error" in request) {
					fail(exchange, 400, request.error);
					return;
				}
				let result: { ok: true; view: SessionAdminView } | { ok: false; error: string };
				try {
					result = await deps.sessionSave(request);
				} catch (error) {
					fail(exchange, 500, describe(error));
					return;
				}
				if (!result.ok) {
					fail(exchange, 400, result.error);
					return;
				}
				logger.info(`[admin] session binding ${request.action} ${request.surface ?? `${request.channel}:${request.key}`}${request.streamId === undefined ? "" : ` -> ${request.streamId}`}`);
				exchange.json(200, { ok: true, restartRequired: false, ...result.view });
			},
		},
		{
			method: "GET",
			path: `${ADMIN_API}/mcp`,
			handle: async (exchange) => {
				if (deps.mcpState === undefined) {
					exchange.json(200, { ok: true, unavailable: "this entry point does not manage MCP servers", servers: [], problems: [], file: "" });
					return;
				}
				try {
					const state = await deps.mcpState();
					exchange.json(200, { ok: true, ...state });
				} catch (error) {
					fail(exchange, 500, describe(error));
				}
			},
		},
		{
			method: "POST",
			path: `${ADMIN_API}/mcp/save`,
			handle: async (exchange) => {
				if (deps.saveMcpServers === undefined) {
					fail(exchange, 503, "this entry point does not manage MCP servers");
					return;
				}
				let body: Record<string, unknown>;
				try {
					body = parseBody(exchange);
				} catch (error) {
					fail(exchange, 400, describe(error));
					return;
				}
				const raw = Array.isArray(body.servers) ? body.servers : [];
				const servers: { name: string; entry: unknown }[] = [];
				for (const item of raw) {
					const entry = asObject(item);
					if (entry === undefined) {
						fail(exchange, 400, "each server must be an object with name and entry");
						return;
					}
					servers.push({ name: asString(entry.name), entry: entry.entry });
				}
				let result: { ok: true } | { ok: false; error: string };
				try {
					result = await deps.saveMcpServers(servers);
				} catch (error) {
					fail(exchange, 500, describe(error));
					return;
				}
				if (!result.ok) {
					fail(exchange, 400, result.error);
					return;
				}
				const state = deps.mcpState === undefined ? undefined : await deps.mcpState();
				logger.info(`[admin] mcp.json saved: ${servers.length} server(s), reloaded without a restart`);
				exchange.json(200, { ok: true, restartRequired: false, ...(state ?? {}) });
			},
		},
		{
			method: "GET",
			path: `${ADMIN_API}/approvals`,
			handle: (exchange) => {
				exchange.json(200, { ok: true, pending: deps.pendingApprovals() });
			},
		},
		{
			method: "POST",
			path: `${ADMIN_API}/approvals/answer`,
			handle: (exchange) => {
				let body: Record<string, unknown>;
				try {
					body = parseBody(exchange);
				} catch (error) {
					fail(exchange, 400, describe(error));
					return;
				}
				const id = asString(body.id);
				const choice = asString(body.choice);
				if (choice !== "allow_once" && choice !== "allow_always" && choice !== "deny") {
					fail(exchange, 400, "choice must be allow_once, allow_always or deny");
					return;
				}
				// False means someone else answered first (another channel, or it timed
				// out). That is a 404, not a failure: the page just drops the card.
				if (!deps.answerApproval(id, choice)) {
					fail(exchange, 404, "no such pending approval");
					return;
				}
				logger.info(`[admin] approval ${id} answered: ${choice}`);
				exchange.json(200, { ok: true, id, choice });
			},
		},
		{
			method: "POST",
			path: `${ADMIN_API}/system/restart`,
			handle: (exchange) => {
				logger.warn("[admin] restart requested");
				exchange.json(202, { ok: true, restarting: true });
				deps.restart();
			},
		},
	];
}
