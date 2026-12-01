/**
 * Where a reminder's answer goes.
 *
 * A scheduled run produces text on a stream. Nobody watches a stream — the person
 * who asked for the reminder is in a chat, or in the console. This module is the
 * one place that knows how to put text back in front of them, so the engine does
 * not have to grow a switch for every channel.
 *
 * Deliverers are registered by the entry point, which owns the clients:
 *
 *   - `feishu`  — the bot's own send, addressed to the chat that asked;
 *   - `wechat`  — ClawBot, which needs the context token of that conversation;
 *   - `console` — the reminder stays on its stream; the console already lists
 *                 the stream, so nothing has to be pushed.
 *
 * The chattiness is deliberate: a reminder that cannot be delivered must say
 * why (a chat that was never written to, a token that expired), because "到点了
 *但没有通知" is exactly the bug this feature exists to fix.
 */
import type { Reminder, ReminderChannel } from "./schedule.js";

/** Delivers one message to one conversation. Throws when it cannot. */
export type ReminderDeliverer = (delivery: { key: string; contextToken?: string }, text: string) => Promise<void>;

export interface ReminderDeliveryResult {
	delivered: boolean;
	channel: ReminderChannel;
	/** Human-readable outcome, logged and shown next to the reminder. */
	detail: string;
}

export interface ReminderDeliverers {
	feishu?: ReminderDeliverer;
	wechat?: ReminderDeliverer;
}

/**
 * The message body that goes out.
 *
 * The first line is the reminder itself, and it has to be: a chat client shows
 * the notification line, and "⏰ 提醒" alone tells the reader nothing.
 */
export function reminderMessage(reminder: Reminder, body: string): string {
	const trimmed = body.trim();
	if (trimmed === "") return `⏰ ${reminder.prompt}`;
	return trimmed.startsWith("⏰") ? trimmed : `⏰ ${trimmed}`;
}

/**
 * Sends one reminder's answer, or explains why it could not be sent.
 *
 * Never throws: a delivery problem is a fact to record on the reminder
 * (`lastError`), not an error that should take down the run that produced it.
 */
export async function deliverReminder(
	reminder: Reminder,
	body: string,
	deliverers: ReminderDeliverers,
): Promise<ReminderDeliveryResult> {
	const text = reminderMessage(reminder, body);
	const { channel, key, contextToken } = reminder.deliverTo;
	if (channel === "console" || channel === "local") {
		// The answer is already in the stream the console lists.
		return { delivered: true, channel, detail: `kept on stream ${key}` };
	}
	const deliverer = deliverers[channel];
	if (deliverer === undefined) {
		return { delivered: false, channel, detail: `${channel} is not receiving messages right now (no login or the channel is off)` };
	}
	try {
		await deliverer({ key, ...(contextToken !== undefined ? { contextToken } : {}) }, text);
		return { delivered: true, channel, detail: `sent to ${channel} ${key}` };
	} catch (error) {
		return { delivered: false, channel, detail: `${channel} ${key}: ${error instanceof Error ? error.message : String(error)}` };
	}
}
