/**
 * `steve start | stop | status` — the long-running service as something you own.
 *
 * `steve serve` runs in the terminal it was started from: close the window and
 * the bot goes with it. These commands put it in the background with a pidfile,
 * so it survives the shell, and give it a name to refer to later.
 *
 * Restart is not here on purpose. It is stop + start, and it needs to outlive the
 * command doing it (the console's restart button has to tell the user "back in a
 * moment" while the service is still going down), so it lives in `steve-reload`
 * with the supervision loop both of them share.
 *
 * Nothing here is POSIX-specific by construction: the pidfile is a file, liveness
 * is `kill(pid, 0)`, and stopping is `stopProcess()` — SIGTERM on a POSIX host,
 * `taskkill /T /F` on Windows.
 */
import { spawn } from "node:child_process";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { VERSION } from "../model/version.js";
import {
	formatServiceRecord,
	isProcessAlive,
	readServiceRecord,
	SERVE_DEFAULT_PORT,
	serviceDir,
	servicePidFile,
	stopProcess,
	type ServiceRecord,
} from "../features/service/runtime.js";

const USAGE = `steve ${VERSION} — 常驻服务（网页后台 / 飞书 / 微信 / HTTP API）

用法
  steve start [选项]      在后台启动服务，写 pidfile，关掉终端也继续跑
  steve status [--port n] 看它是不是还活着
  steve stop [--port n]   停掉服务（POSIX 发 SIGTERM 让它优雅退出；Windows 用 taskkill /T）
  steve restart           → 提示：重启请用 steve-reload restart（先停后启，命令先返回）

选项（start 与它后面的参数原样交给 steve-serve，以下两项本命令自己用）
  --port <n>   端口，默认 ${SERVE_DEFAULT_PORT}；pidfile 与日志都按端口区分
  --host <addr>  监听地址，默认 127.0.0.1
  --cwd <dir>    服务在哪个目录里跑（默认当前目录；决定 .steve/ 插件与 mcp.json 从哪发现）
  --foreground   不脱离终端（等同直接跑 steve serve）

文件
  pidfile  ${join(serviceDir(), `steve-${SERVE_DEFAULT_PORT}.pid`)}（其余端口同目录按端口命名）
  日志     ~/.steve/logs/（由 steve-serve 自己按小时切分）
`;

/** Runs the service in a detached process and writes the pidfile. */
export async function startCommand(argv: readonly string[]): Promise<number> {
	const options = parseStart(argv);
	if (!options) {
		process.stdout.write(USAGE);
		return 0;
	}
	const { port, host, cwd, serveArgs } = options;
	if (options.foreground) return runForeground(serveArgs, cwd);
	const pidFile = servicePidFile(port);
	const existing = readServiceRecord(pidFile);
	if (existing && isProcessAlive(existing.pid)) {
		process.stderr.write(`steve: 服务已经在跑了（pid ${existing.pid}，端口 ${port}）；要换配置用 steve-reload restart\n`);
		return 3;
	}
	if (existing) rmSync(pidFile, { force: true });

	const command = serveCommand();
	mkdirSync(dirname(pidFile), { recursive: true });
	// Its own output file rather than "ignore": when it dies on boot, the reason
	// is the one thing the user needs, and the pidfile protocol has no channel
	// back from a detached child.
	const logFile = join(dirname(pidFile), `steve-${port}.startup.log`);
	const output = openSync(logFile, "a");
	const child = spawn(command[0] as string, [...command.slice(1), ...serveArgs], {
		cwd,
		// Detached: its own process group, so the terminal's Ctrl+C and hangup do
		// not reach it. Windows has no process groups, but DETACHED_PROCESS has the
		// same effect: no console, no shared fate with the shell.
		detached: true,
		stdio: ["ignore", output, output],
		windowsHide: true,
		env: { ...process.env, STEVE_SERVICE_MODE: "supervisord" },
	});
	closeSync(output);
	child.unref();
	if (child.pid === undefined) {
		process.stderr.write("steve: 启动失败（拿不到进程号）\n");
		return 1;
	}

	const record: ServiceRecord = { pid: child.pid, port, host, mode: "supervisord", cwd, startedAt: Date.now() };
	writeFileSync(pidFile, formatServiceRecord(record));

	// A service that dies immediately (bad config, port taken) must say so here
	// rather than leave the user with a pidfile and a mystery.
	const gone = await waitUntilGone(child.pid, 1_500);
	if (gone) {
		rmSync(pidFile, { force: true });
		process.stderr.write(`steve: 服务启动后立刻退出了；原因写在 ${shorten(logFile)}\n`);
		process.stderr.write(`${tail(logFile)}\n`);
		return 1;
	}
	process.stdout.write(`steve: 已在后台启动 pid=${child.pid}  http://${host}:${port}/admin\n`);
	process.stdout.write(`steve: 日志 ~/.steve/logs/ · 停止 steve stop · 重启 steve-reload restart\n`);
	return 0;
}

