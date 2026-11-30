// Client-bundle smoke test: executes the browser half in Node with a stub module
// loader, so a broken bundle is caught BEFORE it reaches the browser.
//
// Why this exists: the host half is covered by tests/smoke.mjs, but nothing
// executed lib/client.js. A missing `module`/`exports` preamble (or any other
// module-scope typo) only surfaced after a dsh web restart, as
//   Failed to load plugins — failed to import loader entry … (dsh-skill-manager):
//   exports is not defined
// This test reproduces exactly that class of failure.
//
// Usage: node tests/client-bundle.mjs
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const packageDir = join(here, "..");
const pkg = JSON.parse(readFileSync(join(packageDir, "package.json"), "utf8"));
const clientRel = pkg.exports?.["./client"]?.default ?? "./lib/client.js";
const clientFile = join(packageDir, clientRel);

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

// ---------------------------------------------------------------- stub runtime
/** Seeds consumed by the first N useState calls, so a render can start in a ready state. */
let stateSeeds = null;
/** Minimal React stand-in: enough to define components and run one render pass. */
let lastStateInitial;
const reactStub = {
	useState: (initial) => {
		const fallback = typeof initial === "function" ? initial() : initial;
		lastStateInitial = fallback;
		if (stateSeeds !== null && stateSeeds.length > 0) return [stateSeeds.shift(), () => {}];
		return [fallback, () => {}];
	},
	useEffect: () => {},
	useMemo: (factory) => factory(),
	useCallback: (fn) => fn,
	useRef: (value) => ({ current: value }),
	createElement: (type, props, ...children) => ({ type, props: { ...props, children } }),
	Fragment: Symbol("Fragment"),
};
const jsxRuntimeStub = {
	jsx: (type, props, key) => ({ type, props, key }),
	jsxs: (type, props, key) => ({ type, props, key }),
	Fragment: Symbol("Fragment"),
};
const primitivesStub = {
	IconChevronDownOutline14: (props) => ({ type: "chevron", props }),
};

/** Captured module descriptor from the loader shim. */
let captured;
globalThis.window = {
	__ModuleLoader__: {
		load: (descriptor) => {
			captured = descriptor;
		},
	},
};

// The bundle also guards CSS injection on `document`; leaving it undefined keeps
// the test DOM-free while still exercising the module body.
globalThis.document = undefined;

console.log(`bundle: ${clientRel}`);

// ---------------------------------------------------------------- 1. load file
try {
	await import(pathToFileURL(clientFile).href);
} catch (error) {
	check("bundle file evaluates (loader registration)", false, error.message);
	console.log(`\n${passed} passed, ${failed} failed`);
	process.exit(1);
}
check("bundle registers itself with __ModuleLoader__", captured !== undefined);
check("descriptor declares an id", typeof captured?.id === "string", JSON.stringify(captured?.id));
check("descriptor id equals the package name", captured?.id === pkg.name, `${captured?.id} vs ${pkg.name}`);
check("descriptor exposes a factory", typeof captured?.factory === "function");

// ---------------------------------------------------------------- 2. run factory
let exportsValue;
const required = [];
const fakeRequire = (specifier) => {
	required.push(specifier);
	if (specifier === "react") return reactStub;
	if (specifier === "react/jsx-runtime") return jsxRuntimeStub;
	if (specifier === "@deepseek-ai/dsh-client-ui-primitives") return primitivesStub;
	throw new Error(`unexpected require("${specifier}")`);
};
try {
	exportsValue = captured.factory(fakeRequire);
} catch (error) {
	check("factory executes without throwing", false, `${error.constructor.name}: ${error.message}`);
	console.log(`\n${passed} passed, ${failed} failed`);
	console.log("This is the failure mode that breaks the Skills page after a restart.");
	process.exit(1);
}
check("factory executes without throwing", true);
check("factory returns an exports object", exportsValue !== undefined && typeof exportsValue === "object");
check("exports.apply is callable", typeof exportsValue?.apply === "function");
check("exports.inject is an array", Array.isArray(exportsValue?.inject));
check(
	"only base-seed modules were required",
	required.every((specifier) => ["react", "react/jsx-runtime", "@deepseek-ai/dsh-client-ui-primitives"].includes(specifier)),
	required.join(", "),
);

