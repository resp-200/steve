/**
 * Supervision: what makes "restart" mean something everywhere.
 *
 * Two pieces, both about the same idea — the service should come back by itself
 * after a restart, on a machine that has no systemd:
 *
 *   runSupervised    `steve-serve --supervised`  (and every `steve start`):
 *                    the parent stays and re-launches the service when it exits
 *                    with 75, which is what the console's restart button asks for.
 *   reloadCommand    `steve-reload restart`: stop whatever is running, then
 *                    start it again *detached*, so the command can return while
 *                    the new instance is still coming up.
 */
import { spawn } from "node:child_process";
import { rmSync, writeFileSync } from "node:fs";
import process from "node:process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
	formatServiceRecord,
	isProcessAlive,
	readServiceRecord,
	SERVE_DEFAULT_PORT,
	servicePidFile,
	stopProcess,
	type ServiceRecord,
} from "../features/service/runtime.js";

/** Exit code the service uses to say "start me again". */
export const RESTART_EXIT_CODE = 75;

/**
 * Runs `args` as a child and restarts it while it exits with 75.
 *
 * This is the supervisor the docs kept telling users to write. It runs in the
 * background process `steve start` created (`STEVE_SERVICE_MODE=supervisord`) or
 * in a terminal with `--supervised`; either way the console's restart button now
 * works on Windows and without systemd.
 */
export async function runSupervised(args: readonly string[]): Promise<number> {
	const [command, ...rest] = serviceCommand();
	for (;;) {
		const code = await new Promise<number>((done) => {
			const child = spawn(command as string, [...rest, ...args], { stdio: "inherit", env: process.env, windowsHide: true });
			const forward = (signal: NodeJS.Signals): void => {
				try {
					// The child got Ctrl+C from the terminal already when we share one;
					// signalling again would be harmless but noisy. SIGTERM is the case
					// that needs passing on (a supervisor or `kill` aimed at us).
					if (signal === "SIGTERM") child.kill("SIGTERM");
				} catch {
					/* already gone */
				}
			};
			const onTerm = (): void => forward("SIGTERM");
			process.once("SIGTERM", onTerm);
			child.once("exit", (exitCode, exitSignal) => {
				process.off("SIGTERM", onTerm);
				// A signal-terminated child is not a restart request.
				done(exitCode ?? (exitSignal ? 0 : 1));
			});
			child.once("error", (error) => {
				process.off("SIGTERM", onTerm);
				process.stderr.write(`steve: 起不来 —— ${error.message}\n`);
				done(1);
			});
		});
		if (code !== RESTART_EXIT_CODE) return code;
		// The service asked to be restarted after it flushed the response.
		await new Promise((done) => setTimeout(done, 300));
	}
}

/**
 * `steve-reload restart [--port n]` — stop, then start a fresh detached service.
 *
 * Detaching matters: the caller is usually the console (or a shell you are about
 * to close), and the new service must outlive the request that restarted it.
 */
export async function reloadCommand(argv: readonly string[]): Promise<number> {
	const action = argv[0] ?? "restart";
	const port = portOf(argv);
	const pidFile = servicePidFile(port);
	const found = readServiceRecord(pidFile);

	if (action === "stop") {
		if (!found || !isProcessAlive(found.pid)) {
			rmSync(pidFile, { force: true });
			process.stdout.write(`steve-reload: 端口 ${port} 未运行\n`);
			return 0;
		}
		stopProcess(found.pid);
		const stopped = await waitGone(found.pid, 10_000);
		rmSync(pidFile, { force: true });
		if (!stopped) {
			process.stderr.write(`steve-reload: pid ${found.pid} 没有退出\n`);
			return 1;
		}
		process.stdout.write(`steve-reload: 已停止 pid ${found.pid}\n`);
		return 0;
	}
	if (action !== "restart" && action !== "start") {
		process.stderr.write(`steve-reload: 不认识的子命令 "${action}"（start | stop | restart）\n`);
		return 2;
	}

	// Keep how it was started: a service someone ran with --host 0.0.0.0 --token
	// … must come back the same way, not silently on the defaults.
	const record = found?.record;
	if (found && isProcessAlive(found.pid)) {
		if (record?.mode === "managed") {
			// A real supervisor owns the reload; ask the service to exit 75 and stay out
			// of its way (starting a second copy would fight over the port).
			stopProcess(found.pid);
			process.stdout.write(`steve-reload: 已请求 supervisor 重启 pid ${found.pid}\n`);
			return 0;
		}
		stopProcess(found.pid);
		const stopped = await waitGone(found.pid, 15_000);
		if (!stopped) {
			process.stderr.write(`steve-reload: 旧进程 pid ${found.pid} 没能停下，没有启动新的（避免两个实例抢端口）\n`);
			return 1;
		}
		rmSync(pidFile, { force: true });
		process.stdout.write(`steve-reload: 已停止 pid ${found.pid}\n`);
	}

	const host = record?.host ?? "127.0.0.1";
	const cwd = record?.cwd ?? process.cwd();
	const command = serviceCommand();
	const child = spawn(command[0] as string, [...command.slice(1), "--port", String(port), "--host", host], {
		cwd,
		detached: true,
		stdio: "ignore",
		windowsHide: true,
		env: { ...process.env, STEVE_SERVICE_MODE: "supervisord" },
	});
	child.unref();
	if (child.pid === undefined) {
		process.stderr.write("steve-reload: 启动失败（拿不到进程号）\n");
		return 1;
	}
	const next: ServiceRecord = {
		pid: child.pid,
		port,
		host,
		mode: "supervisord",
		cwd,
		startedAt: Date.now(),
	};
	writeFileSync(pidFile, formatServiceRecord(next));
	const alive = await waitGone(child.pid, 1_500).then((gone) => !gone);
	process.stdout.write(`steve-reload: ${alive ? "已重启" : "进程立刻退出了"} pid=${child.pid}  http://${host}:${port}/admin\n`);
	return alive ? 0 : 1;
}

/**
 * The service binary this supervisor starts. Both files ship side by side
 * (`dist/entries/serve.js` next to `dist/entries/supervisor.js`), and in a source
 * checkout the tsx twin is the one that exists.
 */
function serviceCommand(): string[] {
	const here = dirname(fileURLToPath(import.meta.url));
	const built = join(here, "serve.js");
	return [process.execPath, built];
}

function portOf(argv: readonly string[]): number {
	const index = argv.findIndex((arg) => arg === "--port" || arg.startsWith("--port="));
	if (index === -1) return SERVE_DEFAULT_PORT;
	const raw = argv[index]?.includes("=") ? (argv[index] as string).split("=")[1] : argv[index + 1];
	const port = Number(raw);
	return Number.isInteger(port) && port >= 0 && port <= 65535 ? port : SERVE_DEFAULT_PORT;
}

async function waitGone(pid: number, ms: number): Promise<boolean> {
	const deadline = Date.now() + ms;
	while (Date.now() < deadline) {
		if (!isProcessAlive(pid)) return true;
		await new Promise((done) => setTimeout(done, 100));
	}
	return !isProcessAlive(pid);
}
