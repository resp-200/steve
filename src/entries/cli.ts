#!/usr/bin/env node
import process from "node:process";
import { createInterface } from "node:readline";
import { discoveryEnabled, pluginPaths } from "../extensions/discovery.js";
import { loadExtensions, type ExtensionHost } from "../extensions/host.js";
import type { AgentTool } from "../features/contract.js";
import { checkImage, imageMimeTypeForPath } from "../model/image.js";
import type { PromptImage } from "../features/events.js";
import { connectMcpServers } from "../features/mcp/client.js";
import type { PermissionDecision, PermissionRequest } from "../features/policy/permissions.js";
import { createAgentRuntime, type AgentRuntime } from "../features/agent/runtime.js";
import { createSessionStore, isSessionId, sessionRecord } from "../features/session/session-store.js";
import { snapshotEnvironment } from "../features/environment.js";
import { DEFAULT_POLICIES, project, type Audience, type ProjectionHooks } from "../features/session/projection.js";
import { modelInfo, workspacePolicy } from "../features/session/policy.js";
import { readAdminConfig, resolveRuntimeConfig } from "../features/config/load.js";
import { loadConfig, steveHomeDir, type AppConfig } from "../model/config.js";
import { VERSION } from "../model/version.js";
import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { color, Renderer } from "./render.js";
import { isServiceCommand, startCommand, statusCommand, stopCommand } from "./service.js";

const HELP = `
Commands
  /exit, /quit   leave
  /plugins       list loaded plugins (hooks, tools, commands)
  /help          the full command list — provided by the session-commands plugin,
                 so it also works in ACP clients and cannot go stale here

Service (background) — full help with \`steve start --help\`
  start [--port n] [--cwd dir]   在后台启动，写 pidfile，关掉终端也继续跑
  stop  [--port n]               停掉（POSIX 发 SIGTERM，Windows 用 taskkill /T）
  status [--port n]              看它是不是还活着
  restart                        重启；本命令会提示改用 steve-reload restart

Flags
  --read-only    no write_file / edit_file / run_command (so no approval prompts)
  --yes, -y      approve every write/exec without asking
  --audience <user|full|audit>  how much internal detail the terminal shows
                 (default: user — no thinking, no raw tool arguments or output)
  --resume <id>  continue a previous session (the id is printed on exit)
  --session-dir  where transcripts live (default ~/.steve/sessions)
  --no-sessions  do not read or write any transcript
  --help, -h     show this help
  --version, -v  print the version and exit

Anything else is sent to the model. Ctrl+C aborts a running answer;
pressing it again while idle exits.
`.trim();

/** Short, typeable session id (12 hex chars); collisions are irrelevant locally. */
function newSessionId(): string {
	return randomBytes(6).toString("hex");
}

interface CliOptions {
	/** Register read-only tools only. */
	readOnly: boolean;
	/** Approve write/exec without asking. */
	autoApprove: boolean;
	/** Transcript to resume (`--resume <id>`); new sessions get a generated id. */
	resume?: string;
	/** Where transcripts live (default `~/.steve/sessions`). */
	sessionDir?: string;
	/** `--no-sessions`: nothing is read or written. */
	noSessions: boolean;
	/** What the terminal is allowed to see: `--audience`. */
	audience: Audience;
	/** One-shot prompt (everything that was not a flag). */
	prompt: string;
}

interface ReplContext {
	chat: AgentRuntime;
	/** For the banner (model id + endpoint); the session itself lives in `chat`. */
	config: AppConfig;
	extensions: ExtensionHost;
	options: CliOptions;
	/** How the transcript ended up: resumed from disk, fresh, or switched off. */
	sessionState: string;
	/** Persists the transcript (no-op with `--no-sessions`). */
	saveSession: () => Promise<void>;
	/** Prints the `steve --resume <id>` hint when there is something to resume. */
	printResumeHint: () => void;
}

type ParseResult = { options: CliOptions } | { error: string } | "help" | "version";

