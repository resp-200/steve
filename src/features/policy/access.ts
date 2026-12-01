/**
 * What the agent is allowed to touch, and the guard rails that survive every level.
 *
 * Three levels, chosen in the console:
 *
 *  - `readonly`  — read the workspace, change nothing anywhere.
 *  - `workspace` — read and write inside the configured directories; a write
 *                  outside them asks the user, and a read outside them does not.
 *  - `full`      — anything, except the handful of commands that destroy a
 *                  machine rather than a file.
 *
 * The levels are a *policy*, not a sandbox: they are enforced by refusing tool
 * calls before they run. The destructive-command list is the same idea one layer
 * down — it is deliberately small and about machines, not repositories, because a
 * list long enough to stop every bad command also stops the good ones.
 */
import { isAbsolute, resolve, sep } from "node:path";

/** The three levels, in the order the console shows them. */
export type PermissionLevel = "readonly" | "workspace" | "full";

export const PERMISSION_LEVELS: readonly PermissionLevel[] = ["readonly", "workspace", "full"];

/** Tools that only read. Everything else is a write as far as the policy cares. */
export const READ_ONLY_TOOLS: ReadonlySet<string> = new Set([
	"read_file",
	"glob",
	"grep",
	"view_image",
	"list_dir",
	"skill",
	// A reminder is a row in `~/.steve/reminders.json`, not a file in the
	// workspace: refusing to let a read-only agent set one would make "remind me
	// at nine" a privilege escalation rather than an ordinary request.
	"schedule_reminder",
	"list_reminders",
	"cancel_reminder",
]);

/** Tools that run a command; the ones with a name that implies a shell. */
const COMMAND_TOOLS: ReadonlySet<string> = new Set(["run_command", "bash", "shell", "exec"]);

export interface PermissionPolicy {
	level: PermissionLevel;
	/** Directories the agent may always read and (above `readonly`) write. */
	roots: string[];
}

/** Why a call was refused, in words the model can act on. */
export class PolicyRefusal extends Error {
	readonly kind: "readonly" | "outside" | "destructive";
	constructor(kind: "readonly" | "outside" | "destructive", message: string) {
		super(message);
		this.name = "PolicyRefusal";
		this.kind = kind;
	}
}

/** One path a call is about to touch, and whether it only reads. */
export interface PathUse {
	path: string;
	write: boolean;
}

/**
 * The path argument of a tool call, when the tool takes one.
 *
 * Kept as a small map rather than a per-tool schema: the policy runs before the
 * tool does and only needs to know *which string is the path*.
 */
export function pathArgumentOf(toolName: string, args: unknown): string | undefined {
	if (args === null || typeof args !== "object") return undefined;
	const record = args as Record<string, unknown>;
	const keys: Record<string, string> = {
		read_file: "path",
		write_file: "path",
		edit_file: "path",
		view_image: "path",
		list_dir: "path",
		glob: "path",
		grep: "path",
	};
	const key = keys[toolName];
	if (key !== undefined) {
		const value = record[key];
		return typeof value === "string" && value !== "" ? value : undefined;
	}
	return undefined;
}

/** True when this tool call changes something on disk. */
export function isWriteTool(toolName: string): boolean {
	return !READ_ONLY_TOOLS.has(toolName) && !COMMAND_TOOLS.has(toolName);
}

/** Resolves a tool path against the base directory, with `~` expanded. */
export function resolveToolPath(base: string, target: string, home: string = process.env.HOME ?? process.env.USERPROFILE ?? ""): string {
	if (target === "~") return home;
	if (target.startsWith("~/") || target.startsWith("~\\")) return resolve(home, target.slice(2));
	return isAbsolute(target) ? resolve(target) : resolve(base, target);
}

/**
 * True when the path is inside one of the configured roots.
 *
 * Deliberately self-contained rather than importing `isInside` from
 * `local-tools.ts`: the console reads this module to render the settings page, and
 * `local-tools` drags in the whole tool layer (and `pi-ai` with it). One string
 * comparison is cheaper than that dependency.
 */
export function insideRoots(roots: readonly string[], path: string): boolean {
	const caseInsensitive = process.platform === "win32" || process.platform === "darwin";
	const candidate = caseInsensitive ? path.toLowerCase() : path;
	return roots.some((root) => {
		const base = caseInsensitive ? resolve(root).toLowerCase() : resolve(root);
		return candidate === base || candidate.startsWith(base.endsWith(sep) ? base : base + sep);
	});
}