// ---------------------------------------------------------------- 3. run apply()
const registrations = [];
const dictionaries = [];
const ctxStub = {
	effect: (callback) => {
		callback();
	},
	locale: {
		register: (namespace, dicts) => {
			dictionaries.push({ namespace, dicts });
		},
		bind: () => (key) => key,
	},
	slots: {
		inject: (slotName, callback) => {
			// The host drives an inject callback to completion: a plain return is the
			// registration, and the `main` slot registers through a generator, so the
			// stub has to drain it the same way before assertions run.
			const result = callback();
			if (result !== null && typeof result === "object" && typeof result[Symbol.iterator] === "function") {
				for (const _ of result) {
					// draining the generator is what runs ctx.slots.register inside it
				}
			}
			return () => {};
		},
		register: (descriptor, component) => {
			registrations.push({ descriptor, component });
			return () => {};
		},
	},
};
try {
	exportsValue.apply(ctxStub);
	check("apply() runs against a stub client context", true);
} catch (error) {
	check("apply() runs against a stub client context", false, `${error.constructor.name}: ${error.message}`);
}

const rail = registrations.find((entry) => entry.descriptor?.name === "sidebar.panellist");
check("registers a sidebar.panellist row", rail !== undefined);
check("rail id pairs with the main panel key", rail?.descriptor?.id === "skills", String(rail?.descriptor?.id));
// Strictly between the plugins row (order 0) and the service dashboard (order 1): equal to
// the dashboard, registration order decided against us and the row sank below it.
check(
	"rail order puts skills between plugins and the dashboard",
	typeof rail?.descriptor?.order === "number" && rail.descriptor.order > 0 && rail.descriptor.order < 1,
	String(rail?.descriptor?.order),
);
check("rail row carries a label thunk", typeof rail?.descriptor?.label === "function", String(typeof rail?.descriptor?.label));
const page = registrations.find(
	(entry) => entry.descriptor?.name === "main" && entry.descriptor?.key === rail?.descriptor?.id,
);
check("registers the matching main page", page !== undefined);
check("main page is a component function", typeof page?.component === "function", String(typeof page?.component));
check(
	"no longer registers a settings.section",
	registrations.every((entry) => entry.descriptor?.name !== "settings.section"),
);
check(
	"the /skill card and progress overlay still register",
	registrations.some((entry) => entry.descriptor?.name === "conversation.chat.commandview") &&
		registrations.some((entry) => entry.descriptor?.name === "shell.overlay"),
);

// The result card: dsh's generic card truncates the outcome to one line, so the plugin
// supplies its own card for `/skill` through the chat's keyed command-view slot.
const card = registrations.find((entry) => entry.descriptor?.name === "conversation.chat.commandview");
check("registers a result card for the /skill command", card !== undefined);
check("the card is keyed by the command name", card?.descriptor?.key === "skill", String(card?.descriptor?.key));
check("the card is a component function", typeof card?.component === "function", String(typeof card?.component));
check("the card declares the plugin locale namespace", card?.descriptor?.locale === "settings.skills", String(card?.descriptor?.locale));

// Render the card once with the stub runtime: the jsx/jsxs contract and the
// multi-line body are exactly what a broken call shape would silence in the page.
try {
	const tree = card.component({
		node: { name: "skill", args: " list", outcome: { kind: "success", text: "line one\nline two" } },
	});
	const flat = JSON.stringify(tree);
	check("the card renders the full multi-line text", flat.includes("line one\\nline two"), flat.slice(0, 200));
	check("the card renders a pre block for the body", flat.includes('"pre"'));
	const errorTree = JSON.stringify(
		card.component({ node: { name: "skill", outcome: { kind: "error", text: "boom" } } }),
	);
	check("an error outcome is marked on the card", errorTree.includes('"data-state":"error"'));
	const runningTree = JSON.stringify(card.component({ node: { name: "skill", outcome: null } }));
	check("a running outcome is marked on the card", runningTree.includes('"data-state":"running"'));

	// The card is mounted while the command still runs, so an initial `false` from
	// useState would leave a finished multi-line result collapsed forever (v0.1.13 bug).
	check("the card does not freeze its open state on the first render", lastStateInitial === null, String(lastStateInitial));
	const afterRunning = card.component({
		node: { name: "skill", outcome: { kind: "success", text: "a\nb\nc" } },
	});
	check(
		"a multi-line result is expanded even when the card first rendered as running",
		JSON.stringify(afterRunning).includes('"pre"'),
		JSON.stringify(afterRunning).slice(0, 160),
	);
} catch (error) {
	check("the card renders without throwing", false, `${error.constructor.name}: ${error.message}`);
}

