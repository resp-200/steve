/**
 * Web search / web fetch: the two read-only tools that let the model look things
 * up on the network.
 *
 * The capability lives here, the plugin shell lives in
 * `extensions/builtin/web-tools.ts` — the same split as the local tools, so an
 * entry point never learns a tool name or a provider's wire format.
 *
 * This file keeps the part that has to be right about the *local machine*:
 *
 *   1. **A fetched URL is untrusted input that reaches the local network.**
 *      steve runs on the user's own machine — often inside a company intranet —
 *      so a private address is refused before a socket opens, including after
 *      every redirect (a public host that redirects to `169.254.169.254` is the
 *      classic way to read a cloud host's credentials).
 *   2. **Caps belong to the product, not the model.** Source count, output
 *      characters and timeouts are options here; the model only asks a question.
 *   3. **The model sees text, not wire formats.** Both tools format their own
 *      output, and a failure is a sentence that says what to do next.
 *
 * The rest of the capability lives next door: the vendor layer in
 * `search-providers.ts`, the console's view of the config in `search-config.ts`,
 * the page converter in `html-to-markdown.ts`. Everything is re-exported below,
 * so the plugin and the tests keep one import.
 */
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { Type, type AgentTool } from "../contract.js";
import { decodeEntities, htmlToMarkdown } from "./html-to-markdown.js";
import { SEARCH_PROVIDERS, USER_AGENT, resolveSearchProvider, type SearchOutcome, type SearchProvider } from "./providers.js";
import type { AnnotatedTool } from "../tools/annotations.js";

// The capability's whole surface, exported from one place: the plugin and the
// tests import this module and never need to know which file a provider or a
// setting now lives in.
export {
	KEYED_PROVIDERS,
	KEYLESS_PROVIDERS,
	SEARCH_PROVIDERS,
	USER_AGENT,
	ddgSources,
	duckduckgoProvider,
	exaProvider,
	braveProvider,
	resolveSearchProvider,
	tavilyProvider,
	unwrapDdgUrl,
	wikipediaProvider,
	type DdgEntry,
	type DdgPayload,
	type SearchOutcome,
	type SearchProvider,
	type WebSource,
} from "./providers.js";
export { decodeEntities, htmlToMarkdown } from "./html-to-markdown.js";
export {
	SEARCH_KEY_ENV,
	SEARCH_SIGNUP,
	clearSearchKey,
	probeSearchProvider,
	saveSearchConfig,
	searchConfigView,
	searchProviderState,
	searchProviders,
	searchSettingsFor,
} from "./config.js";


/* ------------------------------------------------------------------ */
/* Limits (product policy, not model arguments)                        */
/* ------------------------------------------------------------------ */

/** Sources one `web_search` returns by default; `8` matches DSH and OpenCode's Exa default. */
export const WEB_SEARCH_MAX_RESULTS = 8;
/** Hard ceiling on `maxResults`, whatever the model asks for. */
export const WEB_SEARCH_RESULT_CEILING = 20;
/** Characters of a fetched page handed to the model. */
export const WEB_FETCH_MAX_OUTPUT_CHARS = 200_000;
/** Bytes read off the wire before decoding stops. */
export const WEB_FETCH_MAX_BYTES = 5_000_000;
/** Redirect hops a `web_fetch` follows (same-origin only). */
export const WEB_FETCH_MAX_REDIRECTS = 3;

/* ------------------------------------------------------------------ */
/* Types                                                               */
/* ------------------------------------------------------------------ */

export interface FetchOutcome {
	/** Final URL after allowed redirects. */
	url: string;
	status: number;
	/** The body as markdown (HTML) or verbatim (text). */
	text: string;
	contentType: string;
	/** True when a size or character cap cut the body. */
	truncated: boolean;
}