export async function stopCommand(argv: readonly string[]): Promise<number> {
	const port = portOf(argv);
	const pidFile = servicePidFile(port);
	const found = readServiceRecord(pidFile);
	if (!found) {
		process.stderr.write(`steve: 端口 ${port} 上没有记录（${shorten(pidFile)}）；它可能不是 steve start 起的\n`);
		return 3;
	}
	if (!isProcessAlive(found.pid)) {
		rmSync(pidFile, { force: true });
		process.stdout.write(`steve: pid ${found.pid} 早就不在了，已清掉过期的 pidfile\n`);
		return 0;
	}
	stopProcess(found.pid);
	// POSIX: SIGTERM is a request — wait for it to actually go, so a following
	// `steve start` on the same port does not race it. Windows: taskkill waits.
	const gone = await waitUntilGone(found.pid, 10_000);
	rmSync(pidFile, { force: true });
	if (!gone) {
		process.stderr.write(`steve: pid ${found.pid} 10 秒内没有退出（可能卡在关闭阶段），pidfile 已清掉\n`);
		return 1;
	}
	process.stdout.write(`steve: 已停止 pid ${found.pid}（端口 ${port}）\n`);
	return 0;
}

export function statusCommand(argv: readonly string[]): number {
	const port = portOf(argv);
	const pidFile = servicePidFile(port);
	const found = readServiceRecord(pidFile);
	if (!found) {
		process.stdout.write(`steve: 端口 ${port} 未运行（没有 ${shorten(pidFile)}）\n`);
		return 3;
	}
	if (!isProcessAlive(found.pid)) {
		process.stdout.write(`steve: 端口 ${port} 未运行（pidfile 里是已退出的 pid ${found.pid}）\n`);
		return 3;
	}
	const record = found.record;
	const where = record ? `http://${record.host}:${record.port}/admin` : `端口 ${port}`;
	process.stdout.write(`steve: 运行中 pid ${found.pid} · ${where}`);
	if (record) process.stdout.write(` · ${record.mode} · 启动于 ${new Date(record.startedAt).toLocaleString()}`);
	process.stdout.write("\n");
	return 0;
}

/** True when this command is one of the three above. */
export function isServiceCommand(name: string): boolean {
	return name === "start" || name === "stop" || name === "status";
}

/* ------------------------------------------------------------------ */

interface StartOptions {
	port: number;
	host: string;
	cwd: string;
	serveArgs: string[];
	/** `--foreground`: run in this terminal instead of detaching. */
	foreground?: boolean;
}