// The global progress overlay: root-scoped, so an install started from the home page (where
// no chat node exists to render the card above) still shows phases and the result.
const overlay = registrations.find((entry) => entry.descriptor?.name === "shell.overlay");
check("registers a global progress overlay", overlay !== undefined);
check(
	"the overlay is a list entry with an id",
	typeof overlay?.descriptor?.id === "string" && overlay.descriptor.id !== "",
	String(overlay?.descriptor?.id),
);
check(
	"the overlay declares the plugin locale namespace",
	overlay?.descriptor?.locale === "settings.skills",
	String(overlay?.descriptor?.locale),
);
if (overlay !== undefined) {
	try {
		const idleTree = overlay.component({ t: (key) => key });
		check("the overlay renders nothing while idle", idleTree === null, String(idleTree));
	} catch (error) {
		check("the overlay renders without throwing", false, `${error.constructor.name}: ${error.message}`);
	}

	// An idle payload still carries the last sequence number (so the client can tell a new
	// operation from an old one), but it is NOT a record: it must not draw an empty card —
	// otherwise a page reload would replay an expired operation as "finished".
	try {
		stateSeeds = [{ seq: 5, running: false }, 0];
		const expiredTree = overlay.component({ t: (key) => key });
		stateSeeds = null;
		check("an idle payload with an old sequence renders nothing", expiredTree === null, String(expiredTree));
	} catch (error) {
		stateSeeds = null;
		check("an idle payload renders without throwing", false, `${error.constructor.name}: ${error.message}`);
	}

	// Running: phase, detail, elapsed time and the indeterminate bar must all be present —
	// this is the state the home page shows while `git clone` runs.
	try {
		stateSeeds = [
			{
				seq: 7,
				running: true,
				operation: "install",
				phase: "fetch",
				detail: "git clone https://github.com/owner/repo.git#main",
				startedAt: Date.now() - 3000,
				done: false,
				ok: null,
				message: null,
			},
			0,
		];
		const runningTree = JSON.stringify(overlay.component({ t: (key) => key }));
		stateSeeds = null;
		check("the running overlay is marked running", runningTree.includes('"data-state":"running"'));
		check("the running overlay names the phase", runningTree.includes("progressPhaseFetch"), runningTree.slice(0, 200));
		check("the running overlay carries the detail", runningTree.includes("git clone"), runningTree.slice(0, 240));
		check("the running overlay renders the progress bar", runningTree.includes("dshsm_progressBar"));
		check("the running overlay shows elapsed seconds", /"children":"[0-9]+s"/.test(runningTree), runningTree.slice(0, 200));
	} catch (error) {
		stateSeeds = null;
		check("the running overlay renders without throwing", false, `${error.constructor.name}: ${error.message}`);
	}

	// Finished: the result message is the point — a silent success is what the home page
	// used to show instead of an outcome.
	try {
		stateSeeds = [
			{
				seq: 8,
				running: false,
				operation: "install",
				phase: "done",
				detail: "progress-demo",
				startedAt: Date.now() - 5000,
				done: true,
				ok: true,
				message: 'installed "progress-demo" — visible from the next turn',
			},
			0,
		];
		const doneTree = JSON.stringify(overlay.component({ t: (key) => key }));
		stateSeeds = null;
		check("a successful overlay is marked ok", doneTree.includes('"data-state":"ok"'));
		check("a successful overlay shows the result message", doneTree.includes("installed \\\"progress-demo\\\""), doneTree.slice(0, 240));
		check("a finished overlay offers a dismiss button", doneTree.includes("dshsm_progressClose"));
	} catch (error) {
		stateSeeds = null;
		check("the finished overlay renders without throwing", false, `${error.constructor.name}: ${error.message}`);
	}

	// A settled command result (`kind: "command"`) is content, not a status line: the card
	// renders the full answer in a scrollable pre and must not auto-hide (the user reads it).
	try {
		stateSeeds = [
			{
				seq: 10,
				kind: "command",
				running: false,
				operation: "skill",
				phase: "done",
				detail: "list",
				startedAt: Date.now() - 1000,
				done: true,
				ok: true,
				message: "技能 skills: 2\n  alpha\n  beta",
			},
			0,
		];
		const commandTree = JSON.stringify(overlay.component({ t: (key) => key }));
		stateSeeds = null;
		check("a command result is marked as a command", commandTree.includes('"data-kind":"command"'));
		check("a command result renders its text in a pre", commandTree.includes("dshsm_progressBody") && commandTree.includes("skills: 2"));
		check("a command result names the invocation", commandTree.includes("/skill list"), commandTree.slice(0, 240));
		check("a command result is titled as a result", commandTree.includes("progressCommandDone"));
		// Placement regression: the card belonged to the header band and covered the title.
		check(
			"the card is anchored above the composer, not over the header",
			commandTree.includes('"bottom":"140px"') && !commandTree.includes('"top":"56px"'),
			commandTree.slice(0, 200),
		);
	} catch (error) {
		stateSeeds = null;
		check("the command result renders without throwing", false, `${error.constructor.name}: ${error.message}`);
	}

	// Failure stays visible with the reason.
	try {
		stateSeeds = [
			{
				seq: 9,
				running: false,
				operation: "install",
				phase: "failed",
				detail: "github:owner/repo#main",
				startedAt: Date.now() - 2000,
				done: true,
				ok: false,
				message: "git needs credentials for https://example.invalid/repo.git",
			},
			0,
		];
		const failedTree = JSON.stringify(overlay.component({ t: (key) => key }));
		stateSeeds = null;
		check("a failed overlay is marked error", failedTree.includes('"data-state":"error"'));
		check("a failed overlay shows the reason", failedTree.includes("needs credentials"), failedTree.slice(0, 240));
	} catch (error) {
		stateSeeds = null;
		check("the failed overlay renders without throwing", false, `${error.constructor.name}: ${error.message}`);
	}
}

