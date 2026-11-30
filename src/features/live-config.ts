/**
 * Live model configuration: a process that can boot without a usable provider,
 * and a config that is re-resolved on every turn instead of being frozen at boot.
 *
 * Why this exists. Before, `steve start` on a fresh machine died in `loadConfig()`
 * ("Missing required environment variable LLM_API_KEY") before the console was
 * even listening — so the one place that could fix the problem was unreachable,
 * and saving a provider always ended with "需重启服务生效". The rule now is:
 *
 *   - a missing/broken provider never stops the process; it is a *state*, and the
 *     console has to be able to show it and fix it;
 *   - every turn asks this module for the config as the files are *now*, so
 *     saving or activating a provider takes effect on the next message;
 *   - a turn with no usable provider fails with an actionable message instead of
 *     a 401 from a gateway or a stack trace.
 *
 * The state never carries secrets anywhere it does not already go: it is read
 * from `~/.steve/admin.json` and `~/.steve/.env`, both of which the console owns.
 */
import { readAdminConfig, applyProvider, activeProvider, configFromProvider, type AdminConfig } from "./admin-config.js";
import { envConfig, freshEnv, loadConfig, type AppConfig } from "../model/config.js";
import type { ModelInfo } from "../types.js";

/** Which side of the console's three-way precedence produced the model in use. */
export type ModelConfigSource = "console" | "env" | "none";

/** Everything the console and the failure message need to explain the situation. */
export interface ModelConfigState {
	/** `none` means "the process has no usable model right now". */
	source: ModelConfigSource;
	/** The model in effect, or `undefined` when nothing usable is configured. */
	config?: AppConfig;
	/**
	 * The same model, minus the credential: safe to serialize to the console.
	 *
	 * `config` carries the API key, so it must never leave the process — the admin
	 * API answers with this shape instead, and a test asserts the key cannot be
	 * found in it.
	 */
	view?: ModelConfigView;
	/** One line, safe to show in the console (no keys, no base URLs with tokens). */
	reason?: string;
	/** The provider entry the console would activate next, for the fix-it link. */
	activeProviderId?: string;
	activeProviderName?: string;
	providerCount: number;
	/** `~/.steve/.env` was readable but incomplete — worth saying, not fatal. */
	envProblem?: string;
}

/**
 * What may cross the process boundary (admin API, logs, error messages). The
 * `config` slot is dropped rather than blanked: a key that exists nowhere cannot
 * leak, and every consumer of the console view wants `view` anyway.
 */
export type PublicModelConfigState = Omit<ModelConfigState, "config">;

export function publicState(state: ModelConfigState): PublicModelConfigState {
	const { config: _dropped, ...rest } = state;
	return rest;
}

/** The console-facing half of {@link ModelConfigState}: everything but the key. */
export interface ModelConfigView {
	modelId?: string;
	providerName?: string;
	baseUrl?: string;
	api?: string;
	supportsImages?: boolean;
	contextWindow?: number;
	maxTokens?: number;
}

export function modelConfigView(config: AppConfig | undefined): ModelConfigView | undefined {
	if (config === undefined) return undefined;
	const { id, name, baseUrl, api, input, contextWindow, maxTokens } = config.model;
	return { modelId: id, providerName: name, baseUrl, api: String(api), supportsImages: input.includes("image"), contextWindow, maxTokens };
}

export interface ModelConfigResolution {
	/** The console's saved providers; empty when the file cannot be read. */
	admin: AdminConfig;
	state: ModelConfigState;
}

/** One line, no secrets: what is wrong with the environment half of the config. */
function describeEnvProblem(error: unknown): string {
	const message = error instanceof Error ? error.message : String(error);
	// The "Missing required environment variable X" text already names the fix.
	return message.replace(/\s+/g, " ").trim();
}

/**
 * Resolves the config a turn started right now should use.
 *
 * Precedence is unchanged from boot (`resolveRuntimeConfig`): the active console
 * provider wins, otherwise `~/.steve/.env`. The difference is that failing to
 * find one produces a *state* instead of an exception.
 *
 * @param admin set when the caller already read `admin.json` (the console does,
 *   to answer the same request); omitted means "read it again".
 */
