/**
 * Reminders: "remind me in twenty minutes" as a first-class thing.
 *
 * Why this module exists. Until now a scheduled run was a *cron trigger*, which
 * means three separate things had to line up before a reminder could ever reach
 * a person: the model had to write `.steve/watch.json` by hand, the file was
 * read once at boot, and the run it produced answered on a stream nobody is
 * watching. A personal agent cannot work that way — "多久以后通知我" is the most
 * ordinary thing anyone asks of it.
 *
 * So a reminder is written down here instead, as data in the same shape as a
 * trigger but with the two extra facts a delivery needs:
 *
 *   - **when**: one minute-level cron expression, because the trigger engine
 *     already knows how to arm, fire and de-duplicate cron;
 *   - **where**: the chat that asked for it (`deliverTo`), so the answer goes
 *     back to the conversation instead of into an event log.
 *
 * Everything in this file is pure: parse, format, read, merge, write. The engine
 * that arms them and the code that delivers the answer live in the entry layer.
 */
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { steveHomeDir } from "../../model/config.js";
import { validateTrigger, type TriggerRegistration } from "../trigger/engine.js";
import { parseCron } from "../trigger/schedule.js";

/** `~/.steve/reminders.json`, beside `mcp.json` and `admin.json`. */
export const REMINDERS_FILE = "reminders.json";

/** Where each fired run leaves its record, beside the reminders themselves. */
export const REMINDER_RUNS_FILE = "reminder-runs.json";

/** The rules a reminder is written by — quoted back to the user, and enforced here. */
export const REMINDER_MIN_LEAD_MS = 60_000;
export const REMINDER_MAX_LEAD_MS = 366 * 24 * 60 * 60_000;
export const REMINDER_MAX_PROMPT = 2_000;
export const REMINDER_MAX = 50;
/** How many run records are kept; enough to see a pattern, not a second log. */
export const REMINDER_RUNS_MAX = 400;

const SAFE_NAME = /^[A-Za-z0-9_.-]{1,64}$/;
const SAFE_STREAM = /^[A-Za-z0-9_-]{1,128}$/;
/** Tool names, as the catalog spells them. Anything else is dropped, not guessed. */
const SAFE_TOOL = /^[a-z][a-z0-9_]{0,63}$/;

/** Normalises an approved tool list: trimmed, de-duplicated, capped. */
function planOf(value: readonly string[] | undefined): string[] {
	const plan: string[] = [];
	for (const entry of value ?? []) {
		const name = entry.trim();
		if (name === "" || plan.includes(name)) continue;
		if (!SAFE_TOOL.test(name)) continue;
		plan.push(name);
	}
	return plan.slice(0, 20);
}

/** Where the answer goes. `feishu`/`wechat` are chats; `local` is the console/API. */
export type ReminderChannel = "feishu" | "wechat" | "console" | "local";

export interface ReminderDelivery {
	channel: ReminderChannel;
	/** Feishu chat id, WeChat user id, or a stream id for `local`/`console`. */
	key: string;
	/** ClawBot can only answer a conversation it has a token for. */
	contextToken?: string;
}

export interface Reminder {
	name: string;
	/** One-off (`once`) or repeating (`cron`). */
	kind: "once" | "cron";
	/** 5-field cron in `timezone`. A one-off is derived from `at` when it fires. */
	cron: string;
	timezone: string;
	/** The instruction to run at the appointed time, in the user's own words. */
	prompt: string;
	/** When a one-off is due; absent for repeating reminders. */
	at?: number;
	/**
	 * Stream the run writes into. Internal: it is where the run happens, never
	 * where its answer goes, so renaming a chat does not break anything.
	 */
	targetStream?: string;
	/**
	 * Where the answer goes. `console`/`local` mean "keep it on the stream" —
	 * the task runs silently in the background and only its record tells the
	 * story, which is what a file/script chore wants.
	 */
	deliverTo: ReminderDelivery;
	/**
	 * Tools the person approved when the reminder was created. A scheduled run
	 * may use these without asking again; a tool nobody approved is still
	 * refused, so "approved once" never becomes "approved forever".
	 */
	plan?: string[];
	createdAt: number;
	lastFiredAt?: number;
	/** Last delivery problem, so the console can show why nothing arrived. */
	lastError?: string;
}

export interface ReminderInput {
	name?: string;
	prompt: string;
	at?: string | number;
	in?: string;
	cron?: string;
	timezone?: string;
	deliverTo?: Partial<ReminderDelivery>;
	/** Tools the run is allowed to use without another approval. */
	plan?: readonly string[];
	/** Tests and the console pass a clock so "in ten minutes" is deterministic. */
	now?: number;
}

/** What a chat message "提醒我……" says, once read without a model. */
export interface ReminderSentence {
	/** The question was "what reminders do I have". */
	list?: true;
	/** The question was "cancel the one called X". */
	cancel?: string;
	prompt?: string;
	in?: string;
	at?: string;
	cron?: string;
}

