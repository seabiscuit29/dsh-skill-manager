// Offline smoke test for the manager core.
//
// Everything runs against a scratch skill root via the documented environment
// seams, so the real deployment is never touched:
//   DSH_SKILL_MANAGER_SKILLS_ROOT / DSH_SKILL_MANAGER_MANIFEST_FILE
//
// Usage: node tests/smoke.mjs
import { execFileSync } from "node:child_process";
import {
	copyFileSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	readlinkSync,
	readdirSync,
	realpathSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const scratch = mkdtempSync(join(tmpdir(), "dsh-smoke-"));
const root = join(scratch, "skills");
process.env.DSH_SKILL_MANAGER_SKILLS_ROOT = root;
process.env.DSH_SKILL_MANAGER_MANIFEST_FILE = join(root, ".manifest.json");
process.env.DSH_SKILL_MANAGER_HIDDEN_DIR = join(scratch, ".skill-disabled");
process.env.DSH_SKILL_MANAGER_BACKUPS_DIR = join(scratch, ".skill-backups");
process.env.DSH_SKILL_MANAGER_STAGING_DIR = join(scratch, "staging");
// Foreign roots must be redirected too: the migration tests would otherwise touch
// the real ~/.agents/skills of whoever runs them.
process.env.DSH_SKILL_MANAGER_FOREIGN_ROOTS = join(scratch, "agents-skills");

const { buildDoctor, buildRows } = await import("../lib/core/scan.js");
const { setSkillEnabled, adoptSkill } = await import("../lib/core/state.js");
const { installSkill, removeSkill, verifySkill } = await import("../lib/core/install.js");
const { parseSourceSpec } = await import("../lib/core/source.js");
const { loadManifest } = await import("../lib/core/manifest.js");
const { validateSkill } = await import("../lib/core/validate.js");
const { hiddenZone, backupsDir } = await import("../lib/core/paths.js");
const { lockHolder, processStart: processStartForTest } = await import("../lib/core/lock.js");
const { beginOperation, updateOperation, finishOperation, readProgress, recordCommand } = await import("../lib/core/progress.js");
const { migrateAll, migrateSkill, migrationVerdicts, scanMigratable, unmigratableReason } = await import(
	"../lib/core/migrate.js"
);
const { observeCatalog, catalogUsable } = await import("../lib/core/catalog.js");
const { formatRows } = await import("../lib/core/report.js");
const { isLink, linkTarget } = await import("../lib/core/fsutil.js");
const { checkUpdates } = await import("../lib/core/updates.js");

/** Run one git command with a fixed identity, so the test never depends on user config. */
function runGit(args, cwd) {
	return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}
const GIT_ID = ["-c", "user.name=test", "-c", "user.email=test@example.invalid"];

let passed = 0;
let failed = 0;
/** One assertion with a readable report line. */
function check(label, condition, detail = "") {
	if (condition) {
		passed += 1;
		console.log(`  ok   ${label}`);
		return;
	}
	failed += 1;
	console.log(`  FAIL ${label}${detail === "" ? "" : ` — ${detail}`}`);
}

/** Write one skill bundle fixture. */
function bundle(name, frontmatter, body = "Instructions.\n") {
	const dir = join(root, name);
	mkdirSync(dir, { recursive: true });
	writeFileSync(join(dir, "SKILL.md"), `---\n${frontmatter}\n---\n\n${body}`, "utf8");
	return dir;
}

console.log("fixtures");
mkdirSync(root, { recursive: true });
bundle("alpha", "name: alpha\ndescription: Alpha bundle skill");
writeFileSync(join(root, "beta.md"), "---\nname: beta\ndescription: Beta flat skill\n---\n\nBody\n", "utf8");
bundle("Broken-Dir", "name: Broken\ndescription: invalid name on purpose");
bundle("legacy", "name: legacy\ndescription: legacy key\ndisableModelInvocation: true");

console.log("\nsource specs");
{
	const github = parseSourceSpec("github:mattpocock/skills#main/skills/productivity/grilling");
	check("github shorthand parses", github.ok && github.spec.kind === "github", JSON.stringify(github));
	check("github default path empty", github.ok && github.spec.path === "skills/productivity/grilling");
	check("github url rewritten", github.ok && github.spec.url === "https://github.com/mattpocock/skills.git");

	const bare = parseSourceSpec("github:owner/repo");
	check("missing ref defaults to main", bare.ok && bare.spec.ref === "main");

	const url = parseSourceSpec("https://example.com/x.git#v1/sub/dir");
	check("git url keeps fragment path", url.ok && url.spec.kind === "git-url" && url.spec.ref === "v1" && url.spec.path === "sub/dir");
	check("git url stripped of fragment", url.ok && !url.spec.url.includes("#"));

	const local = parseSourceSpec(root);
	check("existing local path parses", local.ok && local.spec.kind === "local");
	const missing = parseSourceSpec(join(scratch, "nope"));
	check("missing local path is rejected", !missing.ok && /does not exist/.test(missing.error));
	check("empty spec is rejected", !parseSourceSpec("   ").ok);
}

console.log("\nvalidation mirrors the provider");
{
	check("valid bundle passes", validateSkill(join(root, "alpha")).ok);
	check("valid flat passes", validateSkill(join(root, "beta.md")).ok);
	const broken = validateSkill(join(root, "Broken-Dir"));
	check("camelCase/invalid name rejected", !broken.ok && broken.errors.some((error) => error.rule === "name"));
	const legacy = validateSkill(join(root, "legacy"));
	check(
		"legacy invocation key rejected with canonical hint",
		!legacy.ok && legacy.errors.some((error) => error.rule === "invocation-key" && /disable-model-invocation/.test(error.message)),
	);
}

console.log("\nlist view");
{
	const view = buildRows();
	check("all four entries are listed", view.rows.length === 4, view.rows.map((row) => row.name).join(","));
	const alpha = view.rows.find((row) => row.name === "alpha");
	check("bundle recognised", alpha?.form === "bundle" && alpha?.state === "enabled");
	check("untracked before adopt", alpha?.tracked === false);
	const broken = view.rows.find((row) => row.diskName === "Broken-Dir");
	check("invalid frontmatter flagged", broken?.valid === false);
}

console.log("\ncross-root catalog rows");
{
	const view = buildRows({
		catalog: [
			{
				name: "external-one",
				description: "Published from another root",
				invocation: { modelInvocable: true, userInvocable: true },
				source: "user-agents",
				resourceBase: { kind: "directory", path: "/somewhere/external-one" },
			},
			{ name: "alpha", description: "duplicate of a managed skill", invocation: { modelInvocable: true, userInvocable: true }, source: "user-dsh" },
		],
	});
	const external = view.rows.find((row) => row.name === "external-one");
	check("catalog-only skill is listed read-only", external?.managed === false && external?.state === "enabled");
	check("its provider root is kept", external?.providerSource === "user-agents");
	check("a duplicate catalog entry does not shadow the managed row", view.rows.find((row) => row.name === "alpha")?.managed === true);
}

console.log("\nadopt + verify");
{
	const adopted = await adoptSkill("beta");
	check("adopt records the skill", adopted.ok && loadManifest().skills.beta !== undefined);
	const verified = verifySkill("beta");
	check("verify reports clean", verified.ok && verified.clean === true, JSON.stringify(verified));
	writeFileSync(join(root, "beta.md"), "---\nname: beta\ndescription: Beta flat skill\n---\n\nTampered\n", "utf8");
	const dirty = verifySkill("beta");
	check("verify detects a modified file", dirty.ok && dirty.clean === false && dirty.modified.length === 1);
}

console.log("\ndisable / enable");
{
	const disabled = await setSkillEnabled("alpha", false);
	check("disable reports the move", disabled.ok && disabled.changed === true);
	check("live copy gone", !existsSync(join(root, "alpha")));
	check("hidden copy present", existsSync(join(hiddenZone(), "alpha", "SKILL.md")));
	check("manifest marks it disabled", loadManifest().skills.alpha.state === "disabled");
	const rows = buildRows().rows;
	check("row reports disabled", rows.find((row) => row.name === "alpha")?.state === "disabled");

	const again = await setSkillEnabled("alpha", false);
	check("disable is idempotent", again.ok && again.changed === false);

	const enabled = await setSkillEnabled("alpha", true);
	check("enable moves it back", enabled.ok && existsSync(join(root, "alpha", "SKILL.md")));
	check("hidden copy gone", !existsSync(join(hiddenZone(), "alpha")));
}

console.log("\ninstall");
{
	const source = join(scratch, "incoming", "gamma");
	mkdirSync(source, { recursive: true });
	writeFileSync(join(source, "SKILL.md"), "---\nname: gamma\ndescription: Gamma from a local source\n---\n\nBody\n", "utf8");

	const installed = await installSkill(source);
	check("local install succeeds", installed.ok && installed.skipped === false, JSON.stringify(installed));
	check("placed under its frontmatter name", existsSync(join(root, "gamma", "SKILL.md")));
	check("ledger records the source", loadManifest().skills.gamma?.source !== null);

	const again = await installSkill(source);
	check("same source is idempotent", again.ok && again.skipped === true);

	const other = join(scratch, "incoming", "gamma2");
	mkdirSync(other, { recursive: true });
	writeFileSync(join(other, "SKILL.md"), "---\nname: gamma\ndescription: A different gamma\n---\n\nBody\n", "utf8");
	let conflict = "no error";
	try {
		await installSkill(other);
	} catch (error) {
		conflict = error.message;
	}
	check("same name from another source is refused", /already installed/.test(conflict), conflict);

	const forced = await installSkill(other, { force: true });
	check("--force replaces it and keeps a backup", forced.ok && existsSync(backupsDir()));
}

console.log("\nlink mode");
{
	// The whole point of link mode: the skill root holds a LINK, the source stays the
	// source. Every assertion below is about the two never being confused.
	const source = join(scratch, "repos", "delta");
	mkdirSync(source, { recursive: true });
	writeFileSync(
		join(source, "SKILL.md"),
		"---\nname: delta\ndescription: Delta linked from its own repo\n---\n\nBody v1\n",
		"utf8",
	);
	const sourceReal = realpathSync(source);

	const linked = await installSkill(source, { mode: "link" });
	check("link install succeeds", linked.ok === true && linked.mode === "link", JSON.stringify(linked));
	const entryPath = join(root, "delta");
	check("root entry is a link", isLink(entryPath));
	check("link points at the source", linkTarget(entryPath) === sourceReal, `${linkTarget(entryPath)} != ${sourceReal}`);
	const linkedEntry = loadManifest().skills.delta;
	check(
		"ledger records mode and linkTarget",
		linkedEntry?.mode === "link" && linkedEntry?.linkTarget === sourceReal,
		JSON.stringify(linkedEntry),
	);
	check("the source itself is untouched", existsSync(join(source, "SKILL.md")));
	check("verify is clean right after a link install", verifySkill("delta").clean === true);

	// Editing the SOURCE has to be visible through the link AND has to make verify speak
	// up: a hash taken at install time would otherwise claim a clean tree forever.
	writeFileSync(
		join(source, "SKILL.md"),
		"---\nname: delta\ndescription: Delta linked from its own repo\n---\n\nBody v2\n",
		"utf8",
	);
	check("the edit shows up through the link", readFileSync(join(entryPath, "SKILL.md"), "utf8").includes("Body v2"));
	const edited = verifySkill("delta");
	check(
		"verify reports the source edit",
		edited.ok === true && edited.clean === false && edited.modified.includes("SKILL.md"),
		JSON.stringify(edited),
	);

	const reforced = await installSkill(source, { mode: "link", force: true });
	check("--force reinstall keeps the source", reforced.ok === true && existsSync(join(source, "SKILL.md")));

	let refused = "no error";
	try {
		await installSkill("github:owner/repo", { mode: "link" });
	} catch (error) {
		refused = error.message;
	}
	check("link mode refuses a git source", /local/i.test(refused), refused);

	await setSkillEnabled("delta", false);
	check("disabling moves the LINK, not the source", !existsSync(entryPath) && isLink(join(hiddenZone(), "delta")));
	check("the source survives a disable", existsSync(join(source, "SKILL.md")));
	await setSkillEnabled("delta", true);
	check("enabling brings the link back", isLink(entryPath) && linkTarget(entryPath) === sourceReal);

	const removedLink = await removeSkill("delta");
	check("remove reports a link removal", removedLink.ok === true && removedLink.link === true, JSON.stringify(removedLink));
	check("the link is gone", isLink(entryPath) === false && existsSync(entryPath) === false);
	check("the source survives a remove", existsSync(join(source, "SKILL.md")));
	check("the ledger entry is gone after a link remove", loadManifest().skills.delta === undefined);

	// A source that disappears must be reported as a missing target — not as a generic
	// "files missing", and remove must still be able to clean the dangling link up.
	const gone = join(scratch, "repos", "epsilon");
	mkdirSync(gone, { recursive: true });
	writeFileSync(
		join(gone, "SKILL.md"),
		"---\nname: epsilon\ndescription: Epsilon loses its source\n---\n\nBody\n",
		"utf8",
	);
	await installSkill(gone, { mode: "link" });
	rmSync(gone, { recursive: true, force: true });
	const dangling = verifySkill("epsilon");
	check(
		"a dangling link names its missing target",
		dangling.ok === false && /no longer exists/.test(dangling.error),
		JSON.stringify(dangling),
	);
	const cleaned = await removeSkill("epsilon");
	check("a dangling link can still be removed", cleaned.ok === true && isLink(join(root, "epsilon")) === false);
}

console.log("\nremove");
{
	const removed = await removeSkill("alpha");
	check("remove reports a backup path", removed.ok && existsSync(removed.backupPath), JSON.stringify(removed));
	check("live copy gone", !existsSync(join(root, "alpha")));
	check("ledger entry gone", loadManifest().skills.alpha === undefined);
	check("skill no longer listed", !buildRows().rows.some((row) => row.name === "alpha"));

	const untracked = buildRows().rows.find((row) => !row.tracked);
	if (untracked !== undefined) {
		let guarded = "no error";
		try {
			await removeSkill(untracked.name);
		} catch (error) {
			guarded = error.message;
		}
		check("untracked removal needs --force", /--force/.test(guarded), guarded);
	}
}

console.log("\nmigration from another root");
{
	const foreign = process.env.DSH_SKILL_MANAGER_FOREIGN_ROOTS;
	mkdirSync(join(foreign, "outsider"), { recursive: true });
	writeFileSync(
		join(foreign, "outsider", "SKILL.md"),
		"---\nname: outsider\ndescription: Lives in another root\n---\n\nBody\n",
		"utf8",
	);
	mkdirSync(join(foreign, "BrokenOutsider"), { recursive: true });
	writeFileSync(
		join(foreign, "BrokenOutsider", "SKILL.md"),
		"---\nname: BrokenOutsider\ndescription: bad name on purpose\n---\n\nBody\n",
		"utf8",
	);
	// A foreign skill whose name already exists in the managed root must be blocked,
	// never silently shadowed or overwritten.
	mkdirSync(join(foreign, "beta-collision"), { recursive: true });
	writeFileSync(
		join(foreign, "beta-collision", "SKILL.md"),
		"---\nname: beta\ndescription: collides with a managed skill\n---\n\nBody\n",
		"utf8",
	);

	const scan = scanMigratable();
	check("scan finds the migratable skill", scan.candidates.some((entry) => entry.name === "outsider"));
	check("scan reports the invalid one as blocked", scan.blocked.some((entry) => entry.name === "BrokenOutsider"));
	check(
		"scan reports a name collision as blocked",
		scan.blocked.some((entry) => entry.name === "beta" && /already present/.test(entry.reason)),
	);

	// Regression: other-root skills must be listed even when the registry catalog is
	// unavailable — depending on `ctx.skills.list()` alone silently hid them once.
	const withoutCatalog = buildRows({ catalog: undefined });
	const foreignRow = withoutCatalog.rows.find((entry) => entry.name === "outsider");
	check("a foreign-root skill is listed without any catalog", foreignRow !== undefined);
	check("it is read-only there", foreignRow?.managed === false && foreignRow?.state === "enabled");
	check("it names its root", /agents-skills/.test(foreignRow?.providerSource ?? ""), foreignRow?.providerSource);
	check(
		"an invalid foreign skill is listed but flagged",
		withoutCatalog.rows.find((entry) => entry.name === "BrokenOutsider")?.valid === false,
	);
	check(
		"a foreign duplicate does not shadow the managed row",
		withoutCatalog.rows.filter((entry) => entry.name === "beta").length === 1 &&
			withoutCatalog.rows.find((entry) => entry.name === "beta")?.managed === true,
	);

	const dry = await migrateAll({ dryRun: true });
	check("dry run moves nothing", dry.dryRun === true && existsSync(join(foreign, "outsider", "SKILL.md")));
	check("dry run still lists the candidate", dry.moved.some((entry) => entry.name === "outsider"));

	const moved = await migrateSkill("outsider");
	check(
		"migration reports both ends",
		moved.ok && moved.from.includes("agents-skills") && moved.to.startsWith(root),
		JSON.stringify(moved),
	);
	check("the source copy is gone", !existsSync(join(foreign, "outsider")));
	check("the skill now lives in the managed root", existsSync(join(root, "outsider", "SKILL.md")));
	check(
		"the ledger records the migration origin",
		loadManifest().skills.outsider?.migratedFrom?.includes("agents-skills") === true,
	);

	const row = buildRows().rows.find((entry) => entry.name === "outsider");
	check("a migrated skill is managed", row?.managed === true && row?.tracked === true && row?.state === "enabled");

	await setSkillEnabled("outsider", false);
	check("a migrated skill can be disabled", buildRows().rows.find((entry) => entry.name === "outsider")?.state === "disabled");
	await setSkillEnabled("outsider", true);

	let blocked = "no error";
	try {
		await migrateSkill("BrokenOutsider");
	} catch (error) {
		blocked = error.message;
	}
	check("migrating an invalid skill is refused", /cannot be migrated/.test(blocked), blocked);
}

console.log("\nmigration verdicts (what the page may offer)");
{
	// A read-only row can be read-only for two very different reasons: it lives in a
	// filesystem root a rename can move, or a provider publishes it from somewhere this
	// manager cannot touch. Offering "migrate" for the second kind promises an action that
	// can only fail — which is exactly what a bundled skill produced.
	const foreign = join(scratch, "agents-skills");
	mkdirSync(join(foreign, "movable"), { recursive: true });
	writeFileSync(join(foreign, "movable", "SKILL.md"), "---\nname: movable\ndescription: Move me\n---\n\nBody\n", "utf8");

	const verdicts = migrationVerdicts();
	check("a foreign-root skill is migratable", verdicts.get("movable")?.migratable === true);
	check(
		"its verdict names both ends",
		verdicts.get("movable")?.from?.includes("agents-skills") && verdicts.get("movable")?.to?.startsWith(root),
	);
	check("an invalid foreign skill is not migratable", verdicts.get("BrokenOutsider")?.migratable === false);
	check("and its verdict carries the reason", /invalid frontmatter/.test(verdicts.get("BrokenOutsider")?.reason ?? ""));
	check("a bundled row is absent from the verdict map", verdicts.get("diagnose-windows-sandbox-acl") === undefined);

	const bundledReason = unmigratableReason({ providerSource: "bundled" });
	check(
		"a bundled row explains itself",
		/bundled/.test(bundledReason) && /not a movable local skill root/.test(bundledReason),
		bundledReason,
	);

	// The rename path itself must explain why, not report "not found under <root>".
	let refused = "";
	try {
		await migrateSkill("diagnose-windows-sandbox-acl");
	} catch (error) {
		refused = error.message;
	}
	check("migrating a bundled row explains that it cannot move", /cannot be moved by this manager/.test(refused), refused);
}

console.log("\nself checks");
{
	const { checkClientContract } = await import("../lib/selfcheck.js");
	const contract = checkClientContract();
	check("client contract self-check passes on this package", contract.ok === true, contract.problems.join("; "));
	check("self-check reports the bundle it inspected", contract.notes.some((note) => /client bundle/.test(note)));
}

console.log("\nsymlinked entries (the macOS 'symlink my checkout in' case)");
{
	// A symlinked skill IS published: the provider lists entries with `stat` semantics
	// (`dsh-fs-local` types a child by what the link points at), so the manager must
	// report it as a working skill — telling a user their live skill is invisible is
	// worse than saying nothing. Only a link whose target is gone is unpublished, and
	// that one must be called out loudly.
	// The link points OUTSIDE the managed root, exactly like a symlinked dev checkout:
	// a target inside the root would legitimately appear twice under one frontmatter name.
	const target = join(scratch, "dev", "linked-target");
	mkdirSync(target, { recursive: true });
	writeFileSync(
		join(target, "SKILL.md"),
		"---\nname: linked-target\ndescription: Real bundle behind a link\n---\n\nBody\n",
		"utf8",
	);
	const link = join(root, "linked-skill");
	let created = false;
	try {
		symlinkSync(target, link, process.platform === "win32" ? "junction" : "dir");
		created = true;
	} catch {
		// Creating a link can be denied (Windows without developer mode); skip politely.
		console.log("  skip  link creation is not permitted on this machine");
	}
	if (created) {
		const row = buildRows().rows.find((entry) => entry.diskName === "linked-skill");
		check("a symlinked entry is listed", row !== undefined);
		check("a live link keeps its real form (bundle)", row?.form === "bundle");
		check("it is flagged as a symlink", row?.symlink === true);
		check("it is NOT flagged as broken", row?.brokenSymlink === false);
		check(
			"its note says the provider follows it",
			/follows it with stat semantics/.test((row?.notes ?? []).join(" ")),
		);
		check("it is not marked invalid frontmatter", row?.valid === true);
		check("doctor lists it as a followed symlink", buildDoctor().symlinked.includes("linked-target"));
		check("doctor does not call it broken", !buildDoctor().brokenSymlinks.includes("linked-target"));

		// The unpublished case is the one that must be surfaced: a link whose target is gone.
		const dangling = join(root, "dangling-skill");
		let danglingCreated = false;
		try {
			symlinkSync(join(scratch, "dev", "does-not-exist"), dangling, process.platform === "win32" ? "junction" : "dir");
			danglingCreated = true;
		} catch {
			console.log("  skip  dangling link creation is not permitted on this machine");
		}
		if (danglingCreated) {
			const broken = buildRows().rows.find((entry) => entry.diskName === "dangling-skill");
			check("a dangling link is surfaced", broken !== undefined);
			check("a dangling link is flagged broken", broken?.brokenSymlink === true);
			check("a dangling link is flagged as a symlink", broken?.symlink === true);
			check(
				"its note explains the provider never publishes it",
				/never publishes this entry/.test((broken?.notes ?? []).join(" ")),
			);
			check("doctor reports it as broken", buildDoctor().brokenSymlinks.includes("dangling-skill"));
		}
	}
}

console.log("\nprofile patch cleaner (shared by both installers)");
{
	// tools/profile-patch-clean.mjs is what both swap-profile.ps1 and swap-profile.sh call,
	// so its block matching is worth asserting directly.
	const { execFileSync } = await import("node:child_process");
	const { fileURLToPath } = await import("node:url");
	const { dirname } = await import("node:path");
	const repo = dirname(dirname(fileURLToPath(import.meta.url)));
	const patchFile = join(scratch, "cordis.patch.yml");
	writeFileSync(
		patchFile,
		[
			"# profile patch",
			"- insert:",
			"    - id: keep-me",
			"      name: '@deepseek-ai/dsh-mcp-client'",
			"",
			"- insert:",
			"    - id: retire-me",
			"      name: '@deepseek-ai/dsh-skill-manager'",
			"",
		].join("\n"),
		"utf8",
	);
	// stdio "ignore" on purpose: the assertion is about files and exit status, and
	// capturing a child's output through pipes is blocked in restricted sandboxes.
	execFileSync("node", [join(repo, "tools", "profile-patch-clean.mjs"), "--patch", patchFile, "--remove", "@deepseek-ai/dsh-skill-manager"], {
		stdio: "ignore",
	});
	const cleaned = readFileSync(patchFile, "utf8");
	check("the retired insert is gone", !cleaned.includes("retire-me"));
	check("the other insert survives", cleaned.includes("keep-me"));

	let refused = "no error";
	try {
		execFileSync("node", [join(repo, "tools", "profile-patch-clean.mjs"), "--patch", patchFile, "--remove", "@deepseek-ai/dsh-mcp-client"], {
			stdio: "ignore",
		});
	} catch (error) {
		refused = String(error.status ?? error.message);
	}
	check("removing an insert succeeds a second time", refused === "no error", refused);
	check("the second removal also took effect", !readFileSync(patchFile, "utf8").includes("keep-me"));
}

console.log("\ncatalog visibility");
{
	/** One registry double: `snapshot`/`list` exactly as the host service offers them. */
	const registry = ({ skills = [], complete = true, fail = undefined } = {}) => {
		const calls = [];
		const service = {
			calls,
			async snapshot(options) {
				calls.push(options);
				if (fail !== undefined) throw new Error(fail);
				return { skills, complete };
			},
		};
		return service;
	};
	const agent = { session: { header: { cwd: "C:\\work" } } };

	// The unscoped call is what made every healthy row read "not-in-catalog": dsh
	// reads the global layer alone without a scope, so the scope must be forwarded.
	const scoped = registry({ skills: [{ name: "alpha" }, { name: "beta" }] });
	const observation = await observeCatalog(scoped, { scope: agent, cwd: agent.session.header.cwd });
	check("the catalog query carries the invoking agent as scope", scoped.calls[0]?.scope === agent);
	check("the catalog query carries the session cwd", scoped.calls[0]?.cwd === "C:\\work");
	check("a complete observation is usable", catalogUsable(observation, 2) === true);
	check("names come from the observation", observation.names.has("beta") && observation.count === 2);

	const partial = await observeCatalog(registry({ skills: [{ name: "alpha" }], complete: false }), { scope: agent });
	check("an incomplete discovery is not usable for per-row claims", catalogUsable(partial, 2) === false);

	const broken = await observeCatalog(registry({ fail: "registry offline" }), { scope: agent });
	check("a failing query is recorded, not thrown", broken.error === "registry offline");
	check("a failing query is not usable", catalogUsable(broken, 2) === false);

	const empty = await observeCatalog(registry({ skills: [] }), { scope: agent });
	check("a complete-but-empty answer cannot condemn a row", catalogUsable(empty, 2) === false);

	// `list()` drops the completeness flag, so it can never back the marker.
	const legacy = { async list() { return [{ name: "alpha" }]; } };
	const listed = await observeCatalog(legacy, { scope: agent });
	check("a list()-only registry reports no completeness", listed.complete === undefined);
	check("a list()-only registry is not usable", catalogUsable(listed, 2) === false);

	// Cancellation is not a verdict about the catalog.
	let aborted = "no error";
	try {
		await observeCatalog(registry({ fail: "aborted" }), { signal: { aborted: true } });
	} catch (error) {
		aborted = error.message;
	}
	check("an aborted query propagates instead of being cached as an error", aborted === "aborted", aborted);

	const rowOf = (name) => ({
		name,
		form: "bundle",
		description: "",
		state: "enabled",
		managed: true,
		tracked: true,
		valid: true,
		symlink: false,
		ref: null,
		source: null,
	});
	const rows = [rowOf("alpha"), rowOf("beta")];
	const usableText = formatRows(rows, {
		summaries: [{ name: "alpha" }],
		names: new Set(["alpha"]),
		complete: true,
		count: 1,
		error: undefined,
	});
	check("a visible row is marked in-catalog", usableText.includes("目录可见 in-catalog"), usableText);
	check("an invisible row is marked not-in-catalog", usableText.includes("目录不可见 not-in-catalog"));
	const partialText = formatRows(rows, {
		summaries: [{ name: "alpha" }],
		names: new Set(["alpha"]),
		complete: false,
		count: 1,
		error: undefined,
	});
	check("an incomplete catalog prints no visibility marker", !partialText.includes("in-catalog"), partialText);
	check("an incomplete catalog says why markers are missing", partialText.includes("incomplete"), partialText);
	const failedText = formatRows(rows, {
		summaries: [],
		names: new Set(),
		complete: undefined,
		count: 0,
		error: "registry offline",
	});
	check("a failed catalog query prints no visibility marker", !failedText.includes("in-catalog"), failedText);
	check("a failed catalog query names the failure", failedText.includes("registry offline"), failedText);
	const emptyText = formatRows(rows, {
		summaries: [],
		names: new Set(),
		complete: true,
		count: 0,
		error: undefined,
	});
	check("a zero-entry answer prints no visibility marker", !emptyText.includes("in-catalog"), emptyText);
	check("a zero-entry answer explains itself", emptyText.includes("no entries"), emptyText);
	check("formatRows without an observation stays silent about the catalog", !formatRows(rows).includes("in-catalog"));
}

console.log("\nvalidation mirrors the provider (the install-it-and-it-vanishes cases)");
{
	const { validateSkill } = await import("../lib/core/validate.js");
	const { parseFrontmatter, frontmatterBoolean } = await import("../lib/core/validate.js");
	const caseDir = join(scratch, "cases");
	const write = (name, frontmatter) => {
		const dir = join(caseDir, name);
		mkdirSync(dir, { recursive: true });
		writeFileSync(join(dir, "SKILL.md"), `---\n${frontmatter}\n---\n\nBody\n`, "utf8");
		return dir;
	};

	// A repeated YAML key makes the provider's parser throw, so the skill is dropped.
	// Keeping the last value (the old behaviour) installed a skill nobody can see.
	const duplicate = write("dup-key", "name: dup-key\nname: other-key\ndescription: d");
	check("a duplicated frontmatter key is rejected", validateSkill(duplicate).ok === false);
	check(
		"the duplicate-key error names the field",
		/repeats "name"/.test((validateSkill(duplicate).errors ?? []).map((e) => e.message).join(" ")),
	);
	check("the parser reports the duplicate", parseFrontmatter("---\nname: a\nname: b\n---\n").duplicateKeys.includes("name"));

	// No trimming: `name: " foo "` is the name ` foo ` for the provider too.
	const padded = write("padded-name", 'name: " padded-name "\ndescription: d');
	check("a quoted padded name is rejected", validateSkill(padded).ok === false);

	// Same rule for booleans: the provider lower-cases the raw scalar, never trims it.
	check("a padded boolean literal is rejected", frontmatterBoolean(" true ") === undefined);
	check("an unpadded boolean literal is accepted", frontmatterBoolean("YES") === true);
	const paddedBool = write("padded-bool", 'name: padded-bool\ndescription: d\ndisable-model-invocation: " true "');
	check("a padded boolean makes the skill invalid", validateSkill(paddedBool).ok === false);
	check("a plain boolean keeps the skill valid", validateSkill(write("plain-bool", "name: plain-bool\ndescription: d\ndisable-model-invocation: true")).ok === true);

	// The provider only requires a non-empty string, so a whitespace-only description is
	// published; refusing it here reported a live skill as invalid.
	const spaces = write("space-desc", 'name: space-desc\ndescription: "   "');
	check("a whitespace-only description is accepted, like the provider", validateSkill(spaces).ok === true);

	// A nested key is not a top-level one: `metadata: { name: x }` must not impersonate
	// the skill's own name (the provider would drop a skill with no top-level name).
	const nested = write("nested-name", "metadata:\n  name: nested-name\ndescription: d");
	check("a nested name does not satisfy the top-level name", validateSkill(nested).ok === false);
}

console.log("\nnav icon self-heal (generation-aware)");
{
	const { ensureNavIconPatch } = await import("../lib/navicon.js");
	const previousHome = process.env.DSH_HOME;
	const fakeHome = join(scratch, "navhome");
	const shell = join(fakeHome, "profiles", "web", "node_modules", "@deepseek-ai", "dsh-client-ui-settings-general", "lib");
	mkdirSync(shell, { recursive: true });
	const shellFile = join(shell, "client.js");
	process.env.DSH_HOME = fakeHome;
	// The bundle shape both generations share; only the icon names differ.
	const bundleFor = (pluginsIcon) =>
		`function navIcon(id) {\n\tif (id === "plugins") return (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.${pluginsIcon}, {\n\t\tclassName: SettingsRoot_module_css_default.navIcon,\n\t\tsize: 16\n\t});\n\treturn (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.IconSettingsOutlineMedium, {\n\t\tclassName: SettingsRoot_module_css_default.navIcon,\n\t\tsize: 16\n\t});\n}\n`;

	// dsh 0.2 generation: `…Medium` icon names.
	writeFileSync(shellFile, bundleFor("IconPersonalizationOutlineMedium"), "utf8");
	const patched = ensureNavIconPatch();
	const afterPatch = readFileSync(shellFile, "utf8");
	check("the 0.2 shell generation is patched", patched.status === "patched", JSON.stringify(patched));
	check("the patch reports which generation it matched", patched.generation === "0.2+");
	check("it inserts the icon that generation ships", afterPatch.includes("IconSkillOutlineMedium, {"));
	check("it does not insert the retired numeric icon", !afterPatch.includes("IconSkillOutline16"));
	check("the inserted branch is valid JS", (() => {
		try {
			new Function(afterPatch.replace(/^/, ""));
			return true;
		} catch {
			return false;
		}
	})());
	check("a second run is idempotent", ensureNavIconPatch().status === "ok");
	check("a second run adds nothing", readFileSync(shellFile, "utf8") === afterPatch);

	// dsh 0.1 generation: numeric icon names, the shape the plugin shipped against.
	writeFileSync(shellFile, bundleFor("IconPersonalizationOutline16"), "utf8");
	const legacy = ensureNavIconPatch();
	check("the 0.1 shell generation is still patched", legacy.status === "patched", JSON.stringify(legacy));
	check("the legacy patch keeps the numeric icon", readFileSync(shellFile, "utf8").includes("IconSkillOutline16, {"));

	// An unknown shell shape must degrade to a reported status, never a crash.
	writeFileSync(shellFile, "function navIcon(id) { return null; }\n", "utf8");
	check("an unrecognized shell reports anchor-missing", ensureNavIconPatch().status === "anchor-missing");

	if (previousHome === undefined) delete process.env.DSH_HOME;
	else process.env.DSH_HOME = previousHome;
}

console.log("\ndsh home resolution");
{
	const { dshHome } = await import("../lib/core/paths.js");
	const previous = process.env.DSH_HOME;
	process.env.DSH_HOME = "~/some-dsh-home";
	const expanded = dshHome();
	check("a leading ~ is expanded", !expanded.startsWith("~"));
	check("the expanded home is absolute", /^[A-Za-z]:[\\/]|^\//.test(expanded));
	process.env.DSH_HOME = "relative-home";
	check("a relative DSH_HOME is resolved to an absolute path", /^[A-Za-z]:[\\/]|^\//.test(dshHome()));
	if (previous === undefined) delete process.env.DSH_HOME;
	else process.env.DSH_HOME = previous;
}

console.log("\ndsh runtime self-report");
{
	const { findDshPackage, isVerifiedRuntime, dshRuntime, runtimeLine, runtimeWarning, VERIFIED_RUNTIMES } = await import(
		"../lib/core/runtime.js"
	);

	// A release line counts as verified, not an exact build: 0.2.5 is the same contract
	// surface as the 0.2.0-rc.2 this plugin was tested against.
	check("a verified release line is recognized", isVerifiedRuntime("0.2.0-rc.2") === true);
	check("a patch release on a verified line is recognized", isVerifiedRuntime("0.2.5") === true);
	check("a different minor is unverified", isVerifiedRuntime("0.3.0-rc.1") === false);
	check("a different major is unverified", isVerifiedRuntime("1.0.0") === false);
	check("an undiscovered runtime stays unknown", isVerifiedRuntime(undefined) === undefined);
	check("the verified set is reported", Array.isArray(VERIFIED_RUNTIMES) && VERIFIED_RUNTIMES.length > 0);

	// Discovery walks up to the installation that owns the running code.
	const fakeInstall = join(scratch, "install");
	const fakeDsh = join(fakeInstall, "node_modules", "@deepseek-ai", "dsh");
	mkdirSync(join(fakeDsh, "lib"), { recursive: true });
	writeFileSync(join(fakeDsh, "package.json"), JSON.stringify({ name: "@deepseek-ai/dsh", version: "0.2.4" }), "utf8");
	writeFileSync(join(fakeDsh, "lib", "bin.js"), "// entry\n", "utf8");
	check(
		"the owning package is found from a file inside it",
		findDshPackage(join(fakeDsh, "lib", "bin.js")) === join(fakeDsh, "package.json"),
	);
	check("the owning package is found from the install root", findDshPackage(fakeInstall) === join(fakeDsh, "package.json"));
	check("a path outside any installation finds nothing", findDshPackage(join(scratch, "dev")) === undefined);

	const verifiedLine = runtimeLine({ version: "0.2.0-rc.2", verified: true });
	check("a verified runtime reports itself", verifiedLine.includes("0.2.0-rc.2") && verifiedLine.includes("verified"));
	check("a verified runtime raises no warning", runtimeWarning({ version: "0.2.0-rc.2", verified: true }) === undefined);
	check("an unverified runtime is called out", runtimeLine({ version: "0.3.0-rc.1", verified: false }).includes("UNVERIFIED"));
	check(
		"an unverified runtime warns",
		/unverified dsh runtime: 0\.3\.0-rc\.1/.test(runtimeWarning({ version: "0.3.0-rc.1", verified: false }) ?? ""),
	);
	check(
		"an undiscovered runtime never warns (it cannot be blamed)",
		runtimeWarning({ version: undefined, verified: undefined }) === undefined,
	);
	check("an undiscovered runtime says so", runtimeLine({ version: undefined }).includes("unknown"));

	// In this test process argv points at the test runner, so the profile fallback decides:
	// either it finds a real installation or it reports unknown — never a throw.
	const discovered = dshRuntime();
	check("discovery never throws and reports a shape", typeof discovered === "object" && "verified" in discovered);
}

console.log("\noperation progress");
{
	// The page shows this record in a root-level overlay, so an install started from the
	// home page (no chat node to render a result card) still has visible feedback.
	const before = readProgress();
	check("an idle record has no running operation", before.running === false);

	const seq = beginOperation("install", "github:owner/repo#main");
	let snapshot = readProgress();
	check("beginning an operation marks it running", snapshot.running === true && snapshot.seq === seq);
	check("the operation keeps what it is installing", snapshot.detail === "github:owner/repo#main");

	updateOperation("fetch", "git clone https://github.com/owner/repo.git#main");
	snapshot = readProgress();
	check("a phase update replaces the phase", snapshot.phase === "fetch");
	check("a phase update carries its detail", String(snapshot.detail).includes("git clone"));

	finishOperation(true, "installed \"demo\"");
	snapshot = readProgress();
	check("finishing clears running", snapshot.running === false && snapshot.done === true);
	check("a successful finish keeps its message", snapshot.ok === true && snapshot.message.includes("installed"));

	// A late error must not rewrite an outcome that was already reported.
	finishOperation(false, "late failure");
	check("a finished record cannot be rewritten", readProgress().ok === true);

	const next = beginOperation("install", "local:/tmp/demo");
	check("a new operation gets a higher sequence", next > seq);
	finishOperation(false, "boom");
	check("a failed operation is reported as failed", readProgress().ok === false && readProgress().done === true);

	// A settled command result is recorded too: on a blank session the page renders no
	// command node, so this record is the only place `/skill list` can be read.
	recordCommand({ command: "skill", args: " list", kind: "success", text: "skills: 2\n  alpha\n  beta" });
	let commandRecord = readProgress();
	check("a command result is recorded", commandRecord.kind === "command" && commandRecord.operation === "skill");
	check("a command result keeps its text", commandRecord.message.includes("skills: 2"));
	check("a command result keeps its arguments", commandRecord.detail === "list", String(commandRecord.detail));
	check("a command result is settled, not running", commandRecord.running === false && commandRecord.done === true);
	finishOperation(false, "must not rewrite a command record");
	commandRecord = readProgress();
	check("an operation guard cannot rewrite a command record", commandRecord.ok === true);
	recordCommand({ command: "skill", args: " bogus", kind: "error", text: "unknown subcommand" });
	check("a failed command result is recorded as failed", readProgress().ok === false);
}

console.log("\ninstall records progress");
{
	// End to end through the real install path: the leave-behind record is what the overlay
	// polls, so this is the actual contract, not just the store's own unit behaviour.
	const source = join(scratch, "progress-source");
	mkdirSync(source, { recursive: true });
	writeFileSync(
		join(source, "SKILL.md"),
		"---\nname: progress-demo\ndescription: installed to prove progress is recorded\n---\n\nBody\n",
		"utf8",
	);
	const result = await installSkill(source);
	const snapshot = readProgress();
	check("installing still succeeds", result.ok === true);
	check("the install is recorded as the last operation", snapshot.operation === "install");
	check("the record names the installed skill", String(snapshot.detail).includes("progress-source") || String(snapshot.message).includes("progress-demo"));
	check("the record ends finished and successful", snapshot.running === false && snapshot.ok === true);
	check("the record carries the final message", typeof snapshot.message === "string" && snapshot.message.length > 0);
}

console.log("\ndoctor");
{
	const report = buildDoctor();
	check("doctor sees the root", report.rootExists === true);
	check("doctor counts hidden skills", typeof report.hiddenCount === "number");
	check("doctor surfaces untracked skills", Array.isArray(report.untracked));
}

// ---------------------------------------------------------------------------
// macOS regressions. Each case below was a real defect on Darwin/APFS: the
// platform recycles pids, is case-insensitive but case-preserving, and puts
// `os.tmpdir()` on a different volume from `$HOME` often enough to matter.
// ---------------------------------------------------------------------------
console.log("\nmacOS: relative symlinks survive a staged install");
// Windows only allows symlink creation with developer mode or elevation, so probe the
// capability once instead of crashing the whole suite on a machine that legitimately
// cannot create links (the upstream test assumed the privilege).
const symlinksSupported = (() => {
	const probe = join(scratch, "symlink-probe");
	try {
		mkdirSync(probe, { recursive: true });
		writeFileSync(join(probe, "t.txt"), "x", "utf8");
		symlinkSync(join("t.txt"), join(probe, "l.txt"));
		rmSync(probe, { recursive: true, force: true });
		return true;
	} catch {
		return false;
	}
})();
{
	// A link must still point at its sibling after the copy. Without
	// `verbatimSymlinks`, `cpSync` rewrites it to an absolute path into the
	// staging directory that install.js then deletes — the link dangles and the
	// provider silently stops publishing it.
	const source = join(scratch, "link-source");
	mkdirSync(join(source, "shared"), { recursive: true });
	writeFileSync(
		join(source, "SKILL.md"),
		"---\nname: linky\ndescription: bundle carrying a relative symlink\n---\n\nBody\n",
		"utf8",
	);
	writeFileSync(join(source, "shared", "data.txt"), "payload\n", "utf8");
	if (symlinksSupported) symlinkSync(join("shared", "data.txt"), join(source, "alias.txt"));
	else console.log("  skip  this account cannot create symlinks (Windows needs developer mode or elevation)");

	const installed = await installSkill(source);
	check("a bundle carrying a relative symlink installs", installed.ok === true, installed.message);

	if (symlinksSupported) {
		const staged = join(root, "linky", "alias.txt");
		check("the copied link exists", existsSync(staged));
		const linkTarget = readlinkSync(staged);
		check("the copied link stays relative", linkTarget === join("shared", "data.txt"), linkTarget);
		check(
			"the link does not point into the staging area",
			!linkTarget.includes("staging") && !linkTarget.includes(tmpdir()),
			linkTarget,
		);
	}
}

console.log("\nwrite guard: same-origin without breaking the desktop host");
{
	// Two real regressions live here, both reported from a running deployment:
	//
	//   * a byte-exact `Origin === Host` compare rejected `localhost:PORT` against
	//     `127.0.0.1:PORT`, so every button failed with 403 while the page rendered fine;
	//   * requiring an `Origin` header at all rejected the desktop host's own UI, which
	//     sends none — "untrusted origin (origin (absent) vs host 127.0.0.1:19387)".
	//
	// `checkSameOrigin` is module-private, so it is evaluated from the shipped source: the
	// behaviour under test belongs to that exact file, not to a copy of it.
	const httpSource = readFileSync(new URL("../lib/http.js", import.meta.url), "utf8");
	const helperSources = [
		httpSource.match(/function splitAuthority[\s\S]*?\n}/)[0],
		httpSource.match(/function isLoopback[\s\S]*?\n}/)[0],
		httpSource.match(/function checkSameOrigin[\s\S]*?\n}/)[0],
	].join("\n");
	const checkOrigin = new Function(`${helperSources}\nreturn checkSameOrigin;`)();
	const allows = (origin, host) => checkOrigin({ headers: { origin, host } }).ok === true;

	// Must be accepted: the shapes a legitimate local client actually produces.
	check("a loopback Host with NO Origin is accepted", allows(undefined, "127.0.0.1:19387"));
	check("a localhost Host with no Origin is accepted", allows(undefined, "localhost:19387"));
	check("an IPv6 loopback Host with no Origin is accepted", allows(undefined, "[::1]:19387"));
	check("a loopback alias pair is accepted", allows("http://localhost:19387", "127.0.0.1:19387"));
	check("the reverse alias pair is accepted", allows("http://127.0.0.1:19387", "localhost:19387"));
	check("an IPv6 origin against an IPv4 host is accepted", allows("http://[::1]:19387", "127.0.0.1:19387"));
	check("an exact match is accepted", allows("http://127.0.0.1:19387", "127.0.0.1:19387"));

	// Must still be refused: this is the CSRF guard, and absent-Origin acceptance is scoped
	// to loopback precisely so these keep failing.
	check("an absent Origin is refused for a NON-loopback Host", !allows(undefined, "evil.example:80"));
	check("an absent Origin is refused for a LAN address", !allows(undefined, "192.168.1.5:19387"));
	check("a genuinely cross-origin request is refused", !allows("https://evil.example", "127.0.0.1:19387"));
	check("a different port is refused", !allows("http://127.0.0.1:9999", "127.0.0.1:19387"));
	check("an opaque origin is refused", !allows("null", "127.0.0.1:19387"));
	check("a malformed origin is refused", !allows("not a url", "127.0.0.1:19387"));
}

