/**
 * Adapter: a pi extension's `ExtensionAPI`, expressed through steve's.
 *
 * pi extensions are written against `pi-coding-agent`'s API (`pi.on`,
 * `pi.registerTool`, `pi.registerCommand`, `pi.ctx.ui`, …). Steve does not
 * depend on that package, so this module builds a compatible object over
 * {@link createExtensionAPI}: the parts that map cleanly are wired through, the
 * parts that cannot exist outside pi's TUI are recorded as `unsupported` and
 * degrade to a logged no-op instead of throwing mid-run.
 *
 * Mapping:
 *   pi.on("tool_call" | "tool_result" | "context" | "before_provider_headers")  → same hook
 *   pi.on("tool_execution_start" | "tool_execution_update" | "tool_execution_end") → tool_start / tool_update / tool_end
 *   pi.on("turn_start" | "turn_end")                                           → same session event
 *   pi.on("agent_start" | "agent_end")                                         → not delivered (no run events here)
 *   pi.registerTool(<pi ToolDefinition>)                                       → PluginTool (permission "ask")
 *   pi.registerCommand(name, { handler })                                      → PluginCommand
 *   pi.registerFlag / getFlag                                                  → stored defaults
 *   pi.exec                                                                    → ctx.exec
 *   pi.events                                                                  → shared in-process bus
 */
import { Type } from "../../features/contract.js";
import type { AgentMessage } from "../../features/contract.js";
import type { AgentRuntimeEvent } from "../../features/events.js";
import type { ExtensionAPI as SteveExtensionApi, ExtensionContext, PluginCommand, PluginTool, ToolResultPatch } from "../api.js";

export interface PiTextBlock {
	type: "text";
	text: string;
}

export interface PiImageBlock {
	type: "image";
	data: string;
	mimeType: string;
}

export type PiContentBlock = PiTextBlock | PiImageBlock;

/** pi's `AgentToolResult` (the parts steve can carry). */
export interface PiToolResult {
	content: PiContentBlock[];
	details?: unknown;
	isError?: boolean;
}

export interface PiToolDefinition {
	name: string;
	label?: string;
	description: string;
	parameters?: unknown;
	execute: (
		toolCallId: string,
		params: Record<string, unknown>,
		signal?: AbortSignal,
		onUpdate?: (partial: PiToolResult) => void,
		ctx?: unknown,
	) => Promise<PiToolResult> | PiToolResult;
}

export interface PiCommandOptions {
	description?: string;
	getArgumentCompletions?: (prefix: string) => unknown;
	handler: (args: string, ctx: unknown) => unknown;
}

export interface PiEventBus {
	on(event: string, handler: (payload: unknown) => void): void;
	once(event: string, handler: (payload: unknown) => void): void;
	off(event: string, handler: (payload: unknown) => void): void;
	emit(event: string, payload?: unknown): void;
}

export interface PiExtensionApi {
	readonly Type: unknown;
	readonly ctx: PiExtensionContext;
	on(event: string, handler: (event: never, ctx: PiExtensionContext) => unknown): void;
	registerTool(tool: PiToolDefinition): void;
	registerCommand(name: string, options: PiCommandOptions): void;
	registerFlag(name: string, options?: { description?: string; default?: unknown }): void;
	getFlag(name: string): unknown;
	exec(command: string, args?: string[], options?: { cwd?: string; timeoutMs?: number; signal?: AbortSignal }): Promise<{ stdout: string; stderr: string; code: number }>;
	readonly events: PiEventBus;
	readonly [member: string]: unknown;
}

/**
 * The context passed to pi handlers and command handlers. Only the fields steve
 * can actually satisfy are populated; everything else is deliberately absent so
 * a handler that needs it fails loudly and is reported instead of silently
 * pretending to have a TUI.
 */
export interface PiExtensionContext {
	readonly ui: Record<string, unknown>;
	readonly mode: "print" | "rpc";
	readonly hasUI: false;
	readonly cwd: string;
	readonly sessionManager: Record<string, unknown>;
	readonly modelRegistry: Record<string, unknown>;
	readonly model: Record<string, unknown> | undefined;
	readonly scopedModels: unknown[];
	readonly thinkingLevel: string | undefined;
	isIdle(): boolean;
	isProjectTrusted(): boolean;
	readonly signal: AbortSignal | undefined;
	abort(): void;
	hasPendingMessages(): boolean;
	shutdown(): void;
	getContextUsage(): unknown;
	compact(): Promise<void>;
	getSystemPrompt(): string;
}

