/**
 * Turn a stream's event log into the shape a person can read: one request, the
 * runs it caused, the turns inside them, and the calls inside those —
 * with the arguments that went in and the output that came back.
 *
 * A trace is a *reading* of the log, not a second source of truth. Everything
 * here is derived from `StreamEvent`s that were already being written; nothing
 * in this module changes what a run does, and deleting it would lose no data.
 *
 * Two things make the chain walkable:
 *
 * - Every event the worker writes carries `causeId`, pointing at the event that
 *   produced it: a run points at the message that started it, a turn and the
 *   events inside it point at the run, a tool result points at its turn.
 * - The log carries `ts`, so a duration is a subtraction, not a second field to
 *   keep in sync.
 *
 * Old streams have neither the edges nor, for some events, anything to hang off
 * (they were written before the worker set `causeId`), so children missing an
 * edge are attached to the run that was open when their `seq` fell, which is the
 * best reconstruction the data supports.
 */
import type { RunMode, StreamEvent, TurnStopReason, TurnUsage } from "../events.js";
import { truncateText } from "./projection.js";

/** What a tool call did, in the terms a reader asks about it. */
export interface TraceToolCall {
	id: string;
	name: string;
	/** Arguments as they were passed. Redaction happens before a trace is shown. */
	args?: unknown;
	/** Presentation kind the tool declared (`exec`, `edit`, a card…), when known. */
	kind?: string;
	title?: string;
	startedAt: number;
	/** `startedAt` to the end, or to the moment the trace was read if still running. */
	durationMs?: number;
	status: "running" | "ok" | "failed";
	/** What the tool returned, cut to a readable size. */
	output?: string;
	error?: boolean;
	/** The tool's structured details (diff, list…), when it reported any. */
	details?: unknown;
	/** Events that arrived while the call was in flight (`tool_update`). */
	updates: number;
}

export interface TraceTurn {
	startedAt: number;
	durationMs?: number;
	stopReason?: TurnStopReason;
	usage?: TurnUsage;
	contextTokens?: number;
	failed?: boolean;
	errorMessage?: string;
	retries?: number;
	/** How many times the model had to be asked again before this turn settled. */
	tools: TraceToolCall[];
	/** The assistant text this turn produced, when it produced any. */
	text?: string;
}

export interface TraceRun {
	runId: string;
	mode: RunMode;
	startedAt: number;
	durationMs?: number;
	/** Terminal state; `running` when the run had not settled by the time of reading. */
	status: "running" | "settled" | "failed" | "cancelled";
	stopReason?: TurnStopReason;
	error?: string;
	usage?: TurnUsage;
	contextTokens?: number;
	turns: TraceTurn[];
	/** Sequence of the event that started it — the message, usually. */
	inputSeq?: number;
}

export interface TraceRequest {
	seq: number;
	at: number;
	/** The person's words, or a one-line description of a trigger. */
	text: string;
	/** Present when this message was folded into a run already going. */
	steerOf?: string;
	runs: TraceRun[];
}

export interface TraceCompaction {
	at: number;
	droppedMessages: number;
	keptMessages: number;
	beforeTokens: number;
	afterTokens: number;
}

export interface TraceSummary {
	/** What the reader came for: one line about what the request asked. */
	turns: number;
	toolCalls: number;
	durationMs?: number;
	failedTools: number;
}

export interface Trace {
	streamId: string;
	fromSeq: number;
	toSeq: number;
	requests: TraceRequest[];
	/** Runs nobody asked for by message (triggers, API runs). */
	background: TraceRun[];
	compactions: TraceCompaction[];
	summary: TraceSummary;
}

/** A trigger fired by the scheduler arrives as this, not as a person's words. */
function requestText(event: StreamEvent): string | undefined {
	if (event.type === "user.message") {
		const steerOf = typeof event.steerOf === "string" ? event.steerOf : undefined;
		return steerOf === undefined ? event.text : `${event.text}（补充）`;
	}
	if (event.type === "trigger.fired") {
		const trigger = typeof event.trigger === "string" ? event.trigger : "trigger";
		return `触发器 ${trigger} 触发`;
	}
	return undefined;
}

const callerOf = (event: StreamEvent): number | undefined => (typeof event.causeId === "number" ? event.causeId : undefined);

/**
 * Build the readable form of a stream slice.
 *
 * `fromSeq`/`limit` follow the same paging as the log: the console reads the
 * tail of a long stream, not the whole thing.
 */
