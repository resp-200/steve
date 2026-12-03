/**
 * The `send_wechat_image` tool, built per run.
 *
 * Like `send_feishu_card`, it cannot be a standing tool: sending a picture needs
 * the conversation's `context_token`, which only exists inside a run that a WeChat
 * message started. Unlike a card, the payload is not written by the model — it is
 * a file on this machine, so the model names the file and the channel does the rest.
 *
 * Two things are checked here rather than in the channel: that the path stays
 * inside the workspace (a picture the agent may read is not necessarily a file it
 * should push to a chat), and that it is really a picture the channel can send.
 * The size cap is enforced in both places on purpose — here to fail with a sentence
 * the model can act on, there because a caller outside this tool exists.
 */
import { realpathSync, statSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";
import { Type, type Static } from "../contract.js";
import type { AnnotatedTool } from "./annotations.js";
import { insideRoots } from "../policy/access.js";
import { imageMimeTypeForPath, MAX_IMAGE_BYTES } from "../../model/image.js";

const ImageParams = Type.Object({
	path: Type.String({
		description:
			"File to send: an absolute path, or a path relative to the workspace root. It must be a .png, .jpg, .jpeg, .gif or .webp picture inside the workspace, at most 10 MB.",
	}),
	caption: Type.Optional(
		Type.String({
			description:
				"One short line to send as a separate text message just before the picture. Omit when the picture speaks for itself — never repeat the caption as your normal reply.",
		}),
	),
});

type ImageParams = Static<typeof ImageParams>;

export type SendWechatImageTool = AnnotatedTool<typeof ImageParams>;

export interface SendWechatImageToolOptions {
	/** Tool name; defaults to `send_wechat_image`. */
	name?: string;
	/** Human label; defaults to `Send WeChat image`. */
	label?: string;
	/** Model-facing description; defaults to the WeChat wording. */
	description?: string;
	/** Where relative paths resolve from. */
	cwd: string;
	/** Directories the agent may read; the file must be inside one of them. */
	roots: readonly string[];
	/** Sends the picture (and the caption, when given) to the conversation being answered. */
	send: (input: { path: string; caption?: string }) => Promise<void>;
	/** Called after the picture actually reached WeChat. */
	onSent?: () => void;
}

/** Fails the call with one sentence the model can act on, without ending the turn. */
function refusal(reason: string): { content: { type: "text"; text: string }[]; details: { ok: boolean } } {
	return { content: [{ type: "text", text: `Image not sent: ${reason}` }], details: { ok: false } };
}

export function createSendWechatImageTool(options: SendWechatImageToolOptions): SendWechatImageTool {
	return {
		name: options.name ?? "send_wechat_image",
		label: options.label ?? "Send WeChat image",
		description:
			options.description ??
			"Send a picture file from this machine to the user you are chatting with on WeChat. Use it when they ask for an image, or when a chart, screenshot or report file on disk is the answer. The path must be inside the workspace and the file must be png/jpg/gif/webp. Put the sentence you want them to read in `caption`; after this tool succeeds, do not repeat the same thing as text.",
		metadata: { kind: "other", title: options.label ?? "Send WeChat image" },
		parameters: ImageParams,
		execute: async (_toolCallId, params: ImageParams) => {
			let file: string;
			try {
				const candidate = isAbsolute(params.path) ? params.path : resolve(options.cwd, params.path);
				file = realpathSync(candidate);
			} catch {
				return refusal(`${params.path} does not exist`);
			}
			if (!insideRoots(options.roots, file)) {
				return refusal(`${params.path} is outside the workspace directories`);
			}
			let size: number;
			try {
				const stat = statSync(file);
				if (!stat.isFile()) return refusal(`${params.path} is not a regular file`);
				size = stat.size;
			} catch (error) {
				return refusal(error instanceof Error ? error.message : String(error));
			}
			if (size === 0) return refusal(`${params.path} is empty`);
			if (size > MAX_IMAGE_BYTES) return refusal(`${params.path} is ${size} bytes, above the ${MAX_IMAGE_BYTES}-byte limit`);
			if (imageMimeTypeForPath(file) === undefined) return refusal(`${params.path} is not a png/jpg/gif/webp picture`);
			try {
				await options.send({ path: file, ...(params.caption !== undefined ? { caption: params.caption } : {}) });
			} catch (error) {
				// Inline rather than thrown: a failed upload (expired session, CDN outage) is
				// worth one sentence to the model, and a throw would end the turn instead.
				return refusal(error instanceof Error ? error.message : String(error));
			}
			options.onSent?.();
			return {
				content: [{ type: "text", text: "Image sent. The user is looking at it now — do not describe or repeat its content as text." }],
				details: { ok: true },
			};
		},
	};
}
