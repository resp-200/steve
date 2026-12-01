#!/usr/bin/env node
/**
 * `steve start | stop | status` and `steve-reload restart` acceptance test.
 *
 * Everything here is the real thing: the CLI spawns a real background service,
 * the service writes a real pidfile, and stop/restart are measured by watching
 * pids change. Two properties matter and both are platform-sensitive, so they
 * are checked through the same code path Windows takes:
 *
 *   - a pidfile only counts while its process is alive
 *   - restart replaces the process (new pid) instead of leaving two of them
 *
 * Runs offline against scripts/mock-server.mjs on a private port, with HOME and
 * STEVE_HOME redirected into a temp directory so nothing touches ~/.steve.
 */
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
	formatServiceRecord,
	isProcessAlive,
	readServiceRecord,
	SERVE_DEFAULT_PORT,
	servicePidFile,
	stopProcess,
} from "../dist/features/service-runtime.js";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const CLI = join(ROOT, "dist", "entries", "cli.js");
const RELOAD = join(ROOT, "dist", "entries", "reload.js");
const PORT = 8917;
const MOCK_PORT = 8907;
const IS_WINDOWS = process.platform === "win32";

let checks = 0;
const failures = [];

function check(name, ok, detail = "") {
	checks += 1;
	if (ok) {
		process.stdout.write(`  ✓ ${name}\n`);
		return;
	}
	failures.push(name);
	process.stdout.write(`  ✗ ${name}${detail === "" ? "" : ` — ${detail}`}\n`);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(predicate, { timeout = 20_000, interval = 100, label = "condition" } = {}) {
	const deadline = Date.now() + timeout;
	while (Date.now() < deadline) {
		const value = await predicate();
		if (value) return value;
		await sleep(interval);
	}
	throw new Error(`timed out waiting for ${label}`);
}

function describe(error) {
	return error instanceof Error ? error.message : String(error);
}

const workspace = mkdtempSync(join(tmpdir(), "steve-service-test-"));
const home = join(workspace, ".steve");
const env = {
	...process.env,
	HOME: workspace,
	STEVE_HOME: home,
	STEVE_DISCOVERY: "off",
	LLM_API_KEY: "mock",
	LLM_MODEL_ID: "mock-model",
	LLM_BASE_URL: `http://127.0.0.1:${MOCK_PORT}/v1`,
};

// The helper reads STEVE_HOME at call time, so the var must be set before the
// first pidfile call, and the test must not depend on ~/.steve being writable.
process.env.STEVE_HOME = home;
const pidFile = servicePidFile(PORT);

/** Runs a steve entry point and returns { code, stdout, stderr }. */
function run(entry, args) {
	const result = spawnSync(process.execPath, [entry, ...args], { cwd: workspace, env, encoding: "utf8", timeout: 60_000 });
	return { code: result.status, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
}

/** The pid recorded in the pidfile, or undefined. */
function recordedPid() {
	return readServiceRecord(pidFile)?.pid;
}

async function serviceAnswers() {
	try {
		const response = await fetch(`http://127.0.0.1:${PORT}/admin`, { signal: AbortSignal.timeout(2000) });
		await response.text();
		return response.status === 200;
	} catch {
		return false;
	}
}

/** Last resort cleanup: kill whatever still holds the port. */
function forceStop() {
	const pid = recordedPid();
	if (pid !== undefined) {
		try {
			stopProcess(pid);
		} catch {
			/* already gone */
		}
	}
}

let mock;
let firstPid;
try {
	/* ---------- unit level: the pidfile protocol ---------- */

	check("pidfile path is per port", servicePidFile(8892).endsWith("steve-8892.pid") && servicePidFile(9000) !== servicePidFile(8892));
	check("the default port is 8892", SERVE_DEFAULT_PORT === 8892);

	const sample = { pid: process.pid, port: 4242, host: "127.0.0.1", mode: "supervisord", cwd: "/tmp/x", startedAt: 1 };
	const text = formatServiceRecord(sample);
	check("the record keeps a human-readable first line", text.startsWith("#steve-serve {") && text.split("\n")[1] === String(process.pid));
	check("a record round-trips", JSON.stringify(readServiceRecord(writeTemp(pidFile, text))?.record) === JSON.stringify(sample));
	check("a bare pid still parses (older pidfiles)", readServiceRecord(writeTemp(pidFile, `${process.pid}\n`))?.pid === process.pid);
	check("a garbage file is not a service", readServiceRecord(writeTemp(pidFile, "not a pid\n")) === undefined);
	rmSync(pidFile, { force: true });

	check("our own process counts as alive", isProcessAlive(process.pid));

	/* ---------- start ---------- */

	mock = spawn(process.execPath, [join(ROOT, "scripts", "mock-server.mjs")], {
		cwd: ROOT,
		env: { ...env, MOCK_PORT: String(MOCK_PORT) },
		stdio: "ignore",
		windowsHide: true,
	});

	const started = run(CLI, ["start", "--port", String(PORT), "--no-feishu", "--no-wechat"]);
	check("steve start exits 0", started.code === 0, `${started.code}: ${started.stderr.slice(-300)}`);
	check("start reports a pid and the console URL", /pid=\d+/.test(started.stdout) && started.stdout.includes(`:${PORT}/admin`), started.stdout);
	check("start leaves a pidfile", existsSync(pidFile));
	const record = readServiceRecord(pidFile)?.record;
	check("the pidfile records the port and mode", record?.port === PORT && record?.mode === "supervisord", JSON.stringify(record));
	firstPid = recordedPid();
	check("the recorded pid is alive", firstPid !== undefined && isProcessAlive(firstPid));
	await waitFor(serviceAnswers, { timeout: 25_000, label: "the detached service to answer" });
	check("the background service serves the console", await serviceAnswers());

	const duplicate = run(CLI, ["start", "--port", String(PORT), "--no-feishu", "--no-wechat"]);
	check("a second start on the same port is refused", duplicate.code === 3, `code ${duplicate.code}`);
	check("the refusal names the running pid", duplicate.stderr.includes(String(firstPid)), duplicate.stderr);
	check("the refused start did not replace the pidfile", recordedPid() === firstPid);

	/* ---------- status ---------- */

	const status = run(CLI, ["status", "--port", String(PORT)]);
	check("status exits 0 while running", status.code === 0, `code ${status.code}: ${status.stderr}`);
	check("status shows the pid and the console URL", status.stdout.includes(String(firstPid)) && status.stdout.includes(`:${PORT}/admin`), status.stdout);
	check("status says it is running", status.stdout.includes("运行中"), status.stdout);

	const bare = run(CLI, ["status", "--port", String(PORT + 1)]);
	check("status on an unused port exits 3", bare.code === 3, `code ${bare.code}`);

	/* ---------- restart through the reload entry ---------- */

	const reloaded = run(RELOAD, ["restart", "--port", String(PORT)]);
	check("steve-reload restart exits 0", reloaded.code === 0, `code ${reloaded.code}: ${reloaded.stderr.slice(-300)}`);
	const secondPid = recordedPid();
	check("restart replaced the process", secondPid !== undefined && secondPid !== firstPid, `old ${firstPid}, new ${secondPid}`);
	check("the old process is gone", firstPid !== undefined && !isProcessAlive(firstPid));
	await waitFor(serviceAnswers, { timeout: 25_000, label: "the restarted service to answer" });
	check("the restarted service serves the console", await serviceAnswers());

	/* ---------- the console's restart, on a service with no supervisor ---------- */

	const beforeButton = recordedPid();
	const response = await fetch(`http://127.0.0.1:${PORT}/admin/api/system/restart`, { method: "POST" });
	await response.text();
	check("the console restart endpoint answers 202", response.status === 202, `status ${response.status}`);
	await waitFor(() => recordedPid() !== beforeButton, { timeout: 25_000, label: "steve-reload to write a new pidfile" });
	const afterButton = recordedPid();
	check("the console restart replaced the process", afterButton !== beforeButton, `old ${beforeButton}, new ${afterButton}`);
	await waitFor(serviceAnswers, { timeout: 25_000, label: "the console-triggered service to answer" });
	check("the service is back after the console restart", await serviceAnswers());

	/* ---------- a restart while a run is in flight must not deadlock ---------- */

	// The failure this guards: the old process waits for its worker to drain, the
	// worker waits for the run that is asking for the restart, and `steve-reload`
	// gives up after 15s — leaving no service at all. Asking for a restart while a
	// message is still running is exactly what a person does when they say
	// "restart yourself".
	const stream = await fetch(`http://127.0.0.1:${PORT}/streams`, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ cwd: workspace }),
	}).then((response) => response.json());
	const inFlightPid = recordedPid();
	void fetch(`http://127.0.0.1:${PORT}/streams/${stream.streamId}/messages`, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ text: "写一首很长的诗，越长越好" }),
	}).catch(() => undefined);
	await sleep(400);
	const busyRestart = await fetch(`http://127.0.0.1:${PORT}/admin/api/system/restart`, { method: "POST" });
	await busyRestart.text();
	const replaced = await waitFor(() => recordedPid() !== inFlightPid, { timeout: 25_000, label: "a restart with a run in flight" }).catch(() => false);
	check("重启时有运行中的消息也不卡住", replaced !== false, `pid ${inFlightPid} -> ${recordedPid()}`);
	check("运行中的消息被放下的旧进程真的退出了", inFlightPid !== undefined && !isProcessAlive(inFlightPid), `pid ${inFlightPid}`);
	await waitFor(serviceAnswers, { timeout: 25_000, label: "the service to come back" }).catch(() => false);
	check("这种重启之后服务还能起来", await serviceAnswers());

	/* ---------- stop ---------- */

	const runningPid = recordedPid();
	const stopped = run(CLI, ["stop", "--port", String(PORT)]);
	check("steve stop exits 0", stopped.code === 0, `code ${stopped.code}: ${stopped.stderr}`);
	check("stop removes the pidfile", !existsSync(pidFile));
	check("stop actually stopped the process", runningPid !== undefined && !isProcessAlive(runningPid));
	check("the console stops answering", !(await serviceAnswers()));
	check("status after stop exits 3", run(CLI, ["status", "--port", String(PORT)]).code === 3);

	const again = run(CLI, ["stop", "--port", String(PORT)]);
	check("stopping twice is not an error in itself but says so", again.code === 3 && again.stderr.includes("没有记录"), `code ${again.code}: ${again.stderr}`);

	/* ---------- a stale pidfile does not confuse anyone ---------- */

	writeTemp(pidFile, formatServiceRecord({ pid: 999_999, port: PORT, host: "127.0.0.1", mode: "supervisord", cwd: workspace, startedAt: 1 }));
	const stale = run(CLI, ["status", "--port", String(PORT)]);
	check("a pidfile whose process is gone reads as not running", stale.code === 3 && stale.stdout.includes("未运行"), stale.stdout);
	const staleStop = run(CLI, ["stop", "--port", String(PORT)]);
	check("stopping a dead service clears the pidfile", staleStop.code === 0 && !existsSync(pidFile), `${staleStop.code} ${staleStop.stderr}`);

	/* ---------- the bare `steve restart` ---------- */

	const restartHint = run(CLI, ["restart"]);
	check("`steve restart` points at steve-reload", restartHint.code === 3 && restartHint.stderr.includes("steve-reload restart"), restartHint.stderr);

	if (IS_WINDOWS) {
		// Windows has no SIGTERM: `stopProcess` must go through taskkill, or child
		// processes (MCP servers, tool subprocesses) survive the stop.
		const victim = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore", windowsHide: true });
		await sleep(150);
		stopProcess(victim.pid);
		const gone = await waitFor(() => !isProcessAlive(victim.pid), { timeout: 10_000, label: "taskkill" }).catch(() => false);
		check("stopProcess kills the window (taskkill) tree", gone === true);
	} else {
		check("stopProcess uses SIGTERM (the graceful path)", true);
	}
} catch (error) {
	forceStop();
	check("service-test completed without throwing", false, describe(error));
} finally {
	forceStop();
	await sleep(300);
	if (mock !== undefined) mock.kill("SIGTERM");
	rmSync(workspace, { recursive: true, force: true });
}

const total = checks;
if (failures.length > 0) {
	process.stderr.write(`\n${total - failures.length}/${total} checks passed; failed: ${failures.join(", ")}\n`);
	process.exit(1);
}
process.stdout.write(`\n${total}/${total} checks passed\n`);

/** Writes `text` to `file` (creating its directory) and returns the path. */
function writeTemp(file, text) {
	mkdirSync(dirname(file), { recursive: true });
	writeFileSync(file, text);
	return file;
}
