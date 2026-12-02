/**
 * Extension layer: the contract plugins are written against.
 *
 * The vocabulary is the functional layer's own (see `features/events.ts`): a
 * plugin says "block this tool call" or "add this request header", never "emit
 * this ACP notification" — so one plugin works in every front end.
 *
 * This is steve's own host; it has no dependency on `pi-coding-agent`. Extensions
 * written for pi are loaded through `pi/` and adapted to this contract (see
 * `docs/pi-extensions.md`), so one file can register tools here without another
 * agent runtime.
 */
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { Type } from "../features/contract.js";
import type { AgentMessage, AgentTool } from "../features/contract.js";
import type { AgentRuntimeEvent } from "../features/events.js";
import type { TriggerRegistration } from "../features/trigger/engine.js";
import type { AgentStats, McpServerStatus, ModelInfo, WorkspacePolicy } from "../types.js";

// Plugin-facing re-exports: authors import everything from this module.
export type { AgentStats, ModelInfo, WorkspaceAccess, WorkspacePolicy } from "../types.js";
import type { ToolAnnotations } from "../features/tools/annotations.js";
import type { AdminSettingId, AdminSurfaceRegistry, SearchSettingsApi } from "./settings.js";

export type { AdminSettingId, AdminSurfaceRegistry, SearchConfigView, SearchProbe, SearchProviderState, SearchSettingsApi } from "./settings.js";

const run = promisify(execFile);

/** What a plugin gets to see about the session it was loaded for. */
export interface ExtensionContext {
	/** Working directory of the session. */
	readonly cwd: string;
	/** Front end that loaded the plugin. */
	readonly mode: "cli" | "acp";
	/** Static session policy (workspace roots, access level, shell). */
	readonly workspace: WorkspacePolicy;
	readonly sessionId?: string;
	/** No front end hands interactive UI to plugins yet (pi's `hasUI: false` in print mode). */
	readonly hasUI: false;
	log(message: string): void;
	/**
	 * Settings surfaces a plugin contributes for the admin console
	 * (`/admin` → 系统). A capability whose knobs live in `~/.steve/.env` exposes
	 * them this way, so the entry renders and saves them without importing the
	 * capability — the same rule that keeps it out of the front ends applies to
	 * its config. Keyed by setting id; the entry picks the ids it knows how to draw.
	 */
	admin: AdminSurfaceRegistry;
	/** Runs a command locally (not in a client's terminal). */
	exec(command: string, args?: string[], options?: { cwd?: string; timeoutMs?: number }): Promise<{ stdout: string; stderr: string; code: number }>;
	/**
	 * Read-only session introspection plus `reset()`. Filled in by the runtime
	 * right after it is created, so plugins can build commands like `/tools`.
	 */
	session: SessionAccessors;
}

/** What plugins may see about the live session. */
export interface SessionAccessors {
	readonly id?: string;
	/** Tools registered for this session (name + description). */
	readonly tools: { name: string; description: string }[];
	/** Commands available in this session (built-ins + plugins). */
	readonly commands: { name: string; description: string }[];
	/** Which model and endpoint this session talks to. */
	readonly model: ModelInfo;
	/**
	 * The model's context window in tokens: the budget a plugin's own context
	 * policy (`on("context")`) has to stay under.
	 */
	readonly contextWindow: number;
	/** MCP servers configured for this session, with their connection status. */
	readonly mcp: McpServerStatus[];
	/**
	 * Where the conversation currently being answered lives, when the front end
	 * knows: a reminder set in a chat has to answer in that chat, and a tool has
	 * no other way to find out which chat it is running for.
	 */
	readonly delivery?: { channel: "feishu" | "wechat" | "console"; key: string; contextToken?: string };
	stats(): AgentStats;
	/** Forgets the transcript (used by a `/new`-style command). */
	reset(): void;
}

export interface ToolCallHookEvent {
	toolName: string;
	toolCallId: string;
	args: unknown;
}

/** Return `{ block: true }` to refuse a tool call before it runs. */
export interface ToolCallDecision {
	block?: boolean;
	reason?: string;
}

export interface ToolResultHookEvent {
	toolName: string;
	toolCallId: string;
	isError: boolean;
	text: string;
	details?: unknown;
}

/** Returned fields replace the tool result the model sees. */
export interface ToolResultPatch {
	text?: string;
	details?: unknown;
	isError?: boolean;
}

