/**
 * Run worker: turns "a stream + an input event" into "run lifecycle events on
 * the same stream" (§5.2).
 *
 * The worker keeps no agent between runs: every run builds a fresh one from the
 * transcript folded out of the log, so a run is reproducible from events alone.
 * Failures that can be rolled back are retried by {@link runTurn}; the retry
 * drops the failed assistant turn in memory, and the log never received it, so
 * the fold after a retry equals the old `messages.slice(0, before)` rollback.
 */
import { randomUUID } from "node:crypto";
import type { AgentMessage, AgentTool } from "../contract.js";
import { createKernelAgent, type KernelHooks } from "../../kernel/agent.js";
import type { AppConfig } from "../../model/config.js";
import type { ExtensionHost } from "../../extensions/host.js";
import type {
	AgentRuntimeEvent,
	PromptImage,
	RunMode,
	RunOutcome,
	StreamEvent,
	StreamEventBody,
	TurnStopReason,
	TurnUsage,
} from "../events.js";
import { composeSystemPrompt } from "../../model/prompt.js";
import type { EnvironmentSnapshot } from "../environment.js";
import { normalizeKernelEvent } from "./normalize.js";
import { foldTranscript } from "../session/state-fold.js";
import { runTurn, type PromptOptions, type TurnDriver } from "./retry.js";
import { createContextCompactor } from "../context/hook.js";
import { resolveCompactionPolicy } from "../context/compaction.js";
import { createSummaryStreamer } from "../context/summary.js";
import { createStreamFn } from "../../model/stream.js";
import { isStreamId, type AppendedEvents, type StreamEventInput, type StreamLog } from "../session/stream-log.js";
import type { Logger } from "../../types.js";

/**
 * What a run fails with when the process has no model at all. Says what to do,
 * because the listener is a person in the console, not a developer with a stack
 * trace: the service is up, it just has nothing to talk to yet.
 */
const NO_CONFIG_MESSAGE = "没有可用的模型配置：在控制台的「模型供应商」里添加并激活一个，下一条消息即可生效。";

/**
 * Attached to a message folded into a run already in flight. Without it the
 * model tends to treat a mid-turn addition as a second question and restate
 * everything it just said; with it, the addition stays an addition.
 */
const STEER_NOTE =
	"（上面这条是用户在上一轮答复途中补发的消息：如果它和刚问的是同一件事，不要重复已经说过的内容，只补充新的信息。）";

/** The system prompt the stream used on its previous run, if any. */
function lastRunPrompt(events: readonly StreamEvent[]): string | undefined {
	for (let index = events.length - 1; index >= 0; index -= 1) {
		const event = events[index];
		if (event?.type === "run.prompt") return event.systemPrompt;
	}
	return undefined;
}

/** The input that starts a run; appended to the stream before `run.started`. */
export interface RunInput {
	text: string;
	images?: PromptImage[];
	/**
	 * Append the input as a `user.message` first (default). Set false when the
	 * event is already in the stream — a trigger fired it, for instance.
	 */
	append?: boolean;
	/** Channel the run answers on, when it answers a person rather than a timer. */
	scene?: "feishu" | "wechat";
	/**
	 * Tools only this run may use. A Feishu run gets `send_feishu_card` here
	 * because a card can only answer the message that started the run.
	 */
	extraTools?: readonly AgentTool<any>[];
	/**
	 * How to treat a message that arrives while this stream already has a run:
	 * `steer` folds it into that run, `new` queues it as its own run. Defaults to
	 * `steer` — someone adding a detail to a question they just asked wants it in
	 * the answer they are waiting for, not in a second answer that starts over.
	 */
	onBusy?: "steer" | "new";
	/**
	 * Tools a background run may use without another approval. `"*"` means every
	 * tool: a scheduled task runs headless, so there is nobody to ask. A list is a
	 * closed whitelist; anything not named is refused outright.
	 */
	approvedTools?: readonly string[] | "*";
}

export interface SubmitResult {
	runId: string;
	accepted: boolean;
	/**
	 * Set when the run will not start immediately: `queued` or `superseded`. A
	 * message that was folded into a run already going reports `steered`, and its
	 * `runId` is that run's — the answer a caller waits for is the one in flight.
	 */
	reason?: string;
	/**
	 * The message was folded into a run that was already going, so no new run
	 * started and `runId` names the one in flight.
	 */
	steered?: boolean;
}

