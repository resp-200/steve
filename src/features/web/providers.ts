/**
 * Search providers: the five sources `web_search` can answer from.
 *
 * A provider is one function from a query to `{ answer?, sources[] }`; nothing
 * above this file knows a vendor's wire format, and adding a source is one entry
 * in SEARCH_PROVIDERS. Two of them need no key at all, which is why a fresh
 * install has a working `web_search`.
 *
 * Every failure is a WebError whose message tells the model what to do next
 * ("set WEB_SEARCH_PROVIDER=wikipedia for a keyless fallback"), because a status
 * code on its own leaves it guessing.
 *
 * This is the vendor layer, split out of `web-tools.ts` so that file keeps to the
 * capability's own rules: URL hygiene, size caps, timeouts, HTML conversion.
 */
import { WebError, decodeEntities } from "./web-tools.js";

/* ------------------------------------------------------------------ */
/* Types                                                               */
/* ------------------------------------------------------------------ */

/** One citeable search hit. */
export interface WebSource {
	url: string;
	title?: string;
	snippet?: string;
	publishedAt?: string;
}

/** What a search provider answers. */
export interface SearchOutcome {
	/** A provider-generated summary, when the provider makes one. */
	answer?: string;
	sources: WebSource[];
	/** True when the provider returned more than we asked for. */
	truncated: boolean;
}

export interface SearchProvider {
	/** Stable id, also the `WEB_SEARCH_PROVIDER` value. */
	id: string;
	/** Env var that must hold an API key. `undefined` for keyless providers. */
	apiKeyEnv?: string;
	/** Alternate spellings accepted for `WEB_SEARCH_PROVIDER`. */
	aliases?: string[];
	/** One line for `web_search`'s description: what this source is good at. */
	blurb: string;
	/**
	 * Runs one query.
	 *
	 * `env` is the environment the provider was *resolved* from, and the key is
	 * read from it rather than from `process.env`. A process can hold a
	 * configuration its own `process.env` never received — `~/.steve/.env` is read
	 * into a copy (`freshEnv()`), and the serve entry never loads it globally — so
	 * re-reading `process.env` here would answer "no key" for a key the resolver
	 * had just found. Defaults to `process.env` for callers (CLI, tests) that
	 * always carry the real environment.
	 */
	search(query: string, maxResults: number, signal: AbortSignal, env?: NodeJS.ProcessEnv): Promise<SearchOutcome>;
}

/* ------------------------------------------------------------------ */
/* Providers that need a key                                           */
/* ------------------------------------------------------------------ */

/** JSON with a clear error when the endpoint answers HTML (usually a wrong URL). */
async function postJson(url: string, body: unknown, headers: Record<string, string>, signal: AbortSignal, what: string): Promise<any> {
	const response = await fetch(url, {
		method: "POST",
		signal,
		headers: { "content-type": "application/json", ...headers },
		body: JSON.stringify(body),
	});
	if (!response.ok) {
		const detail = (await response.text().catch(() => "")).slice(0, 300).trim();
		throw new WebError(`${what} returned HTTP ${response.status}${detail ? `: ${detail}` : ""}`);
	}
	return response.json();
}

/**
 * Asks the endpoint's own key from the environment the provider was resolved
 * from, never from a tool argument.
 */
function apiKey(id: string, env: string, from: NodeJS.ProcessEnv = process.env): string {
	const key = from[env]?.trim() ?? "";
	if (!key) throw new WebError(`web_search provider "${id}" needs ${env} in ~/.steve/.env.`);
	return key;
}