console.log("\nmacOS: symlinks are part of what verify checks");
if (!symlinksSupported) {
	console.log("  skip  this account cannot create symlinks");
} else {
	// A symlink is neither `isFile()` nor `isDirectory()`, so hashing used to drop
	// it silently: deleting one left `verify` reporting a clean skill.
	const before = verifySkill("linky");
	check(
		"a link is recorded in the ledger",
		before.ok === true && Object.keys(loadManifest().skills.linky.files).includes("alias.txt"),
	);

	rmSync(join(root, "linky", "alias.txt"));
	const after = verifySkill("linky");
	check("deleting a link is reported", after.ok === true && after.clean === false);
	check("the deleted link is listed as missing", after.missing.includes("alias.txt"), JSON.stringify(after.missing));

	// Put it back so the later backup test removes a complete bundle.
	writeFileSync(join(root, "linky", "shared", "data.txt"), "payload\n", "utf8");
	symlinkSync(join("shared", "data.txt"), join(root, "linky", "alias.txt"));
}

console.log("\nany filesystem: a case-variant flat skill round-trips");
{
	// The two filesystem families disagree here, and both answers are correct:
	//
	//   APFS / NTFS — case-insensitive: `upper.md` and `upper.MD` are ONE file, so the
	//   manager must move the really-existing `<name>.MD` while the ledger records the
	//   spelling that is on disk. Joining a lowercase name used to move the wrong path.
	//
	//   ext4 — case-sensitive: they are TWO files, so a name-joined probe simply misses the
	//   real one. Only a directory listing can find it. This is what CI caught on Linux.
	const source = join(scratch, "upper-src");
	mkdirSync(source, { recursive: true });
	writeFileSync(
		join(source, "upper.MD"),
		"---\nname: upper\ndescription: flat skill with a shouting extension\n---\n\nBody\n",
		"utf8",
	);
	copyFileSync(join(source, "upper.MD"), join(root, "upper.MD"));
	const caseInsensitive = existsSync(join(root, "upper.md"));
	console.log(`  ..   this filesystem is ${caseInsensitive ? "case-insensitive (APFS/NTFS)" : "case-sensitive (ext4)"}`);

	const disabled = await setSkillEnabled("upper", false);
	check("a .MD skill can be disabled", disabled.ok === true, disabled.message);
	check(
		"it lands in the hidden zone under the disk's own name",
		existsSync(join(hiddenZone(), "upper.MD")),
		readdirSync(hiddenZone()).join(", "),
	);
	check(
		"the ledger records the spelling the disk uses",
		loadManifest().skills.upper?.diskName === "upper",
		JSON.stringify(loadManifest().skills.upper?.diskName),
	);

	const enabled = await setSkillEnabled("upper", true);
	check("it can be enabled again", enabled.ok === true, enabled.message);
	check("the file keeps its original spelling", existsSync(join(root, "upper.MD")));
	// The row view must find it by its real name, whichever family this is.
	check(
		"list sees the skill",
		buildRows().rows.some((row) => row.name === "upper"),
	);
}