/** A run currently executing (or waiting for its slot) inside the worker. */
/** A run that was still busy when `drain` gave up, for the shutdown log. */
export interface AbandonedRun {
	streamId: string;
	runId: string;
	mode: "foreground" | "background";
	startedAt: number;
}

export interface ActiveRun {
	streamId: string;
	runId: string;
	mode: RunMode;
	startedAt: number;
}

/**
 * The agent a run needs, reduced to what the worker uses. Structural on
 * purpose: the feature layer must not import pi, and tests plug a fake in.
 */
export interface WorkerAgent {
	messages(): AgentMessage[];
	setMessages(messages: AgentMessage[]): void;
	/** Continue the seeded transcript: the input user message is already in it. */
	proceed(): Promise<void>;
	/**
	 * Queue a message to be read before the run's next model call. The kernel
	 * takes it at the next tool boundary. Optional because an agent only has to
	 * know this if it can still be running when a message arrives; the worker
	 * also queues into the run's own pending list, which the turn loop drains.
	 */
	steer?(message: AgentMessage): void;
	subscribe(listener: (event: unknown) => void): () => void;
	abort(): void;
	/** The exact system prompt the kernel was built with, when the agent knows it. */
	systemPrompt?(): string;
}

export interface RunAgentContext {
	streamId: string;
	runId: string;
	mode: RunMode;
	environment: EnvironmentSnapshot;
	messages: AgentMessage[];
	tools: AgentTool<any>[];
	config: AppConfig;
	/** Set by the host when the run answers a message on that channel; picks the scene prompt. */
	scene?: "feishu" | "wechat";
	/** Tools this run may use without another approval; `"*"` allows every tool. */
	approvedTools?: readonly string[] | "*";
	/**
	 * The transcript at the moment a compaction happened, read back by the
	 * worker so `onCompaction` can log the summary the model actually saw.
	 */
	transcript?: AgentMessage[];
	/** The system prompt recorded by the stream's previous run, when there was one. */
	previousSystemPrompt?: string;
	/** Ends the run as cancelled (used when a parked approval times out). */
	cancel?: (reason?: string) => void;
	/**
	 * Messages a person sent while this run was going, for the loop to fold into
	 * the transcript before its next model call. Filled by `submit`; the tool
	 * boundary is where a running kernel agent can take new input.
	 */
	steer(): AgentMessage[];
}

/** What a background run may do with a tool that needs consent. */
export type WorkerApproval = "allow" | "deny" | "timeout";

export interface RunWorkerOptions {
	/**
	 * The config every run uses. A function is read again before each run, which
	 * is how the serve entry lets a provider saved in the console apply to the
	 * next message instead of the next restart.
	 *
	 * A resolver may also *refuse*: returning `undefined` (or throwing) means "no
	 * usable model right now", and the run fails with that message instead of
	 * trying a request nobody answered. `features/config/live.ts` builds one.
	 */
	config: AppConfig | ((context: { streamId: string; runId: string }) => AppConfig | undefined | Promise<AppConfig | undefined>);
	extensions?: ExtensionHost;
	log: StreamLog;
	/**
	 * Whatever the stream says the transcript is, input message included.
	 * Defaults to folding the log — a front end only overrides it to avoid a
	 * second read of data it already has.
	 */
	readState?(streamId: string): Promise<AgentMessage[]>;
	/** Resolves `blob:` references when the transcript is folded from the log. */
	readBlob?: (reference: string) => { data: string; mimeType: string } | undefined;
	resolveEnvironment(streamId: string, mode: RunMode): Promise<EnvironmentSnapshot>;
	/**
	 * Tool catalog of this process; runs only get the ones their snapshot allows.
	 * A function is read again for every run, so tools a front end appends later
	 * (MCP servers connect in the background) are visible without rebuilding.
	 */
	tools?: readonly AgentTool<any>[] | (() => readonly AgentTool<any>[]);
	/**
	 * Defaults to `composeSystemPrompt({scene: "worker"})`: a background run has no
	 * user watching, so the prompt says so instead of letting the model ask.
	 */
	systemPrompt?: string;
	/**
	 * When `systemPrompt` is a fixed string (a caller-supplied override), this
	 * supplies the editable parts (persona, identity) that still change between
	 * runs; called per run.
	 */
	refreshPrompt?: () => { persona?: string; identity?: string } | undefined | Promise<{ persona?: string; identity?: string } | undefined>;
	/**
	 * The skill catalog (names + descriptions, no bodies), read again before each
	 * run so a skill installed while the service is up is visible to the next
	 * message. Returns "" or undefined for "no skills".
	 */
	skills?: () => string | undefined;
	/** Kernel hooks the host assembles (extension gate, permissions, context). */
	hooks?: KernelHooks;
	retries?: number;
	retryDelayMs?: (attempt: number) => number;
	maxConcurrent?: number;
	concurrency?: "serial" | "queue" | "parallel";
	logger?: Logger;
	/** Observes normalised turn events as they are appended (live front ends). */
	onEvent?: (event: AgentRuntimeEvent) => void;
	/**
	 * Asked before a background run executes a tool that needs consent (§9).
	 * Without it such calls are refused; the front end wires this to a human
	 * (HTTP endpoint, CLI prompt, ACP client) through an approval gate.
	 */
	approvals?: (context: RunAgentContext, request: { toolName: string; args: unknown }) => Promise<WorkerApproval>;
	/**
	 * Called once per compaction in a run. A background run's transcript comes
	 * from the stream, so a compaction that the log never hears about is undone
	 * by the next run's fold — this is where a host appends the `compaction`
	 * event.
	 */
	onCompaction?: (
		context: RunAgentContext,
		result: { droppedMessages: number; keptMessages: number; before: number; after: number },
		transcript: AgentMessage[],
	) => void | Promise<void>;
	/** Test seam; the default builds a one-shot kernel agent. */
	createAgent?: (context: RunAgentContext) => WorkerAgent | Promise<WorkerAgent>;
}

