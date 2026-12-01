/**
 * The `skill` tool: the second and third tiers of progressive disclosure.
 *
 * The system prompt carries only names and descriptions. This tool is how the
 * model gets the rest, and it is deliberately one tool rather than one per skill:
 *
 *   - `skill(name)`            — the full instructions of one skill
 *   - `skill(name, file=path)` — one supporting file from that skill's directory
 *
 * Keeping it a single tool means installing a skill costs no schema: the model's
 * tool list is identical whether it has zero skills or forty. That is also why the
 * catalog is a text list rather than forty tool definitions, which is where
 * "load everything into the prompt" implementations end up.
 *
 * Failures throw, because pi treats a returned result as success: telling the
 * model "no such skill" in band would look like an answer.
 */
import { readFileSync } from "node:fs";
import type { AgentTool } from "../contract.js";
import { Type } from "../contract.js";
import type { AnnotatedTool } from "../tools/annotations.js";
import { readSkillCatalog, readSkillDocument, resolveSkillFile, skillsDir, type SkillCatalog } from "./catalog.js";

/** How the tool names itself to the model. */
export const SKILL_TOOL_NAME = "skill";

const parameters = Type.Object({
	name: Type.String({ description: "技能名，取自系统提示「可用技能」列表里的一行" }),
	file: Type.Optional(Type.String({ description: "技能目录内的相对路径，用来读技能附带的文件；不填则返回技能正文" })),
});

/**
 * Callers pass a reader rather than a path so the hot-reload path can hand in
 * whatever it last loaded without this module watching anything itself.
 */
export interface SkillToolOptions {
	/** Read the catalog now; the default reads `~/.steve/skills` from disk. */
	read?: () => SkillCatalog;
}

/** Runs the lookup, shared by the tool and the tests. */
export interface SkillToolResult {
	content: [{ type: "text"; text: string }];
	details: { skill: string; file?: string; bytes: number };
}

export function runSkillTool(catalog: SkillCatalog, args: { name?: unknown; file?: unknown }): SkillToolResult {
	const name = typeof args.name === "string" ? args.name.trim() : "";
	if (name === "") throw new Error("name 不能为空：填系统提示「可用技能」里的一个名字。");

	const skill = readSkillDocument(catalog, name);
	if (skill === undefined) {
		const available = catalog.skills.map((entry) => entry.name);
		throw new Error(
			available.length === 0
				? `没有叫「${name}」的技能，而且一个技能都没装（找的是 ${catalog.dir}）。直接做任务，不要编造技能里的内容。`
				: `没有叫「${name}」的技能。已安装的有：${available.join("、")}。`,
		);
	}

	const file = typeof args.file === "string" ? args.file.trim() : "";
	if (file === "") {
		const lines = [skill.body];
		if (skill.files !== undefined && skill.files.length > 0) {
			lines.push("", `附带文件（读的时候再调 ${SKILL_TOOL_NAME} 并传 file）：${skill.files.join("、")}`);
		}
		const text = lines.join("\n");
		return { content: [{ type: "text", text }], details: { skill: name, bytes: Buffer.byteLength(text, "utf8") } };
	}

	const resolved = resolveSkillFile(skill.dir, file);
	if (resolved.path === undefined) throw new Error(resolved.problem ?? `读不了 ${file}。`);
	const text = readFileSync(resolved.path, "utf8");
	return { content: [{ type: "text", text }], details: { skill: name, file, bytes: Buffer.byteLength(text, "utf8") } };
}

/**
 * The tool the model calls to open a skill. Read-only: it only ever reads inside
 * the skills directory.
 *
 * Typed as `AgentTool<any>` because `PluginTool["execute"]` takes `unknown`
 * params: one signature has to serve both the plugin registry and the core tool
 * list, and the schema above is what actually validates the arguments.
 */
export function createSkillTool(options: SkillToolOptions = {}): AnnotatedTool<any> {
	const read = options.read ?? (() => readSkillCatalog());
	const tool: AnnotatedTool<any> = {
		name: SKILL_TOOL_NAME,
		label: "skill",
		// The description does the one job nothing else can: explain the two-step
		// disclosure, since until this call the model only has names.
		description:
			"打开一个已安装技能的正文，或者读它附带的文件。系统提示里的「可用技能」只写了名字和用途，正文全在这里。" +
			"当某条描述和当前任务相符时，先用 name 读正文再按里面的步骤做；不相符就不要读，也不要凭名字猜内容。",
		metadata: { kind: "other", title: "打开技能" },
		parameters,
		execute: async (_toolCallId: string, params: unknown) => {
			const args = params as { name?: unknown; file?: unknown };
			// Errors are thrown, not returned: pi turns a throw into an error
			// result, so the model knows the call failed rather than succeeded.
			return runSkillTool(read(), args);
		},
	};
	return tool;
}

/** Where skills are read from — for logs and the console, not for the model. */
export function skillsRoot(): string {
	return skillsDir();
}
