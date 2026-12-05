/**
 * Built-in plugin: long-term memory.
 *
 * Three tools (`remember` / `recall` / `forget`), one command (`/memory`), and
 * one context hook. The hook is the interesting part: it runs before every
 * model request whose last message is from the person, and puts the profile
 * plus the facts that match that message in front of the question. The model
 * therefore does not have to remember to `recall` — but it can, and the tools
 * are what make "记住这件事" explicit.
 *
 * Why a context hook rather than a system-prompt layer: the hook exists in
 * every entry point already (`assembleAgent` wires it for the CLI, ACP, the
 * run worker and the channels), so memory reaches a background run and a chat
 * message without either front end knowing what memory is.
 *
 * The memory store is `~/.steve/memory` (see `features/memory/store.ts`). This
 * plugin owns the model-facing half only; `/memory` and the console read the
 * same files through the store.
 */
import { Type, type AgentMessage } from "../../features/contract.js";
import {
	MEMORY_MARKER,
	describeMemory,
	describeRecall,
	forgetFact,
	memoryPromptBlock,
	readMemory,
	recallFacts,
	rememberFact,
	setPinned,
} from "../../features/memory/store.js";
import type { AnnotatedTool } from "../../features/tools/annotations.js";
import type { ExtensionAPI } from "../api.js";

const trim = (value: unknown): string | undefined => (typeof value === "string" && value.trim() !== "" ? value.trim() : undefined);

/** Tool arguments may arrive as an array or a comma-separated string; both are accepted. */
function readTags(value: unknown): string[] | undefined {
	if (value === undefined) return undefined;
	if (Array.isArray(value)) return value.filter((tag): tag is string => typeof tag === "string");
	if (typeof value === "string") return value.split(/[,，、]/);
	return undefined;
}

function sourceOf(pi: ExtensionAPI): { sessionId: string } | undefined {
	const id = pi.ctx.session.id;
	return typeof id === "string" && id.trim() !== "" ? { sessionId: id.trim() } : undefined;
}

const rememberParameters = Type.Object({
	text: Type.String({ description: "要记住的一件事，用一句能独立看懂的话，例如「用户喜欢喝美式咖啡」" }),
	tags: Type.Optional(Type.Array(Type.String({ description: "可选标签，例如 preference、project-x" }))),
	pinned: Type.Optional(Type.Boolean({ description: "true 表示长期记住：每次对话都带上（用户说「一直记住」时用）" })),
	id: Type.Optional(Type.String({ description: "要更新的已有记忆 id；不填则按内容去重" })),
});

const recallParameters = Type.Object({
	query: Type.Optional(Type.String({ description: "要查什么；不填返回长期记住的和最近的" })),
	tags: Type.Optional(Type.Array(Type.String({ description: "只看带这些标签的记忆" }))),
	limit: Type.Optional(Type.Number({ description: "最多返回几条，默认 8", minimum: 1, maximum: 20 })),
});

const forgetParameters = Type.Object({
	id: Type.Optional(Type.String({ description: "记忆 id，取自 recall 或 /memory" })),
	text: Type.Optional(Type.String({ description: "记忆原文；匹配到多条时会报错并列出 id" })),
});

export function createRememberTool(pi: ExtensionAPI): AnnotatedTool<any> {
	const tool: AnnotatedTool<any> = {
		name: "remember",
		label: "Remember",
		description:
			"把一件值得跨对话记住的事写进长期记忆。用户明确说「记住」「别忘了」「以后都……」时用它，不要只用文字答应。" +
			"一次写一件事，用能独立看懂的话；不要记密码、密钥、银行卡号等敏感信息。",
		metadata: { kind: "other", title: "记住" },
		permission: "auto",
		parameters: rememberParameters,
		execute: async (_toolCallId: string, params: unknown) => {
			const args = params as { text?: unknown; tags?: unknown; pinned?: unknown; id?: unknown };
			const text = trim(args.text);
			if (text === undefined) throw new Error("text 不能为空：写一句要记住的话。");
			const tags = readTags(args.tags);
			const source = sourceOf(pi);
			const result = await rememberFact({
				text,
				...(tags !== undefined ? { tags } : {}),
				...(typeof args.pinned === "boolean" ? { pinned: args.pinned } : {}),
				...(trim(args.id) !== undefined ? { id: trim(args.id) as string } : {}),
				...(source !== undefined ? { source } : {}),
			});
			return {
				content: [
					{
						type: "text",
						text:
							`${result.created ? "已记住" : "已更新记忆"} [${result.fact.id}] ${result.fact.text}\n` +
							`以后相关时会自动带上；要删除用 forget 或 /memory forget ${result.fact.id}。`,
					},
				],
				details: { fact: result.fact, created: result.created },
			};
		},
	};
	return tool;
}