/** A flag that takes a value must actually get one (`--resume --yes` is a mistake). */
function valueFor(argv: string[], index: number, flag: string): string | { error: string } {
	const value = argv[index + 1];
	if (value === undefined || value.startsWith("--")) return { error: `${flag} needs a value (see --help)` };
	return value;
}

function parseArgv(argv: string[]): ParseResult {
	const options: CliOptions = {
		readOnly: false,
		autoApprove: false,
		noSessions: false,
		audience: "user",
		prompt: "",
	};
	const rest: string[] = [];

	for (let index = 0; index < argv.length; index += 1) {
		const arg = argv[index] ?? "";
		if (arg === "--help" || arg === "-h") return "help";
		if (arg === "--version" || arg === "-v") return "version";
		if (arg === "--read-only" || arg === "--readonly") {
			options.readOnly = true;
			continue;
		}
		if (arg === "--yes" || arg === "-y") {
			options.autoApprove = true;
			continue;
		}
		if (arg === "--no-sessions") {
			options.noSessions = true;
			continue;
		}
		if (arg === "--audience") {
			const value = valueFor(argv, index, "--audience");
			if (typeof value !== "string") return value;
			if (value !== "user" && value !== "full" && value !== "audit") {
				return { error: `--audience must be user, full or audit (got "${value}")` };
			}
			options.audience = value;
			index += 1;
			continue;
		}
		if (arg === "--resume") {
			const value = valueFor(argv, index, "--resume");
			if (typeof value !== "string") return value;
			options.resume = value;
			index += 1;
			continue;
		}
		if (arg === "--session-dir") {
			const value = valueFor(argv, index, "--session-dir");
			if (typeof value !== "string") return value;
			options.sessionDir = value;
			index += 1;
			continue;
		}
		rest.push(arg);
	}

	options.prompt = rest.join(" ").trim();
	return { options };
}

/* --------------------------- permission prompts --------------------------- */

/**
 * The REPL hands the next typed line to whoever is waiting for approval; while
 * no turn is running there is nothing to feed, so writes/exec are denied.
 */
let pendingApproval: ((line: string) => void) | null = null;
let canAsk = false;

function describeRequest(request: PermissionRequest): string {
	const args = (request.args ?? {}) as Record<string, unknown>;
	const detail =
		typeof args.command === "string"
			? [args.command, ...(Array.isArray(args.args) ? (args.args as unknown[]).map(String) : [])].join(" ")
			: typeof args.path === "string"
				? args.path
				: JSON.stringify(args).slice(0, 80);
	return `${request.toolName} ${detail}`;
}

function askPermission(request: PermissionRequest, options: CliOptions): Promise<PermissionDecision> {
	if (options.autoApprove) return Promise.resolve("allow_once");

	if (!canAsk) {
		process.stdout.write(
			`\n${color.yellow("denied")} ${describeRequest(request)} ${color.dim("— non-interactive run; pass --yes to allow writes/commands")}\n`,
		);
		return Promise.resolve("deny");
	}

	const preview = request.preview;
	const heading = preview?.summary ?? describeRequest(request);
	process.stdout.write(`\n${color.yellow("permission")} ${heading}\n`);
	if (preview?.text) {
		process.stdout.write(
			preview.text
				.split("\n")
				.map((line) =>
					line.startsWith("+") && !line.startsWith("+++")
						? color.green(`  ${line}`)
						: line.startsWith("-") && !line.startsWith("---")
							? color.red(`  ${line}`)
							: color.dim(`  ${line}`),
				)
				.join("\n") + "\n",
		);
	}
	process.stdout.write(`  ${color.dim("[y] once · [a] always this tool · [n] deny › ")}`);
	return new Promise<PermissionDecision>((resolve) => {
		pendingApproval = (line) => {
			pendingApproval = null;
			const answer = line.trim().toLowerCase();
			resolve(answer.startsWith("y") ? "allow_once" : answer.startsWith("a") ? "allow_always" : "deny");
		};
	});
}

/* --------------------------------- banner --------------------------------- */