export interface WebToolOptions {
	/** Search provider to register; omit `web_search` entirely when unknown. */
	provider?: SearchProvider;
	/**
	 * Late provider resolver.
	 *
	 * Settings are saved to `~/.steve/.env` and are supposed to apply without a
	 * restart, so `web_search` has to ask the files again each time: a key added
	 * (or removed) in the console must change where the *next* query goes, not the
	 * next process. Returning `undefined` turns the call into a sentence that names
	 * the fix instead of a silent DuckDuckGo answer.
	 */
	providerFor?: () => ResolvedSearchProvider | undefined;
	/** Per-request timeout for both tools. Default: 30s. */
	timeoutMs?: number;
	/** Default `web_search` source count. Default: 8. */
	maxResults?: number;
	/** Cap on `web_fetch` output. Default: 200 000 characters. */
	maxOutputChars?: number;
	/** Allow private/loopback addresses (tests only). Default: false. */
	allowPrivateHosts?: boolean;
	/** DNS resolution override (tests point it at a local server). */
	resolveHost?: (host: string) => Promise<string[]>;
}

/**
 * A provider plus the environment it was resolved from.
 *
 * The pair travels together because the key must come from the same snapshot
 * that found the provider: a key can live in `~/.steve/.env` without ever
 * reaching `process.env` (see `freshEnv()`).
 */
export interface ResolvedSearchProvider {
	provider: SearchProvider;
	env?: NodeJS.ProcessEnv;
}

/** Errors a tool reports back to the model verbatim: they say what to do next. */
export class WebError extends Error {}

/* ------------------------------------------------------------------ */
/* URL hygiene + SSRF                                                  */
/* ------------------------------------------------------------------ */

const MAX_URL_LENGTH = 4_096;

/** `URL` for a safe http(s) URL; throws with a reason the model can act on. */
export function validateFetchUrl(input: string): URL {
	if (input.length > MAX_URL_LENGTH) throw new WebError(`URL exceeds ${MAX_URL_LENGTH} characters.`);
	let url: URL;
	try {
		url = new URL(input);
	} catch {
		throw new WebError(`"${input}" is not a valid URL.`);
	}
	if (url.protocol !== "http:" && url.protocol !== "https:") {
		throw new WebError(`Only http and https URLs can be fetched, not "${url.protocol}".`);
	}
	if (url.username || url.password) throw new WebError("URLs with embedded credentials are refused.");
	return url;
}

/** A refusal is a policy decision, not a name-resolution failure. */
function blocked(reason: string): WebError {
	return new WebError(`${reason} Private-network addresses are not reachable through web_fetch.`);
}

/**
 * Whether an IP literal is private, loopback, link-local or otherwise not a
 * public internet address. Covers IPv4, IPv6 and IPv4-mapped IPv6.
 */
export function isPrivateAddress(ip: string): boolean {
	const version = isIP(ip);
	if (version === 4) return isPrivateV4(ip);
	if (version === 6) return isPrivateV6(ip);
	return false;
}

function isPrivateV4(ip: string): boolean {
	const [a = 0, b = 0] = ip.split(".").map(Number);
	if (a === 0 || a === 10 || a === 127) return true;
	if (a === 169 && b === 254) return true; // link-local, incl. 169.254.169.254 metadata
	if (a === 172 && b >= 16 && b <= 31) return true;
	if (a === 192 && b === 168) return true;
	if (a === 100 && b >= 64 && b <= 127) return true; // carrier-grade NAT
	if (a === 198 && (b === 18 || b === 19)) return true;
	if (a >= 224) return true; // multicast + reserved
	return false;
}

function isPrivateV6(raw: string): boolean {
	const address = raw.toLowerCase().split("%")[0] ?? "";
	if (address === "::" || address === "::1") return true;
	// An IPv4-mapped literal keeps its IPv4 policy: ::ffff:127.0.0.1 is loopback.
	const mapped = address.match(/^::(?:ffff:)?(\d+\.\d+\.\d+\.\d+)$/);
	if (mapped?.[1]) return isPrivateV4(mapped[1]);
	if (address.startsWith("fe80")) return true; // link-local
	if (address.startsWith("fc") || address.startsWith("fd")) return true; // unique local
	if (address.startsWith("ff")) return true; // multicast
	return false;
}

/**
 * Resolve a URL's host and refuse it when any address it maps to is not public.
 *
 * Resolving here (instead of letting `fetch` do it later) is what makes the check
 * meaningful: the addresses we inspect are the addresses the request would use.
 * A host that resolves to several addresses is refused if *any* of them is
 * private, because which one is dialled is not ours to choose.
 */
