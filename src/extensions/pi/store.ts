/**
 * Pi-extension storage.
 *
 * Steve hosts pi (`pi-coding-agent`) style extensions through an adapter; the
 * files themselves live in one managed directory so the admin console can
 * import, read, enable, disable and delete them without touching the catalog:
 *
 *   ~/.steve/pi-extensions/*.mjs|js|ts   managed (imported from the console)
 *   ~/.steve/pi-extensions/node_modules  npm packages installed from the console
 *   STEVE_PI_EXTENSIONS=a,b              extra files or directories, read-only here
 *   ~/.pi/agent/extensions/*.ts          detected, listed, not loaded from there
 *
 * The disabled list is a separate JSON file, so importing a file and enabling it
 * stay two independent decisions.
 */
import { execFile } from "node:child_process";
import { createRequire } from "node:module";
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, extname, join, resolve } from "node:path";
import { promisify } from "node:util";
import { pathToFileURL } from "node:url";
import { steveHomeDir } from "../../model/config.js";

/** Suffixes a pi extension may use; `.ts` works because Node strips types on import. */
export const PI_EXTENSION_SUFFIXES = [".mjs", ".js", ".ts", ".mts"] as const;

const STATE_FILE = "pi-extensions.json";
/** Import limit: an extension is code, not data; 512 KiB is far beyond any real one. */
export const PI_SOURCE_LIMIT = 512 * 1024;

/** Where a pi extension file was found. */
export type PiExtensionSource = "steve" | "path" | "pi" | "npm";

const run = promisify(execFile);

export interface PiExtensionStoreEntry {
	/** File name as shown in the console (`hello.ts`). */
	name: string;
	file: string;
	source: PiExtensionSource;
	/** False when the user disabled it (or when it lives in pi's own directory). */
	enabled: boolean;
	bytes: number;
	mtimeMs: number;
	/** For npm packages: the package name and version shown next to the row. */
	packageName?: string;
	version?: string;
	/** npm packages may declare several entry files; the loader imports all of them. */
	files?: string[];
}

export interface PiExtensionState {
	disabled: string[];
}

export interface PiStoreOptions {
	home?: string;
	env?: NodeJS.ProcessEnv;
}

/** `~/.steve/pi-extensions` (the managed directory). */
export function piExtensionDir(home: string = steveHomeDir()): string {
	return join(home, "pi-extensions");
}

/** `~/.steve/pi-extensions.json` (the disabled list). */
export function piExtensionStatePath(home: string = steveHomeDir()): string {
	return join(home, STATE_FILE);
}

/** pi's own global extension directory: listed only, never imported from here. */
export function piHomeExtensionDirs(): string[] {
	return [join(homedir(), ".pi", "agent", "extensions")];
}

/** Files or directories named by `STEVE_PI_EXTENSIONS` (comma separated). */
export function piExtensionPaths(env: NodeJS.ProcessEnv = process.env): string[] {
	return (env.STEVE_PI_EXTENSIONS ?? "")
		.split(",")
		.map((entry) => entry.trim())
		.filter(Boolean)
		.map((entry) => resolve(entry));
}

