// Install, remove and verify. One implementation serves both entries — the
// /skill command and the Settings - Skills page — so the two can never disagree.
import { execFileSync } from "node:child_process";
import { join, resolve } from "node:path";
import {
	copyTree,
	createDirLink,
	ensureDir,
	exists,
	hashSkillPath,
	isDirectory,
	isLink,
	linkTarget,
	removeLink,
	removePath,
	renameWithRetry,
} from "./fsutil.js";
import { withLock } from "./lock.js";
import { entryMode, loadManifest, manifestEntry, saveManifest } from "./manifest.js";
import { backupsDir, hiddenZone, skillsRoot, stamp, stagingRoot } from "./paths.js";
import { beginOperation, finishOperation, updateOperation } from "./progress.js";
import { describeSource, parseSourceSpec } from "./source.js";
import { locateSkill } from "./state.js";
import { validateSkill } from "./validate.js";

/** Fetch budget; a shallow clone of a skills repo finishes far inside this. */
const FETCH_TIMEOUT_MS = 60_000;

/** Run git without ever letting it block on an interactive credential prompt. */
function git(args, options = {}) {
	return execFileSync("git", args, {
		encoding: "utf8",
		timeout: FETCH_TIMEOUT_MS,
		env: {
			...process.env,
			GIT_TERMINAL_PROMPT: "0",
			GIT_ASKPASS: "",
			GCM_INTERACTIVE: "never",
		},
		stdio: ["ignore", "pipe", "pipe"],
		...options,
	});
}

/** Turn a git failure into something a user can act on. */
function friendlyGitError(error, spec) {
	const stderr = `${error?.stderr ?? ""}${error?.message ?? ""}`;
	const lastLine = stderr.trim().split("\n").filter(Boolean).slice(-1)[0] ?? "";
	if (/could not read Username|Authentication failed|terminal prompts disabled|Permission denied/i.test(stderr)) {
		return `git needs credentials for ${spec.url}; configure a credential helper (interactive prompts are disabled inside the host)`;
	}
	if (/Remote branch .* not found|couldn't find remote ref|not our ref/i.test(stderr)) {
		return `ref "${spec.ref}" does not exist in ${spec.url}`;
	}
	if (/not found|404|403/i.test(stderr)) {
		return `cannot read ${spec.url} (missing, or private without credentials): ${lastLine}`;
	}
	if (error?.code === "ENOENT") return "git is not available on PATH";
	if (error?.code === "ETIMEDOUT" || /timed out/i.test(stderr)) {
		return `git timed out after ${FETCH_TIMEOUT_MS / 1000}s (network or proxy problem)`;
	}
	return `git failed: ${lastLine || error?.message}`;
}

/**
 * Fetch a source into the staging directory (never inside the skill root, so a
 * half-written skill can never be discovered).
 * @returns `{ payload, ref }` — the staged skill container and its commit.
 */
function fetchToStaging(spec, staging) {
	if (spec.kind === "local") {
		const payload = join(staging, "payload");
		if (isDirectory(spec.localPath)) {
			copyTree(spec.localPath, payload);
		} else {
			ensureDir(payload);
			copyTree(spec.localPath, join(payload, spec.localPath.replace(/^.*[\\/]/, "")));
		}
		return { payload, ref: null };
	}

	const clone = join(staging, "clone");
	ensureDir(clone);
	try {
		git(["clone", "--depth", "1", "--branch", spec.ref, spec.url, clone]);
	} catch (error) {
		throw new Error(friendlyGitError(error, spec));
	}
	let ref = null;
	try {
		ref = git(["-C", clone, "rev-parse", "HEAD"]).trim();
	} catch {
		ref = null;
	}
	const payload = spec.path === undefined ? clone : join(clone, spec.path);
	if (!exists(payload)) {
		throw new Error(`path "${spec.path}" does not exist in ${spec.url}@${spec.ref}`);
	}
	return { payload, ref };
}

/**
 * Move a staged container into place, degrading to copy+delete across volumes.
 *
 * Staging lives under `os.tmpdir()`, which on macOS is `/var/folders/...` — a different
 * volume from `$HOME` on a FileVault or separate-data-volume setup, so `EXDEV` here is a
 * real case and not a theoretical one.
 *
 * The fallback copies to a SIBLING of the target and then renames that sibling into place.
 * `cpSync` is neither atomic nor all-or-nothing: copying straight onto the target would
 * overwrite a live skill in place and could stop halfway, leaving a partial skill in the
 * managed root — the exact outcome `renameWithRetry` refuses `EXDEV` to avoid. The sibling
 * name is dotted, so the provider (which only looks at a root's direct children) never
 * publishes it, and a failure removes it rather than stranding it.
 */