export async function assertPublicHost(url: URL, resolve: (host: string) => Promise<string[]>): Promise<void> {
	const host = url.hostname.replace(/^\[|\]$/g, "");
	if (isIP(host)) {
		if (isPrivateAddress(host)) throw blocked(`"${host}" is a private address.`);
		return;
	}
	if (/^(localhost|.*\.localhost|.*\.local|.*\.internal)$/i.test(host)) throw blocked(`"${host}" is not a public hostname.`);

	let addresses: string[];
	try {
		addresses = await resolve(host);
	} catch {
		throw new WebError(`Could not resolve "${host}".`);
	}
	if (addresses.length === 0) throw new WebError(`Could not resolve "${host}".`);
	for (const address of addresses) {
		if (isPrivateAddress(address)) throw blocked(`"${host}" resolves to a private address (${address}).`);
	}
}

/* ------------------------------------------------------------------ */
/* Fetch                                                               */
/* ------------------------------------------------------------------ */

/** Body kinds `web_fetch` renders. Anything else is refused before reading. */
export type BodyKind = "html" | "text";

export function classifyContentType(contentType: string | null): BodyKind | undefined {
	const mime = (contentType ?? "").replace(/;.*$/s, "").trim().toLowerCase();
	if (mime === "text/html" || mime === "application/xhtml+xml") return "html";
	if (mime.startsWith("text/")) return "text";
	if (mime === "application/json" || mime === "application/xml" || mime.endsWith("+json") || mime.endsWith("+xml")) return "text";
	return undefined;
}

/** `charset=` from a Content-Type, for decoding non-UTF-8 pages. */
export function charsetOf(contentType: string | null): string | undefined {
	const match = /charset\s*=\s*"?([\w.:-]+)"?/i.exec(contentType ?? "");
	return match?.[1]?.toLowerCase();
}

const REDIRECT_STATUS = new Set([301, 302, 303, 307, 308]);

function isSameOrigin(a: URL, b: URL): boolean {
	return a.protocol === b.protocol && a.hostname === b.hostname && a.port === b.port;
}

/** Reads at most `limit` bytes; reports whether the body continued past it. */
async function readBounded(response: Response, limit: number, signal: AbortSignal): Promise<{ bytes: Uint8Array; truncated: boolean }> {
	if (!response.body) return { bytes: new Uint8Array(), truncated: false };
	const reader = response.body.getReader();
	const chunks: Uint8Array[] = [];
	let total = 0;
	let truncated = false;
	try {
		for (;;) {
			const { done, value } = await reader.read();
			if (done) break;
			if (!value) continue;
			if (total + value.length > limit) {
				chunks.push(value.subarray(0, limit - total));
				truncated = true;
				break;
			}
			chunks.push(value);
			total += value.length;
		}
	} finally {
		if (truncated) await reader.cancel().catch(() => undefined);
		reader.releaseLock();
	}
	// `reason` is the abort reason, not an Error: pi reports what is thrown, so it
	// has to be a sentence either way.
	if (signal.aborted) throw new WebError(signal.reason instanceof Error ? signal.reason.message : "the download was cancelled.");
	const bytes = new Uint8Array(total + (truncated ? limit - total : 0));
	let offset = 0;
	for (const chunk of chunks) {
		bytes.set(chunk, offset);
		offset += chunk.length;
	}
	return { bytes, truncated };
}

/**
 * Fetch one URL: validate it, follow same-origin redirects only, cap the body,
 * decode it and render it. Every hop is re-validated, so a redirect cannot walk
 * the request into the local network.
 */