/**
 * Classifies a call against the policy.
 *
 * Returns `undefined` for "go ahead", or the refusal that explains why not. The
 * caller decides whether an outside-the-workspace write asks the user (and this
 * returns `outside`) or is simply denied.
 */
export function classifyCall(policy: PermissionPolicy, toolName: string, args: unknown, base: string): PolicyRefusal | undefined {
	if (policy.level === "full") return undefined;
	const path = pathArgumentOf(toolName, args);
	const write = isWriteTool(toolName) || COMMAND_TOOLS.has(toolName);
	if (policy.level === "readonly" && write) {
		return new PolicyRefusal("readonly", `Refused: the permission level is read-only, and ${toolName} changes something. Ask the user to raise it in the console.`);
	}
	if (path === undefined) return undefined;
	const target = resolveToolPath(base, path);
	if (!insideRoots(policy.roots, target)) {
		if (write) {
			return new PolicyRefusal("outside", `Refused: ${target} is outside the workspace directories (${policy.roots.join(", ")}).`);
		}
		// A read outside the workspace is allowed at every level above read-only:
		// reading is how the model decides whether it even wants to write there.
		return undefined;
	}
	return undefined;
}

/**
 * Commands that destroy the machine, not a repository.
 *
 * Deliberately short, and matched on the *command words* rather than on a regex
 * over the whole line: `grep -r "rm -rf /" docs` must pass. The goal is to stop
 * the failure everyone means by "删库跑路" — wiping a disk, bricking a boot
 * partition, killing every process, or unpublishing the whole filesystem — not
 * to be a general command filter. It applies at every permission level, `full`
 * included: a level called "full" that can still be told no is the point.
 */
interface DestructiveRule {
	/** Why it is dangerous, shown to the user. */
	reason: string;
	/** Every condition must hold for the rule to fire. */
	test: (command: string) => boolean;
}

/** Splits a shell line into commands, so `cd x && rm -rf /` still sees the `rm`. */
function commandSegments(command: string): string[] {
	return command
		.split(/\s*(?:&&|\|\||;|\||\n)\s*/)
		.map((segment) => segment.trim())
		.filter((segment) => segment !== "");
}

const DESTRUCTIVE_RULES: readonly DestructiveRule[] = [
	{
		reason: "deletes the filesystem root",
		test: (command) => /\brm\s+(?:-[a-zA-Z]*[rR][a-zA-Z]*\s+)*(?:--no-preserve-root\s+)?\/(?:\s|$)/.test(command) || /--no-preserve-root/.test(command),
	},
	{
		reason: "formats or repartitions a disk",
		test: (command) => /(?:^|\s)(?:mkfs(?:\.\w+)?|mke2fs|fdisk|sfdisk|gdisk|parted|diskpart)\b/.test(command),
	},
	{
		reason: "writes raw bytes over a device",
		test: (command) => /(?:^|\s)dd\b[^\n]*\bof=\/dev\/(?:sd|nvme|hd|disk|mmcblk|vd|xvd)/.test(command),
	},
	{
		reason: "redirects output onto a raw disk device",
		test: (command) => />\s*\/dev\/(?:sd[a-z]|nvme\d|hd[a-z]|disk\d)/.test(command),
	},
	{
		reason: "recursively destroys the root of the system",
		test: (command) =>
			/\b(?:rm|rmdir)\b[^\n]*\s(?:\/(?:bin|boot|dev|etc|home|lib|lib64|proc|root|sbin|srv|sys|usr)\b)/.test(command) ||
			/\brm\b[^\n]*\s\/(?:usr|lib|bin|etc|boot|var)(?:\s|\/)/.test(command),
	},
	{
		reason: "fork-bombs the machine",
		test: (command) => /:\(\)\s*\{\s*:\s*\|\s*:\s*&\s*\}\s*;\s*:/.test(command),
	},
	{
		reason: "kills every process on the machine",
		test: (command) => /(?:^|\s)kill\s+(?:-\w+\s+)*-1(?:\s|$)/.test(command) || /\bkillall\s+-9\b/.test(command) || /\bpkill\s+(?:-\w+\s+)*(?:-9\s+)?\*/.test(command),
	},
	{
		reason: "shuts down or reboots the machine",
		test: (command) => /(?:^|\s)(?:shutdown|reboot|halt|poweroff)\b/.test(command) || /\binit\s+[06]\b/.test(command),
	},
	{
		reason: "removes system or user-wide files",
		test: (command) => /\brm\b[^\n]*\s(?:\/etc\/|\/usr\/|\/var\/lib\/|\/System\/|\/Library\/)/.test(command),
	},
	{
		reason: "chmods the entire filesystem",
		test: (command) => /\bchmod\b[^\n]*-[a-zA-Z]*R[a-zA-Z]*\s+(?:777|000)?\s*\/(?:\s|$)/.test(command),
	},
	{
		reason: "overwrites a system shell or partition table",
		test: (command) => /\b(?:shred|wipefs)\b/.test(command) && /\/dev\/|\/etc\/|\/boot\b/.test(command),
	},
	{
		reason: "deletes Windows drive roots or the system directory",
		test: (command) => /\b(?:rd|rmdir|del|erase|Remove-Item)\b[^\n]*(?:\/[a-zA-Z]*[sS][a-zA-Z]*\b[^\n]*)?[A-Za-z]:[\\/](?:\s|$|\*)/i.test(command) || /\b(?:rd|rmdir)\b[^\n]*\/[sS][^\n]*[A-Za-z]:[\\/]Windows\b/i.test(command),
	},
	{
		reason: "deletes a Windows system directory",
		test: (command) => /\b(?:rd|rmdir|del|erase|Remove-Item)\b[^\n]*[A-Za-z]:[\\/]Windows(?:[\\/]|$)/i.test(command),
	},
	{
		reason: "reformats or wipes a Windows volume",
		test: (command) => /\bformat\s+[A-Za-z]:/i.test(command) || /\bcipher\s+\/w/i.test(command),
	},
];