export async function resolveLiveModelConfig(options: { admin?: AdminConfig; logger?: (message: string) => void } = {}): Promise<ModelConfigResolution> {
	let admin: AdminConfig;
	try {
		admin = options.admin ?? (await readAdminConfig(options.logger));
	} catch (error) {
		// A hand-broken `admin.json` must not brick the service either: we fall back
		// to the environment and say so when asked.
		options.logger?.(`[config] could not read admin.json: ${error instanceof Error ? error.message : String(error)}`);
		admin = { providers: [], logLevel: "info" };
	}

	const provider = activeProvider(admin);
	const env = freshEnv();
	let envConfigState: AppConfig | undefined;
	let envProblem: string | undefined;
	try {
		envConfigState = envConfig(env);
	} catch (error) {
		envProblem = describeEnvProblem(error);
	}

	const base = { providerCount: admin.providers.length, ...(envProblem !== undefined ? { envProblem } : {}) };
	if (provider === undefined) {
		if (envConfigState !== undefined) {
			return { admin, state: { ...base, source: "env", config: envConfigState, view: modelConfigView(envConfigState) } };
		}
		return {
			admin,
			state: {
				...base,
				source: "none",
				reason:
					admin.providers.length === 0
						? `还没有可用的模型：${envProblem}；也可以在控制台「模型供应商」里加一个。`
						: "还没有激活的供应商：在控制台「模型供应商」里添加并激活一个。",
			},
		};
	}

	// A saved provider alone is enough (fresh machine, no .env at all); when both
	// exist the console entry still wins for the key/model, env keeps its window.
	const config = envConfigState === undefined ? configFromProvider(provider, admin, env) : applyProvider(envConfigState, admin, env);
	return {
		admin,
		state: {
			...base,
			source: "console",
			config,
			view: modelConfigView(config),
			activeProviderId: provider.id,
			activeProviderName: provider.name,
		},
	};
}

/**
 * A neutral stand-in for "this process has no model yet".
 *
 * Only the fields the host reads *before* a turn exists are meaningful (plugins
 * and the environment snapshot describe "what model would this use"). It never
 * reaches a provider: `worker.ts` refuses a run while the live config is
 * undefined, so a request can never be built from it.
 */
export function placeholderConfig(): AppConfig {
	return {
		apiKey: "",
		model: {
			id: "none",
			name: "未配置",
			provider: "custom",
			api: "openai-completions",
			baseUrl: "",
			reasoning: false,
			input: ["text"],
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
			contextWindow: 128_000,
			maxTokens: 8_192,
		},
		authStyle: "auto",
	};
}

/** What an entry point should tell its environment/plugin layer about the model. */
export function describeModel(state: ModelConfigState): ModelInfo & { configured: boolean } {
	if (state.config === undefined) {
		return { id: "none", api: "none", baseUrl: "", supportsImages: false, contextWindow: 128_000, configured: false };
	}
	const { id, api, baseUrl, input, contextWindow } = state.config.model;
	return { id, api: String(api), baseUrl, supportsImages: input.includes("image"), contextWindow, configured: true };
}

/**
 * The boot-time config for processes that cannot run without one (CLI, ACP).
 *
 * Serve uses {@link resolveLiveModelConfig} instead and therefore never throws
 * here. These entry points keep the old behaviour on purpose: an interactive
 * session with no model has nothing to do, while a server with no model still has
 * a console to configure one in.
 */
export function loadBootConfig(): AppConfig {
	return loadConfig();
}

/**
 * The message a turn fails with when there is nothing to talk to. Phrased as the
 * fix, because that is what the person reading it needs.
 */
export function noModelMessage(state: ModelConfigState): string {
	const detail = state.reason ?? "还没有配置可用的模型。";
	return `${detail}（服务会继续运行：打开控制台的「模型供应商」加好并激活，下一条消息就会用上，不需要重启）`;
}