function banner(context: ReplContext): void {
	const { config, options, sessionState } = context;
	const access = options.readOnly
		? color.dim("read-only (--read-only)")
		: options.autoApprove
			? color.yellow("writes + commands auto-approved (--yes)")
			: color.dim("writes + commands ask first");
	const view =
		options.audience === "user"
			? color.dim("user (internal detail hidden · --audience full to show it)")
			: options.audience === "audit"
				? color.yellow("audit (raw events also appended to ~/.steve/audit.jsonl)")
				: color.yellow("full (thinking + raw tool arguments and output)");

	process.stdout.write(
		[
			"",
			color.bold("steve") + color.dim("  ·  pi-agent-core + pi-ai"),
			`${color.dim("model   ")} ${config.model.id}`,
			`${color.dim("endpoint")} ${config.model.baseUrl}`,
			`${color.dim("cwd     ")} ${process.cwd()}`,
			`${color.dim("tools   ")} ${context.chat.toolNames.join(", ")}`,
			`${color.dim("access  ")} ${access}`,
			`${color.dim("view    ")} ${view}`,
			`${color.dim("session ")} ${sessionState}`,
			`${color.dim("hint    ")} /help for commands, /exit to quit`,
			"",
		].join("\n") + "\n",
	);
}

function onRetry(reason: string, attempt: number): void {
	process.stdout.write(color.yellow(`retry ${attempt} · ${reason}\n`));
}

/* ------------------------------- commands -------------------------------- */

/** Handles a `/command`. Returns false when the REPL should stop. */
async function runCommand(context: ReplContext, input: string): Promise<boolean> {
	const { chat, extensions } = context;
	const [rawCommand, ...rest] = input.split(/\s+/);
	const command = rawCommand ?? "";

	switch (command) {
		case "/exit":
		case "/quit":
			return false;

		case "/plugins": {
			for (const file of extensions.files) process.stdout.write(`  ${color.bold(file)}\n`);
			const { toolCall, toolResult, context: contextHooks, headers, events } = extensions.counts;
			process.stdout.write(
				color.dim(`  hooks: tool_call=${toolCall} tool_result=${toolResult} context=${contextHooks} headers=${headers} events=${events}\n`),
			);
			for (const pluginCommand of chat.commands) {
				process.stdout.write(`  ${color.bold(`/${pluginCommand.name}`)} ${color.dim(`— ${pluginCommand.description}`)}\n`);
			}
			for (const server of extensions.mcpServers) {
				const detail = server.command ?? `${server.type ?? "stdio"} (unsupported)`;
				process.stdout.write(`  ${color.bold(`mcp ${server.name}`)} ${color.dim(detail)}\n`);
			}
			for (const error of extensions.errors) {
				process.stdout.write(`  ${color.red("failed")} ${error.file}${color.dim(`: ${error.message}`)}\n`);
			}
			return true;
		}

		default: {
			const pluginName = command.replace(/^\//, "");
			const pluginCommand = chat.commands.find((entry) => entry.name === pluginName);
			if (pluginCommand) {
				const output = await chat.runCommand(pluginCommand.name, rest.join(" "));
				if (output) process.stdout.write(`${output}\n`);
				return true;
			}

			process.stdout.write(color.yellow(`Unknown command ${command}. Try /help.\n`));
			return true;
		}
	}
}

/* --------------------------------- modes --------------------------------- */

/**
 * Turns a typed line into a prompt plus any pictures it referred to.
 *
 * Terminals cannot paste a picture, so the usual way to show one is to type its
 * path (or drag it in, which pastes an absolute path). Paths are only taken from
 * the start of the line — `请看这张图 /tmp/a.png` is readable, and treating every
 * space-separated token as a path would swallow ordinary words.
 */
function extractImages(line: string, supportsImages: boolean): { text: string; images: PromptImage[] } {
	if (!supportsImages) return { text: line, images: [] };
	const images: PromptImage[] = [];
	let rest = line;
	for (;;) {
		const match = /^(?:"([^"]+)"|'([^']+)'|(\S+))(?:\s+|$)/.exec(rest);
		if (match === null) break;
		const candidate = (match[1] ?? match[2] ?? match[3] ?? "").trim();
		const mimeType = candidate === "" ? undefined : imageMimeTypeForPath(candidate);
		if (mimeType === undefined) break;
		let bytes: Buffer;
		try {
			bytes = readFileSync(candidate);
		} catch {
			// A missing file is left in the text: the model can be asked about a path.
			break;
		}
		const checked = checkImage({ mimeType, data: bytes.toString("base64"), label: candidate });
		if (!checked.ok) {
			process.stdout.write(color.yellow(`${checked.reason}\n`));
			return { text: rest.slice(match[0].length).trim(), images };
		}
		images.push(checked.image);
		rest = rest.slice(match[0].length);
	}
	return { text: rest.trim(), images };
}

