/**
 * Built-in plugin: reminders, the thing a personal agent is asked for most.
 *
 * Three tools and one command, all backed by `~/.steve/reminders.json`:
 *
 *   - `schedule_reminder` — "提醒我十分钟后给妈妈打电话", "每天早上九点报天气";
 *   - `list_reminders`    — what is armed, and when it will fire;
 *   - `cancel_reminder`   — drop one by name.
 *
 * Why the file and not `.steve/watch.json`: the console reads reminders from
 * `~/.steve/reminders.json` too, so what the model sets up is what the person
 * sees in 「定时任务」. The two used to be different files, which is why the page
 * stayed empty.
 *
 * The entry point watches the same file and re-arms the trigger engine on every
 * change, so a reminder set here fires without a restart — and so does one typed
 * into the console.
 */
import { Type } from "../../features/contract.js";
import {
	addReminder,
	describeReminder,
	describeReminders,
	localTimezone,
	parseReminderInput,
	readReminders,
	reminderCounts,
	removeReminder,
	type Reminder,
} from "../../features/reminder/schedule.js";
import type { AnnotatedTool } from "../../features/tools/annotations.js";
import type { ExtensionAPI } from "../api.js";

const trim = (value: unknown): string | undefined => (typeof value === "string" && value.trim() !== "" ? value.trim() : undefined);

const scheduleParameters = Type.Object({
	prompt: Type.String({ description: "到点要做的事，用用户的原话或一句能独立看懂的话，例如「给妈妈打电话」" }),
	in: Type.Optional(Type.String({ description: "多久以后，例如 20m、2h、1d。和 at 二选一。" })),
	at: Type.Optional(Type.String({ description: "具体时间，本地时区，例如 2026-12-01 18:30。和 in 二选一。" })),
	cron: Type.Optional(Type.String({ description: "重复提醒用 5 段 cron（分 时 日 月 周），例如「0 9 * * *」表示每天九点。填了它就不用 in/at。" })),
	timezone: Type.Optional(Type.String({ description: "IANA 时区，例如 Asia/Shanghai；不填用这台机器的时区。" })),
	name: Type.Optional(Type.String({ description: "给这条提醒起个名字，方便以后取消；不填会自动生成。" })),
	plan: Type.Optional(
		Type.Array(Type.String(), {
			description:
				"到点要用的工具名（例如 write、edit、run_command）。创建时一次批准，执行期间不再弹审批；不填就只能读和回答。",
		}),
	),
	deliver: Type.Optional(
		Type.String({
			description:
				"surface：执行完把结果推回当前聊天；none：静默执行，只把执行记录和处理范围留在后台「定时任务」里。不填时：当前对话有渠道就 surface，没有就 none。",
		}),
	),
});

const cancelParameters = Type.Object({
	name: Type.String({ description: "要取消的提醒名，取自 list_reminders 的结果" }),
});

/** Shared with the entry point's console routes, so both report the same way. */
export function reminderLine(reminder: Reminder): string {
	return describeReminder(reminder);
}