export interface ReminderParse {
	reminder?: Omit<Reminder, "createdAt" | "lastFiredAt" | "lastError">;
	problem?: string;
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;

const describe = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** The machine's zone, spelled the way `Intl` names it (`Asia/Shanghai`). */
export function localTimezone(): string {
	return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
}

/**
 * "in 20 minutes" → milliseconds.
 *
 * Deliberately small: one unit per phrase, integers only. A reminder set for two
 * hours from now must be *predictable*, so anything cleverer than this belongs in
 * the person's head, not in a parser.
 */
export function parseDuration(input: string): number | undefined {
	const text = input.trim().toLowerCase().replace(/\s+/g, "");
	if (text === "") return undefined;
	const match = /^(\d+)(ms|s|sec|secs|second|seconds|m|min|mins|minute|minutes|h|hr|hrs|hour|hours|d|day|days)$/.exec(text);
	if (match === null) return undefined;
	const amount = Number(match[1]);
	if (!Number.isSafeInteger(amount) || amount <= 0) return undefined;
	const unit = match[2] as string;
	if (unit === "ms") return amount;
	if (unit === "s" || unit === "sec" || unit === "secs" || unit === "second" || unit === "seconds") return amount * 1_000;
	if (unit === "m" || unit === "min" || unit === "mins" || unit === "minute" || unit === "minutes") return amount * 60_000;
	if (unit === "h" || unit === "hr" || unit === "hrs" || unit === "hour" || unit === "hours") return amount * 3_600_000;
	return amount * 86_400_000;
}

const pad = (value: number): string => String(value).padStart(2, "0");

/** Local wall-clock fields of an instant, in `timezone`. */
function wallClock(at: number, timezone: string): { year: number; month: number; day: number; hour: number; minute: number } {
	const parts = new Intl.DateTimeFormat("en-CA", {
		timeZone: timezone,
		year: "numeric",
		month: "2-digit",
		day: "2-digit",
		hour: "2-digit",
		minute: "2-digit",
		hourCycle: "h23",
	}).formatToParts(new Date(at));
	const pick = (type: string): number => Number(parts.find((part) => part.type === type)?.value ?? "0");
	return { year: pick("year"), month: pick("month"), day: pick("day"), hour: pick("hour"), minute: pick("minute") };
}

/**
 * A 5-field cron that matches exactly one minute: "fire once".
 *
 * The day of week has to be pinned too. With `dom` and `dow` both restricted the
 * engine ORs them (standard cron), so `… *  ` would fire every same-numbered day
 * of the week as well — and a month+day expression alone still repeats yearly.
 * Writing the weekday of the instant closes both holes; the reminder is removed
 * after it fires anyway, so this only decides whether it can fire at all.
 */
export function cronForInstant(at: number, timezone: string): string {
	const clock = wallClock(at, timezone);
	// Only the day-of-month is pinned. A cron expression whose day-of-month *and*
	// weekday are both restricted matches either one (standard cron), so naming the
	// weekday too would make a one-off reminder repeat every week at that hour.
	return `${clock.minute} ${clock.hour} ${clock.day} ${clock.month} *`;
}

/** Human-readable local time, used in every reply so nobody has to trust "好的". */
export function formatInstant(at: number, timezone: string): string {
	return new Intl.DateTimeFormat("zh-CN", {
		timeZone: timezone,
		year: "numeric",
		month: "2-digit",
		day: "2-digit",
		hour: "2-digit",
		minute: "2-digit",
		hourCycle: "h23",
	}).format(new Date(at));
}

/**
 * True when the cron names a month and a day — i.e. it was derived from an instant
 * and is meant to fire once. A reminder written by hand as `0 9 * * *` is
 * repeating, and one written as `0 9 1 * *` (monthly) still repeats, because its
 * day-of-month is all that is pinned.
 */
export function looksOneShot(cron: string): boolean {
	const fields = cron.trim().split(/\s+/);
	if (fields.length !== 5) return false;
	return !(fields[3] as string).includes("*");
}

/**
 * Turns what a person said into a reminder, or explains why it cannot be one.
 *
 * The clock is applied here rather than at fire time: a "one hour from now"
 * reminder is translated into the calendar minute it is due, which is what the
 * trigger engine understands, and which survives a restart.
 */
export function parseReminderInput(input: ReminderInput): ReminderParse {
	const now = input.now ?? Date.now();
	const prompt = input.prompt.trim();
	if (prompt === "") return { problem: "prompt is required: say what to do when the time comes" };
	if (prompt.length > REMINDER_MAX_PROMPT) return { problem: `prompt must be at most ${REMINDER_MAX_PROMPT} characters` };

	const timezone = (input.timezone ?? localTimezone()).trim();
	try {
		new Intl.DateTimeFormat("en-US", { timeZone: timezone });
	} catch {
		return { problem: `unknown timezone "${timezone}" (for example Asia/Shanghai or UTC)` };
	}

	const cron = input.cron?.trim() ?? "";
	if (cron !== "") {
		try {
			parseCron(cron);
		} catch (error) {
			return { problem: `invalid cron: ${describe(error)}` };
		}
		const kind = looksOneShot(cron) ? "once" : "cron";
		const name = input.name?.trim() ? input.name.trim() : `reminder-${now.toString(36)}`;
		if (!SAFE_NAME.test(name)) return { problem: `name "${name}" must match ${SAFE_NAME.source}` };
		const targetStream = SAFE_STREAM.test(`reminder-${name}`) ? `reminder-${name}` : `reminder-${now.toString(36)}`;
		const plan = planOf(input.plan);
		return {
			reminder: {
				name,
				kind,
				cron,
				timezone,
				prompt,
				targetStream,
				deliverTo: deliveryOf(input.deliverTo, targetStream),
				...(plan.length > 0 ? { plan } : {}),
			},
		};
	}

	// "in 20 minutes" / "at 2026-12-01 18:30" — exactly one of them.
	const hasIn = input.in !== undefined && String(input.in).trim() !== "";
	const hasAt = input.at !== undefined && String(input.at).trim() !== "";
	if (hasIn === hasAt) return { problem: "say exactly one of `in` (e.g. 20m, 2h, 1d) or `at` (e.g. 2026-12-01 18:30)" };

	let at: number;
	if (hasIn) {
		const duration = parseDuration(String(input.in));
		if (duration === undefined) return { problem: `cannot read "${String(input.in)}" as a duration (try 20m, 2h, 1d)` };
		if (duration < REMINDER_MIN_LEAD_MS) return { problem: "a reminder has to be at least one minute ahead" };
		if (duration > REMINDER_MAX_LEAD_MS) return { problem: "a reminder cannot be more than a year ahead" };
		// Minute granularity: the trigger fires on a minute boundary, so rounding up
		// is the only choice that never fires *before* the person asked for.
		at = Math.ceil((now + duration) / 60_000) * 60_000;
	} else {
		const parsed = parseLocalInstant(String(input.at), timezone);
		if (parsed === undefined) return { problem: `cannot read "${String(input.at)}" as a time (try 2026-12-01 18:30)` };
		if (parsed <= now) return { problem: `that time (${formatInstant(parsed, timezone)} ${timezone}) is already in the past` };
		if (parsed - now > REMINDER_MAX_LEAD_MS) return { problem: "a reminder cannot be more than a year ahead" };
		at = parsed;
	}
	if (at - now < REMINDER_MIN_LEAD_MS) return { problem: "a reminder has to be at least one minute ahead" };

	const name = input.name?.trim() ? input.name.trim() : `reminder-${now.toString(36)}`;
	if (!SAFE_NAME.test(name)) return { problem: `name "${name}" must match ${SAFE_NAME.source}` };
	const targetStream = SAFE_STREAM.test(`reminder-${name}`) ? `reminder-${name}` : `reminder-${now.toString(36)}`;
	const plan = planOf(input.plan);
	return {
		reminder: {
			name,
			kind: "once",
			cron: cronForInstant(at, timezone),
			timezone,
			prompt,
			at,
			targetStream,
			deliverTo: deliveryOf(input.deliverTo, targetStream),
			...(plan.length > 0 ? { plan } : {}),
		},
	};
}

function deliveryOf(value: Partial<ReminderDelivery> | undefined, fallbackStream: string): ReminderDelivery {
	const channel = value?.channel;
	if (channel === "feishu" || channel === "wechat") {
		const key = value?.key?.trim() ?? "";
		if (key === "") return { channel: "console", key: fallbackStream };
		return { channel, key, ...(value?.contextToken !== undefined && value.contextToken !== "" ? { contextToken: value.contextToken } : {}) };
	}
	return { channel: channel === "local" ? "local" : "console", key: value?.key?.trim() || fallbackStream };
}

/**
 * "2026-12-01 18:30" (or "2026-12-01T18:30") read as wall-clock time in `timezone`.
 *
 * The form the model writes is the form a person reads back, so it has no zone
 * of its own; the caller says which zone it is written in.
 */
export function parseLocalInstant(value: string, timezone: string): number | undefined {
	const match = /^(\d{4})-(\d{1,2})-(\d{1,2})[ T](\d{1,2}):(\d{2})$/.exec(value.trim());
	if (match === null) return undefined;
	const [year, month, day, hour, minute] = [Number(match[1]), Number(match[2]), Number(match[3]), Number(match[4]), Number(match[5])];
	if (hour > 23 || minute > 59) return undefined;
	// Offset of the zone at that wall-clock time: format a guess, read the wall
	// clock it produced, and correct by the difference. Two rounds settle DST.
	let guess = Date.UTC(year, month - 1, day, hour, minute);
	for (let round = 0; round < 2; round += 1) {
		const clock = wallClock(guess, timezone);
		const rendered = Date.UTC(clock.year, clock.month - 1, clock.day, clock.hour, clock.minute);
		const wanted = Date.UTC(year, month - 1, day, hour, minute);
		if (rendered === wanted) return guess;
		guess += wanted - rendered;
	}
	const clock = wallClock(guess, timezone);
	return clock.year === year && clock.month === month && clock.day === day && clock.hour === hour && clock.minute === minute ? guess : undefined;
}

/** The cron for a reminder, re-derived for one-offs so `at` stays the source of truth. */
export function cronOf(reminder: Reminder): string {
	if (reminder.kind !== "once" || reminder.at === undefined) return reminder.cron;
	return cronForInstant(reminder.at, reminder.timezone);
}

/**
 * A reminder as a trigger registration.
 *
 * This is the whole point of the file: once a reminder is a registration the
 * engine already knows how to arm, fire, de-duplicate and rate-limit it, so a
 * reminder cannot behave differently from the triggers that were there first.
 */
export function reminderTrigger(reminder: Reminder): TriggerRegistration {
	const registration: TriggerRegistration = {
		name: reminder.name,
		spec: {
			kind: "cron",
			cron: cronOf(reminder),
			timezone: reminder.timezone,
			emit: { type: "user.message", text: reminder.prompt },
		},
		targetStream: reminder.targetStream ?? `reminder-${reminder.name}`,
		mode: "background",
	};
	validateTrigger(registration, { cwd: process.cwd(), roots: [process.cwd()] });
	return registration;
}

function reminderPath(): string {
	return join(steveHomeDir(), REMINDERS_FILE);
}

export interface ReminderSnapshot {
	file: string;
	reminders: Reminder[];
	problems: string[];
}

/** Reads `reminders.json`; a missing file is "no reminders", not an error. */
export async function readReminders(): Promise<ReminderSnapshot> {
	const file = reminderPath();
	let raw: string;
	try {
		raw = await readFile(file, "utf8");
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return { file, reminders: [], problems: [] };
		return { file, reminders: [], problems: [`could not read ${file}: ${describe(error)}`] };
	}
	let parsed: unknown;
	try {
		parsed = JSON.parse(raw);
	} catch (error) {
		return { file, reminders: [], problems: [`${file} is not valid JSON: ${describe(error)}`] };
	}
	const problems: string[] = [];
	const grouped = new Map<string, Reminder[]>();
	const isList = Array.isArray(parsed);
	const list = isList ? (parsed as unknown[]) : [];
	if (!isList && !isObject(parsed)) return { file, reminders: [], problems: [`${file} must be an array of reminders`] };
	for (const [index, entry] of list.entries()) {
		const reminder = coerceReminder(entry, problems, `#${index + 1}`);
		if (reminder !== undefined) {
			const bucket = grouped.get(reminder.name) ?? [];
			bucket.push(reminder);
			grouped.set(reminder.name, bucket);
		}
	}
	// One name, one reminder: the engine refuses duplicates, and a reminder the
	// engine refuses is worse than a reminder that supersedes an old copy.
	const reminders: Reminder[] = [];
	for (const [name, bucket] of grouped) {
		if (bucket.length > 1) problems.push(`duplicate reminder "${name}" (${bucket.length} entries); the newest one is used`);
		reminders.push(
			(bucket as Reminder[]).reduce((newest, current) => (current.createdAt >= newest.createdAt ? current : newest)),
		);
	}
	reminders.sort((left, right) => left.createdAt - right.createdAt);
	return { file, reminders, problems };
}

function coerceReminder(value: unknown, problems: string[], label: string): Reminder | undefined {
	if (!isObject(value)) {
		problems.push(`${label} is not an object`);
		return undefined;
	}
	const name = typeof value.name === "string" ? value.name : "";
	if (!SAFE_NAME.test(name)) {
		problems.push(`${label} has an unusable name (${JSON.stringify(value.name)})`);
		return undefined;
	}
	const cron = typeof value.cron === "string" ? value.cron : "";
	try {
		parseCron(cron);
	} catch (error) {
		problems.push(`${name}: ${describe(error)}`);
		return undefined;
	}
	const prompt = typeof value.prompt === "string" ? value.prompt.trim() : "";
	if (prompt === "") {
		problems.push(`${name} has no prompt`);
		return undefined;
	}
	const timezone = typeof value.timezone === "string" && value.timezone !== "" ? value.timezone : localTimezone();
	const deliverRaw = isObject(value.deliverTo) ? value.deliverTo : {};
	const channel = deliverRaw.channel;
	const deliverTo: ReminderDelivery =
		channel === "feishu" || channel === "wechat" || channel === "local"
			? {
					channel,
					key: typeof deliverRaw.key === "string" ? deliverRaw.key : "",
					...(typeof deliverRaw.contextToken === "string" ? { contextToken: deliverRaw.contextToken } : {}),
				}
			: { channel: "console", key: typeof value.targetStream === "string" ? value.targetStream : name };
	const targetStream = typeof value.targetStream === "string" && SAFE_STREAM.test(value.targetStream) ? value.targetStream : `reminder-${name}`;
	const plan = planOf(Array.isArray(value.plan) ? value.plan.filter((entry): entry is string => typeof entry === "string") : undefined);
	return {
		name,
		kind: value.kind === "cron" ? "cron" : "once",
		cron,
		timezone,
		prompt,
		...(typeof value.at === "number" && Number.isFinite(value.at) ? { at: value.at } : {}),
		targetStream,
		deliverTo,
		...(plan.length > 0 ? { plan } : {}),
		createdAt: typeof value.createdAt === "number" && Number.isFinite(value.createdAt) ? value.createdAt : 0,
		...(typeof value.lastFiredAt === "number" ? { lastFiredAt: value.lastFiredAt } : {}),
		...(typeof value.lastError === "string" && value.lastError !== "" ? { lastError: value.lastError } : {}),
	};
}

/** Temporary name for an atomic replace; must be unique per write, not per process. */
let writeSequence = 0;
function temporaryFor(file: string): string {
	writeSequence += 1;
	return `${file}.${process.pid}.${writeSequence}.tmp`;
}

async function writeReminders(reminders: readonly Reminder[]): Promise<void> {
	const file = reminderPath();
	await mkdir(dirname(file), { recursive: true });
	const temporary = temporaryFor(file);
	await writeFile(temporary, `${JSON.stringify(reminders, null, 2)}\n`, "utf8");
	await rename(temporary, file);
}

/**
 * Serialises read-modify-write cycles on reminders.json. A run finishing can
 * record its outcome while the console deletes the same reminder; without a
 * lock the outcome write could resurrect the deleted entry.
 */
let reminderWrites: Promise<void> = Promise.resolve();
function withReminderWriteLock<T>(operation: () => Promise<T>): Promise<T> {
	const run = reminderWrites.then(operation, operation);
	reminderWrites = run.then(
		() => undefined,
		() => undefined,
	);
	return run;
}

/**
 * Adds a reminder, replacing any earlier one with the same name.
 *
 * Replacing rather than refusing keeps the model's life simple: "remind me at
 * nine" twice should end with one reminder at nine, not an error about a name
 * the person never chose.
 */
export async function addReminder(reminder: Omit<Reminder, "createdAt">): Promise<Reminder> {
	return withReminderWriteLock(async () => {
		const snapshot = await readReminders();
		const created: Reminder = { ...reminder, createdAt: Date.now() };
		const next = snapshot.reminders.filter((existing) => existing.name !== created.name);
		next.push(created);
		await writeReminders(next);
		return created;
	});
}

/** Removes one reminder; resolves whether anything was there. */
export async function removeReminder(name: string): Promise<boolean> {
	return withReminderWriteLock(async () => {
		const snapshot = await readReminders();
		const next = snapshot.reminders.filter((reminder) => reminder.name !== name);
		if (next.length === snapshot.reminders.length) return false;
		await writeReminders(next);
		// A deleted task's records would otherwise sit in the log forever with no
		// owner; the console can only show them under a task that no longer exists.
		await dropReminderRuns(name);
		return true;
	});
}

/** Records the outcome of a delivery so the console can explain silence. */
export async function noteReminderOutcome(name: string, outcome: { firedAt?: number; error?: string }): Promise<void> {
	await withReminderWriteLock(async () => {
		const snapshot = await readReminders();
		const target = snapshot.reminders.find((reminder) => reminder.name === name);
		if (target === undefined) return;
		if (outcome.firedAt !== undefined) {
			target.lastFiredAt = outcome.firedAt;
			if (outcome.error === undefined) delete target.lastError;
		}
		if (outcome.error !== undefined) target.lastError = outcome.error;
		await writeReminders(snapshot.reminders);
	});
}

/* ── run records ─────────────────────────────────────────────────────────── */

/**
 * One fired run, as the console lists it.
 *
 * "Last time it fired" is not enough for a task that is supposed to do work on
 * its own: the person needs to see what it actually did and which files it
 * touched, and when it failed, why. A record is written after every run —
 * whether the answer was delivered or only kept on the stream — so the page
 * shows history instead of a single timestamp.
 */
export interface ReminderRun {
	name: string;
	/** When the run finished. */
	at: number;
	/** `delivered` (answer sent to a chat), `kept` (silent background run) or failed. */
	status: "delivered" | "kept" | "failed";
	/** What the run said it did, in its own words. Truncated for the page. */
	summary: string;
	/** Files the run named while writing them (absolute paths when it said so). */
	files: string[];
	/** Tools the run actually used, in order of first use. */
	tools: string[];
	/** Where the answer went, e.g. "feishu oc_…". */
	detail?: string;
	error?: string;
	/** Stream the run left its events in, so the record can open like a trace. */
	streamId?: string;
	/** The worker's run id, which tells the trace which run to show. */
	runId?: string;
	/** Stream seq the run starts after: its trace window opens here. */
	from?: number;
}

function reminderRunsPath(): string {
	return join(steveHomeDir(), REMINDER_RUNS_FILE);
}

function coerceRun(value: unknown): ReminderRun | undefined {
	if (!isObject(value) || typeof value.name !== "string" || value.name === "") return undefined;
	const status = value.status === "delivered" || value.status === "kept" || value.status === "failed" ? value.status : "kept";
	const strings = (entry: unknown): string[] =>
		Array.isArray(entry) ? entry.filter((item): item is string => typeof item === "string").slice(0, 50) : [];
	return {
		name: value.name,
		at: typeof value.at === "number" && Number.isFinite(value.at) ? value.at : 0,
		status,
		summary: typeof value.summary === "string" ? value.summary : "",
		files: strings(value.files),
		tools: strings(value.tools),
		...(typeof value.detail === "string" && value.detail !== "" ? { detail: value.detail } : {}),
		...(typeof value.error === "string" && value.error !== "" ? { error: value.error } : {}),
		...(typeof value.streamId === "string" && value.streamId !== "" ? { streamId: value.streamId } : {}),
		...(typeof value.runId === "string" && value.runId !== "" ? { runId: value.runId } : {}),
		...(typeof value.from === "number" && Number.isFinite(value.from) ? { from: value.from } : {}),
	};
}

/** Reads the run log; a missing or damaged file is "no records", not an error. */
export async function readReminderRuns(): Promise<ReminderRun[]> {
	let raw: string;
	try {
		raw = await readFile(reminderRunsPath(), "utf8");
	} catch {
		return [];
	}
	try {
		const parsed: unknown = JSON.parse(raw);
		if (!Array.isArray(parsed)) return [];
		const runs: ReminderRun[] = [];
		for (const entry of parsed) {
			const run = coerceRun(entry);
			if (run !== undefined) runs.push(run);
		}
		return runs;
	} catch {
		return [];
	}
}

/** Appends one record, dropping the oldest once the file is full. */
async function appendReminderRunNow(run: ReminderRun): Promise<void> {
	const runs = await readReminderRuns();
	runs.push(run);
	const kept = runs.slice(Math.max(0, runs.length - REMINDER_RUNS_MAX));
	const file = reminderRunsPath();
	await mkdir(dirname(file), { recursive: true });
	const temporary = temporaryFor(file);
	await writeFile(temporary, `${JSON.stringify(kept, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
	await rename(temporary, file);
}

// Two runs often settle in the same second. Each append is a read-modify-write,
// so they have to queue or the second one starts from the stale list and drops
// the first one's record.
let runWrites: Promise<void> = Promise.resolve();
function serialised(write: () => Promise<void>): Promise<void> {
	const next = runWrites.then(write);
	runWrites = next.catch(() => undefined);
	return next;
}

export function appendReminderRun(run: ReminderRun): Promise<void> {
	return serialised(() => appendReminderRunNow(run));
}

/** Removes every record of one reminder; deleting the task deletes its history. */
async function dropReminderRunsNow(name: string): Promise<void> {
	const runs = await readReminderRuns();
	const kept = runs.filter((run) => run.name !== name);
	if (kept.length === runs.length) return;
	const file = reminderRunsPath();
	const temporary = temporaryFor(file);
	await mkdir(dirname(file), { recursive: true });
	await writeFile(temporary, `${JSON.stringify(kept, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
	await rename(temporary, file);
}

export function dropReminderRuns(name: string): Promise<void> {
	return serialised(() => dropReminderRunsNow(name));
}

/** The newest records for one reminder, newest first. */
export async function reminderRunsOf(name: string, limit = 20): Promise<ReminderRun[]> {
	const runs = await readReminderRuns();
	return runs
		.filter((run) => run.name === name)
		.slice(-Math.max(1, limit))
		.reverse();
}

/** One line per reminder, the way the console and `/reminders` show them. */
export function describeReminder(reminder: Reminder, now = Date.now()): string {
	const when =
		reminder.kind === "once" && reminder.at !== undefined
			? `${formatInstant(reminder.at, reminder.timezone)}${reminder.at <= now ? "（已过时间）" : formatLead(reminder.at - now)}`
			: `${reminder.cron} ${reminder.timezone}`;
	const where =
		reminder.deliverTo.channel === "console" || reminder.deliverTo.channel === "local"
			? "不推送（后台执行，记录留在「定时任务」）"
			: reminder.deliverTo.channel === "feishu"
				? `推送回飞书（${reminder.deliverTo.key}）`
				: `推送回微信（${reminder.deliverTo.key}）`;
	const plan = reminder.plan === undefined || reminder.plan.length === 0 ? "" : ` · 计划工具：${reminder.plan.join("、")}`;
	const failure = reminder.lastError === undefined ? "" : ` — 上次失败：${reminder.lastError}`;
	return `- ${reminder.name}：${when} · ${where}${plan} · ${reminder.prompt}${failure}`;
}

function formatLead(ms: number): string {
	const minutes = Math.max(1, Math.round(ms / 60_000));
	if (minutes < 60) return `（约 ${minutes} 分钟后）`;
	const hours = Math.floor(minutes / 60);
	const rest = minutes % 60;
	if (hours < 24) return rest === 0 ? `（约 ${hours} 小时后）` : `（约 ${hours} 小时 ${rest} 分钟后）`;
	const days = Math.floor(hours / 24);
	const leftover = hours % 24;
	return leftover === 0 ? `（约 ${days} 天后）` : `（约 ${days} 天 ${leftover} 小时后）`;
}

/** All reminders for a person, newest first — what `/reminders` answers with. */
export function describeReminders(reminders: readonly Reminder[], now = Date.now()): string {
	if (reminders.length === 0) return "还没有待办提醒。直接说「10 分钟后提醒我……」，到点会推回这个对话。";
	const upcoming = [...reminders].filter((reminder) => reminder.kind === "cron" || reminder.at === undefined || reminder.at > now);
	const past = reminders.filter((reminder) => reminder.kind === "once" && reminder.at !== undefined && reminder.at <= now);
	const lines = [`共 ${reminders.length} 条提醒：`];
	for (const reminder of upcoming) lines.push(describeReminder(reminder, now));
	if (past.length > 0) {
		lines.push("", "已经到过点的：");
		for (const reminder of past) lines.push(describeReminder(reminder, now));
	}
	return lines.join("\n");
}

/** Counts for the console badge; cheap enough to compute from a snapshot. */
export function reminderCounts(reminders: readonly Reminder[], now = Date.now()): { total: number; upcoming: number; past: number } {
	const past = reminders.filter((reminder) => reminder.kind === "once" && reminder.at !== undefined && reminder.at <= now).length;
	return { total: reminders.length, upcoming: reminders.length - past, past };
}

/* ── reading a chat message ───────────────────────────────────────────────── */

const CN_DURATION = /(\d+)\s*(个半|个)?\s*(秒钟|秒|分钟|分|小时|钟头|天|周|星期|月)/;
const UNIT_MS: Record<string, number> = {
	秒钟: 1_000,
	秒: 1_000,
	分钟: 60_000,
	分: 60_000,
	小时: 3_600_000,
	钟头: 3_600_000,
	天: 86_400_000,
	周: 7 * 86_400_000,
	星期: 7 * 86_400_000,
	月: 30 * 86_400_000,
};

const CN_NUMERALS: Record<string, number> = { 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10 };

/** "二十" → 20, "十五" → 15, "两" → 2, "3" → 3. 0 when unreadable. */
function cnNumber(text: string): number {
	if (/^\d+$/.test(text)) return Number(text);
	if (text === "十") return 10;
	if (text.length === 2 && text[0] === "十") return 10 + (CN_NUMERALS[text[1] as string] ?? 0);
	if (text.length === 2 && text[1] === "十") return (CN_NUMERALS[text[0] as string] ?? 0) * 10;
	if (text.length === 2) return (CN_NUMERALS[text[0] as string] ?? 0) * 10 + (CN_NUMERALS[text[1] as string] ?? 0);
	return CN_NUMERALS[text] ?? 0;
}

const NUM = "[0-9０-９]+|[一二两三四五六七八九十]+";

/**
 * Reads "10 分钟后提醒我开会" / "明天九点提醒我交周报" / "看提醒" / "取消提醒 X".
 *
 * Returns `undefined` for anything else, which sends the message to the model —
 * this is a shortcut, not a grammar. Written as its own function so the tools,
 * the chats and the console all agree on what a reminder sentence looks like.
 */
export function readReminderSentence(raw: string): ReminderSentence | undefined {
	const text = raw.trim();
	if (text === "") return undefined;

	// "有哪些提醒 / 看提醒 / 我的提醒"
	if (/^(?:看|看下|看看|查看|列出|我的|所有)?\s*(?:提醒|定时任务|reminders?)$/i.test(text) || /^\/reminders?$/i.test(text)) return { list: true };

	const cancel = /^(?:取消|删掉|删除|撤销)\s*(?:提醒|定时任务)?\s*[「"]?([A-Za-z0-9_.\-]{1,64})[」"]?\s*$/.exec(text);
	if (cancel !== null && cancel[1] !== undefined) return { cancel: cancel[1] };

	// The task is what follows 提醒我 / 叫我 / 通知我; without it there is nothing to do.
	const asking = /(?:提醒我|提醒下我|叫我|通知我|喊我)\s*[：:,，]?\s*(.+)$/.exec(text);
	if (asking === null || asking[1] === undefined) return undefined;
	const prompt = cleanPrompt(asking[1]);
	if (prompt === "") return undefined;
	const lead = text.slice(0, text.indexOf(asking[0]));

	// "每天早上九点" → a repeating reminder.
	const daily = /每(?:天|日|早|晚|周[一二三四五六日天]?)/.exec(lead);
	if (daily !== null) {
		const hour = clockHourOf(lead);
		if (hour !== undefined) {
			const weekly = /每周([一二三四五六日天])/.exec(lead);
			const weekday = weekly === null || weekly[1] === undefined ? undefined : WEEKDAY_INDEX[weekly[1]];
			return { prompt, cron: weekday === undefined ? `${hour.minute} ${hour.hour} * * *` : `${hour.minute} ${hour.hour} * * ${weekday}` };
		}
	}

	// "10 分钟后" / "半小时后"
	const halfHour = /半\s*(?:个)?\s*小时/.exec(lead);
	if (halfHour !== null) return { prompt, in: "30m" };
	const cn = new RegExp(`(${NUM})\\s*(个半|个)?\\s*(秒钟|秒|分钟|分|小时|钟头|天|周|星期|月)`).exec(lead);
	if (cn !== null && cn[1] !== undefined && cn[3] !== undefined) {
		const amount = cnNumber(cn[1]);
		const unit = cn[3];
		if (amount > 0) return { prompt, in: `${amount}${unit === "秒" || unit === "秒钟" ? "s" : unit === "分钟" || unit === "分" ? "m" : unit === "小时" || unit === "钟头" ? "h" : "d"}` };
	}
	const ascii = /(\d+)\s*(ms|s|sec|m|min|h|hr|d|day)(?![a-z])/i.exec(lead);
	if (ascii !== null && ascii[1] !== undefined && ascii[2] !== undefined) return { prompt, in: `${ascii[1]}${ascii[2].toLowerCase()}` };

	// "明天九点" / "今天晚上八点" / "下午三点"
	const clock = clockHourOf(lead);
	if (clock !== undefined) {
		const dayOffset = /大后天/.test(lead) ? 3 : /后天/.test(lead) ? 2 : /明天|明早|明晚|明日/.test(lead) ? 1 : 0;
		const today = new Date();
		const target = new Date(today.getFullYear(), today.getMonth(), today.getDate() + dayOffset, clock.hour, clock.minute, 0, 0);
		if (dayOffset === 0 && target.getTime() <= Date.now()) target.setDate(target.getDate() + 1);
		const pad2 = (value: number): string => String(value).padStart(2, "0");
		return { prompt, at: `${target.getFullYear()}-${pad2(target.getMonth() + 1)}-${pad2(target.getDate())} ${pad2(target.getHours())}:${pad2(target.getMinutes())}` };
	}

	// "2026-12-01 18:30"
	const explicit = /(\d{4}-\d{1,2}-\d{1,2}[ T]\d{1,2}:\d{2})/.exec(lead);
	if (explicit !== null && explicit[1] !== undefined) return { prompt, at: explicit[1] };

	return undefined;
}

const WEEKDAY_INDEX: Record<string, number> = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 日: 0, 天: 0 };

/** The time of day named in a phrase, with 下午/晚上/中午 shifting a bare 1–12. */
function clockHourOf(text: string): { hour: number; minute: number } | undefined {
	const match = /(?:(上午|早上|早晨|中午|下午|傍晚|晚上|夜里))?\s*(\d{1,2}|[一二两三四五六七八九十]{1,3})\s*(?:点|:|时)\s*(半|(\d{1,2})\s*分?)?/.exec(text);
	if (match === null || match[2] === undefined) return undefined;
	let hour = cnNumber(match[2]);
	if (hour < 0 || hour > 24) return undefined;
	const period = match[1];
	if (period !== undefined && (period === "下午" || period === "傍晚" || period === "晚上" || period === "夜里" || period === "中午") && hour < 12) hour += 12;
	if (period !== undefined && (period === "上午" || period === "早上" || period === "早晨") && hour === 12) hour = 0;
	if (hour === 24) hour = 0;
	const minute = match[3] === "半" ? 30 : match[4] !== undefined ? Number(match[4]) : 0;
	if (minute > 59) return undefined;
	return { hour, minute };
}

/** Strips the polite filler so the reminder itself reads like an instruction. */
function cleanPrompt(text: string): string {
	return text
		.trim()
		.replace(/^[：:，,、\s]+/, "")
		.replace(/[。！!\s]+$/, "")
		.slice(0, REMINDER_MAX_PROMPT);
}