async function runOneShot(chat: AgentRuntime, input: string, supportsImages: boolean): Promise<void> {
	const { text, images } = extractImages(input, supportsImages);
	const result = await chat.prompt(text, { onRetry, ...(images.length > 0 ? { images } : {}) });
	process.exitCode = result.failed ? 1 : 0;
}

async function runRepl(context: ReplContext): Promise<void> {
	const { chat, config } = context;
	banner(context);
	const supportsImages = config.model.input.includes("image");

	const interactive = process.stdin.isTTY === true;
	const rl = createInterface({ input: process.stdin, output: process.stdout });
	const prompt = (): void => {
		if (interactive) rl.prompt();
	};
	if (interactive) rl.setPrompt(`${color.green("you")} ${color.dim("›")} `);

	let running = false;
	canAsk = true;

	const onSigint = (): void => {
		if (running) {
			process.stdout.write(color.yellow("\nAborting current answer...\n"));
			chat.abort();
			return;
		}
		process.stdout.write("\n");
		context.printResumeHint();
		rl.close();
		process.exit(0);
	};
	process.on("SIGINT", onSigint);

	try {
		prompt();
		for await (const rawLine of rl) {
			// A pending approval owns the next line, not the model.
			if (pendingApproval) {
				const answer = pendingApproval;
				answer(rawLine);
				continue;
			}

			const input = rawLine.trim();
			if (!input) {
				prompt();
				continue;
			}

			if (running) {
				process.stdout.write(color.dim("still working — Ctrl+C aborts, or answer the permission prompt.\n"));
				continue;
			}

			if (input.startsWith("/")) {
				const keepGoing = await runCommand(context, input);
				// `/new` (a plugin command) empties the transcript; save so a restart
				// resumes the fresh conversation rather than the one just discarded.
				await context.saveSession();
				if (!keepGoing) break;
				prompt();
				continue;
			}

			running = true;
			// Keep reading stdin while the turn runs: the permission prompt needs it.
			const attached = extractImages(input, supportsImages);
			void chat
				.prompt(attached.text, { onRetry, ...(attached.images.length > 0 ? { images: attached.images } : {}) })
				.catch((error: unknown) => {
					process.stdout.write(`${color.red("fatal")} ${error instanceof Error ? error.message : String(error)}\n`);
				})
				.finally(() => {
					running = false;
					void context.saveSession();
					prompt();
				});
		}
	} finally {
		canAsk = false;
		process.off("SIGINT", onSigint);
		rl.close();
		context.printResumeHint();
	}
}

/** Runs `steve start|stop|status`; returns the exit code. */
async function runServiceCommand(name: string, rest: string[]): Promise<number> {
	try {
		if (name === "start") return await startCommand(rest);
		if (name === "stop") return await stopCommand(rest);
		return statusCommand(rest);
	} catch (error) {
		process.stderr.write(`steve: ${error instanceof Error ? error.message : String(error)}\n`);
		return 1;
	}
}

