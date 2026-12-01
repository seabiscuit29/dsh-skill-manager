// Update detection: does the upstream of an installed skill have commits we do not?
//
// READ-ONLY BY CONSTRUCTION. Nothing here fetches, pulls, or writes a repository: the
// only two git calls are `rev-parse HEAD` (local) and `ls-remote <remote> HEAD` (remote),
// both with a hard timeout and prompts disabled, and every failure degrades to a row
// that says why instead of throwing. A skill install must never be able to hang a
// startup or a Settings page because GitHub is unreachable.
import { execFileSync } from "node:child_process";
import { exists, isDirectory } from "./fsutil.js";
import { loadManifest } from "./manifest.js";
import { entryMode } from "./manifest.js";
import { parseSourceSpec } from "./source.js";

/** Default budget for one git call; a DNS black hole must not stall a listing. */
const DEFAULT_TIMEOUT_MS = 3000;

/** Update checking can be switched off wholesale (`DSH_UPDATE_CHECK=0`). */
function updatesEnabled() {
	const raw = process.env.DSH_UPDATE_CHECK;
	return !(raw !== undefined && /^(0|false|off|no)$/i.test(raw.trim()));
}

/** Remote name to compare against (`DSH_UPDATE_REMOTE`, default `origin`). */
function remoteName() {
	const raw = process.env.DSH_UPDATE_REMOTE;
	return raw !== undefined && raw.trim() !== "" ? raw.trim() : "origin";
}

/** Per-call timeout (`DSH_UPDATE_TIMEOUT_MS`, default 3s). */
function timeoutMs() {
	const raw = Number(process.env.DSH_UPDATE_TIMEOUT_MS);
	return Number.isFinite(raw) && raw > 0 ? raw : DEFAULT_TIMEOUT_MS;
}

/**
 * Run git without ever blocking on a prompt and without letting it throw.
 * `stdio: ["ignore", "pipe", "pipe"]` is what keeps a credential prompt from hanging
 * the call: stdin is not a terminal, and `GIT_TERMINAL_PROMPT=0` refuses it outright.
 */
function git(args, cwd) {
	try {
		return {
			ok: true,
			out: execFileSync("git", args, {
				cwd,
				encoding: "utf8",
				timeout: timeoutMs(),
				env: {
					...process.env,
					GIT_TERMINAL_PROMPT: "0",
					GIT_ASKPASS: "",
					GCM_INTERACTIVE: "never",
					LC_ALL: "C",
				},
				stdio: ["ignore", "pipe", "pipe"],
			}).trim(),
		};
	} catch (error) {
		const stderr = `${error?.stderr ?? ""}${error?.message ?? ""}`.trim();
		if (error?.code === "ENOENT") return { ok: false, reason: "git is not available on PATH" };
		if (error?.code === "ETIMEDOUT" || error?.signal === "SIGTERM" || /timed out/i.test(stderr)) {
			return { ok: false, reason: `git timed out after ${timeoutMs()}ms` };
		}
		const last = stderr.split("\n").filter(Boolean).slice(-1)[0] ?? "";
		return { ok: false, reason: last === "" ? "git failed" : last };
	}
}

/** The commit a local checkout is on, or undefined when it is not a git repository. */
export function localHead(dir) {
	if (!isDirectory(dir)) return undefined;
	const probe = git(["rev-parse", "--show-toplevel"], dir);
	if (!probe.ok) return undefined;
	const head = git(["rev-parse", "HEAD"], dir);
	return head.ok ? head.out : undefined;
}

/** The commit a remote's HEAD resolves to, without fetching it. */
export function remoteHead(url, options = {}) {
	const cache = options.cache;
	if (cache !== undefined && cache.has(url)) return cache.get(url);
	const run = git(["ls-remote", url, "HEAD"], options.cwd);
	let result;
	if (!run.ok) {
		result = { ok: false, reason: run.reason };
	} else {
		const line = run.out.split("\n").find((entry) => entry.trim() !== "");
		result = line === undefined ? { ok: false, reason: "remote has no HEAD" } : { ok: true, sha: line.split(/\s+/)[0] };
	}
	if (cache !== undefined) cache.set(url, result);
	return result;
}

/**
 * Compare one git checkout against its remote.
 *
 * The remote is resolved to its URL first (`remote get-url`), so several skills linked
 * into the SAME repository share one `ls-remote` call instead of one per skill — the
 * difference between four timeouts and one round trip on a slow link.
 * @returns `{ ok, local, remote, current, reason? }` — never throws.
 */
export function gitCheck(dir, options = {}) {
	const local = localHead(dir);
	if (local === undefined) return { ok: false, reason: "not-a-git-install" };
	const remote = options.remote ?? remoteName();
	const url = git(["remote", "get-url", remote], dir);
	if (!url.ok) return { ok: false, reason: "no-remote", local };
	const head = remoteHead(url.out, { ...options, cwd: dir });
	if (!head.ok) return { ok: false, reason: head.reason, local };
	return { ok: true, local, remote: head.sha, current: local === head.sha };
}