console.log("\nmacOS: a lock is not held by a recycled pid");
{
	// macOS hands out pids again quickly, and a bare `kill(pid, 0)` cannot tell the
	// original holder from a stranger that inherited the number: every mutation
	// then fails for the whole staleness window. Distinguishing them needs a process
	// start time, which comes from `ps` — unavailable in some sandboxes, where the
	// lock falls back to liveness alone. Assert the mechanism when it is available
	// and the fallback when it is not, so the case is covered on either machine.
	const file = join(root, ".skill-manager.lock");
	const stamp = processStartForTest(process.pid);
	writeFileSync(
		file,
		JSON.stringify({ pid: process.pid, at: Date.now(), label: "impersonator", started: "Thu Jan  1 00:00:00 1970" }),
		"utf8",
	);
	if (stamp === undefined) {
		// The probe is unavailable: the lock is held by a live pid, which is the safe answer.
		check("without a start-time probe the live pid holds the lock", lockHolder() !== undefined);
		rmSync(file, { force: true });
	} else {
		check("a mismatched process start time frees the lock", lockHolder() === undefined, stamp);
	}
	check("an operation proceeds instead of failing", (await adoptSkill("beta"))?.ok === true);
	check("the lock is released afterwards", !existsSync(file));
}

console.log("\nmacOS: a same-second backup does not overwrite an earlier one");
{
	// `stamp()` has one-second resolution. POSIX rename over an existing EMPTY
	// directory succeeds, so a second remove in the same second silently ate the
	// first backup.
	const source = join(scratch, "twin-source");
	mkdirSync(source, { recursive: true });
	writeFileSync(
		join(source, "SKILL.md"),
		"---\nname: twin\ndescription: installed twice to make two backups\n---\n\nBody\n",
		"utf8",
	);
	const first = await removeSkill((await installSkill(source)).name);
	const second = await removeSkill((await installSkill(source)).name);
	check("the first backup exists", existsSync(first.backupPath), first.backupPath);
	check("the second backup exists", existsSync(second.backupPath), second.backupPath);
	check("they are different paths", first.backupPath !== second.backupPath, `${first.backupPath} vs ${second.backupPath}`);
}