/**
 * The first destructive rule a command trips, or undefined.
 *
 * Exported for the console: it shows the same list it enforces, so "why was this
 * blocked" never has to be answered from memory.
 */
export function destructiveReason(command: string): string | undefined {
	for (const segment of commandSegments(command)) {
		for (const rule of DESTRUCTIVE_RULES) {
			if (rule.test(segment)) return rule.reason;
		}
	}
	return undefined;
}

/** Every destructive rule's reason, for display in the console. */
export function destructiveRules(): readonly string[] {
	return DESTRUCTIVE_RULES.map((rule) => rule.reason);
}

/** The command a call would run, when it runs one. */
export function commandOf(toolName: string, args: unknown): string | undefined {
	if (!COMMAND_TOOLS.has(toolName)) return undefined;
	if (args === null || typeof args !== "object") return undefined;
	const value = (args as Record<string, unknown>).command;
	return typeof value === "string" && value !== "" ? value : undefined;
}

/** Normalises a configured directory list: absolute, de-duplicated, existing order kept. */
export function normalizeRoots(roots: readonly string[], home: string = process.env.HOME ?? process.env.USERPROFILE ?? ""): string[] {
	const seen = new Set<string>();
	const result: string[] = [];
	for (const root of roots) {
		const trimmed = root.trim();
		if (trimmed === "") continue;
		const absolute = resolveToolPath(process.cwd(), trimmed, home).replace(/[\\/]+$/, "") || sep;
		const key = process.platform === "win32" ? absolute.toLowerCase() : absolute;
		if (seen.has(key)) continue;
		seen.add(key);
		result.push(absolute);
	}
	return result;
}

/** A directory entry as the console edits it. */
export interface DirectoryChoice {
	path: string;
	/** Whether a policy applies: a disabled entry is kept but ignored. */
	enabled: boolean;
}

export interface PermissionSettings {
	level: PermissionLevel;
	directories: DirectoryChoice[];
}

/**
 * Reads the stored settings into a live policy.
 *
 * The session's cwd is always a root: the agent is started *in* a project, and a
 * policy that has to be told where it is before it can read its own directory
 * would be a policy nobody configures correctly.
 */
export function policyFrom(settings: PermissionSettings, cwd: string): PermissionPolicy {
	const enabled = settings.directories.filter((entry) => entry.enabled).map((entry) => entry.path);
	return { level: settings.level, roots: normalizeRoots([cwd, ...enabled]) };
}

/** A one-line description, for logs and the console. */
export function describePolicy(policy: PermissionPolicy): string {
	const levels: Record<PermissionLevel, string> = {
		readonly: "只读",
		workspace: "工作区内可写",
		full: "完全权限",
	};
	return `${levels[policy.level]}（${policy.roots.length} 个目录）`;
}