async function placeInto(from, to) {
	try {
		await renameWithRetry(from, to);
		return;
	} catch (error) {
		// Branch on the CODE only: renameWithRetry keeps `EXDEV`, so no message matching.
		if (error?.code !== "EXDEV") throw error;
	}
	const staged = `${to}.incoming-${process.pid}-${Date.now()}`;
	try {
		copyTree(from, staged);
		await renameWithRetry(staged, to);
	} catch (error) {
		removePath(staged);
		throw error;
	}
	removePath(from);
}

/** Shallow equality for two `{ rel: sha256 }` maps. */
function sameFiles(left, right) {
	if (left === undefined || right === undefined) return false;
	const leftKeys = Object.keys(left);
	if (leftKeys.length !== Object.keys(right).length) return false;
	return leftKeys.every((key) => left[key] === right[key]);
}

/** Compare two absolute paths the way the platform does (case-insensitive on Windows). */
function samePath(left, right) {
	if (typeof left !== "string" || typeof right !== "string") return false;
	const a = resolve(left);
	const b = resolve(right);
	return process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;
}

/** Resolve a ledger entry by frontmatter name or on-disk name. */
function findEntry(manifest, name) {
	if (manifest.skills[name] !== undefined) return { key: name, entry: manifest.skills[name] };
	for (const [key, entry] of Object.entries(manifest.skills)) {
		if (entry?.diskName === name) return { key, entry };
	}
	return undefined;
}

/**
 * Install (or reinstall) one skill from a source spec.
 * Ordering is deliberate: fetch and validate happen before anything in the root
 * is touched, and an existing version is only moved once the new one is known good.
 *
 * `options.mode` is `copy` (default: the container is placed in the skill root) or
 * `link` (the root entry is a junction/symlink to a local source directory, so editing
 * the source is editing the installed skill). Link mode needs a LOCAL directory: a git
 * source has no persistent checkout to point at, so it is refused instead of silently
 * degrading to a copy.
 */
export async function installSkill(rawSpec, options = {}) {
	const force = options.force === true;
	const mode = options.mode === "link" ? "link" : "copy";
	const root = options.root ?? skillsRoot();
	const zone = options.zone ?? hiddenZone();
	const manifestFile = options.manifestFile;

	// Progress is recorded around the WHOLE operation, including a bad spec: when the
	// command is started from the home page there is no chat node yet, so this record is
	// the only thing the page can show while the install runs — and the only place a
	// failure is visible if no result card ever renders.
	beginOperation("install", rawSpec === undefined ? null : String(rawSpec));
	try {
		const parsed = parseSourceSpec(rawSpec);
		if (!parsed.ok) throw new Error(parsed.error);
		const spec = parsed.spec;
		if (mode === "link" && spec.kind !== "local") {
			throw new Error(
				`--link needs a local directory (a checkout you own), got ${describeSource(spec)}; ` +
					`clone it first and then run /skill install <path> --link`,
			);
		}
		if (mode === "link" && spec.localPath !== undefined && !isDirectory(spec.localPath)) {
			throw new Error(`--link needs a directory (a bundle skill), got the file ${spec.localPath}`);
		}

		return await withLock(async () => {
			const staging = join(stagingRoot(), `stage-${process.pid}-${Date.now()}`);
			ensureDir(staging);
			try {
				updateOperation(
					"fetch",
					mode === "link"
						? `链接本地目录 ${spec.localPath}`
						: spec.kind === "local"
							? `复制本地目录 ${spec.localPath}`
							: `git clone ${spec.url}#${spec.ref}`,
				);
				// Link mode validates the SOURCE and links straight to it: copying a repository
				// into staging only to delete it again is pure cost, and a big tree makes it slow.
				const { payload, ref } =
					mode === "link" ? { payload: spec.localPath, ref: null } : fetchToStaging(spec, staging);
				updateOperation("validate", "校验技能身份与 frontmatter");
				const identity = validateSkill(payload);
				if (!identity.ok) {
					throw new Error(
						`refused to install: ${identity.errors.map((error) => `${error.rule}: ${error.message}`).join("; ")}`,
					);
				}
				if (mode === "link" && identity.form !== "bundle") {
					throw new Error(
						`--link needs a bundle directory (a directory with SKILL.md); ${payload} is a flat .md skill, install it without --link`,
					);
				}
				const sourceTarget = mode === "link" ? linkTarget(payload) : undefined;
				if (mode === "link" && sourceTarget === undefined) {
					throw new Error(`cannot resolve the link target for ${payload}`);
				}

				updateOperation("check", identity.name);
				const manifest = loadManifest(manifestFile);
				const entryFound = findEntry(manifest, identity.name);
				const existing =
					locateSkill(identity.name, { root, zone, diskName: entryFound?.entry?.diskName }) ??
					locateSkill(identity.diskName, { root, zone });

				const source = describeSource(spec);
				if (existing !== undefined) {
					const recorded = entryFound?.entry;
					const sameSource = recorded?.source === source && (spec.kind === "local" || recorded?.ref === ref);
					const sameMode =
						entryMode(recorded) === mode &&
						(mode === "copy" || samePath(recorded?.linkTarget, sourceTarget));
					const files = hashSkillPath(existing.path).files;
					if (sameSource && sameMode && sameFiles(recorded?.files, files)) {
						const message = `"${identity.name}" is already installed from the same source (${ref ?? "local"})`;
						finishOperation(true, message);
						return {
							ok: true,
							skipped: true,
							name: identity.name,
							mode,
							ref,
							message,
						};
					}
					if (!force) {
						const origin =
							recorded === undefined
								? "not tracked by the manifest"
								: `source ${recorded.source ?? "local"}${recorded.ref === null || recorded.ref === undefined ? "" : ` @ ${String(recorded.ref).slice(0, 12)}`}`;
						throw new Error(
							`"${identity.name}" is already installed (${origin}); pass --force to replace it (the old copy is kept in the backup area)`,
						);
					}
					// Replace: a LINK is unlinked (the repository it points at must survive the
					// reinstall untouched), a real container is parked in the backup area.
					updateOperation(
						"backup",
						isLink(existing.path) ? `移除旧链接：${existing.diskName}` : `旧版本移入备份区：${existing.diskName}`,
					);
					if (isLink(existing.path)) removeLink(existing.path);
					else await moveToBackups(existing.path, existing.diskName);
				}

				const target = identity.form === "bundle" ? join(root, identity.name) : join(root, `${identity.name}.md`);
				ensureDir(root);
				updateOperation("place", target);
				if (mode === "link") createDirLink(payload, target);
				else await placeInto(payload, target);

				updateOperation("manifest", identity.name);
				const entry = manifestEntry({
					name: identity.name,
					diskName: identity.name,
					form: identity.form,
					source,
					ref,
					description: identity.description,
					mode,
					linkTarget: mode === "link" ? sourceTarget : null,
				});
				entry.files = hashSkillPath(target).files;
				entry.phase = "committed";
				manifest.skills[identity.name] = entry;
				if (entryFound !== undefined && entryFound.key !== identity.name) delete manifest.skills[entryFound.key];
				await saveManifest(manifest, manifestFile);

				const message =
					mode === "link"
						? `linked "${identity.name}" -> ${sourceTarget} — edits in the source show up from the next turn`
						: `installed "${identity.name}"${ref === null ? "" : ` @ ${ref.slice(0, 12)}`} — visible from the next turn`;
				finishOperation(true, message);
				return {
					ok: true,
					skipped: false,
					name: identity.name,
					mode,
					form: identity.form,
					ref,
					source,
					path: target,
					linkTarget: entry.linkTarget,
					message,
				};
			} finally {
				removePath(staging);
			}
		}, "install");
	} catch (error) {
		finishOperation(false, error?.message ?? String(error));
		throw error;
	}
}

