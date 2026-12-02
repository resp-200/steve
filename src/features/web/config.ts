/**
 * Web search settings: what the console shows, saves, and tests.
 *
 * The tool reads its provider from the environment; this file is the one place
 * that writes those values back to `~/.steve/.env`. It exists as its own module
 * because it is the *only* part of the capability with a side effect on disk —
 * everything else is either pure (URL checks, HTML conversion) or reads the
 * network.
 *
 * The admin entry never imports this: the plugin hands it over through
 * `ctx.admin.provide("search", …)`, so the console can edit the config without
 * learning how the capability works.
 */
import { envFilePath, updateEnvFile } from "../config/load.js";
import { KEYED_PROVIDERS, KEYLESS_PROVIDERS, SEARCH_PROVIDERS, resolveSearchProvider, type SearchProvider } from "./providers.js";
import type { SearchConfigView, SearchProbe, SearchProviderState, SearchSettingsApi } from "../../extensions/settings.js";

/**
 * Which environment variable holds each provider's key. The console writes these
 * and the tool reads them, so the mapping lives beside the settings rather than in
 * the console.
 */
export const SEARCH_KEY_ENV: Record<string, string> = {
	tavily: "TAVILY_API_KEY",
	exa: "EXA_API_KEY",
	brave: "BRAVE_API_KEY",
};

/** Where each keyed provider hands out keys — the console links here. */
export const SEARCH_SIGNUP: Record<string, string> = {
	tavily: "https://app.tavily.com",
	exa: "https://dashboard.exa.ai",
	brave: "https://brave.com/search/api",
};

/** A provider's console-facing state. Keys themselves never leave the process. */
export function searchProviderState(provider: SearchProvider, env: NodeJS.ProcessEnv = process.env): SearchProviderState {
	const envKey = provider.apiKeyEnv;
	const hasKey = envKey ? (env[envKey]?.trim() ?? "") !== "" : false;
	return {
		id: provider.id,
		label: provider.blurb.replace(/\s*\(.*\)$/, ""),
		keyless: envKey === undefined,
		...(envKey ? { envKey } : {}),
		signup: SEARCH_SIGNUP[provider.id] ?? "",
		hasKey,
		blurb: provider.blurb,
		usable: envKey === undefined || hasKey,
	};
}

/** Every provider, keyed first, in the order the console lists them. */
export function searchProviders(): SearchProvider[] {
	return [...KEYED_PROVIDERS, ...KEYLESS_PROVIDERS];
}

export function searchConfigView(env: NodeJS.ProcessEnv = process.env): SearchConfigView {
	const requested = env.WEB_SEARCH_PROVIDER?.trim().toLowerCase();
	const active = resolveSearchProvider(env, () => undefined);
	return {
		providers: searchProviders().map((provider) => searchProviderState(provider, env)),
		keyless: KEYLESS_PROVIDERS.map((provider) => provider.id),
		active: active ? active.id : null,
		requested: requested ?? null,
		pinned: requested !== undefined && requested !== "none" && requested !== "off",
	};
}

/**
 * Write search settings to `~/.steve/.env`. Returns the keys it touched so the
 * caller can report what changed without re-reading the file.
 */
export async function saveSearchConfig(input: { keys?: Record<string, string>; provider?: string }, env: NodeJS.ProcessEnv = process.env): Promise<string[]> {
	const updates: Record<string, string | undefined> = {};
	for (const [id, raw] of Object.entries(input.keys ?? {})) {
		const envKey = SEARCH_KEY_ENV[id];
		if (!envKey) throw new Error(`unknown search provider "${id}"`);
		const value = raw.trim();
		if (value === "") continue;
		if (/\s/.test(value)) throw new Error(`${id} key must not contain whitespace`);
		updates[envKey] = value;
	}
	if (input.provider !== undefined) {
		const provider = input.provider.trim().toLowerCase();
		if (provider !== "" && provider !== "none" && SEARCH_PROVIDERS[provider] === undefined) {
			throw new Error(`unknown search provider "${provider}"`);
		}
		updates.WEB_SEARCH_PROVIDER = provider === "" ? undefined : provider;
	}
	if (Object.keys(updates).length === 0) throw new Error("nothing to update; leave a field blank to keep it");
	await updateEnvFile(updates);
	for (const [key, value] of Object.entries(updates)) {
		if (value === undefined || value === "") delete env[key];
		else env[key] = value;
	}
	return Object.keys(updates);
}

/** Remove one provider's key. Refuses when none is stored, so a typo cannot look like success. */
export async function clearSearchKey(id: string, env: NodeJS.ProcessEnv = process.env): Promise<string> {
	const envKey = SEARCH_KEY_ENV[id.trim().toLowerCase()];
	if (!envKey || (env[envKey]?.trim() ?? "") === "") throw new Error(`no stored key for search provider "${id}"`);
	await updateEnvFile({ [envKey]: "" });
	delete env[envKey];
	return envKey;
}

/**
 * Send one real query through a provider. A key passed in (typed but not saved
 * yet) wins over the stored one and is restored afterwards, so testing never
 * changes what the next session uses.
 */
export async function probeSearchProvider(id: string, options: { query?: string; key?: string; env?: NodeJS.ProcessEnv } = {}): Promise<SearchProbe> {
	const env = options.env ?? process.env;
	const provider = SEARCH_PROVIDERS[id.trim().toLowerCase()];
	if (!provider) throw new Error(`unknown search provider "${id}"`);
	const envKey = provider.apiKeyEnv;
	const stored = envKey ? (env[envKey]?.trim() ?? "") : "";
	const key = options.key?.trim() || stored;
	if (envKey && key === "") throw new Error(`enter a ${envKey} first`);
	const before = envKey ? env[envKey] : undefined;
	if (envKey && key !== stored) env[envKey] = key;
	const started = Date.now();
	try {
		// `env` carries the key this probe resolved (a typed one, or the stored one),
		// so the provider must read it from there rather than from `process.env`.
		const outcome = await provider.search(options.query?.trim() || "web search", 3, AbortSignal.timeout(20_000), env);
		return {
			ok: true,
			provider: provider.id,
			elapsedMs: Date.now() - started,
			count: outcome.sources.length,
			sample: outcome.sources.slice(0, 3).map((source) => ({ title: source.title ?? source.url, url: source.url })),
		};
	} catch (error) {
		return { ok: false, provider: provider.id, elapsedMs: Date.now() - started, error: error instanceof Error ? error.message : String(error) };
	} finally {
		if (envKey) {
			if (before === undefined) delete env[envKey];
			else env[envKey] = before;
		}
	}
}

/**
 * The settings surface the admin entry uses. One object, so the entry depends on
 * the contract rather than on how the capability is assembled.
 *
 * `env` is a *reader*, not a snapshot: the console must describe the
 * configuration that would apply to the next message, and `~/.steve/.env` is
 * written outside this process's `process.env` (see `freshEnv()`). A surface
 * built on `process.env` alone reports "no key" for a key that is on disk —
 * exactly the "my Tavily config disappeared" report.
 */
export function searchSettingsFor(env: () => NodeJS.ProcessEnv): SearchSettingsApi {
	return {
		keyEnv: SEARCH_KEY_ENV,
		view: () => searchConfigView(env()),
		save: (input) => saveSearchConfig(input, env()),
		clear: (id) => clearSearchKey(id, env()),
		probe: (id, options) => probeSearchProvider(id, { ...options, env: env() }),
	};
}