export function buildTrace(events: readonly StreamEvent[], options: { now?: number; outputChars?: number; textChars?: number } = {}): Trace {
	const now = options.now ?? Date.now();
	const outputChars = options.outputChars ?? 4_000;
	const textChars = options.textChars ?? 4_000;

	const requests: TraceRequest[] = [];
	const background: TraceRun[] = [];
	const runs = new Map<string, TraceRun>();
	const runsBySeq = new Map<number, TraceRun>();
	const compactions: TraceCompaction[] = [];
	let openRun: TraceRun | undefined;
	let openTurn: TraceTurn | undefined;
	const toolsInFlight = new Map<string, TraceToolCall>();
	let textBuffer = "";

	const streamId = events[0]?.streamId ?? "";
	const fromSeq = events[0]?.seq ?? 0;
	const toSeq = events.at(-1)?.seq ?? 0;

	const finishTurn = (at: number): void => {
		if (openTurn === undefined) return;
		openTurn.durationMs = openTurn.durationMs ?? Math.max(0, at - openTurn.startedAt);
		if (textBuffer !== "") openTurn.text = truncateText(textBuffer.trim(), textChars);
		openTurn = undefined;
		textBuffer = "";
	};

	const finishRun = (at: number): void => {
		if (openRun === undefined) return;
		finishTurn(at);
		openRun.durationMs = openRun.durationMs ?? Math.max(0, at - openRun.startedAt);
		openRun = undefined;
	};

	/** Best effort for events written before the worker set `causeId`. */
	const runForEvent = (event: StreamEvent): TraceRun | undefined => {
		const cause = callerOf(event);
		if (cause !== undefined) {
			const byCause = runsBySeq.get(cause);
			if (byCause !== undefined) return byCause;
		}
		return openRun;
	};

	for (const event of events) {
		switch (event.type) {
			case "user.message": {
				const text = requestText(event) ?? "";
				const steerOf = typeof event.steerOf === "string" ? event.steerOf : undefined;
				// A folded message joins the request that is already open instead of
				// starting one: that is exactly the shape the user asked for.
				const owner = steerOf === undefined ? undefined : requests.find((item) => item.runs.some((run) => run.runId === steerOf));
				if (owner !== undefined) {
					owner.text = `${owner.text}\n${text}`;
					break;
				}
				requests.push({ seq: event.seq, at: event.ts, text, ...(steerOf !== undefined ? { steerOf } : {}), runs: [] });
				break;
			}
			case "stream.created":
				break;
			case "trigger.fired": {
				const text = requestText(event);
				if (text !== undefined) requests.push({ seq: event.seq, at: event.ts, text, runs: [] });
				break;
			}
			case "run.started": {
				finishRun(event.ts);
				const cause = callerOf(event) ?? (typeof event.inputCause === "number" ? event.inputCause : undefined);
				const run: TraceRun = {
					runId: String(event.runId ?? ""),
					mode: (event.mode as RunMode | undefined) ?? "foreground",
					startedAt: event.ts,
					status: "running",
					turns: [],
					...(cause !== undefined ? { inputSeq: cause } : {}),
				};
				runs.set(run.runId, run);
				runsBySeq.set(event.seq, run);
				const request = cause === undefined ? undefined : requests.find((item) => item.seq === cause);
				if (request !== undefined) request.runs.push(run);
				else background.push(run);
				openRun = run;
				openTurn = undefined;
				textBuffer = "";
				break;
			}
			case "turn_start": {
				const run = runForEvent(event);
				if (run === undefined) break;
				finishTurn(event.ts);
				openRun = run;
				openTurn = { startedAt: event.ts, tools: [] };
				run.turns.push(openTurn);
				textBuffer = "";
				toolsInFlight.clear();
				break;
			}
			case "text_delta": {
				if (typeof event.text === "string") textBuffer += event.text;
				break;
			}
			case "thinking_delta":
				break;
			case "tool_start": {
				const run = runForEvent(event);
				if (run === undefined) break;
				const turn = openTurn ?? lastTurn(run);
				if (turn === undefined) break;
				const call: TraceToolCall = {
					id: String(event.id ?? ""),
					name: String(event.name ?? ""),
					...(event.args !== undefined ? { args: event.args } : {}),
					startedAt: event.ts,
					status: "running",
					updates: 0,
				};
				turn.tools.push(call);
				toolsInFlight.set(call.id, call);
				break;
			}
			case "tool_update": {
				const call = toolsInFlight.get(String(event.id ?? ""));
				if (call !== undefined) call.updates += 1;
				break;
			}
			case "tool_end": {
				const call = toolsInFlight.get(String(event.id ?? ""));
				if (call === undefined) break;
				call.durationMs = Math.max(0, event.ts - call.startedAt);
				call.status = event.isError === true ? "failed" : "ok";
				call.error = event.isError === true;
				if (typeof event.text === "string" && event.text !== "") call.output = truncateText(event.text, outputChars);
				if (event.details !== undefined) call.details = event.details;
				toolsInFlight.delete(call.id);
				break;
			}
			case "turn_end": {
				const run = runForEvent(event);
				const turn = openTurn ?? (run !== undefined ? lastTurn(run) : undefined);
				if (turn === undefined) break;
				finishTurn(event.ts);
				turn.durationMs = Math.max(0, event.ts - turn.startedAt);
				if (typeof event.stopReason === "string") turn.stopReason = event.stopReason as TurnStopReason;
				if (event.usage !== undefined) turn.usage = event.usage as TurnUsage;
				if (typeof event.contextTokens === "number") turn.contextTokens = event.contextTokens;
				if (event.failed === true) turn.failed = true;
				if (typeof event.errorMessage === "string") turn.errorMessage = event.errorMessage;
				if (typeof event.retries === "number") turn.retries = event.retries;
				break;
			}
			case "run.turn.settled": {
				// Already counted through `turn_end`; the assistant text is what the
				// person saw, and `turn_end` does not carry it.
				break;
			}
			case "run.settled": {
				const run = runs.get(String(event.runId ?? "")) ?? openRun;
				if (run === undefined) break;
				finishRun(event.ts);
				run.status = "settled";
				const outcome = event.outcome as
					| { stopReason?: TurnStopReason; usage?: TurnUsage; contextTokens?: number }
					| undefined;
				if (outcome?.stopReason !== undefined) run.stopReason = outcome.stopReason;
				if (outcome?.usage !== undefined) run.usage = outcome.usage;
				if (outcome?.contextTokens !== undefined) run.contextTokens = outcome.contextTokens;
				break;
			}
			case "run.failed": {
				const run = runs.get(String(event.runId ?? "")) ?? openRun;
				if (run === undefined) break;
				finishRun(event.ts);
				// A retryable failure is not the end: the turn is asked again inside
				// the same run, so the run stays open unless it was the final one.
				if (event.retryable === true) break;
				run.status = "failed";
				if (typeof event.error === "string") run.error = event.error;
				break;
			}
			case "run.cancelled": {
				const run = runs.get(String(event.runId ?? "")) ?? openRun;
				if (run === undefined) break;
				finishRun(event.ts);
				run.status = "cancelled";
				openRun = undefined;
				break;
			}
			case "compaction": {
				compactions.push({
					at: event.ts,
					droppedMessages: typeof event.droppedMessages === "number" ? event.droppedMessages : 0,
					keptMessages: typeof event.keptMessages === "number" ? event.keptMessages : 0,
					beforeTokens: typeof event.beforeTokens === "number" ? event.beforeTokens : 0,
					afterTokens: typeof event.afterTokens === "number" ? event.afterTokens : 0,
				});
				break;
			}
			default:
				break;
		}
	}

	// The stream may end mid-run (a trace read while it is still going): say
	// "still running" instead of a zero duration, which would read as instant.
	finishTurn(now);
	if (openRun !== undefined) openRun.durationMs = Math.max(0, now - openRun.startedAt);

	let toolCalls = 0;
	let failedTools = 0;
	let lastAt = 0;
	for (const request of [...requests.flatMap((item) => item.runs), ...background]) {
		for (const turn of request.turns) {
			toolCalls += turn.tools.length;
			for (const tool of turn.tools) if (tool.status === "failed") failedTools += 1;
		}
		lastAt = Math.max(lastAt, request.startedAt + (request.durationMs ?? 0));
	}
	const firstAt = requests[0]?.at ?? background[0]?.startedAt ?? 0;

	return {
		streamId,
		fromSeq,
		toSeq,
		requests,
		background,
		compactions,
		summary: {
			turns: requests.reduce((total, request) => total + request.runs.reduce((sum, run) => sum + run.turns.length, 0), 0) +
				background.reduce((sum, run) => sum + run.turns.length, 0),
			toolCalls,
			failedTools,
			...(firstAt > 0 ? { durationMs: Math.max(0, lastAt - firstAt) } : {}),
		},
	};
}