/** Tavily: clean summaries, an optional one-paragraph answer, generous free tier. */
export const tavilyProvider: SearchProvider = {
	id: "tavily",
	apiKeyEnv: "TAVILY_API_KEY",
	blurb: "Tavily (web search API)",
	async search(query, maxResults, signal, env = process.env) {
		const data = await postJson(
			"https://api.tavily.com/search",
			{ query, max_results: maxResults, include_answer: true, search_depth: "basic" },
			{ authorization: `Bearer ${apiKey("tavily", "TAVILY_API_KEY", env)}` },
			signal,
			"Tavily",
		);
		const results: any[] = Array.isArray(data?.results) ? data.results : [];
		return {
			...(typeof data?.answer === "string" && data.answer ? { answer: data.answer } : {}),
			sources: results.slice(0, maxResults).map((result) => ({
				url: String(result.url ?? ""),
				...(result.title ? { title: String(result.title) } : {}),
				...(result.content ? { snippet: String(result.content) } : {}),
				...(result.published_date ? { publishedAt: String(result.published_date) } : {}),
			})),
			truncated: results.length > maxResults,
		};
	},
};

/** Exa: semantic search with page text; the default in OpenCode. */
export const exaProvider: SearchProvider = {
	id: "exa",
	apiKeyEnv: "EXA_API_KEY",
	blurb: "Exa (semantic web search, returns page text)",
	async search(query, maxResults, signal, env = process.env) {
		const data = await postJson(
			"https://api.exa.ai/search",
			{ query, numResults: maxResults, contents: { text: { maxCharacters: 1_000 } } },
			{ "x-api-key": apiKey("exa", "EXA_API_KEY", env) },
			signal,
			"Exa",
		);
		const results: any[] = Array.isArray(data?.results) ? data.results : [];
		return {
			sources: results.slice(0, maxResults).map((result) => ({
				url: String(result.url ?? ""),
				...(result.title ? { title: String(result.title) } : {}),
				...(result.text ? { snippet: String(result.text).replace(/\s+/g, " ").slice(0, 400) } : {}),
				...(result.publishedDate ? { publishedAt: String(result.publishedDate) } : {}),
			})),
			truncated: results.length > maxResults,
		};
	},
};

/** Brave: cheapest per call, best for plain lookups; descriptions are HTML. */
export const braveProvider: SearchProvider = {
	id: "brave",
	apiKeyEnv: "BRAVE_API_KEY",
	blurb: "Brave (web search API)",
	async search(query, maxResults, signal, env = process.env) {
		const url = new URL("https://api.search.brave.com/res/v1/web/search");
		url.searchParams.set("q", query);
		url.searchParams.set("count", String(Math.min(maxResults, 20)));
		const response = await fetch(url, {
			signal,
			headers: { accept: "application/json", "x-subscription-token": apiKey("brave", "BRAVE_API_KEY", env) },
		});
		if (!response.ok) throw new WebError(`Brave returned HTTP ${response.status}.`);
		const data = (await response.json()) as { web?: { results?: any[] } };
		const results: any[] = Array.isArray(data.web?.results) ? data.web.results : [];
		return {
			sources: results.slice(0, maxResults).map((result) => ({
				url: String(result.url ?? ""),
				...(result.title ? { title: decodeEntities(String(result.title)) } : {}),
				...(result.description ? { snippet: decodeEntities(String(result.description).replace(/<[^>]*>/g, "")) } : {}),
				...(result.age ? { publishedAt: String(result.age) } : {}),
			})),
			truncated: results.length > maxResults,
		};
	},
};

/* ------------------------------------------------------------------ */
/* Keyless providers                                                   */
/* ------------------------------------------------------------------ */

/**
 * Both keyless providers read an endpoint that their own frontend reads. They
 * are the ones a user has without asking anyone for a credit card, and they are
 * also the ones that can break without notice, so each failure message says
 * what the model should do instead of just reporting a status code.
 */

/**
 * Shared by every provider that reads a public page or endpoint on the user's
 * behalf: an honest identity rather than a browser disguise, since these hosts
 * publish bot policies and pretending otherwise is how a machine gets banned.
 */
export const USER_AGENT = "steve/0.1 (+https://github.com/resp-200/steve)";

export interface DdgEntry {
	title?: string;
	u?: string;
	snippet?: string;
	first?: number;
}

export interface DdgPayload {
	/** Rows shaped `[{ first: 1 }, { result: {...} }, { result: {...} }]`. */
	results?: Array<{ result?: DdgEntry } | DdgEntry>;
}

/**
 * Titles and snippets in that payload arrive with the query's words wrapped in
 * highlight tags; stripping them leaves the sentence alone.
 */