function parseStart(argv: readonly string[]): StartOptions | undefined {
	let port = SERVE_DEFAULT_PORT;
	let host = "127.0.0.1";
	let cwd = process.cwd();
	const serveArgs: string[] = [];
	for (let index = 0; index < argv.length; index += 1) {
		const arg = argv[index] as string;
		const value = (): string => {
			const next = argv[index + 1];
			if (next === undefined) throw new Error(`${arg} 缺少取值`);
			index += 1;
			return next;
		};
		if (arg === "--help" || arg === "-h") return undefined;
		if (arg === "--foreground") {
			// Same process, same terminal — exactly `steve serve`.
			return { port, host, cwd, serveArgs: [...serveArgs, ...argv.slice(index + 1)], foreground: true };
		}
		if (arg === "--cwd") {
			cwd = resolve(value());
			continue;
		}
		// --port / --host are ours as well as serve's: the pidfile name depends on
		// the port, so it has to be known here. They still go through to serve.
		if (arg === "--port") {
			const raw = value();
			port = Number(raw);
			if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error(`--port 必须是 0–65535（收到 "${raw}"）`);
			serveArgs.push("--port", raw);
			continue;
		}
		if (arg === "--host") {
			host = value();
			serveArgs.push("--host", host);
			continue;
		}
		serveArgs.push(arg);
	}
	return { port, host, cwd, serveArgs };
}

/** The built `serve` entry, or a clear reason we cannot find it. */
function serveCommand(): string[] {
	const here = dirname(fileURLToPath(import.meta.url));
	const built = join(here, "..", "entries", "serve.js");
	if (existsSync(built)) return [process.execPath, built];
	// Running from source (`tsx src/entries/cli.ts start`): the sibling .ts file is
	// what a dev loop wants, and tsx is on the PATH as `tsx`.
	if (existsSync(join(here, "..", "entries", "serve.ts"))) {
		const tsx = findOnPath("tsx");
		if (tsx) return [tsx, join(here, "..", "entries", "serve.ts")];
	}
	throw new Error("找不到 dist/entries/serve.js —— 先 npm run build");
}

/** `--foreground`: hand the terminal to `steve serve` and exit with its code. */
function runForeground(serveArgs: readonly string[], cwd: string): Promise<number> {
	const command = serveCommand();
	return new Promise((done) => {
		const child = spawn(command[0] as string, [...command.slice(1), ...serveArgs], { cwd, stdio: "inherit", windowsHide: true });
		child.once("exit", (code, signal) => done(code ?? (signal ? 1 : 0)));
		child.once("error", (error) => {
			process.stderr.write(`steve: 启动失败 —— ${error.message}\n`);
			done(1);
		});
	});
}

function findOnPath(name: string): string | undefined {
	const dirs = (process.env.PATH ?? "").split(delimiter).filter(Boolean);
	const suffixes = process.platform === "win32" ? (process.env.PATHEXT ?? ".CMD;.EXE").split(";").filter(Boolean) : [""];
	for (const dir of dirs) {
		for (const suffix of suffixes) {
			const candidate = join(dir, name + suffix);
			if (existsSync(candidate)) return candidate;
		}
	}
	return undefined;
}

function portOf(argv: readonly string[]): number {
	const index = argv.findIndex((arg) => arg === "--port" || arg.startsWith("--port="));
	if (index === -1) return SERVE_DEFAULT_PORT;
	const raw = argv[index]?.includes("=") ? (argv[index] as string).split("=")[1] : argv[index + 1];
	const port = Number(raw);
	return Number.isInteger(port) && port >= 0 && port <= 65535 ? port : SERVE_DEFAULT_PORT;
}

/** Waits up to `ms` for the process to disappear; resolves true when it did. */
async function waitUntilGone(pid: number, ms: number): Promise<boolean> {
	const deadline = Date.now() + ms;
	while (Date.now() < deadline) {
		if (!isProcessAlive(pid)) return true;
		await new Promise((done) => setTimeout(done, 100));
	}
	return !isProcessAlive(pid);
}

/** The last few lines of a file, for "why did it die on boot" without a log viewer. */
function tail(file: string, lines = 8): string {
	try {
		return readFileSync(file, "utf8").trimEnd().split(/\r?\n/).slice(-lines).join("\n");
	} catch {
		return "";
	}
}

/** `~/…` so screenshots and pasted logs do not carry the user's name. */
function shorten(path: string): string {
	const home = homedir();
	return path.startsWith(home) ? `~${path.slice(home.length)}` : path;
}