check("dictionaries registered for the namespace", dictionaries.length > 0);
check(
	"zh and en dictionaries both present",
	dictionaries.some((entry) => entry.dicts?.zh !== undefined && entry.dicts?.en !== undefined),
);
check(
	"zh and en have the same keys",
	(() => {
		const dicts = dictionaries[0]?.dicts;
		if (dicts?.zh === undefined || dicts?.en === undefined) return false;
		const zh = Object.keys(dicts.zh).sort().join(",");
		const en = Object.keys(dicts.en).sort().join(",");
		return zh === en;
	})(),
);

// ---------------------------------------------------------------- 4. render once
// Catches render-path typos (the component body runs end to end with stub hooks).
/**
 * Render a registered component the way the host would. There is no React
 * renderer in this stub, so a page wrapper that returns `<SkillsSection t=… />`
 * as an element is invoked one level down — otherwise the section body (and its
 * hooks) would never run and the semantics checks below would compare empty trees.
 */
function renderOne(component, props) {
	const tree = component(props);
	const child = tree?.props?.children;
	if (child !== null && typeof child === "object" && typeof child.type === "function") {
		return child.type(child.props ?? {});
	}
	return tree;
}
if (page !== undefined) {
	try {
		const tree = renderOne(page.component, { t: (key) => key });
		check("component renders without throwing", tree !== undefined);
	} catch (error) {
		check("component renders without throwing", false, `${error.constructor.name}: ${error.message}`);
	}
}

// ------------------------------------------------- 5. control semantics (regression)
// A checked checkbox next to the label "disable" reads backwards: it looks like
// "disabled is on" while the skill is actually enabled. The control must therefore
// state the CURRENT state as text and offer the ACTION as a button label.
/** Collect every node in a rendered tree matching a predicate. */
function collect(node, predicate, out = []) {
	if (node === null || node === undefined) return out;
	if (Array.isArray(node)) {
		for (const child of node) collect(child, predicate, out);
		return out;
	}
	if (typeof node !== "object") return out;
	if (predicate(node)) out.push(node);
	collect(node.props?.children, predicate, out);
	return out;
}