export async function fetchUrl(
	rawUrl: string,
	options: {
		timeoutMs?: number;
		maxOutputChars?: number;
		allowPrivateHosts?: boolean;
		resolveHost?: (host: string) => Promise<string[]>;
		/** The caller's cancellation; the timeout is added on top of it. */
		signal?: AbortSignal;
	} = {},
): Promise<FetchOutcome> {
	const timeoutMs = options.timeoutMs ?? 30_000;
	const maxOutputChars = options.maxOutputChars ?? WEB_FETCH_MAX_OUTPUT_CHARS;
	const resolve = options.resolveHost ?? (async (host: string) => (await lookup(host, { all: true })).map((entry) => entry.address));
	const check = async (url: URL): Promise<void> => {
		if (!options.allowPrivateHosts) await assertPublicHost(url, resolve);
	};

	const timer = AbortSignal.timeout(timeoutMs);
	const signal = options.signal ? AbortSignal.any([options.signal, timer]) : timer;
	let url = validateFetchUrl(rawUrl);
	await check(url);

	for (let hop = 0; ; hop += 1) {
		const response = await fetch(url, {
			redirect: "manual",
			signal,
			headers: {
				// An honest identity: some hosts serve different content to unknown UAs.
				"user-agent": USER_AGENT,
				accept: "text/html,application/xhtml+xml,text/plain;q=0.9,application/json;q=0.8,*/*;q=0.5",
			},
		}).catch((error: unknown) => {
			if (options.signal?.aborted) throw new WebError("the call was cancelled.");
			if (timer.aborted) throw new WebError(`${url.href} timed out after ${timeoutMs}ms.`);
			throw new WebError(`Could not reach ${url.host}: ${error instanceof Error ? error.message : String(error)}`);
		});

		if (REDIRECT_STATUS.has(response.status)) {
			await response.body?.cancel().catch(() => undefined);
			const location = response.headers.get("location");
			if (!location) throw new WebError(`HTTP ${response.status} redirect from ${url.href} without a Location header.`);
			if (hop >= WEB_FETCH_MAX_REDIRECTS) throw new WebError(`Exceeded ${WEB_FETCH_MAX_REDIRECTS} redirects starting at ${rawUrl}.`);
			const next = new URL(location, url);
			// Cross-origin redirects are refused: each new origin should need a fresh
			// tool call, so the user's rule ("only this host") cannot be walked around.
			if (!isSameOrigin(url, next)) {
				throw new WebError(`${url.href} redirected to another origin (${next.origin}). Fetch that URL directly instead.`);
			}
			url = validateFetchUrl(next.href);
			await check(url);
			continue;
		}

		const contentType = response.headers.get("content-type");
		const kind = classifyContentType(contentType);
		if (!kind) {
			await response.body?.cancel().catch(() => undefined);
			throw new WebError(`${url.href} returned ${contentType ?? "an unknown content type"}; web_fetch reads HTML and text only.`);
		}
		if (!response.ok) {
			await response.body?.cancel().catch(() => undefined);
			throw new WebError(`${url.href} returned HTTP ${response.status} ${response.statusText}.`.trim());
		}

		const { bytes, truncated: bodyCut } = await readBounded(response, WEB_FETCH_MAX_BYTES, signal);
		const decoded = decodeBody(bytes, charsetOf(contentType));
		const rendered = kind === "html" ? htmlToMarkdown(decoded) : decoded;
		const text = rendered.length > maxOutputChars ? rendered.slice(0, maxOutputChars) : rendered;
		return {
			url: url.href,
			status: response.status,
			text,
			contentType: contentType ?? "",
			truncated: bodyCut || text.length !== rendered.length,
		};
	}
}

/** Decode with the declared charset, falling back to UTF-8 rather than mangling. */
export function decodeBody(bytes: Uint8Array, charset: string | undefined): string {
	if (charset && charset !== "utf-8" && charset !== "utf8") {
		try {
			return new TextDecoder(charset).decode(bytes);
		} catch {
			// Unknown label: UTF-8 below is the better guess for a modern page.
		}
	}
	return new TextDecoder("utf-8").decode(bytes);
}


/* ------------------------------------------------------------------ */
/* Formatting                                                          */
/* ------------------------------------------------------------------ */

/** Label for a source: its title, else its hostname, else the raw URL. */
function sourceLabel(url: string, title: string | undefined): string {
	if (title) return title;
	try {
		return new URL(url).hostname;
	} catch {
		return url;
	}
}

/**
 * The model-facing text of a search. The closing instruction is not decoration:
 * telling the model to cite inside the tool result is the one place it reads on
 * every call, and it is what turns "I looked it up" into a verifiable claim.
 */