/** npm package names, including scoped ones (`@scope/pkg`). */
export function isPiPackageName(name: string): boolean {
	return /^(?:@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*$/i.test(name.trim());
}

export function isPiExtensionName(name: string): boolean {
	const trimmed = name.trim();
	if (trimmed === "" || trimmed !== name || basename(trimmed) !== trimmed) return false;
	if (trimmed.startsWith(".")) return false;
	const suffix = extname(trimmed).toLowerCase();
	return (PI_EXTENSION_SUFFIXES as readonly string[]).includes(suffix);
}

/** Reads the disabled list; a missing or corrupt file means "nothing disabled". */
export function readPiExtensionState(home: string = steveHomeDir()): PiExtensionState {
	let raw: string;
	try {
		raw = readFileSync(piExtensionStatePath(home), "utf8");
	} catch {
		return { disabled: [] };
	}
	try {
		const parsed = JSON.parse(raw) as { disabled?: unknown };
		const disabled = Array.isArray(parsed.disabled)
			? [...new Set(parsed.disabled.filter((entry): entry is string => typeof entry === "string" && entry.trim() !== ""))]
			: [];
		return { disabled };
	} catch {
		return { disabled: [] };
	}
}

/** Writes the disabled list atomically (rename over the old file). */
export function writePiExtensionState(state: PiExtensionState, home: string = steveHomeDir()): void {
	const path = piExtensionStatePath(home);
	mkdirSync(dirname(path), { recursive: true });
	const temporary = `${path}.${process.pid}.tmp`;
	writeFileSync(temporary, `${JSON.stringify({ disabled: [...new Set(state.disabled)].sort() }, null, "\t")}\n`, "utf8");
	renameSync(temporary, path);
}

function entryFor(file: string, source: PiExtensionSource, disabled: ReadonlySet<string>): PiExtensionStoreEntry | undefined {
	let stats;
	try {
		stats = statSync(file);
	} catch {
		return undefined;
	}
	if (!stats.isFile()) return undefined;
	const name = basename(file);
	return { name, file, source, enabled: source !== "pi" && !disabled.has(name), bytes: stats.size, mtimeMs: stats.mtimeMs };
}

function filesIn(directory: string, source: PiExtensionSource, disabled: ReadonlySet<string>): PiExtensionStoreEntry[] {
	let names: string[];
	try {
		if (!statSync(directory).isDirectory()) return [];
		names = readdirSync(directory);
	} catch {
		return [];
	}

	const entries: PiExtensionStoreEntry[] = [];
	for (const name of names.sort()) {
		if (name === "node_modules" || name.startsWith(".")) continue;
		if (!isPiExtensionName(name)) continue;
		const entry = entryFor(join(directory, name), source, disabled);
		if (entry) entries.push(entry);
	}
	return entries;
}

/** `~/.steve/pi-extensions/node_modules`, where npm-installed packages land. */
export function piNodeModulesDir(home: string = steveHomeDir()): string {
	return join(piExtensionDir(home), "node_modules");
}

interface PiPackageManifest {
	name: string;
	version?: string;
	extensions: string[];
}

/** Reads `package.json` and its `pi.extensions` entry files (pi's manifest field). */
function readPiPackageManifest(directory: string): PiPackageManifest | undefined {
	let parsed: { name?: unknown; version?: unknown; pi?: { extensions?: unknown } };
	try {
		parsed = JSON.parse(readFileSync(join(directory, "package.json"), "utf8")) as typeof parsed;
	} catch {
		return undefined;
	}
	const declared = parsed.pi?.extensions;
	const list = Array.isArray(declared) ? declared : typeof declared === "string" ? [declared] : [];
	const files = list
		.filter((entry): entry is string => typeof entry === "string" && entry.trim() !== "")
		.map((entry) => resolve(directory, entry))
		.filter((file) => existsSync(file));
	if (files.length === 0) return undefined;
	return {
		name: typeof parsed.name === "string" && parsed.name.trim() !== "" ? parsed.name : basename(directory),
		...(typeof parsed.version === "string" ? { version: parsed.version } : {}),
		extensions: files,
	};
}

/** Every npm pi package under `node_modules`, one row per package. */
function packagesIn(home: string, disabled: ReadonlySet<string>): PiExtensionStoreEntry[] {
	const modules = piNodeModulesDir(home);
	let names: string[];
	try {
		if (!statSync(modules).isDirectory()) return [];
		names = readdirSync(modules).sort();
	} catch {
		return [];
	}

	const directories: string[] = [];
	for (const name of names) {
		if (name.startsWith(".")) continue;
		const full = join(modules, name);
		if (name.startsWith("@")) {
			try {
				for (const child of readdirSync(full).sort()) directories.push(join(full, child));
			} catch {
				/* not a scope directory */
			}
			continue;
		}
		directories.push(full);
	}

	const entries: PiExtensionStoreEntry[] = [];
	for (const directory of directories) {
		const manifest = readPiPackageManifest(directory);
		if (!manifest) continue;
		let stats;
		try {
			stats = statSync(manifest.extensions[0] ?? directory);
		} catch {
			continue;
		}
		entries.push({
			name: manifest.name,
			file: manifest.extensions[0] ?? directory,
			source: "npm",
			enabled: !disabled.has(manifest.name),
			bytes: stats.isFile() ? stats.size : 0,
			mtimeMs: stats.mtimeMs,
			packageName: manifest.name,
			...(manifest.version !== undefined ? { version: manifest.version } : {}),
			files: manifest.extensions,
		});
	}
	return entries;
}

/**
 * Every pi extension steve knows about: the managed directory first, then
 * `STEVE_PI_EXTENSIONS` paths, then pi's own directory (listed for import only).
 * Duplicates are collapsed by absolute path, first source winning.
 */
export function listPiExtensionFiles(options: PiStoreOptions & { includePiHome?: boolean } = {}): PiExtensionStoreEntry[] {
	const home = options.home ?? steveHomeDir();
	const env = options.env ?? process.env;
	const disabled = new Set(readPiExtensionState(home).disabled);
	const found: PiExtensionStoreEntry[] = [];
	const seen = new Set<string>();

	const push = (entry: PiExtensionStoreEntry | undefined): void => {
		if (!entry) return;
		const key = resolve(entry.file);
		if (seen.has(key)) return;
		seen.add(key);
		found.push(entry);
	};

	for (const entry of filesIn(piExtensionDir(home), "steve", disabled)) push(entry);
	for (const entry of packagesIn(home, disabled)) push(entry);

	for (const path of piExtensionPaths(env)) {
		let directory = false;
		try {
			directory = statSync(path).isDirectory();
		} catch {
			continue;
		}
		if (directory) {
			for (const entry of filesIn(path, "path", disabled)) push(entry);
		} else {
			push(entryFor(path, "path", disabled));
		}
	}

	if (options.includePiHome !== false) {
		for (const directory of piHomeExtensionDirs()) {
			for (const entry of filesIn(directory, "pi", disabled)) push(entry);
		}
	}

	return found;
}

/** Finds one entry by file name (`hello.ts`) or npm package name; the first match wins. */
export function findPiExtensionFile(name: string, options: PiStoreOptions & { includePiHome?: boolean } = {}): PiExtensionStoreEntry | undefined {
	return listPiExtensionFiles(options).find((entry) => entry.name === name);
}

export type PiExtensionSourceRead = { ok: true; entry: PiExtensionStoreEntry; content: string } | { ok: false; reason: string };

/** Reads an extension file for the console's source view. */
export function readPiExtensionSource(name: string, options: PiStoreOptions = {}): PiExtensionSourceRead {
	const entry = findPiExtensionFile(name, { ...options, includePiHome: true });
	if (!entry) return { ok: false, reason: `no pi extension named "${name}"` };
	if (entry.bytes > PI_SOURCE_LIMIT) return { ok: false, reason: `file is too large to display (${entry.bytes} bytes)` };
	try {
		return { ok: true, entry, content: readFileSync(entry.file, "utf8") };
	} catch (error) {
		return { ok: false, reason: error instanceof Error ? error.message : String(error) };
	}
}

function assertWritableName(name: string): string {
	if (!isPiExtensionName(name) && !isPiPackageName(name)) {
		throw new Error(`"${name}" is not a pi extension file name (expected <name>.mjs, .js, .ts or .mts) or an npm package name`);
	}
	return name;
}

/**
 * Writes an imported file into the managed directory (overwriting a same-named
 * one, so re-import is the update path) and enables it.
 */
export function importPiExtension(input: { filename: string; source: string }, options: PiStoreOptions = {}): PiExtensionStoreEntry {
	const home = options.home ?? steveHomeDir();
	const name = assertWritableName(input.filename.trim());
	const source = input.source;
	if (typeof source !== "string" || source.trim() === "") throw new Error("extension source is empty");
	const bytes = Buffer.byteLength(source, "utf8");
	if (bytes > PI_SOURCE_LIMIT) throw new Error(`extension is too large (${bytes} bytes, limit ${PI_SOURCE_LIMIT})`);
	if (!/\bexport\s+default\b/.test(source) && !/\bmodule\.exports\b/.test(source)) {
		throw new Error("a pi extension must export its factory: `export default (pi) => { … }`");
	}

	const directory = piExtensionDir(home);
	mkdirSync(directory, { recursive: true });
	writeFileSync(join(directory, name), source, "utf8");

	const state = readPiExtensionState(home);
	if (state.disabled.includes(name)) writePiExtensionState({ disabled: state.disabled.filter((entry) => entry !== name) }, home);
	const entry = entryFor(join(directory, name), "steve", new Set());
	if (!entry) throw new Error(`import wrote "${name}" but it could not be read back`);
	return entry;
}

/** Deletes a managed extension file, or uninstalls an npm package. */
export function deletePiExtension(name: string, options: PiStoreOptions = {}): boolean {
	const home = options.home ?? steveHomeDir();
	assertWritableName(name);
	const existed = isPiPackageName(name) && !isPiExtensionName(name) ? uninstallPiPackage(name, options) : deleteFile(name, home);
	if (!existed) return false;
	const state = readPiExtensionState(home);
	if (state.disabled.includes(name)) writePiExtensionState({ disabled: state.disabled.filter((entry) => entry !== name) }, home);
	return true;
}

function deleteFile(name: string, home: string): boolean {
	const file = join(piExtensionDir(home), name);
	if (!existsSync(file)) return false;
	unlinkSync(file);
	return true;
}

/** Removes an npm package directory (`@scope/name` removes the scope folder when empty). */
export function uninstallPiPackage(name: string, options: PiStoreOptions = {}): boolean {
	const home = options.home ?? steveHomeDir();
	const directory = join(piNodeModulesDir(home), ...name.split("/"));
	if (!existsSync(directory)) return false;
	rmSync(directory, { recursive: true, force: true });
	if (name.startsWith("@")) {
		try {
			const scope = dirname(directory);
			if (readdirSync(scope).length === 0) rmSync(scope, { recursive: true, force: true });
		} catch {
			/* nothing left to prune */
		}
	}
	return true;
}

/** npm package spec: a name, optionally pinned (`pi-computer-use`, `pkg@1.2.3`, `@scope/pkg@next`). */
function packageNameOf(spec: string): string {
	const at = spec.lastIndexOf("@");
	return at > 0 ? spec.slice(0, at) : spec;
}

const PACKAGE_SPEC = /^(?:@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*(?:@[a-z0-9^~.+*-]+)?$/i;

export interface PiPackageInstallResult {
	name: string;
	version?: string;
	file: string;
}

/**
 * Installs an npm package into the managed `node_modules` (registry specs only;
 * `git:`/`file:` are refused so the console never reaches outside npm).
 *
 * The cache is steve's own: a locked-down `~/.npm` must not make the console's
 * install button fail.
 */
export async function installPiPackage(spec: string, options: PiStoreOptions = {}): Promise<PiPackageInstallResult> {
	const trimmed = spec.trim();
	if (!PACKAGE_SPEC.test(trimmed)) throw new Error(`"${trimmed}" is not an npm package spec (use name or name@version)`);
	const home = options.home ?? steveHomeDir();
	const directory = piExtensionDir(home);
	const cache = join(home, ".npm-cache");
	mkdirSync(directory, { recursive: true });
	try {
		await run(
			"npm",
			["install", "--prefix", directory, "--cache", cache, "--no-audit", "--no-fund", "--omit=dev", "--no-save", trimmed],
			{ cwd: directory, timeout: 180_000, maxBuffer: 16 * 1024 * 1024, env: { ...process.env, npm_config_cache: cache } },
		);
	} catch (error) {
		const stderr = (error as { stderr?: string }).stderr ?? "";
		const reason = stderr.trim().split("\n").slice(-3).join(" ").trim();
		throw new Error(`npm install ${trimmed} failed${reason === "" ? "" : `: ${reason}`}`);
	}

	const wanted = packageNameOf(trimmed);
	const entry = listPiExtensionFiles({ home }).find((candidate) => candidate.source === "npm" && (candidate.name === wanted || candidate.packageName === wanted));
	if (!entry) {
		throw new Error(`${trimmed} installed but declares no pi.extensions entries, so steve cannot load it`);
	}
	return { name: entry.name, ...(entry.version !== undefined ? { version: entry.version } : {}), file: entry.file };
}

/** Enables/disables one extension by file name (missing entries keep the list clean). */
export function setPiExtensionEnabled(name: string, enabled: boolean, options: PiStoreOptions = {}): void {
	const home = options.home ?? steveHomeDir();
	assertWritableName(name);
	const state = readPiExtensionState(home);
	const next = state.disabled.filter((entry) => entry !== name);
	if (!enabled) next.push(name);
	writePiExtensionState({ disabled: next }, home);
}

function writeIfChanged(file: string, content: string): boolean {
	try {
		if (readFileSync(file, "utf8") === content) return false;
	} catch {
		/* missing: write it */
	}
	mkdirSync(dirname(file), { recursive: true });
	writeFileSync(file, content, "utf8");
	return true;
}

export interface PiShimResult {
	/** Files written (empty when nothing changed). */
	written: string[];
	/** Why shims are unavailable (`typebox` could not be resolved). */
	skipped?: string;
}

/**
 * Points the bare imports real pi extensions use at the copies steve already
 * runs on: `typebox`, `@sinclair/typebox`, the pi packages (both the current
 * `@earendil-works/*` names and the pre-rename `@mariozechner/*` ones).
 *
 * They are written as tiny re-export packages under the managed
 * `node_modules`, so an extension copied from a pi project — or installed from
 * npm — loads without a bundler. Steve still takes no dependency on them in its
 * own tree: the real paths come from `createRequire`, never from an import.
 */
export function ensurePiModuleShims(options: PiStoreOptions & { log?: (message: string) => void } = {}): PiShimResult {
	const require = createRequire(import.meta.url);
	// `import.meta.resolve` goes through the ESM resolver, which is what the pi
	// packages require: their `exports` maps declare only the "import" condition,
	// so `require.resolve` refuses them.
	const resolveUrl = (specifier: string): string | undefined => {
		try {
			return (import.meta as unknown as { resolve(specifier: string): string }).resolve(specifier);
		} catch {
			try {
				return pathToFileURL(require.resolve(specifier)).href;
			} catch {
				return undefined;
			}
		}
	};

	const typeboxUrl = resolveUrl("typebox");
	if (typeboxUrl === undefined) return { written: [], skipped: "typebox is not resolvable from this steve install" };

	const home = options.home ?? steveHomeDir();
	const modules = join(piExtensionDir(home), "node_modules");
	const real = resolveUrl;
	const written: string[] = [];
	const reexport = (url: string): string => `// Generated by steve: pi extensions import this specifier; steve already ships it.\nexport * from ${JSON.stringify(url)};\n`;
	const identity = "\n/** pi's helper is an identity function; steve's tools are plain definitions. */\nexport function defineTool(tool) {\n\treturn tool;\n}\n";

	const piAi = real("@earendil-works/pi-ai");
	const piAiCompat = real("@earendil-works/pi-ai/compat");
	const piAgentCore = real("@earendil-works/pi-agent-core");

	const shims: { directory: string; name: string; files: Record<string, string>; exports?: Record<string, string> }[] = [
		{ directory: join(modules, "typebox"), name: "typebox", files: { "index.js": reexport(typeboxUrl) } },
		{ directory: join(modules, "@sinclair", "typebox"), name: "@sinclair/typebox", files: { "index.js": reexport(typeboxUrl) } },
	];
	if (piAi) {
		shims.push({
			directory: join(modules, "@earendil-works", "pi-ai"),
			name: "@earendil-works/pi-ai",
			files: { "index.js": reexport(piAi), ...(piAiCompat ? { "compat.js": reexport(piAiCompat) } : {}) },
			...(piAiCompat ? { exports: { ".": "./index.js", "./compat": "./compat.js" } } : {}),
		});
		// The pre-rename package name is what most published pi extensions import.
		shims.push({
			directory: join(modules, "@mariozechner", "pi-ai"),
			name: "@mariozechner/pi-ai",
			files: { "index.js": reexport(piAiCompat ?? piAi), ...(piAiCompat ? { "compat.js": reexport(piAiCompat) } : {}) },
			...(piAiCompat ? { exports: { ".": "./index.js", "./compat": "./compat.js" } } : {}),
		});
	}
	if (piAgentCore) {
		shims.push({ directory: join(modules, "@earendil-works", "pi-agent-core"), name: "@earendil-works/pi-agent-core", files: { "index.js": reexport(piAgentCore) } });
	}
	for (const name of ["@earendil-works/pi-coding-agent", "@mariozechner/pi-coding-agent"]) {
		const [scope, leaf] = name.split("/") as [string, string];
		shims.push({ directory: join(modules, scope, leaf), name, files: { "index.js": `${reexport(typeboxUrl)}${identity}` } });
	}

	for (const shim of shims) {
		const manifest = JSON.stringify(
			{ name: shim.name, version: "steve-module-shim", type: "module", main: "./index.js", ...(shim.exports ? { exports: shim.exports } : { exports: { ".": "./index.js" } }) },
			null,
			"\t",
		);
		if (writeIfChanged(join(shim.directory, "package.json"), `${manifest}\n`)) written.push(join(shim.directory, "package.json"));
		for (const [file, content] of Object.entries(shim.files)) {
			if (writeIfChanged(join(shim.directory, file), content)) written.push(join(shim.directory, file));
		}
	}

	return { written };
}