/**
 * Park a container in the backup area and return where it went.
 *
 * `stamp()` has one-second resolution, so two operations in the same second (a
 * double-clicked delete, a migrateAll followed by a remove) would target the same path.
 * POSIX `rename` over an existing EMPTY directory succeeds silently, destroying the
 * earlier backup, and over a non-empty one throws ENOTEMPTY — so the name is probed and
 * suffixed instead of assumed unique.
 */
async function moveToBackups(path, diskName) {
	const dir = backupsDir();
	ensureDir(dir);
	const suffix = path.endsWith(".md") ? ".md" : "";
	const base = `${diskName}-${stamp()}`;
	let target = join(dir, `${base}${suffix}`);
	for (let attempt = 2; exists(target) && attempt < 100; attempt++) {
		target = join(dir, `${base}-${attempt}${suffix}`);
	}
	await renameWithRetry(path, target);
	return target;
}

/**
 * Remove one skill: the container moves to the backup area (recoverable) and the
 * ledger entry goes away. `purge` also deletes this skill's earlier backups.
 */
export async function removeSkill(name, options = {}) {
	const purge = options.purge === true;
	const force = options.force === true;
	const root = options.root ?? skillsRoot();
	const zone = options.zone ?? hiddenZone();
	const manifestFile = options.manifestFile;

	return withLock(async () => {
		const manifest = loadManifest(manifestFile);
		const found = findEntry(manifest, name);
		let existing = locateSkill(name, { root, zone, diskName: found?.entry?.diskName });
		if (existing === undefined) {
			// A DANGLING link cannot be located (its SKILL.md is unreachable), but the ledger
			// still names it and unlinking is exactly how it gets cleaned up.
			const diskName = found?.entry?.diskName ?? name;
			const candidates = [join(root, diskName), join(zone, diskName), join(root, name), join(zone, name)];
			const linkPath = candidates.find((candidate) => isLink(candidate));
			if (linkPath === undefined) throw new Error(`no skill named "${name}" is installed (already removed?)`);
			existing = { state: "enabled", form: "bundle", path: linkPath, diskName };
		}
		if (found === undefined && !force) {
			throw new Error(`"${name}" is not tracked by the manifest; pass --force to remove it anyway`);
		}

		// A linked skill is unlinked, never backed up: the source repository it points at is
		// the thing this mode exists to keep, and it is untouched by removing the link.
		if (isLink(existing.path)) {
			const target = found?.entry?.linkTarget ?? linkTarget(existing.path) ?? null;
			removeLink(existing.path);
			if (found !== undefined) {
				delete manifest.skills[found.key];
				await saveManifest(manifest, manifestFile);
			}
			return {
				ok: true,
				name,
				link: true,
				state: existing.state,
				linkTarget: target,
				backupPath: null,
				purged: 0,
				message: `removed "${name}" (link only) — the source at ${target ?? "its target"} was left untouched`,
			};
		}

		const backupPath = await moveToBackups(existing.path, existing.diskName);
		if (found !== undefined) {
			delete manifest.skills[found.key];
			await saveManifest(manifest, manifestFile);
		}

		let purged = 0;
		if (purge) {
			const dir = backupsDir();
			const { readdirSync } = await import("node:fs");
			if (exists(dir)) {
				for (const item of readdirSync(dir)) {
					if (item.startsWith(`${existing.diskName}-`)) {
						removePath(join(dir, item));
						purged += 1;
					}
				}
			}
			removePath(backupPath);
		}

		return {
			ok: true,
			name,
			state: existing.state,
			backupPath,
			purged,
			message: purge
				? `removed "${name}" and purged ${purged} backup(s)`
				: `removed "${name}" — a copy is kept at ${backupPath}`,
		};
	}, `remove ${name}`);
}

