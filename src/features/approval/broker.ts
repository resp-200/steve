/**
 * The approval broker: one place where "may I?" waits for an answer.
 *
 * Before this, `serve` answered every permission request with `"cancel"` — the
 * run died with "Permission request was cancelled" and the user never saw a
 * question, which is exactly what "碰到写操作会申请权限，但收不到权限申请" means.
 *
 * A request now becomes a promise that any channel can settle:
 *
 *   - the console (`/admin/api/approvals`) lists the pending ones and answers them
 *   - Feishu / WeChat get a message with three buttons and answer by replying
 *   - if nobody answers within the timeout, the call is denied, not hung
 *
 * Channels subscribe rather than being called one by one: a new channel only has
 * to register a notifier, not to know about the console routes.
 */
import type { Logger } from "../../types.js";
import type { PermissionDecision, PermissionRequest, ToolChangePreview } from "../policy/permissions.js";

/** The three answers a person is offered, in the order the console shows them. */
export type ApprovalChoice = "allow_once" | "allow_always" | "deny";

/** One pending question, as the console and the channels see it. */
export interface PendingApproval {
	id: string;
	/** When it arrived (ms since epoch). */
	createdAt: number;
	/** Which session asked; the channel a notifier needs to answer in the right place. */
	streamId?: string;
	toolName: string;
	/** One-line "what would this do", already rendered for a human. */
	summary: string;
	/** Full diff/preview, when the tool can describe itself. */
	preview?: ToolChangePreview;
	/** The raw arguments, for the console's "details" disclosure. */
	args: unknown;
}

export interface ApprovalAnswer {
	id: string;
	choice: ApprovalChoice;
}

export interface ApprovalBrokerOptions {
	/** How long a request waits before it is denied (default 10 minutes). */
	timeoutMs?: number;
	logger?: Logger;
}

export interface ApprovalBroker {
	/**
	 * Asks. Resolves with the user's answer, or `"deny"` on timeout/disposal —
	 * never hangs, because a hung run looks broken to whoever is using it.
	 */
	ask(request: PermissionRequest, context?: { streamId?: string }): Promise<PermissionDecision>;
	/** Answers a pending request. False when the id is unknown (already answered). */
	answer(answer: ApprovalAnswer): boolean;
	/** Everything still waiting, oldest first. */
	pending(): PendingApproval[];
	/** Fires for every new request; returns an unsubscribe function. */
	subscribe(listener: (approval: PendingApproval) => void): () => void;
	/** Fires when a request is answered or expires, so a channel can edit its card. */
	onSettled(listener: (id: string, choice: ApprovalChoice | "timeout") => void): () => void;
	/** Denies everything still waiting and stops accepting (shutdown). */
	dispose(): void;
}

const DEFAULT_TIMEOUT_MS = 10 * 60_000;

/** A one-line summary that reads like a sentence, not like JSON. */
export function describeRequest(request: PermissionRequest): string {
	if (request.preview?.summary !== undefined && request.preview.summary !== "") return request.preview.summary;
	const args = request.args;
	if (args !== null && typeof args === "object") {
		const record = args as Record<string, unknown>;
		if (typeof record.command === "string" && record.command !== "") return `运行命令：${record.command}`;
		if (typeof record.path === "string" && record.path !== "") return `${request.toolName} ${record.path}`;
	}
	return request.toolName;
}

export function createApprovalBroker(options: ApprovalBrokerOptions = {}): ApprovalBroker {
	const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
	const logger = options.logger ?? (() => {});
	const waiting = new Map<
		string,
		{
			approval: PendingApproval;
			settle: (choice: ApprovalChoice | "timeout") => void;
			timer: NodeJS.Timeout;
		}
	>();
	const listeners = new Set<(approval: PendingApproval) => void>();
	const settledListeners = new Set<(id: string, choice: ApprovalChoice | "timeout") => void>();
	let counter = 0;
	let disposed = false;

	const settle = (id: string, choice: ApprovalChoice | "timeout"): void => {
		const entry = waiting.get(id);
		if (entry === undefined) return;
		clearTimeout(entry.timer);
		waiting.delete(id);
		entry.settle(choice);
		for (const listener of settledListeners) {
			try {
				listener(id, choice);
			} catch (error) {
				logger(`[approval] settled listener failed: ${error instanceof Error ? error.message : String(error)}`);
			}
		}
	};

	return {
		ask(request, context = {}) {
			if (disposed) return Promise.resolve("deny");
			counter += 1;
			const id = `ask-${Date.now().toString(36)}-${counter}`;
			const summary = describeRequest(request);
			const approval: PendingApproval = {
				id,
				createdAt: Date.now(),
				...(context.streamId !== undefined ? { streamId: context.streamId } : {}),
				toolName: request.toolName,
				summary,
				...(request.preview !== undefined ? { preview: request.preview } : {}),
				args: request.args,
			};
			return new Promise<PermissionDecision>((resolve) => {
				const timer = setTimeout(() => {
					logger(`[approval] ${id} (${request.toolName}) timed out after ${Math.round(timeoutMs / 1000)}s; denying`);
					settle(id, "timeout");
				}, timeoutMs);
				timer.unref?.();
				waiting.set(id, {
					approval,
					timer,
					settle: (choice) => {
						if (choice === "timeout") resolve("deny");
						else resolve(choice);
					},
				});
				for (const listener of listeners) {
					try {
						listener(approval);
					} catch (error) {
						// One broken channel must not stop the others from being told.
						logger(`[approval] notifier failed: ${error instanceof Error ? error.message : String(error)}`);
					}
				}
			});
		},
		answer(answer) {
			if (!waiting.has(answer.id)) return false;
			settle(answer.id, answer.choice);
			return true;
		},
		pending() {
			return [...waiting.values()].map((entry) => entry.approval).sort((a, b) => a.createdAt - b.createdAt);
		},
		subscribe(listener) {
			listeners.add(listener);
			return () => listeners.delete(listener);
		},
		onSettled(listener) {
			settledListeners.add(listener);
			return () => settledListeners.delete(listener);
		},
		dispose() {
			disposed = true;
			for (const id of [...waiting.keys()]) settle(id, "deny");
			listeners.clear();
			settledListeners.clear();
		},
	};
}
