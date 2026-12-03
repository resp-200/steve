/**
 * A channel-agnostic "send this file" tool, built per run.
 *
 * Same reasoning as `send_wechat_image`: the destination (a chat id, a context
 * token) exists only inside the run that answers one conversation, so the tool
 * closes over the channel's send function. What differs per channel is only the
 * name, the wording and the size ceiling, so those are parameters and the
 * checks are shared.
 */
import { realpathSync, statSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";
import { Type, type Static } from "../contract.js";
import type { AnnotatedTool } from "./annotations.js";
import { insideRoots } from "../policy/access.js";

const FileParams = Type.Object({
	path: Type.String({
		description:
			"File to send: an absolute path, or a path relative to the workspace root, inside the workspace. Any regular file, at most the channel's size limit.",
	}),
	caption: Type.Optional(
		Type.String({
			description:
				"One short line to send as a separate text message just before the file. Omit when the file speaks for itself — never repeat the caption as your normal reply.",
		}),
	),
});

type FileParams = Static<typeof FileParams>;

export interface SendFileToolOptions {
	/** Tool name shown to the model, e.g. `send_wechat_file`. */
	name: string;
	label: string;
	description: string;
	cwd: string;
	roots: readonly string[];
	maxBytes: number;
	send: (input: { path: string; caption?: string }) => Promise<void>;
	onSent?: () => void;
}

/** Fails the call with one sentence the model can act on, without ending the turn. */
function refusal(reason: string): { content: { type: "text"; text: string }[]; details: { ok: boolean } } {
	return { content: [{ type: "text", text: `File not sent: ${reason}` }], details: { ok: false } };
}

export function createSendFileTool(options: SendFileToolOptions): AnnotatedTool<typeof FileParams> {
	return {
		name: options.name,
		label: options.label,
		description: options.description,
		metadata: { kind: "other", title: options.label },
		parameters: FileParams,
		execute: async (_toolCallId, params: FileParams) => {
			let file: string;
			try {
				const candidate = isAbsolute(params.path) ? params.path : resolve(options.cwd, params.path);
				file = realpathSync(candidate);
			} catch {
				return refusal(`${params.path} does not exist`);
			}
			if (!insideRoots(options.roots, file)) return refusal(`${params.path} is outside the workspace directories`);
			let size: number;
			try {
				const stat = statSync(file);
				if (!stat.isFile()) return refusal(`${params.path} is not a regular file`);
				size = stat.size;
			} catch (error) {
				return refusal(error instanceof Error ? error.message : String(error));
			}
			if (size === 0) return refusal(`${params.path} is empty`);
			if (size > options.maxBytes) return refusal(`${params.path} is ${size} bytes, above the ${options.maxBytes}-byte limit`);
			try {
				await options.send({ path: file, ...(params.caption !== undefined ? { caption: params.caption } : {}) });
			} catch (error) {
				return refusal(error instanceof Error ? error.message : String(error));
			}
			options.onSent?.();
			return {
				content: [{ type: "text", text: "File sent. The user can download it now — do not paste its contents as text." }],
				details: { ok: true },
			};
		},
	};
}
