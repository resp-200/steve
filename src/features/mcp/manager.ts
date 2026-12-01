/**
 * Keeps a live set of MCP servers, and swaps it without restarting.
 *
 * The connect/disconnect primitives live in `mcp.ts` and know nothing about
 * reloading. What a long-running agent needs on top of that is a *manager*: one
 * object that owns the currently connected servers, can replace the set when the
 * config file or the console changes, and never leaks a child process doing it.
 *
 * Two rules the manager exists to enforce:
 *
 *   1. **Reload is atomic from the caller's point of view.** Callers get the new
 *      tool list and the new statuses together, after the old connections are
 *      closed; there is no window where both sets are live.
 *   2. **A failed reload never empties the house.** If the new declaration cannot
 *      connect, the failure is reported per server (`status: "failed"`) — the
 *      tools it would have provided disappear, but the service keeps running.
 */
import type { AgentTool } from "../contract.js";
import { connectMcpServers, type McpConnection, type McpServerLike } from "./client.js";
import type { McpServerStatus } from "../../types.js";

/** What one reload produced, plus how many connections it had to replace. */
export interface McpReloadResult {
	/** One entry per declared server, in declaration order, failures included. */
	servers: McpServerStatus[];
	/** Every tool the connected servers contribute, names already prefixed. */
	tools: AgentTool<any>[];
	/** One line per server that could not be used, for logs and the console. */
	errors: string[];
	/** True when the set actually changed (a no-op reload is not worth logging). */
	changed: boolean;
}

export interface McpManagerOptions {
	/** Where relative commands and working directories resolve. */
	cwd?: string;
	logger?: (message: string) => void;
	/** Default per-server timeout when the declaration does not carry one. */
	timeoutMs?: number;
	/** Called after every successful swap, so the runtime can refresh its view. */
	onChange?: (result: McpReloadResult) => void;
}

/** What an outside caller can ask about, or do to, the live set. */
export interface McpManager {
	/** The live statuses, in declaration order. Same array identity until a reload. */
	statuses(): McpServerStatus[];
	/** The live tools. */
	tools(): AgentTool<any>[];
	/** The declarations currently in force, including the failed ones. */
	declarations(): McpServerLike[];
	/**
	 * Replaces the whole set. Servers that resolve to the same declaration are
	 * kept connected (no churn, no tool flap); everything else is closed.
	 */
	reload(servers: readonly McpServerLike[]): Promise<McpReloadResult>;
	/** Closes every connection. Safe to call twice. */
	close(): Promise<void>;
}

/**
 * A declaration is "the same" when it would spawn the same process with the same
 * environment. Comparing the resolved spec rather than the JSON text keeps a
 * reformatted `mcp.json` (or a re-save from the console) from restarting servers
 * that did not change — the tool set is part of the model's prompt, so needless
 * churn costs a prompt cache miss.
 */
function fingerprint(server: McpServerLike): string {
	const env = [...(server.env ?? [])].map((entry) => `${entry.name}=${entry.value}`).sort();
	return JSON.stringify([
		server.name,
		server.source ?? "plugin",
		server.type ?? "stdio",
		server.command ?? "",
		server.args ?? [],
		env,
		server.timeoutMs ?? 0,
	]);
}

export function createMcpManager(options: McpManagerOptions = {}): McpManager {
	const logger = options.logger ?? ((): void => {});
	let connections: McpConnection[] = [];
	/** Fingerprint → connection, so an unchanged server survives a reload. */
	let live = new Map<string, McpConnection>();
	let current: AgentTool<any>[] = [];
	let statuses: McpServerStatus[] = [];
	let declarations: McpServerLike[] = [];
	let queue: Promise<unknown> = Promise.resolve();
	let closed = false;

	const empty: McpReloadResult = { servers: [], tools: [], errors: [], changed: false };

	/**
	 * Serialises reloads. A config file watch and a console save can land at the
	 * same time; running them concurrently would spawn two servers for one entry.
	 */
	const serialise = <T>(task: () => Promise<T>): Promise<T> => {
		const next = queue.then(task, task);
		queue = next.then(
			() => undefined,
			() => undefined,
		);
		return next;
	};

	const closeAll = (all: readonly McpConnection[]): void => {
		for (const connection of all) {
			try {
				connection.close();
			} catch (error) {
				logger(`[mcp] closing "${connection.name}" failed: ${error instanceof Error ? error.message : String(error)}`);
			}
		}
	};

	const reload = (servers: readonly McpServerLike[]): Promise<McpReloadResult> =>
		serialise(async () => {
			if (closed) return empty;

			const wanted = new Map<string, McpServerLike>();
			for (const server of servers) wanted.set(fingerprint(server), server);

			// Servers that did not change keep their process: closing and reopening
			// them would drop tools the model may be holding mid-conversation.
			const kept = new Map<string, McpConnection>();
			const toClose: McpConnection[] = [];
			for (const [key, connection] of live) {
				const next = wanted.get(key);
				if (next !== undefined) kept.set(key, connection);
				else toClose.push(connection);
			}

			const pending = servers.filter((server) => !kept.has(fingerprint(server)));
			const fresh = pending.length === 0 ? { connections: [], tools: [], errors: [], servers: [] as McpServerStatus[] } : await connectMcpServers(pending, {
				...(options.cwd ? { cwd: options.cwd } : {}),
				logger,
				...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
			});

			for (const connection of fresh.connections) {
				const server = pending.find((candidate) => candidate.name === connection.name);
				if (server !== undefined) kept.set(fingerprint(server), connection);
			}

			closeAll(toClose);
			live = kept;
			connections = [...kept.values()];
			current = connections.flatMap((connection) => connection.tools);
			// `connectMcpServers` reports on the servers it was given; keep the order
			// of the declaration so `/mcp` reads like the config file.
			const reported = new Map(fresh.servers.map((status) => [`${status.source}:${status.name}`, status]));
			statuses = servers.map((server) => {
				const status = reported.get(`${server.source ?? "plugin"}:${server.name}`);
				if (status !== undefined) return status;
				// A kept connection: rebuild its status from what the connection knows.
				const connection = kept.get(fingerprint(server));
				return {
					name: server.name,
					source: server.source ?? "plugin",
					transport: server.type ?? "stdio",
					...(server.command ? { command: [server.command, ...(server.args ?? [])].join(" ") } : {}),
					status: "connected",
					tools: connection?.toolNames ?? [],
				};
			});
			declarations = [...servers];

			const result: McpReloadResult = {
				servers: statuses,
				tools: current,
				errors: fresh.errors,
				changed: toClose.length > 0 || fresh.connections.length > 0 || servers.length !== live.size || toClose.length > 0,
			};
			if (servers.length > 0 || toClose.length > 0) {
				const connected = statuses.filter((status) => status.status === "connected").length;
				logger(`[mcp] ${connected}/${statuses.length} server(s) connected, ${current.length} tool(s)`);
			}
			for (const error of fresh.errors) logger(`[mcp] ${error}`);
			options.onChange?.(result);
			return result;
		});

	return {
		statuses: () => statuses,
		tools: () => current,
		declarations: () => declarations,
		reload,
		close: () =>
			serialise(async () => {
				if (closed) return;
				closed = true;
				closeAll(connections);
				connections = [];
				live = new Map();
				current = [];
				statuses = [];
				declarations = [];
			}),
	};
}