console.log("\nupdate detection");
{
	// A real (local) bare repo stands in for GitHub: the test stays offline while still
	// exercising the exact two calls the feature makes (rev-parse + ls-remote).
	const remote = join(scratch, "fake-remote.git");
	runGit(["init", "--bare", "-b", "main", remote], scratch);

	const source = join(scratch, "repos", "zeta");
	mkdirSync(source, { recursive: true });
	writeFileSync(
		join(source, "SKILL.md"),
		"---\nname: zeta\ndescription: Zeta has an upstream\n---\n\nBody v1\n",
		"utf8",
	);
	runGit(["init", "-b", "main"], source);
	runGit([...GIT_ID, "add", "-A"], source);
	runGit([...GIT_ID, "commit", "-m", "v1"], source);
	runGit(["remote", "add", "origin", remote], source);
	runGit(["push", "-u", "origin", "main"], source);

	await installSkill(source, { mode: "link" });
	const before = checkUpdates();
	const rowBefore = before.rows.find((row) => row.name === "zeta");
	check("a fresh link reports up to date", rowBefore?.status === "current", JSON.stringify(rowBefore));

	// A second clone pushes one commit, so the linked checkout is genuinely behind.
	const other = join(scratch, "repos", "zeta-other");
	runGit(["clone", remote, other], scratch);
	writeFileSync(
		join(other, "SKILL.md"),
		"---\nname: zeta\ndescription: Zeta has an upstream\n---\n\nBody v2\n",
		"utf8",
	);
	runGit([...GIT_ID, "commit", "-am", "v2"], other);
	runGit(["push", "origin", "main"], other);

	const after = checkUpdates();
	const rowAfter = after.rows.find((row) => row.name === "zeta");
	check("a newer upstream commit is reported", rowAfter?.status === "behind", JSON.stringify(rowAfter));
	check("the report names both commits", typeof rowAfter?.local === "string" && typeof rowAfter?.remote === "string");

	process.env.DSH_UPDATE_CHECK = "0";
	check("DSH_UPDATE_CHECK=0 disables the probes", checkUpdates().disabled === true);
	delete process.env.DSH_UPDATE_CHECK;

	const noUpstream = checkUpdates().rows.filter((row) => row.source === null);
	check(
		"every skill without a source is marked no-upstream",
		noUpstream.every((row) => row.status === "no-upstream"),
		JSON.stringify(noUpstream.slice(0, 2)),
	);

	await removeSkill("zeta");
}

console.log(`\n${passed} passed, ${failed} failed`);
console.log(`scratch: ${scratch}`);
if (failed > 0) {
	console.log(readFileSync(join(scratch, "skills", ".manifest.json"), "utf8"));
	process.exit(1);
}
