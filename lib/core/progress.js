// Activity feed of skill operations and command results, for the Web page.
//
// Why this exists: `/skill` runs as a host command, and BOTH its progress and its result
// are only rendered inside a live chat flow (`conversation.chat.commandview`). On the home
// page — a blank session with no conversation view — a command is executed by the host but
// nothing appears: the user types `/skill list`, the session log records a successful
// `command/done` with 22 skills, and the page shows nothing at all.
//
// The host records what happened here and the plugin's local routes expose it; the client
// renders it in a root-level overlay that exists on every page, including home.
//
// Two record kinds share one slot because the page can only reasonably show one thing:
//   * `operation` — a mutating operation with phases (install: fetch → validate → place …);
//   * `command`   — a settled `/skill` result (list, doctor, verify …), shown verbatim.
//
// One record is enough: mutating operations run under the manager's machine lock, and a
// command settles before the next one starts. `seq` lets the client tell a new record from
// a stale one, and `startedAt` drives the elapsed-time readout.
const MAX_OPERATION_MESSAGE_CHARS = 2000;
/** Command results are lists and diagnostics: truncating them would hide the answer. */
const MAX_COMMAND_MESSAGE_CHARS = 20_000;
// Finished records expire so reloading the page cannot replay stale activity. A command
// result lives longer because it is the only copy the user can read on the home page.
const KEEP_OPERATION_MS = 2 * 60 * 1000;
const KEEP_COMMAND_MS = 10 * 60 * 1000;

let seq = 0;
let current = null;

/**
 * Begin a new operation record.
 * @param operation - `install`, `remove`, … (a stable key the client can label).
 * @param detail - what the operation is about (a spec, a skill name).
 * @returns the new sequence number.
 */
export function beginOperation(operation, detail = null) {
	seq += 1;
	current = {
		seq,
		kind: "operation",
		operation,
		phase: "start",
		detail,
		startedAt: Date.now(),
		updatedAt: Date.now(),
		done: false,
		ok: null,
		message: null,
	};
	return seq;
}

/** Advance the running operation's phase. Ignored once the operation has finished. */
export function updateOperation(phase, detail) {
	if (current === null || current.kind !== "operation" || current.done) return;
	current.phase = phase;
	if (detail !== undefined) current.detail = detail;
	current.updatedAt = Date.now();
}

/** Mark the operation finished; the message is what the page shows as the outcome. */
export function finishOperation(ok, message = null) {
	// A success path may call this before its final `return`; a later throw must not
	// rewrite that outcome.
	if (current === null || current.kind !== "operation" || current.done) return;
	current.done = true;
	current.ok = ok === true;
	current.phase = current.ok ? "done" : "failed";
	if (message !== null && message !== undefined) {
		current.message = String(message).slice(0, MAX_OPERATION_MESSAGE_CHARS);
	}
	current.updatedAt = Date.now();
}

/**
 * Record a settled `/skill` command result.
 *
 * The command plane has no streaming channel here, so this is the whole result: the page
 * renders it verbatim in the overlay, which is the only place it can be seen on a blank
 * session. Recording never throws — a diagnostic must not break the command it reports.
 * @param options.command - the command name (`skill`).
 * @param options.args - the raw input after the command name, for the card title.
 * @param options.kind - `success` or `error`.
 * @param options.text - the result text exactly as the command returned it.
 */
export function recordCommand({ command, args = "", kind, text = "" }) {
	try {
		seq += 1;
		const ok = kind === "success";
		const now = Date.now();
		current = {
			seq,
			kind: "command",
			operation: command,
			phase: ok ? "done" : "failed",
			detail: String(args ?? "").trim(),
			startedAt: now,
			updatedAt: now,
			done: true,
			ok,
			message: String(text ?? "").slice(0, MAX_COMMAND_MESSAGE_CHARS),
		};
	} catch {
		/* never let reporting break the command */
	}
}

/**
 * Snapshot for the page. `running` is derived from `done` so there is one source of truth.
 * @returns `{ seq, running }` when idle, otherwise the full record plus `running`.
 */
export function readProgress() {
	if (current === null) return { seq, running: false };
	const keep = current.kind === "command" ? KEEP_COMMAND_MS : KEEP_OPERATION_MS;
	// An expired record reads as "nothing to show": the client hides the overlay unless a
	// record still has `running` or `done` set.
	if (current.done && Date.now() - current.updatedAt > keep) return { seq, running: false };
	return { ...current, running: current.done !== true };
}
