#!/usr/bin/env node
/**
 * `steve-reload` — the entry the restart button runs.
 *
 * Why a second binary instead of letting `serve` restart itself: the process
 * that asks for the restart is the process being replaced. Whoever restarts it
 * has to survive the request, so the console spawns this (detached) and answers
 * 202 before the old service goes down.
 */
import process from "node:process";
import { reloadCommand } from "./supervisor.js";

const argv = process.argv.slice(2);
reloadCommand(argv)
	.then((code) => process.exit(code))
	.catch((error: unknown) => {
		process.stderr.write(`steve-reload: ${error instanceof Error ? error.message : String(error)}\n`);
		process.exit(1);
	});
