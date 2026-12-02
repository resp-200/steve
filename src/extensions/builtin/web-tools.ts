/**
 * Built-in plugin (Tier 1): network lookups — `web_search` and `web_fetch`.
 *
 * Like the local tools, this is a *capability*, so it lives in a plugin and the
 * front ends never learn the tool names. What it needs from the outside is one
 * thing: a search provider, configured in `~/.steve/.env`:
 *
 *   WEB_SEARCH_PROVIDER=tavily        (or exa / brave; unset = first with a key)
 *   TAVILY_API_KEY=tvly-...
 *
 * `web_search` is registered only when a provider has a key — `/tools` must never
 * list a tool that cannot work. `web_fetch` needs no key and is always
 * registered.
 *
 * Both tools are read-only and declare `permission: "auto"`. A lookup changes
 * nothing on the machine, and making the user approve every one of them teaches
 * the model to stop looking things up — which is the whole point of adding them.
 * The gates that still matter are inside the capability: `web_fetch` refuses
 * non-public addresses (steve often runs inside an intranet, where
 * `169.254.169.254` hands out cloud credentials), follows redirects only within
 * one origin, and caps what it reads.
 *
 * It is a Tier 1 plugin: shipped with the product, loaded by default, and its
 * failure is reported loudly rather than silently skipped.
 */
import { createWebTools, resolveSearchProvider, searchSettingsFor } from "../../features/web/web-tools.js";
import { freshEnv } from "../../model/config.js";
import type { ExtensionAPI, PluginTool } from "../api.js";

export function webTools(pi: ExtensionAPI): void {
	// `freshEnv()` is `process.env` with `~/.steve/.env` read again on top: a real
	// environment variable still wins, and a key written a second ago is seen.
	// Resolved per call, not once at load, so saving a key in the console changes
	// where the *next* query goes instead of the next process.
	const providerFor = () => {
		const env = freshEnv();
		const provider = resolveSearchProvider(env, (message) => pi.ctx.log(message));
		// The environment travels with the provider: the key must be read from the
		// same snapshot that found the provider, not from this process's
		// `process.env`, which never received `~/.steve/.env`.
		return provider ? { provider, env } : undefined;
	};

	// `WEB_SEARCH_PROVIDER=none` is a decision, not a missing key: no amount of
	// later configuration should conjure the tool back behind the user's back.
	const switchedOff = /^(none|off)$/i.test(freshEnv().WEB_SEARCH_PROVIDER?.trim() ?? "");
	const provider = switchedOff ? undefined : providerFor()?.provider;
	if (switchedOff) {
		pi.ctx.log("web_search disabled by WEB_SEARCH_PROVIDER=none; web_fetch stays available.");
	} else if (!provider) {
		pi.ctx.log(
			"web_search not registered: set TAVILY_API_KEY, EXA_API_KEY or BRAVE_API_KEY in ~/.steve/.env, " +
				"or unset WEB_SEARCH_PROVIDER to use the keyless DuckDuckGo fallback. web_fetch stays available.",
		);
	}

	// The console edits the same config the plugin reads (`~/.steve/.env`). Handing
	// the surface out here — rather than letting the server entry import the
	// capability — is what keeps "the front end never learns a capability".
	//
	// It is built on `freshEnv()`, not `process.env`: the console has to display
	// the key that is actually on disk. Reported bug: a key present in
	// `~/.steve/.env` showed as "not configured", because the serve process never
	// loads that file into its own environment.
	pi.ctx.admin.provide("search", searchSettingsFor(freshEnv));

	// Registered whenever there is a provider now *or* could be one later: a
	// process that booted without a key must still grow `web_search` once the
	// console saves one, without a restart.
	for (const tool of createWebTools(switchedOff ? {} : { providerFor })) {
		// The tool already carries its annotations (permission / metadata / describe);
		// hand them straight through like the other built-in plugins do.
		pi.registerTool(tool as unknown as PluginTool);
	}
	pi.ctx.log(`web tools: ${provider ? `${provider.id} search + fetch` : "search (no provider yet) + fetch"}`);
}
