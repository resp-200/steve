/**
 * Permission policy: which tool calls need a human's blessing.
 *
 * The policy lives here so every front end shares one implementation. Asking the
 * *user* stays the caller's job (the ACP layer forwards the question to the
 * client), which keeps this module free of transport details.
 */
import type { BeforeToolCallContext, BeforeToolCallResult } from "./contract.js";
import { dirname } from "node:path";
import { commandOf, destructiveReason, insideRoots, isWriteTool, pathArgumentOf, resolveToolPath, type PermissionPolicy } from "./access-policy.js";

/** What the user decided about one tool call. */
export type PermissionDecision = "allow_once" | "allow_always" | "deny" | "cancel";

/**
 * What a pending tool call is about to change, so the user can approve it with
 * their eyes open. Front ends render whatever they can: terminals print `text`,
 * ACP clients get `file` as a real diff.
 */
export interface ToolChangePreview {
	/** One-line summary, e.g. `edit src/app.ts (2 lines)`. */
	summary: string;
	/** Compact diff for terminals and logs. */
	text?: string;
	/** Structured change for clients that render diffs. */
	file?: { path: string; oldText?: string; newText?: string };
}

export interface PermissionRequest {
	toolName: string;
	toolCallId: string;
	args: unknown;
	/** Filled in by the gate when a `describe` callback is configured. */
	preview?: ToolChangePreview;
}

export interface PermissionGateOptions {
	/** `allow` runs everything without asking (`--permissions allow`). */
	mode: "ask" | "allow";
	/**
	 * Tool names that need approval; everything else runs untouched. A function is
	 * evaluated per call, which is how the runtime asks its own tool registry.
	 */
	requires: Iterable<string> | (() => Iterable<string>);
	/** Asks the user, e.g. by sending `session/request_permission` to the client. */
	ask: (request: PermissionRequest) => Promise<PermissionDecision>;
	/**
	 * Optional: summarise what the call is about to change. The result is handed to
	 * `ask` as `request.preview`, so both front ends show the same diff.
	 */
	describe?: (request: PermissionRequest) => Promise<ToolChangePreview | undefined> | ToolChangePreview | undefined;
	/**
	 * What may be touched. Re-read per call, so raising or lowering the level in
	 * the console lands on the next tool call.
	 */
	policy?: () => PermissionPolicy | Promise<PermissionPolicy>;
	/** Directory relative paths resolve against. */
	base?: string;
	logger?: (message: string) => void;
}

/**
 * What the policy says about one call.
 *
 * `refusal` is a hard no with a reason the model can read; `ask` escalates to the
 * permission request even for a tool that did not declare `permission: "ask"` —
 * a write outside the workspace, which is exactly what the approval flow is for.
 */
function classify(
	policy: PermissionPolicy,
	toolName: string,
	args: unknown,
	base: string,
): { refusal?: string; ask: boolean; known: boolean } {
	// `known` says the policy had enough information to decide (a path it could
	// place), so the caller must not fall back to the tool's own declaration.
	const command = commandOf(toolName, args);
	const write = isWriteTool(toolName) || command !== undefined;
	if (policy.level === "readonly" && write) {
		return {
			refusal: "Refused: the permission level is read-only, so nothing may be changed. Ask the user to raise it in the console.",
			ask: false,
			known: true,
		};
	}
	if (policy.level === "full") return { ask: false, known: true };

	const target = pathArgumentOf(toolName, args);
	if (target === undefined) return { ask: false, known: false };
	const resolved = resolveToolPath(base, target);
	if (insideRoots(policy.roots, resolved)) return { ask: false, known: true };
	// Reads outside the workspace are fine (reading is how the model decides
	// whether it wants to write there); writes are not, and they ask.
	return { ask: write, known: true };
}

/**
 * What "always allow this kind" remembers.
 *
 * Not the tool name: a user who allowed one write to `~/notes` has not allowed
 * every future `run_command`. The key is the tool plus the directory it would
 * touch, so "same kind of change, same place" is what gets remembered.
 */
