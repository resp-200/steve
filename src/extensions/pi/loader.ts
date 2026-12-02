/**
 * Pi-extension loader: finds steve-hosted pi extensions and loads each one
 * through the adapter.
 *
 * One file → one pi extension. The module's default export is called with the
 * adapted `ExtensionAPI`; whatever it registers is recorded by steve's host like
 * any other plugin's registrations. Failures are per file: a broken extension is
 * reported with its message and the remaining extensions still load.
 */
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { stat } from "node:fs/promises";
import { registerHooks, stripTypeScriptTypes } from "node:module";
import { basename, dirname, resolve as resolvePath, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
	createExtensionAPI,
	createExtensionContext,
	type ExtensionRecords,
	type ExtensionContext,
	type ModelInfo,
	type WorkspacePolicy,
} from "../api.js";
import { createPiAdapter, createPiEventBus, type PiExtensionApi, type PiModelDescriptor } from "./adapter.js";
import { ensurePiModuleShims, listPiExtensionFiles, piExtensionDir, type PiExtensionSource, type PiExtensionStoreEntry } from "./store.js";

export type PiExtensionStatus = "loaded" | "failed" | "disabled" | "external";

/** What the console shows for one pi extension. */
export interface PiExtensionInfo {
	name: string;
	file: string;
	source: PiExtensionSource;
	enabled: boolean;
	status: PiExtensionStatus;
	error?: string;
	bytes: number;
	mtimeMs: number;
	/** npm package name and version, when the extension was installed from npm. */
	packageName?: string;
	version?: string;
	tools: string[];
	commands: string[];
	hooks: string[];
	/** pi API members this extension used that steve could not honour. */
	unsupported: string[];
}

/** One loaded extension: the handler set plus the context it was built with. */
export interface LoadedPiExtension {
	file: string;
	records: ExtensionRecords;
	ctx: ExtensionContext;
}

export interface PiLoadError {
	file: string;
	message: string;
}

export interface PiExtensionGroupOptions {
	cwd: string;
	mode: "cli" | "acp";
	sessionId?: string;
	workspace: WorkspacePolicy;
	model: ModelInfo;
	/** Models the grounding-style extensions may call (`completeSimple`). */
	models?: PiModelDescriptor[];
	log: (message: string) => void;
}

export interface PiExtensionGroup {
	plugins: LoadedPiExtension[];
	info: PiExtensionInfo[];
	errors: PiLoadError[];
}

/**
 * Strips types for a `.ts` file inside the managed directory.
 *
 * Node refuses type stripping under `node_modules`, and pi packages ship their
 * sources (`pi.extensions` points at `src/index.ts`), so the npm-installed case
 * needs the explicit pass. The experimental warning the helper emits is not
 * actionable for a user whose package merely happens to be TypeScript, so it is
 * filtered out of this one call.
 */
function stripTypes(source: string, file: string): string {
	const original = process.emitWarning;
	process.emitWarning = ((warning: unknown, ...rest: unknown[]) => {
		const text = typeof warning === "string" ? warning : String((warning as { message?: unknown }).message ?? "");
		if (text.includes("stripTypeScriptTypes is an experimental feature")) return;
		(original as (...args: unknown[]) => void).call(process, warning, ...rest);
	}) as typeof process.emitWarning;
	try {
		try {
			// Plain erasure keeps line numbers; packages written with parameter
			// properties (constructor(private x: T)) need the transform pass.
			return stripTypeScriptTypes(source, { mode: "strip", sourceUrl: file });
		} catch {
			return stripTypeScriptTypes(source, { mode: "transform", sourceUrl: file });
		}
	} finally {
		process.emitWarning = original;
	}
}

/** Roots whose `.ts` sources are imported with `.js` specifiers (TS style). */
const resolveRoots = new Set<string>();

/**
 * True when a path lives under one of the managed roots. Both the configured
 * and the resolved form are compared: on macOS `/var` is a symlink to
 * `/private/var`, and node reports module URLs with the resolved one.
 */
function insideManaged(path: string): boolean {
	for (const root of resolveRoots) {
		if (path.startsWith(`${root}${sep}`)) return true;
		try {
			if (path.startsWith(`${realpathSync(root)}${sep}`)) return true;
		} catch {
			/* the root disappeared: keep the literal comparison */
		}
	}
	return false;
}
let resolveHooksRegistered = false;

/**
 * Node's type stripping requires the exact file name, while TypeScript sources
 * (and every pi package published as source) import `./runtime.js` next to
 * `runtime.ts`. This maps that one case, only for files inside the pi extension
 * directory, so a package loads the way it does under pi.
 */