function ddgText(value: string | undefined): string | undefined {
	if (!value) return undefined;
	const text = decodeEntities(value.replace(/<\/?[^>]+>/g, "")).replace(/\s+/g, " ").trim();
	return text || undefined;
}

/** `//duckduckgo.com/l/?uddg=<target>` carries the real URL; unwrap it. */
export function unwrapDdgUrl(href: string): string {
	try {
		const url = new URL(href, "https://duckduckgo.com/");
		const target = url.searchParams.get("uddg");
		return target ? decodeURIComponent(target) : url.href;
	} catch {
		return href;
	}
}

/** Sources from a DuckDuckGo payload, in order, ads dropped. */
export function ddgSources(payload: DdgPayload, maxResults: number): SearchOutcome {
	const entries: DdgEntry[] = [];
	for (const row of payload?.results ?? []) {
		if (row && typeof row === "object" && "result" in row) {
			if (row.result) entries.push(row.result);
		} else if (row && typeof row === "object" && "u" in row) {
			entries.push(row as DdgEntry);
		}
	}
	const usable = entries.filter((entry) => !entry.first && entry.u);
	return {
		sources: usable.slice(0, maxResults).map((entry) => ({
			url: unwrapDdgUrl(String(entry.u)),
			...(ddgText(entry.title) ? { title: ddgText(entry.title) } : {}),
			...(ddgText(entry.snippet) ? { snippet: ddgText(entry.snippet) } : {}),
		})),
		truncated: usable.length > maxResults,
	};
}

/**
 * DuckDuckGo, no key. Two steps: `/html/` hands the real result data to a
 * same-origin script instead of rendering it, so the page is a shell and the
 * answers come from the JSON endpoint it asks for.
 */
export const duckduckgoProvider: SearchProvider = {
	id: "duckduckgo",
	aliases: ["ddg"],
	blurb: "DuckDuckGo (keyless)",
	async search(query, maxResults, signal) {
		const headers = {
			"user-agent": USER_AGENT,
			accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
			"accept-language": "en-US,en;q=0.9",
		};
		const page = await fetch("https://html.duckduckgo.com/html/", {
			method: "POST",
			signal,
			headers: { ...headers, "content-type": "application/x-www-form-urlencoded" },
			body: new URLSearchParams({ q: query }).toString(),
		});
		if (!page.ok) throw new WebError(`DuckDuckGo returned HTTP ${page.status}.`);
		const html = await page.text();
		// 202 is the bot-challenge page: a 200-adjacent status with no results in it.
		if (/anomaly-modal/.test(html) || !/result__a|result-link/.test(html)) {
			throw new WebError(
				"DuckDuckGo is rate-limiting this machine (it served a bot-challenge page). " +
					"Retry later, set WEB_SEARCH_PROVIDER=wikipedia for a keyless fallback, or configure a search API key.",
			);
		}
		const match = /"(?:d\.)?duckduckgo\.com\/([a-z]\.js)"/i.exec(html) ?? /vqd="([^"]+)"/.exec(html);
		if (!match) throw new WebError("DuckDuckGo's result endpoint could not be located; the page layout may have changed.");
		const data = await postJson(
			`https://links.duckduckgo.com/${match[1]}`,
			{ query, vqd: match[1] },
			{ ...headers, referer: "https://html.duckduckgo.com/" },
			signal,
			"DuckDuckGo",
		);
		return ddgSources((data ?? {}) as DdgPayload, maxResults);
	},
};

/** Wikipedia's search API, no key. Reference material only: good for concepts, useless for "the latest version of X". */
export const wikipediaProvider: SearchProvider = {
	id: "wikipedia",
	blurb: "Wikipedia (keyless; reference pages only, no general web)",
	async search(query, maxResults, signal) {
		// Two wikis, queried at once and merged: an internal question is usually
		// phrased in one language, and nothing tells us up front which one it is.
		const [en, zh] = await Promise.all([
			wikiSearch("en.wikipedia.org", query, maxResults, signal),
			wikiSearch("zh.wikipedia.org", query, maxResults, signal),
		]);
		const seen = new Set<string>();
		const merged = [...zh, ...en].filter((source) => {
			if (seen.has(source.url)) return false;
			seen.add(source.url);
			return true;
		});
		return { sources: merged.slice(0, maxResults), truncated: merged.length > maxResults };
	},
};