async function main(): Promise<void> {
	// `steve start|stop|status` are service commands, not chat sessions: they must
	// not load config, plugins or a model just to park a process in the background.
	const [subcommand, ...rest] = process.argv.slice(2);
	if (subcommand !== undefined && isServiceCommand(subcommand)) {
		process.exitCode = await runServiceCommand(subcommand, rest);
		return;
	}
	if (subcommand === "restart") {
		// Restart is start-after-stop, and stopping must not outlive the caller's
		// process — it lives in steve-reload, which the console calls too.
		process.stderr.write("steve: 重启由 `steve-reload restart` 执行（先停后启，命令本身先返回、旧进程由新进程接管）\n");
		process.exitCode = 3;
		return;
	}
	const argv = parseArgv(process.argv.slice(2));
	if (argv === "help") {
		process.stdout.write(`${HELP}\n`);
		return;
	}
	// Bare version number, like `node --version`: scripts can compare it directly.
	if (argv === "version") {
		process.stdout.write(`${VERSION}\n`);
		return;
	}
	if ("error" in argv) {
		process.stderr.write(`${color.red("error")} ${argv.error}\n`);
		process.exitCode = 2;
		return;
	}
	const parsed = argv.options;

	const cwd = process.cwd();
	// The console's persona applies here too: a role the user wrote once should not
	// depend on which entry point they happen to start.
	const adminConfig = await readAdminConfig();
	// Configure once in the admin console: a saved provider wins over ~/.steve/.env here too.
	const config = resolveRuntimeConfig(loadConfig, adminConfig, (message) => process.stderr.write(`[config] ${message}\n`));

	// Transcript persistence, same store and file format the ACP server uses.
	// A run never resumes on its own: it gets a fresh id, prints it, and the exit
	// hint tells the user how to come back (`--resume <id>`).
	const store = parsed.noSessions
		? undefined
		: createSessionStore({
				dir: parsed.sessionDir ?? join(steveHomeDir(), "sessions"),
				logger: (message) => process.stderr.write(`${color.dim(message)}\n`),
			});
	const sessionId = parsed.resume ?? newSessionId();

	// Resuming is an explicit request: a bad or unknown id is an error, never a
	// silent fresh session (a typo would otherwise start writing to a new file and
	// the user would think they were back in the old conversation).
	if (parsed.resume) {
		if (parsed.noSessions) {
			process.stderr.write(`${color.red("error")} --resume cannot be combined with --no-sessions\n`);
			process.exitCode = 2;
			return;
		}
		if (!isSessionId(parsed.resume)) {
			process.stderr.write(`${color.red("error")} "${parsed.resume}" is not a session id (letters, digits, - and _ only)\n`);
			process.exitCode = 2;
			return;
		}
	}

	const stored = parsed.resume && store ? await store.load(parsed.resume) : undefined;
	if (parsed.resume && store && !stored) {
		const saved = await store.list();
		process.stderr.write(`${color.red("error")} no session "${parsed.resume}" in ${store.dir}\n`);
		if (saved.length > 0) {
			process.stderr.write(`${color.dim("  known sessions:")}\n`);
			for (const session of saved.slice(0, 10)) {
				process.stderr.write(color.dim(`    ${session.id}  ${session.updatedAt}\n`));
			}
		} else {
			process.stderr.write(color.dim("  (no sessions saved yet)\n"));
		}
		process.stderr.write(color.dim("  drop --resume to start a new session\n"));
		process.exitCode = 1;
		return;
	}

	const sessionState = store
		? stored
			? `${sessionId} · resumed ${stored.messages.length} message(s)`
			: sessionId
		: "off (--no-sessions)";
	// The front end publishes policy; the local-tools plugin reads it. The same
	// workspace/model pair feeds the environment snapshot once tools exist.
	const workspace = workspacePolicy({ cwd, access: parsed.readOnly ? "read" : "exec" });
	const model = modelInfo(config);
	const extensions = await loadExtensions({
		cwd,
		mode: "cli",
		paths: pluginPaths(),
		discover: discoveryEnabled(),
		workspace,
		model,
		piModels: [{ provider: String(config.model.provider), id: config.model.id, input: config.model.input, apiKey: config.apiKey, raw: config.model }],
		log: (message) => process.stderr.write(`${color.dim(message)}\n`),
	});


	// Plugins can contribute MCP servers; the core connects them for the session.
	const pluginLog = (message: string): void => {
		process.stderr.write(`${color.dim(message)}\n`);
	};
	const mcp = await connectMcpServers(extensions.mcpServers, { logger: pluginLog, cwd });
	// Local tools arrive through the built-in plugin; the CLI only publishes policy.
	const catalog: AgentTool<any>[] = [...mcp.tools];
	const closeMcp = async (): Promise<void> => {
		await Promise.all(mcp.connections.map((connection) => connection.close()));
	};

	const permissionMode = parsed.autoApprove ? "allow" : "ask";
	const chat = createAgentRuntime({
		config,
		// The CLI keeps one session per process, so its id is the conversation id
		// used by provider request headers (`${sessionId}`).
		requestSessionId: sessionId,
		tools: catalog,
		extensions,
		mcpServers: mcp.servers,
		logger: pluginLog,
		// A role edited in the console applies from the next turn on, without
		// restarting the CLI: re-read the file rather than trusting the snapshot.
		refreshPrompt: async () => {
			const admin = await readAdminConfig();
			return admin.persona === undefined ? undefined : { persona: admin.persona };
		},
		// Tools declare their own approval requirement and preview.
		permissions: {
			mode: permissionMode,
			ask: (request) => askPermission(request, parsed),
		},
	});
	if (stored) chat.restore(stored.messages);

	/**
	 * Saves the transcript after every turn, and after `/new` (which empties it).
	 * A brand-new session with nothing in it writes no file — otherwise every
	 * `steve --help`-style run would litter the sessions directory.
	 */
	const saveSession = async (): Promise<void> => {
		if (!store) return;
		const messages = chat.snapshot();
		if (messages.length === 0 && !stored) return;
		await store.save(
			sessionRecord({
				id: sessionId,
				cwd,
				messages,
				...(stored?.createdAt !== undefined ? { createdAt: stored.createdAt } : {}),
			}),
		);
	};

	/** How to come back to this conversation; only worth printing if there is one. */
	const printResumeHint = (): void => {
		if (!store || chat.snapshot().length === 0) return;
		process.stdout.write(`\n${color.dim("Resume this session with:")}\n  ${color.bold(`steve --resume ${sessionId}`)}\n`);
	};

	// The environment snapshot is the single written-down answer to "what was
	// allowed during this run" (personal agent §4.4). Projection comes from it
	// too, so the terminal and `/env` can never disagree about the audience.
	const environment = snapshotEnvironment({
		cwd,
		workspace,
		model,
		tools: chat.toolNames.map((name) => ({
			name,
			permissionRequired: chat.toolRegistry().permissionRequired().includes(name),
			...(chat.toolRegistry().kindFor(name) ? { kind: chat.toolRegistry().kindFor(name) } : {}),
		})),
		permissionMode,
		plugins: extensions.files,
		projection: DEFAULT_POLICIES[parsed.audience],
	});

	// Projection is where "what the terminal may see" is decided (personal agent
	// §4.5): the default `user` audience hides thinking and raw tool I/O, while
	// `--audience full` reproduces the pre-projection view exactly.
	const policy = environment.projection;
	const auditFile = policy.audience === "audit" ? join(steveHomeDir(), "audit.jsonl") : undefined;
	if (auditFile) mkdirSync(steveHomeDir(), { recursive: true });
	const hooks: ProjectionHooks = {
		kindFor: (toolName) => chat.toolRegistry().kindFor(toolName),
		titleFor: (toolName, args) => chat.toolRegistry().titleFor(toolName, args),
	};
	const renderer = new Renderer();
	chat.subscribe((event) => {
		if (auditFile) appendFileSync(auditFile, `${JSON.stringify(event)}\n`);
		for (const projected of project(event, policy, hooks)) renderer.handle(projected);
	});

	const supportsImages = config.model.input.includes("image");
	if (parsed.prompt) {
		await runOneShot(chat, parsed.prompt, supportsImages);
		await saveSession();
		printResumeHint();
		await closeMcp();
		return;
	}

	await runRepl({ chat, config, extensions, options: parsed, sessionState, saveSession, printResumeHint });
	await closeMcp();
}

main().catch((error: unknown) => {
	process.stderr.write(`${color.red("fatal")} ${error instanceof Error ? error.message : String(error)}\n`);
	process.exitCode = 1;
});