/** How one run ended, as the log records it (§4.2). */
export type RunTerminal =
	| { runId: string; status: "settled"; outcome: RunOutcome }
	| { runId: string; status: "failed"; error: string }
	| { runId: string; status: "cancelled"; reason: string };

export interface RunWorker {
	submit(streamId: string, input: RunInput, mode?: RunMode): Promise<SubmitResult>;
	/** Returns false when the run is neither queued nor running. */
	cancel(streamId: string, runId: string): Promise<boolean>;
	/**
	 * Resolves once that run reached a terminal state — including a run that was
	 * superseded or cancelled before it started. Prompt handlers use this instead
	 * of listening for their own events, so they cannot miss an early failure.
	 */
	wait(runId: string): Promise<RunTerminal>;
	/**
	 * Waits until every running and queued run settled. With a `timeoutMs` it
	 * gives up and resolves anyway, listing what was still busy — a shutdown must
	 * not hang on a run that started the shutdown itself.
	 */
	drain(options?: { timeoutMs?: number }): Promise<AbandonedRun[]>;
	active(): ActiveRun[];
}

interface QueuedRun {
	streamId: string;
	runId: string;
	input: RunInput;
	mode: RunMode;
	inputCause: number;
}

interface Running {
	streamId: string;
	runId: string;
	mode: RunMode;
	startedAt: number;
	agent?: WorkerAgent;
	cancelRequested: boolean;
	settled: Promise<void>;
	markSettled: () => void;
	/** Messages to fold into the transcript before the next model call. */
	pending: AgentMessage[];
	/**
	 * `seq` of this run's `run.started`, once the log has it. Everything the run
	 * writes afterwards hangs off it, which is what makes a trace a chain instead
	 * of a list: "this tool call came from that run, which came from that message".
	 */
	startSeq?: number;
	/** `seq` of the `turn_start` currently open, so a tool call points at its turn. */
	turnSeq?: number;
}

const DEFAULT_RETRIES = 2;

function isAgentMessage(value: unknown): value is AgentMessage {
	if (typeof value !== "object" || value === null) return false;
	const role = (value as { role?: unknown }).role;
	return role === "user" || role === "assistant" || role === "toolResult";
}

/** The final assistant of a turn, only when it is worth keeping (§4.3). */
function settledAssistant(runId: string, message: unknown): StreamEventBody | undefined {
	if (!isAgentMessage(message) || message.role !== "assistant") return undefined;
	if (message.content.length === 0 && (message.stopReason === "error" || message.stopReason === "aborted")) return undefined;
	return { type: "run.turn.settled", runId, message };
}

function describeFailure(result: { failed: boolean; errorMessage?: string }): string {
	return result.errorMessage ?? "run failed";
}

function imageBlocks(images: PromptImage[] | undefined): PromptImage[] | undefined {
	return images && images.length > 0 ? images : undefined;
}