async function wikiSearch(host: string, query: string, limit: number, signal: AbortSignal): Promise<WebSource[]> {
	const url = new URL(`https://${host}/w/api.php`);
	url.searchParams.set("action", "query");
	url.searchParams.set("list", "search");
	url.searchParams.set("srsearch", query);
	url.searchParams.set("srlimit", String(Math.min(limit, 10)));
	url.searchParams.set("format", "json");
	url.searchParams.set("origin", "*");
	const response = await fetch(url, { signal, headers: { "user-agent": USER_AGENT, accept: "application/json" } });
	if (!response.ok) return [];
	const data = (await response.json().catch(() => null)) as { query?: { search?: Array<{ title?: string; snippet?: string; timestamp?: string }> } } | null;
	return (data?.query?.search ?? [])
		.filter((hit) => hit.title)
		.map((hit) => ({
			url: `https://${host}/wiki/${encodeURIComponent(String(hit.title).replace(/ /g, "_"))}`,
			title: String(hit.title),
			...(hit.snippet ? { snippet: decodeEntities(String(hit.snippet).replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim() } : {}),
			...(hit.timestamp ? { publishedAt: String(hit.timestamp).slice(0, 10) } : {}),
		}));
}

/* ------------------------------------------------------------------ */
/* The table                                                           */
/* ------------------------------------------------------------------ */

/** Provider table, keyed by the `WEB_SEARCH_PROVIDER` value. */
export const SEARCH_PROVIDERS: Record<string, SearchProvider> = {
	tavily: tavilyProvider,
	exa: exaProvider,
	brave: braveProvider,
	duckduckgo: duckduckgoProvider,
	wikipedia: wikipediaProvider,
};

/** Providers that need a key, in preference order. */
export const KEYED_PROVIDERS: SearchProvider[] = [tavilyProvider, exaProvider, braveProvider];

/** Providers that work with nothing configured — the default tier. */
export const KEYLESS_PROVIDERS: SearchProvider[] = [duckduckgoProvider, wikipediaProvider];

/**
 * Which environment variable holds each provider's key. The console writes these
 * and the tool reads them, so the mapping lives here rather than in the console.
/**
 * Which provider `web_search` uses.
 *
 * Naming one is binding: `WEB_SEARCH_PROVIDER=brave` without a key registers no
 * search tool at all, rather than quietly searching somewhere else. Naming none
 * means the first keyed provider that has its key, and failing that a keyless
 * one — so a fresh install has a working `web_search` with nothing configured,
 * and adding a key silently upgrades it.
 */
export function resolveSearchProvider(env: NodeJS.ProcessEnv = process.env, log?: (message: string) => void): SearchProvider | undefined {
	const known = Object.keys(SEARCH_PROVIDERS).join(", ");
	const requested = env.WEB_SEARCH_PROVIDER?.trim().toLowerCase();
	if (requested === "none" || requested === "off") return undefined;

	if (requested) {
		const provider = SEARCH_PROVIDERS[requested] ?? Object.values(SEARCH_PROVIDERS).find((entry) => entry.aliases?.includes(requested));
		if (!provider) {
			log?.(`unknown WEB_SEARCH_PROVIDER "${requested}" (known: ${known}, none)`);
			return undefined;
		}
		if (provider.apiKeyEnv && !env[provider.apiKeyEnv]?.trim()) {
			log?.(`WEB_SEARCH_PROVIDER=${requested} needs ${provider.apiKeyEnv} in ~/.steve/.env; web_search is disabled.`);
			return undefined;
		}
		return provider;
	}

	const keyed = Object.values(SEARCH_PROVIDERS).find((provider) => provider.apiKeyEnv && env[provider.apiKeyEnv]?.trim());
	return keyed ?? KEYLESS_PROVIDERS[0];
}