export type ToolCallHandler = (event: ToolCallHookEvent, ctx: ExtensionContext) => ToolCallDecision | undefined | void | Promise<ToolCallDecision | undefined | void>;
export type ToolResultHandler = (event: ToolResultHookEvent, ctx: ExtensionContext) => ToolResultPatch | undefined | void | Promise<ToolResultPatch | undefined | void>;
export type ContextHandler = (messages: AgentMessage[], ctx: ExtensionContext) => AgentMessage[] | undefined | void | Promise<AgentMessage[] | undefined | void>;
/** Header handlers are synchronous: the stream function cannot await. */
export type HeadersHandler = (headers: Record<string, string>, info: { model: string; api: string }, ctx: ExtensionContext) => void;
export type EventHandler = (event: AgentRuntimeEvent, ctx: ExtensionContext) => void;

/**
 * A tool a plugin contributes.
 *
 * Annotations are shared with the core tools (see `features/tools/annotations.ts`):
 * `permission: "ask"` makes the core gate ask the user, `metadata` tells clients
 * how to present the call, and `describe` explains what it will change. Plugins
 * can only *add* requirements — the gate itself stays in the core.
 */
export interface PluginTool extends ToolAnnotations {
	name: string;
	label?: string;
	description: string;
	/** A TypeBox schema (or plain JSON schema object). */
	parameters: unknown;
	execute: AgentTool<any>["execute"];
}

/** An MCP server a plugin wants connected for the session. */
export interface PluginMcpServer {
	name: string;
	/** Required for stdio servers; omit it when declaring a non-stdio transport. */
	command?: string;
	args?: string[];
	env?: { name: string; value: string }[];
	/** Handshake timeout in ms; raise it for `npx -y <server>` (first run downloads). */
	timeoutMs?: number;
	/** Transport; only `stdio` is implemented, anything else is reported as unsupported. */
	type?: string;
	/** Where the declaration came from — set by the host or the mcp.json plugin. */
	source?: "plugin" | "client" | "project" | "global";
}

export interface PluginCommand {
	name: string;
	description: string;
	run: (args: string, ctx: ExtensionContext) => string | undefined | void | Promise<string | undefined | void>;
}

/** The object handed to a plugin's default export. */
export interface ExtensionAPI {
	/** TypeBox, so plugins can describe tool parameters without importing pi. */
	readonly Type: typeof Type;
	readonly ctx: ExtensionContext;
	on(event: "tool_call", handler: ToolCallHandler): void;
	on(event: "tool_result", handler: ToolResultHandler): void;
	on(event: "context", handler: ContextHandler): void;
	on(event: "before_provider_headers", handler: HeadersHandler): void;
	on(event: AgentRuntimeEvent["type"], handler: EventHandler): void;
	registerTool(tool: PluginTool): void;
	registerCommand(command: PluginCommand): void;
	/** Contributes an MCP server; the core connects it and merges its tools. */
	registerMcpServer(server: PluginMcpServer): void;
	/**
	 * Contributes a watch trigger: a standing rule that, when it fires, starts a
	 * run on a stream. The engine lives in the core; a plugin only declares it.
	 */
	registerTrigger(registration: TriggerRegistration): void;
}

/** What the API recorded, in the order plugins registered it. */
export interface ExtensionRecords {
	toolCallHandlers: ToolCallHandler[];
	toolResultHandlers: ToolResultHandler[];
	contextHandlers: ContextHandler[];
	headerHandlers: HeadersHandler[];
	eventHandlers: Map<AgentRuntimeEvent["type"], EventHandler[]>;
	tools: PluginTool[];
	mcpServers: PluginMcpServer[];
	commands: PluginCommand[];
	triggers: TriggerRegistration[];
}

export type PluginFactory = (api: ExtensionAPI) => unknown | Promise<unknown>;