/** One model the extension may call (grounding, cheap side calls). */
export interface PiModelDescriptor {
	provider: string;
	id: string;
	input: readonly string[];
	apiKey?: string;
	/** The real pi-ai model object, when the caller has one. */
	raw?: unknown;
}

export interface PiAdapterOptions {
	/** File name, used in log lines. */
	label: string;
	log: (message: string) => void;
	/** Shared by every pi extension in one host, like pi's session event bus. */
	bus: PiEventBus;
	/** Models offered through `ctx.modelRegistry` (pi-ai `completeSimple` targets). */
	models?: PiModelDescriptor[];
}

export interface PiAdapter {
	readonly pi: PiExtensionApi;
	/** pi API members the extension used that steve cannot honour. */
	readonly unsupported: string[];
	/** Fires the pi `session_start` handlers once, after the factory returned. */
	startSession(): Promise<void>;
}

export function createPiEventBus(): PiEventBus {
	const listeners = new Map<string, Set<(payload: unknown) => void>>();
	return {
		on(event, handler) {
			const set = listeners.get(event) ?? new Set();
			set.add(handler);
			listeners.set(event, set);
		},
		once(event, handler) {
			const wrapped = (payload: unknown): void => {
				this.off(event, wrapped);
				handler(payload);
			};
			this.on(event, wrapped);
		},
		off(event, handler) {
			listeners.get(event)?.delete(handler);
		},
		emit(event, payload) {
			for (const handler of [...(listeners.get(event) ?? [])]) {
				try {
					handler(payload);
				} catch {
					/* a listener must not break its emitter */
				}
			}
		},
	};
}

/** pi event name → the steve runtime event that carries it. */
const FORWARDED_EVENTS: Record<string, AgentRuntimeEvent["type"]> = {
	turn_start: "turn_start",
	turn_end: "turn_end",
	tool_execution_start: "tool_start",
	tool_execution_update: "tool_update",
	tool_execution_end: "tool_end",
};