export function createRunWorker(options: RunWorkerOptions): RunWorker {
	const logger: Logger = options.logger ?? (() => {});
	const concurrency = options.concurrency ?? "serial";
	const maxConcurrent = Math.max(1, options.maxConcurrent ?? 1);
	const running = new Map<string, Running>();
	const queue: QueuedRun[] = [];
	/** Terminal state per run id, kept after the run finished so `wait()` is race-free. */
	const terminals = new Map<string, RunTerminal>();
	const waiters = new Map<string, { promise: Promise<RunTerminal>; resolve: (terminal: RunTerminal) => void }>();

	const openRun = (runId: string): void => {
		let resolve!: (terminal: RunTerminal) => void;
		const promise = new Promise<RunTerminal>((done) => {
			resolve = done;
		});
		waiters.set(runId, { promise, resolve });
	};

	const settle = (runId: string, terminal: RunTerminal): void => {
		terminals.set(runId, terminal);
		const waiter = waiters.get(runId);
		if (!waiter) return;
		waiters.delete(runId);
		waiter.resolve(terminal);
	};

	const emitEvent = (event: AgentRuntimeEvent): void => {
		try {
			options.extensions?.dispatch(event);
		} catch (error) {
			logger(`extension event handler failed: ${String(error)}`);
		}
		try {
			options.onEvent?.(event);
		} catch (error) {
			logger(`event listener failed: ${String(error)}`);
		}
	};

	const append = async (streamId: string, events: StreamEventInput[]): Promise<AppendedEvents | undefined> => {
		try {
			return await options.log.append(streamId, events);
		} catch (error) {
			logger(`could not append to stream ${streamId}: ${String(error)}`);
			return undefined;
		}
	};

	/**
	 * Tools the run may use: exactly the ones its snapshot names, plus any the
	 * input brought along. Per-run tools bypass the snapshot on purpose — they are
	 * not part of the process catalog and cannot outlive the run that added them.
	 */
	const selectTools = (environment: EnvironmentSnapshot, extra: readonly AgentTool<any>[] = []): AgentTool<any>[] => {
		const allowed = new Set(environment.tools.map((tool) => tool.name));
		const catalog = typeof options.tools === "function" ? options.tools() : options.tools ?? [];
		const selected = catalog.filter((tool) => allowed.has(tool.name));
		const known = new Set(selected.map((tool) => tool.name));
		for (const tool of extra) if (!known.has(tool.name)) selected.push(tool);
		return selected;
	};

	/**
	 * Background runs get a wrapper around the host's hooks: a tool the snapshot
	 * marks as needing consent parks on `approvals` instead of reaching the normal
	 * gate (which expects a live human on the other end).
	 */
	const hooksFor = (context: RunAgentContext): KernelHooks | undefined => {
		const base = options.hooks;
		if (context.mode !== "background") return base;
		const needsApproval = new Set(
			context.environment.tools.filter((tool) => tool.permissionRequired !== false).map((tool) => tool.name),
		);
		return {
			...(base ?? {}),
			async beforeToolCall(call, signal) {
				const toolName = call.toolCall.name;
				// A scheduled task runs headless; the host marked it unrestricted.
				if (context.approvedTools === "*") return undefined;
				// Approved when the task was created: no second approval mid-run.
				if (context.approvedTools?.includes(toolName) === true) return undefined;
				// A task with a plan is a closed whitelist: anything else is refused
				// outright instead of parking on a person who is not watching.
				if (context.approvedTools !== undefined) {
					return { block: true, reason: `"${toolName}" 不在这次定时任务的计划里（创建时批准的工具有：${context.approvedTools.join("、") || "无"}）` };
				}
				if (!needsApproval.has(toolName)) {
					return base?.beforeToolCall !== undefined ? base.beforeToolCall(call, signal) : undefined;
				}
				if (options.approvals === undefined) {
					return { block: true, reason: `background run cannot execute "${toolName}" without approval` };
				}
				const decision = await options.approvals(context, { toolName, args: call.args });
				if (decision === "allow") return undefined;
				if (decision === "timeout") {
					context.cancel?.("approval timeout");
					return { block: true, reason: `approval for "${toolName}" timed out` };
				}
				return { block: true, reason: `"${toolName}" was not approved for a background run` };
			},
		};
	};

	/**
	 * A background run is the same machinery for a timer, a file change and a chat
	 * message, so the scene comes from the context: a message run talks to a person,
	 * anything else runs unattended.
	 */
	const systemPromptFor = (
		context: { scene?: "feishu" | "wechat"; config: AppConfig },
		editable: { persona?: string; identity?: string } = {},
	): string => {
		if (options.systemPrompt !== undefined) return options.systemPrompt;
		const identity = editable.identity ?? context.config.identity;
		const persona = editable.persona ?? context.config.persona;
		const skills = options.skills?.();
		const shared = {
			...(identity !== undefined ? { identity } : {}),
			...(persona !== undefined ? { persona } : {}),
			...(skills !== undefined && skills !== "" ? { skills } : {}),
		};
		if (context.scene === "feishu") return composeSystemPrompt({ scene: "feishu", ...shared });
		if (context.scene === "wechat") return composeSystemPrompt({ scene: "wechat", ...shared });
		return composeSystemPrompt({ scene: "worker", ...shared });
	};

	const defaultAgent = async (context: RunAgentContext): Promise<WorkerAgent> => {
		const base = hooksFor(context);
		const editable = options.refreshPrompt !== undefined ? (await options.refreshPrompt()) ?? {} : {};
		const agentPrompt = systemPromptFor(context, editable);
		let rebuildPending =
			context.previousSystemPrompt !== undefined && context.previousSystemPrompt !== agentPrompt;
		// A compaction replaces the history this run started from, so the log has to
		// learn about it: the next run folds the stream, and an uncompacted stream
		// would hand it the same overflowing transcript again.
		const headerHook =
			base?.beforeProviderHeaders === undefined
				? undefined
				: (headers: Record<string, string>, model: { id: string; api: string }): void =>
						base.beforeProviderHeaders!(headers, model as never);
		const compactor =
			options.onCompaction === undefined
				? undefined
				: createContextCompactor({
						policy: resolveCompactionPolicy({
							contextWindow: context.config.model.contextWindow ?? 128_000,
							maxTokens: context.config.model.maxTokens ?? 8_192,
						}),
						summarize: createSummaryStreamer(
							createStreamFn(
								() => context.config.apiKey,
								context.config.authStyle,
								headerHook,
								() => context.config.requestHeaders,
							),
							context.config.model,
							headerHook,
						),
						log: logger,
						currentSettings: () => agentPrompt,
						onCompact: (result, transcript) => {
							context.transcript = transcript;
							options.onCompaction!(context, result, transcript);
						},
					});
		const hooks: KernelHooks | undefined =
			compactor === undefined
				? base
				: {
						...base,
						transformContext: async (messages) => (base?.transformContext ? await base.transformContext(messages) : messages),
						beforePrompt: () => {
							compactor.beginRun();
							base?.beforePrompt?.();
						},
					};
		if (compactor !== undefined) {
			const inner = hooks!.transformContext;
			hooks!.transformContext = async (messages, signal) => {
				const refined = inner !== undefined ? await inner(messages, signal) : messages;
				if (rebuildPending) {
					rebuildPending = false;
					return compactor.rebuild(refined, signal);
				}
				return compactor.apply(refined, signal);
			};
		}
		const agent = createKernelAgent({
			// Provider request headers follow the background run, not the session:
			// the run's stream id is the conversation the provider sees.
			config:
				context.config.requestHeaders === undefined
					? context.config
					: { ...context.config, requestHeaders: { ...context.config.requestHeaders, sessionId: context.streamId } },
			tools: context.tools,
			systemPrompt: agentPrompt,
			...(hooks !== undefined ? { hooks } : {}),
		});
		agent.state.messages = [...context.messages];
		// Hand the hook a live view: by the time it runs, the model's transcript is
		// the agent's, and that is what the event has to quote.
		context.transcript = agent.state.messages;
		return {
			messages: () => agent.state.messages,
			setMessages: (messages) => {
				agent.state.messages = [...messages];
			},
			proceed: () => agent.continue(),
			steer: (message) => agent.steer(message),
			subscribe: (listener) => agent.subscribe((event) => listener(event)),
			abort: () => agent.abort(),
			systemPrompt: () => agent.state.systemPrompt,
		};
	};

	const runOne = async (run: Running, input: RunInput, inputCause: number): Promise<void> => {
		const { streamId, runId, mode } = run;
		let unsubscribe: (() => void) | undefined;
		try {
			// First, before any event is appended: a run with no usable provider must
			// fail as "did not start", not as "started and then broke". The console
			// keeps serving throughout — that is the whole point of the check.
			const runConfig = typeof options.config === "function" ? await options.config({ streamId, runId }) : options.config;
			if (runConfig === undefined) throw new Error(NO_CONFIG_MESSAGE);
			const environment = await options.resolveEnvironment(streamId, mode);
			const started = await options.log.append(streamId, [{ type: "run.started", runId, inputCause, environment, mode }]);
			// The rest of this run's events point here. Without it a trace can only
			// order events by seq, which is a flat list, not a chain.
			run.startSeq = started.first;
			const events = await options.log.read(streamId);
			const messages =
				options.readState !== undefined
					? await options.readState(streamId)
					: foldTranscript(events, options.readBlob);
			const previousSystemPrompt = lastRunPrompt(events);
			const tools = selectTools(environment, input.extraTools);
			const context: RunAgentContext = {
				streamId,
				runId,
				mode,
				environment,
				messages,
				tools,
				config: runConfig,
				...(previousSystemPrompt !== undefined ? { previousSystemPrompt } : {}),
				...(input.scene !== undefined ? { scene: input.scene } : {}),
				...(input.approvedTools !== undefined ? { approvedTools: input.approvedTools } : {}),
				cancel: (reason) => {
					run.cancelRequested = true;
					logger(`run ${runId} cancelled: ${reason ?? "requested"}`);
					run.agent?.abort();
				},
				steer: () => takePending(),
			};
			const agent = await (options.createAgent ?? defaultAgent)(context);
			run.agent = agent;

			// The prompt is composed per run (persona, scene, date), so this is the
			// only place that knows what the model was actually told. Recorded next
			// to the run so a trace can answer "what did we send it this time?".
			const systemPrompt = agent.systemPrompt?.();
			if (systemPrompt !== undefined && systemPrompt !== "") {
				await append(streamId, [
					{ type: "run.prompt", runId, systemPrompt, ...(run.startSeq !== undefined ? { causeId: run.startSeq } : {}) },
				]);
			}

			// Hands the messages sent while this run was busy to the kernel, once.
			// Everything queued here and not yet consumed goes to the next boundary.
			const takePending = (): AgentMessage[] => run.pending.splice(0, run.pending.length);

			// Lifecycle events are appended as they happen; assistant messages only
			// settle once pi finished them, which keeps "assistant before tool result".
			unsubscribe = agent.subscribe(async (raw) => {
				const event = raw as { type?: unknown; message?: unknown };
				if (event.type === "message_end") {
					const settled = settledAssistant(runId, event.message);
					if (settled) await append(streamId, [{ ...settled, ...(run.turnSeq !== undefined ? { causeId: run.turnSeq } : {}) }]);
					return;
				}
				const normalized = normalizeKernelEvent(raw as Parameters<typeof normalizeKernelEvent>[0]);
				if (!normalized) return;
				emitEvent(normalized);
				// A turn owns the tool calls under it; a tool result points back at the
				// turn that asked for it. Both land on `causeId`, so a trace walks one
				// edge from `run.started` to every leaf without any extra bookkeeping.
				const cause =
					normalized.type === "turn_start"
						? run.startSeq
						: normalized.type === "tool_start" || normalized.type === "tool_end" || normalized.type === "tool_update"
							? (run.turnSeq ?? run.startSeq)
							: undefined;
				const appended = await append(streamId, [cause !== undefined ? { ...normalized, causeId: cause } : normalized]);
				if (normalized.type === "turn_start" && appended !== undefined) run.turnSeq = appended.first;
				if (normalized.type === "turn_end") run.turnSeq = undefined;
			});

			const driver: TurnDriver = {
				messages: () => agent.messages(),
				setMessages: (next) => {
				agent.setMessages(next);
				// The wrapper owns the array it was handed; keep the hook's view current.
				context.transcript = agent.messages();
			},
				prompt: async () => {
				// Hand over what was queued before the turn started, so a kernel that
				// does not drain the queue itself still hears it on this attempt.
				for (const message of takePending()) agent.steer?.(message);
				await agent.proceed();
				// A message folded in while the kernel was finishing lands in the queue
				// just after the loop decides to stop. Continuing once more is what makes
				// "one answer that took the follow-up into account" true instead of
				// "one answer, then a second run nobody asked for". Bounded by the queue
				// itself: each pass consumes it, so an agent that never takes messages
				// cannot spin here.
				for (;;) {
					if (run.cancelRequested) return;
					const waiting = takePending();
					if (waiting.length === 0) return;
					for (const message of waiting) agent.steer?.(message);
					await agent.proceed();
				}
			},
				abort: () => agent.abort(),
			};
			const promptOptions: PromptOptions = {
				...(options.retries !== undefined ? { retries: options.retries } : {}),
				...(options.retryDelayMs !== undefined ? { retryDelayMs: options.retryDelayMs } : {}),
				onRetry: (reason) => {
					void append(streamId, [{ type: "run.failed", runId, error: reason, retryable: true, ...(run.startSeq !== undefined ? { causeId: run.startSeq } : {}) }]);
				},
			};
			const result = await runTurn(driver, input.text, promptOptions, options.retries ?? DEFAULT_RETRIES);
			unsubscribe();
			unsubscribe = undefined;

			await append(streamId, [
				{
					type: "turn_end",
					stopReason: result.stopReason as TurnStopReason,
					usage: result.usage as TurnUsage,
					contextTokens: result.contextTokens,
					failed: result.failed,
					...(result.errorMessage !== undefined ? { errorMessage: result.errorMessage } : {}),
					retries: result.retries,
				},
			]);
			if (result.stopReason === "cancelled" || run.cancelRequested) {
				const reason = run.cancelRequested ? "cancelled" : "interrupted";
				await append(streamId, [{ type: "run.cancelled", runId, reason, ...(run.startSeq !== undefined ? { causeId: run.startSeq } : {}) }]);
				settle(runId, { runId, status: "cancelled", reason });
			} else if (result.failed) {
				const error = describeFailure(result);
				await append(streamId, [{ type: "run.failed", runId, error, retryable: false, ...(run.startSeq !== undefined ? { causeId: run.startSeq } : {}) }]);
				settle(runId, { runId, status: "failed", error });
			} else {
				const outcome: RunOutcome = {
					stopReason: result.stopReason as TurnStopReason,
					usage: result.usage as TurnUsage,
					contextTokens: result.contextTokens,
					retries: result.retries,
				};
				await append(streamId, [{ type: "run.settled", runId, outcome, ...(run.startSeq !== undefined ? { causeId: run.startSeq } : {}) }]);
				settle(runId, { runId, status: "settled", outcome });
			}
		} catch (error) {
			const message = String(error);
			await append(streamId, [{ type: "run.failed", runId, error: message, retryable: false, ...(run.startSeq !== undefined ? { causeId: run.startSeq } : {}) }]);
			settle(runId, { runId, status: "failed", error: message });
		} finally {
			unsubscribe?.();
			running.delete(streamId);
			run.markSettled();
			startNext();
		}
	};

	const start = (queued: QueuedRun): void => {
		let markSettled = (): void => {};
		const settled = new Promise<void>((resolve) => {
			markSettled = resolve;
		});
		const run: Running = {
			streamId: queued.streamId,
			runId: queued.runId,
			mode: queued.mode,
			startedAt: Date.now(),
			cancelRequested: false,
			settled,
			markSettled,
			pending: [],
		};
		running.set(queued.streamId, run);
		void runOne(run, queued.input, queued.inputCause);
	};

	const startNext = (): void => {
		while (queue.length > 0 && running.size < maxConcurrent) {
			const next = queue.find((item) => !running.has(item.streamId));
			if (!next) return;
			queue.splice(queue.indexOf(next), 1);
			start(next);
		}
	};

	const requestCancel = async (streamId: string, runId: string): Promise<void> => {
		const run = running.get(streamId);
		if (!run || run.runId !== runId) return;
		run.cancelRequested = true;
		await append(streamId, [{ type: "run.cancel_requested", runId, by: "user", ...(run.startSeq !== undefined ? { causeId: run.startSeq } : {}) }]);
		run.agent?.abort();
	};

	/**
	 * Fold a message into the run already going on this stream. The input is read
	 * from the log by that run's own loop, which the kernel asks for a new message
	 * before every model call, so nothing has to be pushed at it here — this only
	 * has to make the message visible and wake the loop.
	 */
	const steer = async (streamId: string, run: Running, input: RunInput): Promise<SubmitResult> => {
		const appended = await options.log.append(streamId, [
			{
				type: "user.message",
				text: input.text,
				...(imageBlocks(input.images) ? { images: imageBlocks(input.images) } : {}),
				steerOf: run.runId,
				// It did not start the run, it joined one: the chain says so.
				...(run.startSeq !== undefined ? { causeId: run.startSeq } : {}),
			},
		]);
		const message: AgentMessage = {
			role: "user",
			content: [
				{ type: "text", text: input.text },
				// 途中补发的一句话，模型容易当成第二个问题、把上一轮已经说过的再讲一遍。
				// 这条注记只在本次运行里给模型看，流里记录的仍是原始文本。
				{ type: "text", text: STEER_NOTE },
			],
			timestamp: Date.now(),
		} as AgentMessage;
		run.pending.push(message);
		// A custom kernel (the test seam) need not implement the steering queue;
		// the pending list is what the run's own turn loop reads either way.
		run.agent?.steer?.(message);
		logger(`run ${run.runId}: folded a message sent mid-turn into the answer in flight`);
		return { runId: run.runId, accepted: true, reason: "steered", steered: true };
	};

	const submit = async (streamId: string, input: RunInput, mode: RunMode = "foreground"): Promise<SubmitResult> => {
		if (!isStreamId(streamId)) return { runId: "", accepted: false, reason: "invalid stream id" };
		const busy = running.get(streamId);
		if (busy !== undefined && (input.onBusy ?? "steer") === "steer") return await steer(streamId, busy, input);
		const runId = randomUUID();
		let inputCause: number;
		if (input.append === false) {
			const existing = await options.log.read(streamId);
			inputCause = existing.at(-1)?.seq ?? 0;
		} else {
			const appended = await options.log.append(streamId, [
				{ type: "user.message", text: input.text, ...(imageBlocks(input.images) ? { images: imageBlocks(input.images) } : {}) },
			]);
			inputCause = appended.first;
		}
		openRun(runId);
		const queued: QueuedRun = { streamId, runId, input, mode, inputCause };
		const active = running.get(streamId);
		if (active && concurrency === "serial") {
			void requestCancel(streamId, active.runId);
			queue.push(queued);
			return { runId, accepted: true, reason: "superseded" };
		}
		if (active && concurrency === "queue") {
			queue.push(queued);
			return { runId, accepted: true, reason: "queued" };
		}
		if (!active && running.size >= maxConcurrent) {
			queue.push(queued);
			return { runId, accepted: true, reason: "queued" };
		}
		start(queued);
		return { runId, accepted: true };
	};

	const cancel = async (streamId: string, runId: string): Promise<boolean> => {
		// A queued run never started: drop it and leave a terminal event behind.
		const index = queue.findIndex((item) => item.streamId === streamId && item.runId === runId);
		if (index >= 0) {
			queue.splice(index, 1);
			await append(streamId, [{ type: "run.cancel_requested", runId, by: "user" }]);
			await append(streamId, [{ type: "run.cancelled", runId, reason: "cancelled" }]);
			settle(runId, { runId, status: "cancelled", reason: "cancelled" });
			return true;
		}
		const run = running.get(streamId);
		if (!run || run.runId !== runId) return false;
		await requestCancel(streamId, runId);
		return true;
	};

	const wait = (runId: string): Promise<RunTerminal> => {
		const terminal = terminals.get(runId);
		if (terminal) return Promise.resolve(terminal);
		const waiter = waiters.get(runId);
		if (!waiter) return Promise.reject(new Error(`unknown run: ${runId}`));
		return waiter.promise;
	};

	const drain = async (options: { timeoutMs?: number } = {}): Promise<AbandonedRun[]> => {
		const deadline = options.timeoutMs === undefined ? undefined : Date.now() + options.timeoutMs;
		const expired = (): boolean => deadline !== undefined && Date.now() >= deadline;
		// Races one batch of runs against the remaining budget. A timer that loses
		// the race is cleared so the process can still exit on its own.
		const step = async (): Promise<void> => {
			const settled = [...running.values()].map((run) => run.settled);
			if (settled.length === 0) {
				// Nothing started yet: run whatever is queued, then look again.
				if (queue.length > 0 && !expired()) startNext();
				await Promise.resolve();
				return;
			}
			if (deadline === undefined) {
				await Promise.race(settled);
				return;
			}
			let timer: NodeJS.Timeout | undefined;
			try {
				await Promise.race([
					Promise.race(settled),
					new Promise<void>((resolve) => {
						timer = setTimeout(resolve, Math.max(0, deadline - Date.now()));
						timer.unref?.();
					}),
				]);
			} finally {
				if (timer !== undefined) clearTimeout(timer);
			}
		};
		while ((running.size > 0 || queue.length > 0) && !expired()) await step();
		// Queued runs that never started are not "abandoned in flight": report only
		// what was actually executing, since that is what a log line can explain.
		return [...running.values()].map(({ streamId, runId, mode, startedAt }) => ({ streamId, runId, mode, startedAt }));
	};

	return {
		submit,
		cancel,
		wait,
		drain,
		active: () => [...running.values()].map(({ streamId, runId, mode, startedAt }) => ({ streamId, runId, mode, startedAt })),
	};
}