export const recallTool: AnnotatedTool<any> = {
	name: "recall",
	label: "Recall",
	description:
		"查长期记忆里记过的事。回答可能依赖用户过去的偏好、决定或事实时先调用；用户问「你还记得……」时更要用它，" +
		"不要凭印象编。不传 query 时返回长期记住的和最近的。",
	metadata: { kind: "other", title: "回忆" },
	permission: "auto",
	parameters: recallParameters,
	execute: async (_toolCallId: string, params: unknown) => {
		const args = params as { query?: unknown; tags?: unknown; limit?: unknown };
		const tags = readTags(args.tags);
		const recall = await recallFacts({
			query: typeof args.query === "string" ? args.query : "",
			...(tags !== undefined ? { tags } : {}),
			...(typeof args.limit === "number" && Number.isFinite(args.limit) ? { limit: args.limit } : {}),
		});
		return { content: [{ type: "text", text: describeRecall(recall) }], details: recall };
	},
};

export const forgetTool: AnnotatedTool<any> = {
	name: "forget",
	label: "Forget",
	description: "删掉一条记错或过时的长期记忆。优先传 id（取自 recall）；传 text 时如果匹配到多条会报错并列出来。",
	metadata: { kind: "other", title: "忘记" },
	permission: "auto",
	parameters: forgetParameters,
	execute: async (_toolCallId: string, params: unknown) => {
		const args = params as { id?: unknown; text?: unknown };
		const id = trim(args.id);
		const text = trim(args.text);
		if (id === undefined && text === undefined) throw new Error("要指定 id 或 text 之一：先用 recall 看 id。");
		const result = await forgetFact({ ...(id !== undefined ? { id } : {}), ...(text !== undefined ? { text } : {}) });
		return {
			content: [{ type: "text", text: `已忘记 [${result.fact.id}] ${result.fact.text}（还剩 ${result.remaining} 条）。` }],
			details: result,
		};
	},
};

/** Text out of a user message, whether the provider shape is a string or blocks. */
function textOf(content: unknown): string {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	const parts: string[] = [];
	for (const block of content) {
		if (block === null || typeof block !== "object") continue;
		const typed = block as { type?: unknown; text?: unknown };
		if (typed.type === "text" && typeof typed.text === "string") parts.push(typed.text);
	}
	return parts.join("\n");
}

/**
 * The context hook: inject memory before the person's latest message.
 *
 * Only when the last message is from the person. During a tool loop the last
 * message is a tool result; re-injecting the same block on every request would
 * pay for it again and again, and the model already saw it on the turn that
 * started the loop. `recall` is there for anything it needs mid-run.
 */
export async function injectMemory(messages: AgentMessage[], pi: ExtensionAPI): Promise<AgentMessage[]> {
	const last = messages.at(-1);
	if (last === undefined || last.role !== "user") return messages;
	const text = textOf((last as { content?: unknown }).content);
	if (text.startsWith(MEMORY_MARKER)) return messages;
	let block: string;
	try {
		block = memoryPromptBlock(await readMemory(), text);
	} catch (error) {
		pi.ctx.log(`[memory] injection skipped: ${error instanceof Error ? error.message : String(error)}`);
		return messages;
	}
	if (block === "") return messages;
	const injected = { role: "user", content: block, timestamp: Date.now() } as AgentMessage;
	return [...messages.slice(0, -1), injected, last];
}

/** Registers the tools, the `/memory` command and the context hook. */
export function memory(pi: ExtensionAPI): void {
	pi.registerTool(createRememberTool(pi) as unknown as Parameters<ExtensionAPI["registerTool"]>[0]);
	pi.registerTool(recallTool as unknown as Parameters<ExtensionAPI["registerTool"]>[0]);
	pi.registerTool(forgetTool as unknown as Parameters<ExtensionAPI["registerTool"]>[0]);
	pi.on("context", async (messages) => await injectMemory(messages, pi));
	pi.registerCommand({
		name: "memory",
		description: "查看、搜索、置顶或删除长期记忆（与模型共用 ~/.steve/memory）。",
		run: async (args) => {
			const input = args.trim();
			if (input === "") return describeMemory(await readMemory());
			const [head, ...rest] = input.split(/\s+/);
			const tail = rest.join(" ").trim();
			try {
				if (head === "search" || head === "查" || head === "查询") {
					return describeRecall(await recallFacts({ query: tail }));
				}
				if (head === "forget" || head === "忘记" || head === "删除") {
					if (tail === "") return "用法：/memory forget <id>";
					const result = await forgetFact({ id: tail });
					return `已忘记 [${result.fact.id}] ${result.fact.text}（还剩 ${result.remaining} 条）。`;
				}
				if (head === "pin" || head === "置顶" || head === "长期") {
					if (tail === "") return "用法：/memory pin <id>";
					const fact = await setPinned(tail, true);
					return `已设为长期：[${fact.id}] ${fact.text}`;
				}
				if (head === "unpin" || head === "取消置顶") {
					if (tail === "") return "用法：/memory unpin <id>";
					const fact = await setPinned(tail, false);
					return `已取消长期：[${fact.id}] ${fact.text}`;
				}
				return describeRecall(await recallFacts({ query: input }));
			} catch (error) {
				return `没有完成：${error instanceof Error ? error.message : String(error)}`;
			}
		},
	});
}