function asInput(value: unknown): Record<string, unknown> {
	return value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function contentText(content: unknown): string {
	if (!Array.isArray(content)) return "";
	return content
		.map((block) => (block !== null && typeof block === "object" && (block as { type?: string }).type === "text" ? String((block as { text?: unknown }).text ?? "") : ""))
		.join("");
}

function normalizeParameters(parameters: unknown): unknown {
	return parameters !== null && typeof parameters === "object" ? parameters : Type.Object({});
}

/** Reshapes one steve runtime event into the pi event of the same meaning. */
function forward(event: AgentRuntimeEvent): Record<string, unknown> {
	switch (event.type) {
		case "tool_start":
			return { type: "tool_execution_start", toolCallId: event.id, toolName: event.name, args: event.args };
		case "tool_update":
			return { type: "tool_execution_update", toolCallId: event.id, toolName: event.name, partialResult: { content: [{ type: "text", text: event.text }] } };
		case "tool_end":
			return {
				type: "tool_execution_end",
				toolCallId: event.id,
				toolName: event.name,
				result: { content: [{ type: "text", text: event.text }], details: event.details, isError: event.isError },
				isError: event.isError,
			};
		default:
			return { ...(event as unknown as Record<string, unknown>) };
	}
}

function createUiStub(ctx: ExtensionContext, log: (message: string) => void): Record<string, unknown> {
	const notify = (message: unknown, level?: unknown): void => {
		log(`[pi ui${level ? ` · ${String(level)}` : ""}] ${String(message)}`);
	};
	return {
		select: async () => undefined,
		confirm: async () => false,
		input: async () => undefined,
		editor: async () => undefined,
		notify,
		setStatus: (key: unknown, text: unknown) => {
			if (text !== undefined && text !== null && String(text) !== "") log(`[pi ui status ${String(key)}] ${String(text)}`);
		},
		setWidget: () => {},
		setTitle: () => {},
		setTheme: () => {},
		setFooter: () => {},
		setHeader: () => {},
		custom: async () => undefined,
		chat: async () => undefined,
		theme: {
			fg: () => "",
			bg: () => "",
			bold: (text: unknown) => String(text ?? ""),
			dim: (text: unknown) => String(text ?? ""),
			italic: (text: unknown) => String(text ?? ""),
			underline: (text: unknown) => String(text ?? ""),
			strikethrough: (text: unknown) => String(text ?? ""),
		},
		setThemeName: () => {},
		getThemeName: () => "steve",
	};
}

function sessionManagerStub(ctx: ExtensionContext): Record<string, unknown> {
	return {
		getSessionId: () => ctx.sessionId,
		getSessionFile: () => undefined,
		getCwd: () => ctx.cwd,
		getEntries: () => [],
		getBranch: () => [],
		getLeafId: () => undefined,
		getHeader: () => undefined,
		getMessages: () => [],
		appendMessage: () => undefined,
		appendEntry: () => undefined,
	};
}

function modelStub(ctx: ExtensionContext): Record<string, unknown> | undefined {
	const model = ctx.session.model;
	if (!model || !model.id) return undefined;
	return {
		id: model.id,
		name: model.id,
		provider: model.api,
		api: model.api,
		baseUrl: model.baseUrl,
		contextWindow: model.contextWindow,
		input: model.supportsImages ? ["text", "image"] : ["text"],
	};
}

/** The pi-shape model object for a descriptor (the raw pi-ai model when known). */
function modelOf(descriptor: PiModelDescriptor): Record<string, unknown> {
	if (descriptor.raw !== undefined && descriptor.raw !== null && typeof descriptor.raw === "object") return descriptor.raw as Record<string, unknown>;
	return {
		id: descriptor.id,
		name: descriptor.id,
		provider: descriptor.provider,
		api: "openai-completions",
		baseUrl: "",
		input: [...descriptor.input],
		contextWindow: 128_000,
		maxTokens: 8_192,
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
	};
}

/**
 * Builds the pi-facing API for one extension and feeds everything it registers
 * into steve's {@link ExtensionAPI}.
 */
export function createPiAdapter(api: SteveExtensionApi, options: PiAdapterOptions): PiAdapter {
	const ctx = api.ctx;
	const log = (message: string): void => options.log(`[pi ${options.label}] ${message}`);
	const unsupported = new Set<string>();
	const flags = new Map<string, unknown>();
	const reported = new Set<string>();
	const sessionStart: ((event: unknown, ctx: PiExtensionContext) => unknown)[] = [];

	const reportUnsupported = (member: string): void => {
		unsupported.add(member);
		if (reported.has(member)) return;
		reported.add(member);
		log(`"${member}" is not supported outside pi; the call was ignored`);
	};

	const models = (options.models ?? []).map(modelOf);
	const keyOf = (model: unknown): string | undefined =>
		(options.models ?? []).find((descriptor) => {
			const candidate = modelOf(descriptor);
			return candidate.id === (model as { id?: unknown } | undefined)?.id && candidate.provider === (model as { provider?: unknown } | undefined)?.provider;
		})?.apiKey;

	const piCtx: PiExtensionContext = {
		ui: createUiStub(ctx, log),
		mode: ctx.mode === "acp" ? "rpc" : "print",
		hasUI: false,
		cwd: ctx.cwd,
		sessionManager: sessionManagerStub(ctx),
		modelRegistry: {
			find: (provider: string, id: string) => models.find((model) => model.provider === provider && model.id === id),
			getAll: () => models,
			getAvailable: () => models,
			getApiKey: async (model: unknown) => keyOf(model),
			getApiKeyForProvider: async (provider: string) => (options.models ?? []).find((descriptor) => descriptor.provider === provider)?.apiKey,
		},
		get model() {
			const active = modelStub(ctx);
			if (active === undefined) return models[0];
			return models.find((model) => model.id === active.id) ?? active;
		},
		scopedModels: [],
		thinkingLevel: undefined,
		signal: undefined,
		isIdle: () => true,
		isProjectTrusted: () => ctx.workspace.access !== "none",
		abort: () => {},
		hasPendingMessages: () => false,
		shutdown: () => {},
		getContextUsage: () => undefined,
		compact: async () => {},
		getSystemPrompt: () => "",
	};

	const implementation: PiExtensionApi = {
		Type,
		ctx: piCtx,
		on(event, handler) {
			const fn = handler as (event: never, ctx: PiExtensionContext) => unknown;
			if (event === "session_start") {
				sessionStart.push(fn as (event: unknown, ctx: PiExtensionContext) => unknown);
				return;
			}
			if (event === "tool_call") {
				api.on("tool_call", async (hookEvent) => {
					const result = (await fn({ type: "tool_call", toolCallId: hookEvent.toolCallId, toolName: hookEvent.toolName, input: asInput(hookEvent.args) } as never, piCtx)) as
						| { block?: boolean; reason?: string }
						| undefined
						| void;
					return result?.block ? { block: true, ...(result.reason ? { reason: result.reason } : {}) } : undefined;
				});
				return;
			}
			if (event === "tool_result") {
				api.on("tool_result", async (hookEvent) => {
					const result = (await fn(
						{
							type: "tool_result",
							toolCallId: hookEvent.toolCallId,
							toolName: hookEvent.toolName,
							input: {},
							content: [{ type: "text", text: hookEvent.text }],
							isError: hookEvent.isError,
							details: hookEvent.details,
						} as never,
						piCtx,
					)) as { content?: unknown; details?: unknown; isError?: boolean } | undefined | void;
					if (!result) return undefined;
					const patch: ToolResultPatch = {};
					if (Array.isArray(result.content)) patch.text = contentText(result.content);
					if (result.details !== undefined) patch.details = result.details;
					if (typeof result.isError === "boolean") patch.isError = result.isError;
					return patch;
				});
				return;
			}
			if (event === "context") {
				api.on("context", async (messages) => {
					const result = (await fn({ type: "context", messages } as never, piCtx)) as { messages?: AgentMessage[] } | undefined | void;
					return Array.isArray(result?.messages) ? result.messages : undefined;
				});
				return;
			}
			if (event === "before_provider_headers") {
				api.on("before_provider_headers", (headers) => {
					try {
						const result = fn({ type: "before_provider_headers", headers } as never, piCtx) as unknown;
						if (result && typeof (result as Promise<unknown>).catch === "function") {
							(result as Promise<unknown>).catch((error: unknown) => log(`before_provider_headers handler failed: ${String(error)}`));
						}
					} catch (error) {
						log(`before_provider_headers handler failed: ${String(error)}`);
					}
				});
				return;
			}
			const mapped = FORWARDED_EVENTS[event];
			if (mapped !== undefined) {
				api.on(mapped, (runtimeEvent) => {
					const payload = forward(runtimeEvent as AgentRuntimeEvent);
					const result = fn(payload as never, piCtx) as unknown;
					if (result && typeof (result as Promise<unknown>).catch === "function") {
						(result as Promise<unknown>).catch((error: unknown) => log(`"${event}" handler failed: ${String(error)}`));
					}
				});
				return;
			}
			reportUnsupported(`on("${event}")`);
		},
		registerTool(tool) {
			if (!tool?.name || typeof tool.execute !== "function") throw new Error("registerTool needs a name and an execute function");
			const definition: PluginTool = {
				name: tool.name,
				label: tool.label ?? tool.name,
				description: tool.description ?? "",
				parameters: normalizeParameters(tool.parameters),
				// pi extensions have no permission model of their own; asking is the safe default.
				permission: "ask",
				async execute(toolCallId, params, signal, onUpdate) {
					const result = await tool.execute(toolCallId, asInput(params), signal, (partial) => onUpdate?.(partial as never), piCtx);
					const content = Array.isArray(result?.content) ? result.content : [];
					return { content, details: result?.details, ...(result?.isError ? { isError: true } : {}) };
				},
			};
			api.registerTool(definition);
		},
		registerCommand(name, commandOptions) {
			if (typeof name !== "string" || name.trim() === "") throw new Error("registerCommand needs a name");
			if (typeof commandOptions?.handler !== "function") throw new Error(`registerCommand("${name}") needs a handler`);
			const normalized = name.trim().replace(/^\//, "");
			const definition: PluginCommand = {
				name: normalized,
				description: commandOptions.description ?? "",
				async run(args) {
					await commandOptions.handler(args, piCtx);
					return "";
				},
			};
			api.registerCommand(definition);
		},
		registerFlag(name, flagOptions) {
			flags.set(name, flagOptions?.default);
		},
		getFlag(name) {
			return flags.get(name);
		},
		async exec(command, args = [], execOptions = {}) {
			return ctx.exec(command, args, { cwd: execOptions.cwd, timeoutMs: execOptions.timeoutMs });
		},
		events: options.bus,
	};

	/**
	 * pi's surface is large (shortcuts, renderers, providers, session tree). Any
	 * member we did not implement is reported once and resolves to a no-op, so an
	 * extension written for the TUI still loads and its supported parts keep working.
	 */
	const pi = new Proxy(implementation, {
		get(target, property) {
			if (property in target) return (target as unknown as Record<string | symbol, unknown>)[property];
			if (typeof property !== "string") return undefined;
			if (property === "then" || property === "toJSON" || property === "constructor" || property === "inspect") return undefined;
			reportUnsupported(property);
			return (..._args: unknown[]): undefined => undefined;
		},
		has(target, property) {
			return property in target;
		},
	}) as PiExtensionApi;

	return {
		pi,
		get unsupported() {
			return [...unsupported];
		},
		async startSession() {
			for (const handler of sessionStart) {
				try {
					await handler({ type: "session_start", reason: "startup" }, piCtx);
				} catch (error) {
					log(`session_start handler failed: ${String(error)}`);
				}
			}
		},
	};
}