function requestKey(toolName: string, args: unknown, base: string): string {
	const target = pathArgumentOf(toolName, args);
	if (target === undefined) return toolName;
	const resolved = resolveToolPath(base, target);
	return `${toolName}:${dirname(resolved)}`;
}

export type PermissionHook = (context: BeforeToolCallContext, signal?: AbortSignal) => Promise<BeforeToolCallResult | undefined>;

/**
 * Builds the `beforeToolCall` hook: a denial becomes `{ block: true }`, which pi
 * turns into an error tool result the model can read and react to.
 *
 * One gate belongs to one session, so "always allow" never leaks across sessions.
 */
export function createPermissionGate(options: PermissionGateOptions): PermissionHook {
	const alwaysAllowed = new Set<string>();
	const requiredNames = (): Set<string> =>
		new Set(typeof options.requires === "function" ? options.requires() : options.requires);

	return async ({ toolCall, args }) => {
		// Destructive commands are refused before anything else: not a permission
		// question, and `--permissions allow` must not be a way around it. A level
		// called "full" that can still say no to wiping the disk is the point.
		const command = commandOf(toolCall.name, args);
		if (command !== undefined) {
			const reason = destructiveReason(command);
			if (reason !== undefined) {
				options.logger?.(`[permission] refused ${toolCall.name}: ${reason}`);
				return { block: true, reason: `Refused: this command ${reason}. It is blocked at every permission level.` };
			}
		}

		// The level decides what happens before the declared-permission question is
		// even asked: read-only refuses writes outright, and a write outside the
		// workspace is elevated into a permission request regardless of what the
		// tool declared (that is the case the chat channels exist to answer).
		const policy = await options.policy?.();
		const verdict: { ask: boolean; refusal?: string; known: boolean } =
			policy === undefined
				? { ask: false, known: false }
				: classify(policy, toolCall.name, args, options.base ?? process.cwd());
		if (verdict.refusal !== undefined) {
			options.logger?.(`[permission] refused ${toolCall.name}: ${verdict.refusal}`);
			return { block: true, reason: verdict.refusal };
		}

		if (options.mode === "allow") return undefined;
		const key = requestKey(toolCall.name, args, options.base ?? process.cwd());
		// `classify` answers for everything the policy can judge: a write inside the
		// configured directories is allowed even though the tool declares itself as
		// needing approval — that declaration is the "outside the workspace" case,
		// and the policy is what decides where the workspace ends. Only calls with
		// no path to judge (a command, an unknown tool) fall back to the declaration.
		if (verdict.ask) {
			if (alwaysAllowed.has(key)) return undefined;
		} else if (verdict.known || !requiredNames().has(toolCall.name) || alwaysAllowed.has(key)) {
			return undefined;
		}

		const request: PermissionRequest = { toolName: toolCall.name, toolCallId: toolCall.id, args };
		if (options.describe) {
			try {
				const preview = await options.describe(request);
				if (preview) request.preview = preview;
			} catch (error) {
				// A preview is a courtesy: a failure must not block the permission flow.
				const message = error instanceof Error ? error.message : String(error);
				request.preview = { summary: `${toolCall.name} (preview unavailable: ${message})` };
			}
		}

		let decision: PermissionDecision;
		try {
			decision = await options.ask(request);
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			return { block: true, reason: `Could not ask for permission: ${message}` };
		}

		switch (decision) {
			case "allow_once":
				return undefined;
			case "allow_always":
				// "允许此类，以后不再询问" is remembered per request shape, not per tool
				// name: allowing one outside write must not silently allow every later
				// `rm` the model decides to run.
				alwaysAllowed.add(key);
				return undefined;
			case "cancel":
				return { block: true, reason: "Permission request was cancelled." };
			default:
				return { block: true, reason: "The user denied permission for this tool call." };
		}
	};
}