/**
 * One row per tracked skill: where it comes from, whether it is behind, and why not when
 * the answer is unknown. Link mode reads the source checkout; copy mode trusts the
 * recorded ref against `ls-remote` on the recorded source.
 */
export function checkUpdates(options = {}) {
	if (!updatesEnabled()) return { ok: true, disabled: true, rows: [] };
	const manifest = loadManifest(options.manifestFile);
	// One `ls-remote` per REPOSITORY, however many skills are linked into it.
	const cache = new Map();
	const rows = [];
	for (const entry of Object.values(manifest.skills)) {
		const row = { name: entry.name, mode: entryMode(entry), source: entry.source ?? null, ref: entry.ref ?? null };
		if (row.mode === "link" && typeof entry.linkTarget === "string") {
			row.linkTarget = entry.linkTarget;
			if (!exists(entry.linkTarget)) {
				rows.push({ ...row, status: "unreachable", reason: "link target does not exist" });
				continue;
			}
			const check = gitCheck(entry.linkTarget, { ...options, cache });
			if (!check.ok) {
				rows.push({
					...row,
					status: check.reason === "not-a-git-install" ? "not-a-git-install" : check.reason === "no-remote" ? "no-upstream" : "unreachable",
					reason: check.reason === "no-remote" ? "the checkout has no git remote" : check.reason,
					local: check.local,
				});
				continue;
			}
			rows.push({ ...row, status: check.current ? "current" : "behind", local: check.local, remote: check.remote });
			continue;
		}
		if (row.source === null) {
			rows.push({ ...row, status: "no-upstream", reason: "the ledger records no source for this skill" });
			continue;
		}
		const parsed = parseSourceSpec(row.source);
		if (!parsed.ok) {
			rows.push({ ...row, status: "unreachable", reason: parsed.error });
			continue;
		}
		if (parsed.spec.kind === "local") {
			const check = gitCheck(parsed.spec.localPath, { ...options, cache });
			if (!check.ok) {
				rows.push({
					...row,
					status: check.reason === "not-a-git-install" ? "not-a-git-install" : check.reason === "no-remote" ? "no-upstream" : "unreachable",
					reason: check.reason === "no-remote" ? "the checkout has no git remote" : check.reason,
				});
				continue;
			}
			rows.push({ ...row, status: check.current ? "current" : "behind", local: check.local, remote: check.remote });
			continue;
		}
		const remote = remoteHead(parsed.spec.url, { ...options, cache });
		if (!remote.ok) {
			rows.push({ ...row, status: "unreachable", reason: remote.reason });
			continue;
		}
		// A copy-mode row knows the exact commit that was installed, so the comparison is
		// against that commit — not against a local checkout that may not exist.
		const current = typeof row.ref === "string" && row.ref !== "" && remote.sha.startsWith(row.ref);
		rows.push({ ...row, status: current ? "current" : "behind", remote: remote.sha });
	}
	return { ok: true, disabled: false, rows };
}

/** Human-readable one-line-per-skill report, shared by the command and the page. */
export function formatUpdates(result) {
	if (result.disabled === true) return "更新检查已关闭 update check disabled (DSH_UPDATE_CHECK=0)";
	if (result.rows.length === 0) return "没有可检测的技能 nothing to check";
	const label = {
		current: "最新 up to date",
		behind: "有更新 update available",
		"no-upstream": "无上游 no upstream",
		"not-a-git-install": "非 git 安装 not a git install",
		unreachable: "不可达 unreachable",
	};
	const lines = ["技能名 name | 模式 mode | 本地 local | 远端 remote | 状态 status"];
	for (const row of result.rows) {
		const local = row.local === undefined ? "-" : String(row.local).slice(0, 8);
		const remote = row.remote === undefined ? "-" : String(row.remote).slice(0, 8);
		lines.push(
			`${row.name} | ${row.mode} | ${local} | ${remote} | ${label[row.status] ?? row.status}${row.reason === undefined ? "" : ` (${row.reason})`}`,
		);
	}
	const behind = result.rows.filter((row) => row.status === "behind").length;
	const unknown = result.rows.filter((row) => row.status === "unreachable").length;
	if (behind > 0) {
		lines.push(`${behind} 个可更新 ${behind} update(s) available — 更新请手动 git pull 或 /skill install <source> --force`);
	} else if (unknown > 0) {
		lines.push(`没有发现可更新，另有 ${unknown} 个无法检测 no updates found, ${unknown} could not be checked`);
	} else {
		lines.push("全部为最新 all up to date");
	}
	return lines.join("\n");
}