export function createExtensionAPI(ctx: ExtensionContext): { api: ExtensionAPI; records: ExtensionRecords } {
	const records: ExtensionRecords = {
		toolCallHandlers: [],
		toolResultHandlers: [],
		contextHandlers: [],
		headerHandlers: [],
		eventHandlers: new Map(),
		tools: [],
		commands: [],
		mcpServers: [],
		triggers: [],
	};

	const on = (event: string, handler: (...args: never[]) => unknown): void => {
		switch (event) {
			case "tool_call":
				records.toolCallHandlers.push(handler as ToolCallHandler);
				return;
			case "tool_result":
				records.toolResultHandlers.push(handler as ToolResultHandler);
				return;
			case "context":
				records.contextHandlers.push(handler as ContextHandler);
				return;
			case "before_provider_headers":
				records.headerHandlers.push(handler as HeadersHandler);
				return;
			default: {
				const key = event as AgentRuntimeEvent["type"];
				const list = records.eventHandlers.get(key) ?? [];
				list.push(handler as EventHandler);
				records.eventHandlers.set(key, list);
			}
		}
	};

	const surfaces = new Map<AdminSettingId, SearchSettingsApi>();
	const registry: AdminSurfaceRegistry = {
		provide: (id, surface) => {
			if (!surface || typeof surface.view !== "function") {
				throw new Error(`provide("${id}") needs a settings surface (view at least)`);
			}
			surfaces.set(id, surface);
		},
		get: (id: string) => surfaces.get(id as AdminSettingId),
	} as AdminSurfaceRegistry;
	// One registry per context: a plugin writes through `ctx.admin`, and the host
	// reads the same object back to build the console.
	ctx.admin = registry;

	const api: ExtensionAPI = {
		Type,
		ctx,
		on: on as ExtensionAPI["on"],
		registerTool: (tool) => {
			if (!tool?.name || typeof tool.execute !== "function") {
				throw new Error("registerTool needs a name and an execute function");
			}
			records.tools.push(tool);
		},
		registerCommand: (command) => {
			if (!command?.name || typeof command.run !== "function") {
				throw new Error("registerCommand needs a name and a run function");
			}
			records.commands.push(command);
		},
		registerMcpServer: (server) => {
			if (!server?.name) throw new Error("registerMcpServer needs a name");
			// A non-stdio declaration is allowed through so `/mcp` can report it as
			// unsupported; stdio (the default) needs a command to spawn.
			if (!server.command && (!server.type || server.type === "stdio")) {
				throw new Error(`registerMcpServer("${server.name}") needs a command (only the stdio transport is supported)`);
			}
			records.mcpServers.push(server);
		},
		registerTrigger: (registration) => {
			if (!registration?.name || typeof registration.name !== "string") {
				throw new Error("registerTrigger needs a name");
			}
			if (!registration.spec || typeof registration.spec !== "object") {
				throw new Error(`registerTrigger("${registration.name}") needs a spec`);
			}
			if (registration.mode !== "foreground" && registration.mode !== "background") {
				throw new Error(`registerTrigger("${registration.name}") needs mode "foreground" or "background"`);
			}
			records.triggers.push(registration);
		},
	};

	return { api, records };
}

/**
 * Builds the context plugins see (plugin authors never construct this themselves).
 *
 * The static part — workspace policy and which model is in use — is known before
 * plugins load, so a factory can already decide what to register. The dynamic part
 * (`session.*`) is attached by the runtime afterwards, through `attachSession`.
 */
export function createExtensionContext(options: {
	cwd: string;
	mode: "cli" | "acp";
	sessionId?: string;
	workspace: WorkspacePolicy;
	model: ModelInfo;
	log: (message: string) => void;
}): ExtensionContext {
	return {
		cwd: options.cwd,
		mode: options.mode,
		// Replaced by `createExtensionAPI`, which owns the per-plugin registry.
		admin: {
			provide: () => {},
			get: () => undefined,
		} as AdminSurfaceRegistry,
		workspace: options.workspace,
		...(options.sessionId !== undefined ? { sessionId: options.sessionId } : {}),
		hasUI: false,
		// Replaced by the runtime through `attachSession` once it exists.
		session: {
			tools: [],
			commands: [],
			model: options.model,
			contextWindow: options.model.contextWindow ?? 0,
			mcp: [],
			stats: () => ({ turns: 0, userMessages: 0, toolCalls: 0, inputTokens: 0, outputTokens: 0 }),
			reset: () => {},
		},
		log: options.log,
		async exec(command, args = [], execOptions = {}) {
			try {
				const result = await run(command, args, {
					cwd: execOptions.cwd ?? options.cwd,
					timeout: execOptions.timeoutMs ?? 15_000,
					maxBuffer: 4 * 1024 * 1024,
				});
				return { stdout: result.stdout, stderr: result.stderr, code: 0 };
			} catch (error) {
				const failure = error as { stdout?: string; stderr?: string; code?: number; message?: string };
				return { stdout: failure.stdout ?? "", stderr: failure.stderr ?? failure.message ?? "command failed", code: failure.code ?? 1 };
			}
		},
	};
}
