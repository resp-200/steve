/**
 * Skills: reusable instructions the model loads only when it needs them.
 *
 * A skill is a directory under `~/.steve/skills/` holding a `SKILL.md` with YAML
 * front matter:
 *
 *     ---
 *     name: release-notes
 *     description: 把本次迭代的提交整理成发布说明
 *     ---
 *     # 步骤
 *     1. `git log --oneline origin/main..HEAD`
 *     ...
 *
 * The point of the format is *progressive disclosure*, and it has three tiers:
 *
 *   1. **Name + description** go into the system prompt, always. That is the
 *      entire cost of installing a skill: a couple of lines of context.
 *   2. **The body** is fetched only when the model decides the description
 *      matches the task, via the `skill` tool.
 *   3. **Supporting files** in the skill directory are read on demand, also via
 *      the tool — a skill may ship a template or a checklist without every turn
 *      paying for it.
 *
 * Making the middle tier a *tool call* rather than prompt text is what keeps a
 * machine with forty installed skills usable: the model's context only ever
 * holds the catalog plus the one or two skills it actually opened.
 *
 * Two constraints keep this safe and hot-reloadable:
 *
 *   - **Read-only.** A skill is text plus references to other text. It cannot
 *     execute anything; the tools a skill tells the model to use are gated by the
 *     permission layer like every other tool call.
 *   - **The directory is the source of truth.** Adding, editing or deleting a
 *     `SKILL.md` by hand and saving it from the console are the same operation,
 *     so there is no second store to drift and no restart needed.
 */
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { mkdir, readdir, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { steveHomeDir } from "../../model/config.js";

/** Where skills live. Exported so the console can tell the user which folder it edits. */
export function skillsDir(): string {
	return join(steveHomeDir(), "skills");
}

/** The file every skill directory must contain. */
export const SKILL_FILE = "SKILL.md";

/**
 * How much of a skill's description is repeated in the prompt. Descriptions are
 * one line by contract; a runaway one is truncated rather than allowed to crowd
 * out the other skills.
 */
const MAX_DESCRIPTION = 300;

/** A skill body larger than this is not a skill, it is a document — say so. */
const MAX_BODY = 200_000;

/** One skill as the catalog sees it: the two fields that reach the prompt. */
export interface SkillSummary {
	/** Directory name; what the model passes to the `skill` tool. */
	name: string;
	/** One line saying when to use it. */
	description: string;
	/** Front matter `name:` when it disagrees with the directory; the directory wins. */
	declaredName?: string;
	/** Absolute path of the skill directory. */
	dir: string;
	/** Bytes of the body, shown in the console so "big skill" is visible. */
	bodyBytes?: number;
	/** Extra files a reader can open with the tool. */
	files?: string[];
	/** Why this skill could not be used; set only for broken entries. */
	problem?: string;
}

/** A skill with its body read; what the tool hands to the model. */
export interface SkillDocument extends SkillSummary {
	/** Everything after the front matter, verbatim. */
	body: string;
}

/** The whole catalog: usable skills in directory order, plus what could not be read. */
export interface SkillCatalog {
	dir: string;
	skills: SkillSummary[];
	/** One line per unreadable `SKILL.md`, in the same spirit as `mcp.json` problems. */
	problems: string[];
}

/** Front matter fields this loader understands; anything else is ignored, not rejected. */
interface FrontMatter {
	name?: string;
	description?: string;
	[key: string]: string | undefined;
}

/**
 * Parses the tiny YAML subset a skill header needs: `key: value` lines between
 * `---` fences, with optional quoting and `|` / `>` block scalars.
 *
 * A real YAML parser is a dependency and a parser differential — two ways to read
 * the same file is a class of bug this project does not need. The accepted
 * subset is the one people actually write in front matter, and anything outside
 * it is reported as a problem instead of being silently mangled.
 */
export function parseFrontMatter(text: string): { fields: FrontMatter; body: string; problem?: string } {
	const lines = text.split(/\r?\n/);
	if (lines.length === 0 || (lines[0] ?? "").trim() !== "---") {
		return { fields: {}, body: text, problem: "缺少 front matter：文件应以 `---` 开头，并在里面写 name 与 description" };
	}
	let end = -1;
	for (let index = 1; index < lines.length; index++) {
		if ((lines[index] ?? "").trim() === "---") {
			end = index;
			break;
		}
	}
	if (end < 0) {
		return { fields: {}, body: text, problem: "front matter 没有结束：缺少第二行 `---`" };
	}

	const fields: FrontMatter = {};
	let index = 1;
	while (index < end) {
		const raw = lines[index] ?? "";
		index += 1;
		if (raw.trim() === "" || raw.trim().startsWith("#")) continue;
		const match = /^([A-Za-z_][A-Za-z0-9_-]*)\s*:\s*(.*)$/.exec(raw);
		if (match === null) {
			return { fields, body: text, problem: `front matter 这一行看不懂：${raw.trim()}` };
		}
		const key = String(match[1]);
		let value = String(match[2] ?? "").trim();

		// Block scalars: `|` keeps newlines, `>` folds them. Only the form a
		// description never needs (multi-line) is supported, so a stray `|` is an
		// error rather than a surprise.
		if (value === "|" || value === ">" || value === "|-" || value === ">-") {
			const gathered: string[] = [];
			while (index < end) {
				const next = lines[index] ?? "";
				if (next.trim() !== "" && !/^\s/.test(next)) break;
				index += 1;
				gathered.push(next.replace(/^\s+/, ""));
			}
			while (gathered.length > 0 && gathered[gathered.length - 1] === "") gathered.pop();
			value = value.startsWith(">") ? gathered.join(" ") : gathered.join("\n");
		} else if (value.startsWith('"') && value.endsWith('"') && value.length >= 2) {
			value = value.slice(1, -1);
		} else if (value.startsWith("'") && value.endsWith("'") && value.length >= 2) {
			value = value.slice(1, -1);
		}

		fields[key] = value;
	}

	return { fields, body: lines.slice(end + 1).join("\n") };
}

/** The one-line description the catalog shows; newlines folded, length capped. */
function cleanDescription(value: string | undefined): string {
	const text = (value ?? "").replace(/\s+/g, " ").trim();
	if (text.length <= MAX_DESCRIPTION) return text;
	return `${text.slice(0, MAX_DESCRIPTION - 1)}…`;
}

/** Files sitting next to `SKILL.md` that a skill may reference, relative and sorted. */
function supportingFiles(dir: string): string[] {
	const found: string[] = [];
	const walk = (current: string, depth: number): void => {
		if (depth > 3) return;
		let entries;
		try {
			entries = readdirSync(current, { withFileTypes: true });
		} catch {
			return;
		}
		for (const entry of entries) {
			const full = join(current, entry.name);
			if (entry.isDirectory()) {
				walk(full, depth + 1);
				continue;
			}
			if (!entry.isFile()) continue;
			if (basename(full) === SKILL_FILE) continue;
			found.push(relative(dir, full).split(sep).join("/"));
		}
	};
	walk(dir, 0);
	return found.sort();
}

/**
 * Reads one skill directory. Never throws: a broken skill becomes an entry with
 * `problem` set, because one bad file must not hide the other skills.
 */
export function readSkill(dir: string, name = basename(dir)): { summary: SkillSummary; body?: string } {
	const file = join(dir, SKILL_FILE);
	let raw: string;
	try {
		if (!existsSync(file)) {
			return { summary: { name, description: "", dir, problem: `没有 ${SKILL_FILE}` } };
		}
		const info = statSync(file);
		if (info.size > MAX_BODY) {
			return { summary: { name, description: "", dir, problem: `${SKILL_FILE} 太大（${Math.round(info.size / 1024)} KB），技能是提示词不是文档` } };
		}
		raw = readFileSync(file, "utf8");
	} catch (error) {
		return { summary: { name, description: "", dir, problem: `读不了 ${SKILL_FILE}：${error instanceof Error ? error.message : String(error)}` } };
	}

	const parsed = parseFrontMatter(raw);
	if (parsed.problem !== undefined) {
		return { summary: { name, description: "", dir, problem: parsed.problem } };
	}

	const description = cleanDescription(parsed.fields.description);
	if (description === "") {
		return { summary: { name, description: "", dir, problem: "front matter 里缺少 description（模型靠它判断什么时候该打开这个技能）" } };
	}

	const declared = parsed.fields.name?.trim();
	const summary: SkillSummary = {
		name,
		description,
		dir,
		bodyBytes: Buffer.byteLength(parsed.body, "utf8"),
		files: supportingFiles(dir),
		...(declared !== undefined && declared !== "" && declared !== name ? { declaredName: declared } : {}),
	};
	return { summary, body: parsed.body.trim() };
}

/**
 * A cheap stamp of the whole tree: one string that changes when a skill is added,
 * edited or removed.
 *
 * Skills are a directory per skill, so there is no single file to watch. The
 * service watches the root and compares this; recounting mtimes is far cheaper
 * than re-reading every body, and it makes "someone edited SKILL.md in vim" and
 * "the console wrote it" the same event.
 */
export function skillTreeStamp(root: string): string {
	const parts: string[] = [];
	const walk = (current: string, depth: number): void => {
		if (depth > 3) return;
		let entries;
		try {
			entries = readdirSync(current, { withFileTypes: true });
		} catch {
			parts.push(`${current}:missing`);
			return;
		}
		for (const entry of entries) {
			const full = join(current, entry.name);
			if (entry.isDirectory()) {
				walk(full, depth + 1);
				continue;
			}
			try {
				const info = statSync(full);
				parts.push(`${entry.name}:${info.size}:${info.mtimeMs}`);
			} catch {
				parts.push(`${entry.name}:gone`);
			}
		}
	};
	walk(root, 0);
	return parts.sort().join("|");
}

/** Directory entries that look like skills, in stable order (directories first by name). */
function skillDirs(root: string): string[] {
	if (!existsSync(root)) return [];
	let entries;
	try {
		entries = readdirSync(root, { withFileTypes: true });
	} catch {
		return [];
	}
	return entries
		.filter((entry) => entry.isDirectory() && !entry.name.startsWith("."))
		.map((entry) => join(root, entry.name))
		.sort();
}

/**
 * Reads every skill under `dir`. A missing directory is "no skills yet", not an
 * error: a fresh install has not created one.
 */
export function readSkillCatalog(dir = skillsDir()): SkillCatalog {
	const skills: SkillSummary[] = [];
	const problems: string[] = [];
	for (const skillDir of skillDirs(dir)) {
		const { summary } = readSkill(skillDir);
		if (summary.problem !== undefined) {
			problems.push(`${summary.name}: ${summary.problem}`);
			continue;
		}
		skills.push(summary);
	}
	return { dir, skills, problems };
}

/** Loads one skill's body by the name the model used. */
export function readSkillDocument(catalog: SkillCatalog, name: string): SkillDocument | undefined {
	const summary = catalog.skills.find((skill) => skill.name === name);
	if (summary === undefined) return undefined;
	const { body } = readSkill(summary.dir, summary.name);
	if (body === undefined) return undefined;
	return { ...summary, body };
}

/**
 * Refuses anything that is not inside the skill directory. The tool takes a
 * relative path from the model, so this is the boundary that keeps a skill from
 * turning into "read any file on the machine".
 */
export function resolveSkillFile(dir: string, file: string): { path?: string; problem?: string } {
	const cleaned = file.trim();
	if (cleaned === "") return { problem: "要指定一个相对路径" };
	if (cleaned.startsWith("/") || /^[A-Za-z]:[\\/]/.test(cleaned)) return { problem: "只接受技能目录内的相对路径" };
	const target = resolve(dir, cleaned);
	const root = resolve(dir);
	if (target !== root && !target.startsWith(root + sep)) return { problem: "只接受技能目录内的相对路径" };
	if (!existsSync(target)) return { problem: `没有这个文件：${cleaned}` };
	const info = statSync(target);
	if (!info.isFile()) return { problem: `${cleaned} 不是文件` };
	if (info.size > MAX_BODY) return { problem: `${cleaned} 太大（${Math.round(info.size / 1024)} KB）` };
	return { path: target };
}

/** The catalog as the model sees it: one line per skill, no bodies. */
export function skillCatalogPrompt(catalog: SkillCatalog): string {
	if (catalog.skills.length === 0) return "";
	return [
		"# 可用技能",
		"下面是你安装的技能，每条只写了名字和用它的时机——正文没有加载。",
		"当某条描述与用户要做的事相符时，先用 `skill` 工具读取它的正文，再按里面的步骤做；",
		"不相符就不要读，也不要凭名字猜内容。",
		"",
		...catalog.skills.map((skill) => `- ${skill.name}：${skill.description}`),
	].join("\n");
}

/** Rendering used by every front end (`/skills` command), so they cannot disagree. */
export function describeSkillCatalog(catalog: SkillCatalog): string {
	const lines: string[] = [];
	if (catalog.skills.length === 0) {
		lines.push(`还没有安装技能。把技能放到 ${catalog.dir}/<名字>/${SKILL_FILE} 就会出现在这里。`);
	} else {
		lines.push(`${catalog.skills.length} 个技能（${catalog.dir}）：`);
		for (const skill of catalog.skills) {
			const size = skill.bodyBytes === undefined ? "" : ` · ${Math.round(skill.bodyBytes / 1024)} KB`;
			const files = skill.files === undefined || skill.files.length === 0 ? "" : ` · ${skill.files.length} 个附件`;
			lines.push(`  ${skill.name}${size}${files} — ${skill.description}`);
		}
	}
	if (catalog.problems.length > 0) {
		lines.push("", "读不了的：");
		for (const problem of catalog.problems) lines.push(`  ${problem}`);
	}
	return lines.join("\n");
}

export interface SaveSkillInput {
	name: string;
	description: string;
	body: string;
}

/**
 * Writes one skill, creating its directory. Existing supporting files are left
 * alone: editing the instructions from the console must not delete a template
 * someone dropped next to them.
 */
export async function writeSkill(input: SaveSkillInput, dir = skillsDir()): Promise<{ ok: true } | { ok: false; error: string }> {
	const name = input.name.trim();
	if (!/^[a-z0-9][a-z0-9._-]*$/i.test(name)) {
		return { ok: false, error: "技能名只能用字母、数字、点、下划线和短横线，且不能以符号开头" };
	}
	if (name.startsWith(".")) return { ok: false, error: "技能名不能以点开头" };
	const description = cleanDescription(input.description);
	if (description === "") return { ok: false, error: "description 不能为空：模型只靠它判断什么时候该打开这个技能" };
	const body = input.body.trim();
	if (body === "") return { ok: false, error: "技能正文不能为空" };

	const target = join(dir, name);
	await mkdir(target, { recursive: true });
	// Quote-free single line front matter: a description with a newline would
	// otherwise start a second field and change what the catalog sees.
	const header = ["---", `name: ${name}`, `description: ${description}`, "---", ""].join("\n");
	const file = join(target, SKILL_FILE);
	const temporary = `${file}.tmp`;
	await writeFile(temporary, `${header}${body}\n`, "utf8");
	await rename(temporary, file);
	return { ok: true };
}

/** Removes one skill directory. Only ever called with a name the catalog listed. */
export async function removeSkill(name: string, dir = skillsDir()): Promise<{ ok: true } | { ok: false; error: string }> {
	if (!/^[a-z0-9][a-z0-9._-]*$/i.test(name)) return { ok: false, error: "技能名不合法" };
	const target = join(dir, name);
	const root = resolve(dir);
	if (resolve(target) !== join(root, name) || dirname(resolve(target)) !== root) {
		return { ok: false, error: "技能名不合法" };
	}
	if (!existsSync(target)) return { ok: false, error: `没有这个技能：${name}` };
	await rm(target, { recursive: true, force: true });
	return { ok: true };
}