export function scheduleReminderTool(pi: ExtensionAPI): AnnotatedTool<any> {
	const tool: AnnotatedTool<any> = {
		name: "schedule_reminder",
		label: "Schedule reminder",
		description:
			"安排一条定时任务（到点自动跑一次）。用户说「过一会儿/明天/每天…提醒我…」时用它，不要用文字答应下来。" +
			"两种收尾：deliver=surface 把结果推回当前聊天；deliver=none 静默执行，后台「定时任务」里能看到执行记录和处理范围。" +
			"定时任务执行时所有工具都可用、不会弹审批；plan 只是记录这次任务预期用哪些工具。一次性提醒传 in 或 at，重复任务传 cron。",
		metadata: { kind: "other", title: "安排提醒" },
		parameters: scheduleParameters,
		execute: async (_toolCallId: string, params: unknown) => {
			const args = params as {
				prompt?: unknown;
				in?: unknown;
				at?: unknown;
				cron?: unknown;
				timezone?: unknown;
				name?: unknown;
				plan?: unknown;
				deliver?: unknown;
			};
			// Answer where the question was asked: the front end marks the conversation
			// it is serving, so a reminder set in Feishu goes back to Feishu.
			const route = pi.ctx.session.delivery;
			const deliver = trim(args.deliver);
			const wantsSurface = deliver !== "none";
			const plan = Array.isArray(args.plan) ? args.plan.filter((entry): entry is string => typeof entry === "string") : undefined;
			const parsed = parseReminderInput({
				...(route !== undefined && wantsSurface ? { deliverTo: route } : {}),
				...(plan !== undefined ? { plan } : {}),
				prompt: trim(args.prompt) ?? "",
				...(trim(args.in) !== undefined ? { in: trim(args.in) as string } : {}),
				...(trim(args.at) !== undefined ? { at: trim(args.at) as string } : {}),
				...(trim(args.cron) !== undefined ? { cron: trim(args.cron) as string } : {}),
				...(trim(args.timezone) !== undefined ? { timezone: trim(args.timezone) as string } : {}),
				...(trim(args.name) !== undefined ? { name: trim(args.name) as string } : {}),
			});
			// Failures are thrown, not returned: pi treats a returned result as
			// success, and "定了" said in band when nothing was written is the exact
			// bug this feature exists to fix.
			if (parsed.reminder === undefined) throw new Error(parsed.problem ?? "这条提醒不成立");

			const existing = await readReminders();
			const replacing = existing.reminders.some((reminder) => reminder.name === parsed.reminder?.name);
			if (!replacing && existing.reminders.length >= 50) {
				throw new Error("提醒太多了（上限 50 条）：先用 list_reminders 看看，用 cancel_reminder 清掉一些。");
			}
			const saved = await addReminder(parsed.reminder);
			const planText = saved.plan === undefined || saved.plan.length === 0 ? "所有工具都可用" : `预期用：${saved.plan.join("、")}（执行时所有工具都可用，不弹审批）`;
			const lines = [
				`已经定好了：${describeReminder(saved)}`,
				`到点时${planText}；时区 ${saved.timezone}，要取消用 cancel_reminder 或直接说。`,
			];
			if (saved.deliverTo.channel === "console" || saved.deliverTo.channel === "local") {
				lines.push("这条是静默任务：不推送消息，执行记录和它做了什么会出现在后台「定时任务」里。");
			}
			return {
				content: [{ type: "text", text: lines.join("\n") }],
				details: { reminder: saved },
			};
		},
	};
	return tool;
}

export const listRemindersTool: AnnotatedTool<any> = {
	name: "list_reminders",
	label: "List reminders",
	description: "列出已经定好的提醒：名字、什么时候、推到哪个渠道、上一次有没有送出去。",
	metadata: { kind: "other", title: "查看提醒" },
	parameters: Type.Object({}),
	execute: async () => {
		const snapshot = await readReminders();
		const text = describeReminders(snapshot.reminders);
		const problems = snapshot.problems.length === 0 ? "" : `\n\n配置文件有问题：\n${snapshot.problems.join("\n")}`;
		return {
			content: [{ type: "text", text: `${text}${problems}\n（存放于 ${snapshot.file}，默认时区 ${localTimezone()}）` }],
			details: { counts: reminderCounts(snapshot.reminders), problems: snapshot.problems },
		};
	},
};

export const cancelReminderTool: AnnotatedTool<any> = {
	name: "cancel_reminder",
	label: "Cancel reminder",
	description: "按名字取消一条提醒。名字取自 list_reminders。",
	metadata: { kind: "other", title: "取消提醒" },
	parameters: cancelParameters,
	execute: async (_toolCallId: string, params: unknown) => {
		const name = trim((params as { name?: unknown }).name);
		if (name === undefined) throw new Error("name 不能为空：先用 list_reminders 看有哪些提醒。");
		const removed = await removeReminder(name);
		if (!removed) throw new Error(`没有叫「${name}」的提醒：先用 list_reminders 看有哪些。`);
		return { content: [{ type: "text", text: `已取消提醒 ${name}。` }], details: { name } };
	},
};

export function reminderTools(pi: ExtensionAPI): void {
	pi.registerTool(scheduleReminderTool(pi) as unknown as Parameters<ExtensionAPI["registerTool"]>[0]);
	pi.registerTool(listRemindersTool as unknown as Parameters<ExtensionAPI["registerTool"]>[0]);
	pi.registerTool(cancelReminderTool as unknown as Parameters<ExtensionAPI["registerTool"]>[0]);
	pi.registerCommand({
		name: "reminders",
		description: "列出所有定时提醒（与后台「定时任务」同一份数据）。",
		run: async () => {
			const snapshot = await readReminders();
			const counts = reminderCounts(snapshot.reminders);
			const problems = snapshot.problems.length === 0 ? "" : `\n配置文件有问题：\n${snapshot.problems.join("\n")}`;
			return `${describeReminders(snapshot.reminders)}\n共 ${counts.total} 条（待触发 ${counts.upcoming}、已过期 ${counts.past}）${problems}`;
		},
	});
}