function ensurePiResolveHooks(): void {
	if (resolveHooksRegistered) return;
	resolveHooksRegistered = true;
	registerHooks({
		resolve(specifier, context, nextResolve) {
			if (!specifier.startsWith(".") || !specifier.endsWith(".js") || context.parentURL === undefined || resolveRoots.size === 0) {
				return nextResolve(specifier, context);
			}
			let parent: string;
			try {
				parent = fileURLToPath(context.parentURL);
			} catch {
				return nextResolve(specifier, context);
			}
			if (!insideManaged(parent)) return nextResolve(specifier, context);
			const candidate = resolvePath(dirname(parent), `${specifier.slice(0, -3)}.ts`);
			if (!existsSync(candidate)) return nextResolve(specifier, context);
			return nextResolve(pathToFileURL(candidate).href, context);
		},
		load(url, context, nextLoad) {
			// The import carries `?v=<mtime>`; the file type comes from the path alone.
			const pathname = new URL(url).pathname;
			if (!pathname.endsWith(".ts") && !pathname.endsWith(".mts")) return nextLoad(url, context);
			const file = fileURLToPath(url);
			if (!insideManaged(file)) return nextLoad(url, context);
			return { format: "module", source: stripTypes(readFileSync(file, "utf8"), file), shortCircuit: true };
		},
	});
}

function hooksOf(records: ExtensionRecords): string[] {
	const hooks: string[] = [];
	if (records.toolCallHandlers.length > 0) hooks.push("tool_call");
	if (records.toolResultHandlers.length > 0) hooks.push("tool_result");
	if (records.contextHandlers.length > 0) hooks.push("context");
	if (records.headerHandlers.length > 0) hooks.push("before_provider_headers");
	hooks.push(...records.eventHandlers.keys());
	return hooks;
}

function infoFromEntry(entry: PiExtensionStoreEntry): PiExtensionInfo {
	return {
		name: entry.name,
		file: entry.file,
		source: entry.source,
		enabled: entry.enabled,
		status: entry.source === "pi" ? "external" : entry.enabled ? "failed" : "disabled",
		bytes: entry.bytes,
		mtimeMs: entry.mtimeMs,
		...(entry.packageName !== undefined ? { packageName: entry.packageName } : {}),
		...(entry.version !== undefined ? { version: entry.version } : {}),
		tools: [],
		commands: [],
		hooks: [],
		unsupported: [],
	};
}

/**
 * Loads every enabled pi extension and returns both the registrations (for the
 * host) and the metadata (for the console). External pi files are listed but
 * never executed from pi's directory: steve only runs code the user imported.
 */
export async function loadPiExtensionGroup(options: PiExtensionGroupOptions): Promise<PiExtensionGroup> {
	const plugins: LoadedPiExtension[] = [];
	const info: PiExtensionInfo[] = [];
	const errors: PiLoadError[] = [];

	let entries: PiExtensionStoreEntry[];
	try {
		entries = listPiExtensionFiles({ includePiHome: true });
	} catch (error) {
		errors.push({ file: "pi-extensions", message: error instanceof Error ? error.message : String(error) });
		return { plugins, info, errors };
	}

	const loadable = entries.filter((entry) => entry.source !== "pi" && entry.enabled);
	if (loadable.length > 0) {
		resolveRoots.add(piExtensionDir());
		ensurePiResolveHooks();
		try {
			const shims = ensurePiModuleShims({ log: options.log });
			if (shims.skipped) options.log(`[pi] module shims unavailable: ${shims.skipped}`);
			else if (shims.written.length > 0) options.log(`[pi] wrote ${shims.written.length} module shim file(s) for bare imports`);
		} catch (error) {
			// A read-only home still runs extensions that import nothing bare.
			options.log(`[pi] module shims unavailable: ${error instanceof Error ? error.message : String(error)}`);
		}
	}

	const bus = createPiEventBus();

	for (const entry of entries) {
		const record = infoFromEntry(entry);
		info.push(record);
		if (record.status === "external" || record.status === "disabled") continue;

		const ctx = createExtensionContext({
			cwd: options.cwd,
			mode: options.mode,
			workspace: options.workspace,
			model: options.model,
			...(options.sessionId !== undefined ? { sessionId: options.sessionId } : {}),
			log: (message) => options.log(`[pi ${entry.name}] ${message}`),
		});

		try {
			const { api, records } = createExtensionAPI(ctx);
			const adapter = createPiAdapter(api, {
				label: basename(entry.file),
				log: options.log,
				bus,
				...(options.models !== undefined ? { models: options.models } : {}),
			});
			// npm packages may declare several entry files; each one is a factory.
			for (const file of entry.files ?? [entry.file]) {
				// The mtime in the specifier is what makes reload pick up an edited file:
				// a bare import would be served from the module cache.
				const stats = await stat(file).catch(() => undefined);
				const url = `${pathToFileURL(file).href}?v=${Math.floor(stats?.mtimeMs ?? entry.mtimeMs)}`;
				const module = (await import(url)) as { default?: (pi: PiExtensionApi) => unknown };
				if (typeof module.default !== "function") {
					throw new Error(`default export must be a function: export default (pi) => { … } (${basename(file)})`);
				}
				await module.default(adapter.pi);
			}
			await adapter.startSession();

			plugins.push({ file: entry.file, records, ctx });
			record.status = "loaded";
			record.tools = records.tools.map((tool) => tool.name);
			record.commands = records.commands.map((command) => command.name);
			record.hooks = hooksOf(records);
			record.unsupported = adapter.unsupported;
			options.log(`[pi] loaded ${entry.name}`);
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			record.status = "failed";
			record.error = message;
			errors.push({ file: entry.file, message });
			options.log(`[pi] failed to load ${entry.name}: ${message}`);
		}
	}

	return { plugins, info, errors };
}