if (page !== undefined) {
	/** One row fixture carrying the fields the card reads. */
	const row = (name, state) => ({
		name,
		diskName: name,
		form: "bundle",
		description: `${name} description`,
		whenToUse: undefined,
		invocation: { modelInvocable: true, userInvocable: true },
		valid: true,
		state,
		tracked: true,
		managed: true,
		source: `github:example/repo#main/skills/${name}`,
		ref: "0123456789abcdef",
		path: `C:/tmp/${name}`,
		notes: [],
	});
	stateSeeds = [{ status: "ready", rows: [row("alpha-on", "enabled"), row("beta-off", "disabled")] }];
	const tree = renderOne(page.component, { t: (key) => key });
	stateSeeds = null;

	const cards = collect(tree, (node) => node.props?.["data-skill"] !== undefined);
	check("both rows render as cards", cards.length === 2, String(cards.length));

	const onCard = cards.find((node) => node.props["data-skill"] === "alpha-on");
	const offCard = cards.find((node) => node.props["data-skill"] === "beta-off");
	const textsOf = (card) =>
		collect(card, (node) => typeof node.props?.children === "string").map((node) => node.props.children);
	const labelsOf = (card) =>
		collect(card, (node) => node.type === "button").map((node) => node.props.children);

	check("an enabled card renders no checkbox control", collect(onCard, (node) => node.type === "input").length === 0);
	check("enabled card states the current state", textsOf(onCard).includes("stateEnabled"));
	check("enabled card offers the disable ACTION as its button label", labelsOf(onCard).includes("disable"));
	check("enabled card never reads as disabled", !textsOf(onCard).includes("stateDisabled"));

	check("disabled card states the current state", textsOf(offCard).includes("stateDisabled"));
	check("disabled card offers the enable ACTION as its button label", labelsOf(offCard).includes("enable"));
	check("disabled card never reads as enabled", !textsOf(offCard).includes("stateEnabled"));

	// A row published from another root cannot be disabled or removed here, but it
	// can be migrated into the managed root — the only write action it may offer.
	stateSeeds = [
		{
			status: "ready",
			rows: [
				{
					...row("gamma-elsewhere", "enabled"),
					managed: false,
					tracked: false,
					providerSource: "user-agents",
					migratable: true,
				},
			],
		},
	];
	const outsideTree = renderOne(page.component, { t: (key) => key });
	stateSeeds = null;
	const outsideCard = collect(outsideTree, (node) => node.props?.["data-skill"] !== undefined)[0];
	const outsideTexts = textsOf(outsideCard);
	const outsideLabels = labelsOf(outsideCard);
	check("an other-root card states it is read-only here", outsideTexts.includes("notManaged"));
	check("an other-root card offers the migrate ACTION", outsideLabels.includes("migrate"));
	check("an other-root card offers no remove action", !outsideLabels.includes("remove"));
	check("an other-root card offers no enable/disable action", !outsideLabels.includes("enable") && !outsideLabels.includes("disable"));

	// The server decides migratability. A bundled row (dsh ships its own skills from a
	// temp dir) must NOT offer the action: clicking it could only ever produce an error.
	const bundledTree = (() => {
		stateSeeds = [
			{
				status: "ready",
				rows: [
					{
						...row("delta-bundled", "enabled"),
						managed: false,
						tracked: false,
						providerSource: "bundled",
						migratable: false,
						migrateReason: "provided by bundled, not a movable local skill root",
					},
				],
			},
		];
		const tree = renderOne(page.component, { t: (key) => key });
		stateSeeds = null;
		return tree;
	})();
	const bundledCard = collect(bundledTree, (node) => node.props?.["data-skill"] !== undefined)[0];
	const bundledTexts = textsOf(bundledCard);
	const bundledLabels = labelsOf(bundledCard);
	check("a non-migratable row offers no migrate action", !bundledLabels.includes("migrate"));
	check("a non-migratable row says so", bundledTexts.includes("notMigratable"));
	check("a non-migratable row still states it is read-only", bundledTexts.includes("notManaged"));
}

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