function lastTurn(run: TraceRun): TraceTurn | undefined {
	return run.turns.at(-1);
}

/** One line about a trace, for a list next to the stream. */
export function describeTrace(trace: Trace): string {
	const parts = [`${trace.requests.length} 条请求`];
	if (trace.background.length > 0) parts.push(`${trace.background.length} 次后台运行`);
	parts.push(`${trace.summary.turns} 轮`);
	parts.push(`${trace.summary.toolCalls} 次工具调用`);
	if (trace.summary.failedTools > 0) parts.push(`${trace.summary.failedTools} 次失败`);
	return parts.join(" · ");
}

/**
 * Fields never worth showing, whatever the caller asked for: a trace is a
 * debugging view of what the agent did, not a place to read a person's secrets
 * back out of a tool call.
 */
const SECRET_KEY = /^(api[_-]?key|apikey|token|access[_-]?token|secret|password|passwd|authorization|cookie|session[_-]?key)$/i;

const MASK = "***";

/**
 * Replace the values of secret-looking keys, anywhere in a tool's arguments.
 *
 * Redaction is applied to the *values*, not the keys, so the shape of a call
 * stays visible: "it passed `{token: "***"}`" tells you what happened without
 * telling you the token.
 */
export function redactSecrets(value: unknown, depth = 0): unknown {
	if (depth > 8 || value === null || typeof value !== "object") return value;
	if (Array.isArray(value)) return value.map((item) => redactSecrets(item, depth + 1));
	const out: Record<string, unknown> = {};
	for (const [key, inner] of Object.entries(value as Record<string, unknown>)) {
		if (SECRET_KEY.test(key) && typeof inner === "string" && inner !== "") {
			out[key] = MASK;
			continue;
		}
		out[key] = redactSecrets(inner, depth + 1);
	}
	return out;
}
