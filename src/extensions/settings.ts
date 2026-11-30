/**
 * The settings surfaces a plugin may contribute to the admin console.
 *
 * A capability lives behind its plugin, and so does its configuration: the entry
 * renders and saves it, but the entry must not import the capability to do so.
 * The shape below is the whole vocabulary between the two — a plugin hands in an
 * object under an id, the entry looks up the ids it knows how to draw.
 *
 * The rule this preserves is the one the architecture test pins down: a front
 * end may *ask for one setting*, it may not *decide how the capability works*.
 * Keeping the types here (rather than in `features/contract.ts`) means the
 * capability imports the extension contract instead of the other way round.
 */

export interface SearchProviderState {
	id: string;
	label: string;
	/** Still works with nothing configured. */
	keyless: boolean;
	envKey?: string;
	hasKey: boolean;
	/** Where to get a key. Keyless providers have none. */
	signup?: string;
	/** What this source answers well — the same words the model is told. */
	blurb: string;
	/** Keyless, or its key is present. */
	usable: boolean;
}

/** The console's whole view of web search. Keys themselves never appear here. */
export interface SearchConfigView {
	providers: SearchProviderState[];
	keyless: string[];
	/** What `web_search` would use right now, or null when it is not registered. */
	active: string | null;
	requested: string | null;
	/** A named provider missing its key disables search instead of falling back. */
	pinned: boolean;
}

/** Result of one real query, for the console's "test" button. */
export interface SearchProbe {
	ok: boolean;
	provider: string;
	elapsedMs: number;
	count?: number;
	sample?: { title: string; url: string }[];
	error?: string;
}

/** What the web-tools capability exposes as its admin surface. */
export interface SearchSettingsApi {
	/** Environment variable that holds each provider's key. */
	readonly keyEnv: Record<string, string>;
	view(): SearchConfigView;
	save(input: { keys?: Record<string, string>; provider?: string }): Promise<string[]>;
	clear(id: string): Promise<string>;
	probe(id: string, options?: { query?: string; key?: string }): Promise<SearchProbe>;
}

/** Setting ids the admin entry knows how to render; anything else is ignored. */
export const ADMIN_SETTING_IDS = ["search"] as const;
export type AdminSettingId = (typeof ADMIN_SETTING_IDS)[number];

/**
 * A registry plugins fill in through `pi.ctx.admin`. Reading an id nobody
 * contributed returns `undefined`, which is also what an entry gets when the
 * owning plugin failed to load — it must render that as "not configured", not
 * crash.
 */
export interface AdminSurfaceRegistry {
	/**
	 * Contributes this plugin's admin surface. Unread ids are not an error: the
	 * entry simply does not draw anything for them.
	 */
	provide(id: AdminSettingId, surface: SearchSettingsApi): void;
	get(id: "search"): SearchSettingsApi | undefined;
	get(id: string): unknown;
}
