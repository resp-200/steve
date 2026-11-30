/**
 * Delivers a permission request to wherever the user actually is.
 *
 * The broker parks the call until someone answers; this is the "someone" part.
 * Three channels, one shape:
 *
 *   - the console gets it for free (`/admin/api/approvals` polls the broker)
 *   - Feishu gets a message quoting the request, and the reply is parsed
 *   - WeChat gets the same text, and the reply is parsed
 *
 * Chat channels get *text with numbered options* rather than cards: a card needs
 * the app to implement `card.action.trigger`, which the long connection does not
 * route to us, and a card whose buttons do nothing is worse than plain text that
 * works. The reply parser accepts the number and the words, so "1" and "允许"
 * both work.
 *
 * Nothing here is allowed to block the agent: a channel that fails to deliver is
 * logged and the request stays answerable from the console.
 */
import type { ApprovalBroker, ApprovalChoice, PendingApproval } from "./approval-broker.js";
import type { Logger } from "../types.js";

/** One channel's "tell the user something" function. */
export interface ApprovalChannel {
	name: string;
	/**
	 * Sends the request to the people this channel talks to, and returns the
	 * conversation keys it reached. Those keys are what a later reply is matched
	 * back against, so the channel — which alone knows where it sent things —
	 * decides them.
	 */
	notify(approval: PendingApproval, text: string): Promise<string[]>;
}

/** The text sent to a chat channel, options and all. */
export function approvalMessage(approval: PendingApproval): string {
	const lines = [
		"Steve 需要你确认一个操作：",
		"",
		approval.summary,
		"",
		"回复选项：",
		"1. 允许这一次",
		"2. 不允许",
		"3. 允许这类操作，以后不再问",
		"",
		`（${Math.round(10)} 分钟内不回复会自动拒绝；也能在控制台「权限申请」里处理）`,
	];
	return lines.join("\n");
}

/** How long the text says before it expires. */
const TIMEOUT_MINUTES = 10;

/**
 * Reads a reply as an answer.
 *
 * Deliberately liberal: people reply "1", "允许", "1 允许", "可以", "不行". When a
 * reply is not an answer at all the function returns undefined so the channel can
 * treat it as an ordinary message instead of silently eating it.
 */
export function parseApprovalReply(text: string): ApprovalChoice | undefined {
	const normalized = text.trim().toLowerCase().replace(/[。．.!！,，、\s]+$/u, "");
	if (normalized === "") return undefined;
	if (/^(1|1[.:、)]?|允许|同意|可以|ok|yes|y|allow)$/u.test(normalized)) return "allow_once";
	if (/^(2|2[.:、)]?|不允许|不行|拒绝|不要|否|no|n|deny)$/u.test(normalized)) return "deny";
	if (/^(3|3[.:、)]?|允许这类|以后都允许|总是允许|always)$/u.test(normalized)) return "allow_always";
	// "1 允许这一次" and "3、以后不再问" as one line: the leading number decides.
	const leading = /^([123])\b/u.exec(normalized);
	if (leading !== null) {
		return leading[1] === "1" ? "allow_once" : leading[1] === "2" ? "deny" : "allow_always";
	}
	return undefined;
}

export interface ChannelNotifierOptions {
	broker: ApprovalBroker;
	logger: Logger;
	/** Channels to notify; each is independent, one failing does not stop the others. */
	channels: ApprovalChannel[];
	/** Where "which request was this chat told about" is remembered. */
	routes: ApprovalRoutes;
}

export interface ChannelNotifier {
	/** Stops forwarding new requests. Pending ones stay answerable from the console. */
	stop(): void;
}

/**
 * Forwards every new request to each channel and remembers which message was
 * about which request, so a reply of "1" in a chat can be tied back to it.
 *
 * The mapping is per channel and per conversation key (Feishu chat id, WeChat user
 * id): two chats asking at once must not have their answers mixed up, which is a
 * bug you only notice when someone approves the wrong write.
 */
export function createChannelNotifier(options: ChannelNotifierOptions): ChannelNotifier {
	const logger = options.logger;
	const unsubscribe = options.broker.subscribe((approval) => {
		const text = approvalMessage(approval);
		for (const channel of options.channels) {
			void channel
				.notify(approval, text)
				.then((keys) => {
					// Remembered only after it actually reached the user: a chat that never
					// saw the question must not have a stray "1" answer it.
					for (const key of keys) options.routes.remember(channel.name, key, approval.id);
					logger(`[approval] ${channel.name} told ${keys.length} conversation(s) about ${approval.id}`);
				})
				.catch((error: unknown) => {
					// The console always has it; a chat channel being down only means the
					// user answers somewhere else.
					logger(`[approval] ${channel.name} could not deliver ${approval.id}: ${error instanceof Error ? error.message : String(error)}`);
				});
		}
	});

	return {
		stop() {
			unsubscribe();
		},
	};
}

/**
 * Remembers "the last approval sent to this chat", per channel.
 *
 * A reply has no id of its own, so the newest request per conversation is the one
 * a bare "1" answers. Older unanswered requests stay reachable from the console.
 */
export class ApprovalRoutes {
	private readonly routes = new Map<string, Map<string, string>>();

	remember(channel: string, key: string, approvalId: string): void {
		let map = this.routes.get(channel);
		if (map === undefined) {
			map = new Map();
			this.routes.set(channel, map);
		}
		map.set(key, approvalId);
	}

	take(channel: string, key: string): string | undefined {
		const map = this.routes.get(channel);
		if (map === undefined) return undefined;
		const id = map.get(key);
		if (id !== undefined) map.delete(key);
		return id;
	}

	peek(channel: string, key: string): string | undefined {
		return this.routes.get(channel)?.get(key);
	}
}

/** The timeout line, so the text and the broker agree on one number. */
export function approvalTimeoutMinutes(): number {
	return TIMEOUT_MINUTES;
}