export function formatSearchOutput(query: string, outcome: SearchOutcome): string {
	const parts: string[] = [];
	if (outcome.answer) parts.push(outcome.answer);
	if (outcome.sources.length > 0) {
		const lines = outcome.sources.map((source) => {
			const meta = [source.snippet, source.publishedAt ? `(${source.publishedAt})` : ""].filter(Boolean).join(" ");
			return `- [${sourceLabel(source.url, source.title)}](${source.url})${meta ? ` — ${meta}` : ""}`;
		});
		parts.push(`Sources:\n${lines.join("\n")}`);
	} else if (!outcome.answer) {
		parts.push(`No results found for "${query}".`);
	}
	if (outcome.truncated) parts.push(`(Showing the first ${outcome.sources.length} sources. Refine the query for more.)`);
	parts.push("Cite the relevant URLs above as markdown links in your answer.");
	return parts.join("\n\n");
}

/** The model-facing text of a fetch: a one-line provenance header, then content. */
export function formatFetchOutput(outcome: FetchOutcome): string {
	const header = `Fetched ${outcome.url} (HTTP ${outcome.status}, ${outcome.contentType || "unknown type"})`;
	const body = outcome.text.trim() || "(the page had no readable text)";
	const footer = outcome.truncated ? "\n\n(Content truncated. Fetch a more specific URL or section for the full text.)" : "";
	return `${header}\n\n${body}${footer}`;
}

/* ------------------------------------------------------------------ */
/* Tools                                                               */
/* ------------------------------------------------------------------ */

const SearchParams = Type.Object({
	query: Type.String({ description: "What to look up. Phrase it like a search query, with the year for anything time-sensitive." }),
	maxResults: Type.Optional(Type.Number({ description: `How many sources to return (1-${WEB_SEARCH_RESULT_CEILING}). Default ${WEB_SEARCH_MAX_RESULTS}.` })),
});

const FetchParams = Type.Object({
	url: Type.String({ description: "Absolute http(s) URL to fetch. Inline the exact page that holds the answer, not a homepage." }),
});

type SearchParams = Parameters<AgentTool<typeof SearchParams>["execute"]>[1];
type FetchParams = Parameters<AgentTool<typeof FetchParams>["execute"]>[1];

/**
 * Build the web tools for one session.
 *
 * `web_search` only exists when a provider with a key is configured. Both tools
 * are read-only and declare `permission: "auto"`: a lookup has no side effects,
 * and asking every time teaches the model to stop looking things up. The fetch
 * `describe` still tells the user which host is about to be contacted.
 */
/**
 * Runs one tool call so that every failure reaches the model as a failure.
 *
 * The tool contract is "throw to fail": the runtime turns a thrown error into an
 * `isError` tool result, while a returned result always reads as a success. So a
 * throw is never swallowed here — anything this module did not raise itself is
 * reported as one sentence that says what happened (cancelled, timed out, or the
 * error's own message), and `WebError`s pass through because they already say
 * what to do next.
 *
 * The call gets the caller's cancellation signal combined with a timeout, so the
 * model hitting stop cancels the request instead of leaving it running.
 */
async function run<T>(signal: AbortSignal, timeoutMs: number, call: (signal: AbortSignal) => Promise<T>): Promise<T> {
	const timer = AbortSignal.timeout(timeoutMs);
	const combined = AbortSignal.any([signal, timer]);
	try {
		return await call(combined);
	} catch (error) {
		if (error instanceof WebError) throw error;
		if (signal.aborted) throw new WebError("the call was cancelled.");
		if (timer.aborted) throw new WebError(`the call timed out after ${timeoutMs}ms.`);
		throw new WebError(error instanceof Error ? error.message : String(error));
	}
}

/** pi hands `execute` a signal that may be absent; the tools always want one. */
function callerSignal(signal: AbortSignal | undefined): AbortSignal {
	return signal ?? new AbortController().signal;
}