/**
 * Compare a skill's files against the ledger. Local only: the manager never
 * needs the network to answer "are these files still what was installed".
 */
export function verifySkill(name, options = {}) {
	const root = options.root ?? skillsRoot();
	const zone = options.zone ?? hiddenZone();
	const manifest = loadManifest(options.manifestFile);
	const found = findEntry(manifest, name);
	if (found === undefined) {
		return { ok: false, name, error: `"${name}" is not tracked by the manifest; run /skill adopt first` };
	}

	// Link-specific checks come first: `locateSkill` cannot see a dangling link, so the
	// honest message ("the target is gone" / "it points somewhere else") would otherwise be
	// replaced by the generic "files are missing on disk".
	if (entryMode(found.entry) === "link") {
		const expected = found.entry.linkTarget;
		const diskName = found.entry.diskName ?? name;
		const candidates = [diskName, name].flatMap((entry) => [join(root, entry), join(zone, entry)]);
		const linkPath = candidates.find((candidate) => isLink(candidate));
		if (linkPath === undefined) {
			const shadow = candidates.find((candidate) => exists(candidate));
			return {
				ok: false,
				name: found.entry.name,
				mode: "link",
				error:
					shadow === undefined
						? `"${name}" is recorded as a link but no link exists at ${join(root, diskName)}; the source may have been removed`
						: `"${name}" is recorded as a link but ${shadow} is a real directory, not a link; reinstall with --link --force`,
			};
		}
		if (typeof expected === "string" && !exists(expected)) {
			return {
				ok: false,
				name: found.entry.name,
				mode: "link",
				linkTarget: expected,
				error: `"${name}" links to ${expected}, which no longer exists; restore it and the link works again`,
			};
		}
		const actual = linkTarget(linkPath);
		if (typeof expected === "string" && actual !== undefined && !samePath(actual, expected)) {
			return {
				ok: false,
				name: found.entry.name,
				mode: "link",
				linkTarget: expected,
				path: linkPath,
				error: `"${name}" now points at ${actual}, but the manifest records ${expected}; reinstall with --force`,
			};
		}
	}

	const existing = locateSkill(name, { root, zone, diskName: found.entry.diskName });
	if (existing === undefined) {
		return { ok: false, name, error: `"${name}" is recorded in the manifest but its files are missing on disk` };
	}
	const current = hashSkillPath(existing.path).files;
	const recorded = found.entry.files ?? {};
	const modified = Object.keys(recorded).filter((key) => current[key] !== undefined && current[key] !== recorded[key]);
	const missing = Object.keys(recorded).filter((key) => current[key] === undefined);
	const extra = Object.keys(current).filter((key) => recorded[key] === undefined);
	return {
		ok: true,
		name: found.entry.name,
		mode: entryMode(found.entry),
		linkTarget: found.entry.linkTarget,
		state: existing.state,
		path: existing.path,
		clean: modified.length === 0 && missing.length === 0,
		modified,
		missing,
		extra,
	};
}