export function createWebTools(options: WebToolOptions = {}): AnnotatedTool[] {
	const timeoutMs = options.timeoutMs ?? 30_000;
	const defaultResults = Math.min(options.maxResults ?? WEB_SEARCH_MAX_RESULTS, WEB_SEARCH_RESULT_CEILING);
	// Typed loosely on purpose: each tool is built against its own schema, and the
	// registry erases the parameter type anyway.
	const tools: AnnotatedTool[] = [];
	// The provider as registered, and the late resolver for sources that can
	// change while this process runs. At least one of the two names a provider.
	const registered = options.provider;
	const providerFor = options.providerFor;
	/** The provider and the environment to read its key from, at call time. */
	const resolveProvider = (): ResolvedSearchProvider | undefined => {
		if (providerFor) return providerFor();
		return registered ? { provider: registered } : undefined;
	};

	if (registered ?? providerFor) {
		// The description names the source, so it is written for the provider in
		// effect now; a late switch is still visible through `details.provider`.
		const described = resolveProvider()?.provider;
		const searchTool: AnnotatedTool<typeof SearchParams> = {
			name: "web_search",
			label: "Web search",
			description:
				`Search the web via ${described?.blurb ?? "the configured search source"} and return up to ${defaultResults} sources (title, URL, snippet, date). ` +
				"Use it for facts you do not know or that change over time — versions, prices, news, API signatures, library usage. " +
				(described?.id === "wikipedia"
					? "This source is an encyclopedia: it is good for definitions and background and will not have current releases or prices, so fetch the project's own site for those. "
					: "") +
				"Follow up with web_fetch on a promising URL when a snippet is not enough.",
			permission: "auto",
			metadata: { kind: "search", title: (args) => `Search ${(args as { query?: string })?.query ?? "the web"}` },
			parameters: SearchParams,
			execute: (_toolCallId, params: SearchParams, signal?: AbortSignal) =>
				run(callerSignal(signal), timeoutMs, async (searchSignal) => {
					const query = params.query.trim();
					if (!query) throw new WebError("query must be a non-empty string.");
					const resolved = resolveProvider();
					// A pinned provider whose key was just removed, or a key that was just
					// deleted, must say so: silently answering from DuckDuckGo is how the
					// setting looked "lost" in the first place.
					if (!resolved) {
						throw new WebError(
							"no search provider is configured any more; set a search API key in the console (admin → 联网搜索) " +
								"or unset WEB_SEARCH_PROVIDER to use the keyless DuckDuckGo fallback. web_fetch still works.",
						);
					}
					const requested = Math.floor(params.maxResults ?? defaultResults);
					const maxResults = Math.max(1, Math.min(Number.isFinite(requested) ? requested : defaultResults, WEB_SEARCH_RESULT_CEILING));
					const outcome = await resolved.provider.search(query, maxResults, searchSignal, resolved.env);
					return {
						content: [{ type: "text", text: formatSearchOutput(query, outcome) }],
						details: { provider: resolved.provider.id, query, sources: outcome.sources, truncated: outcome.truncated },
					};
				}),
		};
		tools.push(searchTool as AnnotatedTool);
	}

	const fetchTool: AnnotatedTool<typeof FetchParams> = {
		name: "web_fetch",
		label: "Web fetch",
		description:
			"Fetch one URL and return its content as markdown (HTML pages) or text. " +
			"Only http(s), only public hosts, redirects within the same origin, and a bounded amount of text.",
		permission: "auto",
		metadata: { kind: "fetch", title: (args) => `Fetch ${hostOf((args as { url?: string })?.url)}` },
		describe: (args) => {
			const url = (args as { url?: string })?.url;
			return { summary: `fetch ${url ?? "(no URL)"}` };
		},
		parameters: FetchParams,
		execute: (_toolCallId, params: FetchParams, signal?: AbortSignal) =>
			run(callerSignal(signal), timeoutMs, async (fetchSignal) => {
				if (!params.url.trim()) throw new WebError("url must be a non-empty string.");
				const outcome = await fetchUrl(params.url.trim(), {
					timeoutMs,
					signal: fetchSignal,
					...(options.maxOutputChars !== undefined ? { maxOutputChars: options.maxOutputChars } : {}),
					...(options.allowPrivateHosts !== undefined ? { allowPrivateHosts: options.allowPrivateHosts } : {}),
					...(options.resolveHost !== undefined ? { resolveHost: options.resolveHost } : {}),
				});
				return {
					content: [{ type: "text", text: formatFetchOutput(outcome) }],
					details: { url: outcome.url, status: outcome.status, contentType: outcome.contentType, truncated: outcome.truncated },
				};
			}),
	};
	tools.push(fetchTool as AnnotatedTool);

	return tools;
}

function hostOf(url: string | undefined): string {
	if (!url) return "a page";
	try {
		return new URL(url).hostname;
	} catch {
		return url;
	}
}

