// dsh-skill-manager — browser half: the Skills page in the left sidebar.
//
// Same visual language as the read-only catalog this replaces
// (cards, badge, expandable detail, design tokens), plus the four controls the
// manager adds: a search box, a per-skill enable/disable action, a delete
// button with inline confirmation, and an adopt action for untracked skills.
//
// Data comes from the plugin's own local routes (`/dsh-skills/*`) rather than
// the session skill catalog: the catalog is filtered by invocation policy and
// therefore cannot show disabled, model-only or untracked skills — the rows a
// manager exists to manage.
window.__ModuleLoader__.load({
	id: "dsh-skill-manager",
	factory: (require) => {
		// The module-system contract: a factory receives `require` and must return
		// its exports. These two lines are load-bearing — without them every
		// `exports.*` assignment below throws "exports is not defined" inside the
		// browser's module loader, which surfaces as "Failed to load plugins".
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
		const react = require("react");
		const { jsx, jsxs } = require("react/jsx-runtime");
		// The chevron is decoration: if the primitives seed ever changes shape the
		// page keeps working with a text glyph instead.
		let primitives;
		try {
			primitives = require("@deepseek-ai/dsh-client-ui-primitives");
		} catch {
			primitives = undefined;
		}

		const NS = "settings.skills";
		/** Sidebar row id AND main panel key: one value keeps the two seats paired. */
		const PANEL_ID = "skills";
		const ROUTE = "/dsh-skills";

		//#region styles
		const css = `
.dshsm_section{max-width:760px;color:var(--dsw-alias-label-primary,#1f2328);flex-direction:column;gap:12px;display:flex}
.dshsm_heading{margin:0;font-size:18px;font-weight:600}
.dshsm_intro{color:var(--dsw-alias-label-tertiary,#8b949e);margin:0;font-size:13px}
.dshsm_status{color:var(--dsw-alias-label-tertiary,#8b949e);margin:0;font-size:13px;line-height:20px}
.dshsm_failure{align-items:center;gap:10px;display:flex}
.dshsm_failure p{color:var(--dsw-alias-state-error-primary,#dc2626);margin:0;font-size:13px;line-height:20px}
.dshsm_failure button{border:1px solid var(--dsw-alias-border-l2,#e5e7eb);color:var(--dsw-alias-label-primary,#1f2328);font:inherit;cursor:pointer;background:0 0;border-radius:6px;padding:4px 10px;font-size:13px;line-height:20px}
.dshsm_failure button:hover{background:var(--dsw-alias-interactive-bg-hover,#f3f4f6)}
.dshsm_toolbar{display:flex;align-items:center;gap:8px}
.dshsm_search{flex:1;min-width:0;border:1px solid var(--dsw-alias-border-l2,#e5e7eb);background:var(--dsw-alias-bg-layer-1,#fff);color:var(--dsw-alias-label-primary,#1f2328);border-radius:8px;padding:6px 10px;font:inherit;font-size:13px;line-height:20px}
.dshsm_search:focus-visible{outline:2px solid var(--dsw-alias-brand-primary,#4f6ef7);outline-offset:-1px}
.dshsm_count{color:var(--dsw-alias-label-tertiary,#8b949e);font-size:12px;white-space:nowrap}
.dshsm_cards{flex-direction:column;gap:10px;margin:0;padding:0;list-style:none;display:flex}
.dshsm_card{border:1px solid var(--dsw-alias-border-l2,#e5e7eb);background:var(--dsw-alias-bg-layer-3,#fff);border-radius:12px;list-style:none;transition:border-color .16s,background .16s}
.dshsm_card:hover{border-color:var(--dsw-alias-label-dimmed,#d0d7de)}
.dshsm_cardOpen{background:var(--dsw-alias-bg-layer-2,#f6f8fa);border-color:var(--dsw-alias-label-dimmed,#d0d7de)}
.dshsm_cardDisabled{opacity:.72}
.dshsm_cardHeader{appearance:none;width:100%;font:inherit;color:inherit;text-align:left;cursor:pointer;background:0 0;border:0;border-radius:12px;align-items:center;gap:12px;padding:14px 16px 10px;display:flex}
.dshsm_cardHeader:focus-visible{outline:2px solid var(--dsw-alias-brand-primary,#4f6ef7);outline-offset:-2px}
.dshsm_headText{flex-direction:column;flex:1;gap:4px;min-width:0;display:flex}
.dshsm_name{color:var(--dsw-alias-label-primary,#1f2328);font-size:15px;font-weight:600;line-height:1.4}
.dshsm_desc{color:var(--dsw-alias-label-tertiary,#8b949e);font-size:13px;line-height:1.5}
.dshsm_trailing{flex:none;align-items:center;gap:8px;display:flex}
.dshsm_badge{white-space:nowrap;background:var(--dsw-alias-bg-module-platform,#eef2ff);color:var(--dsw-alias-label-secondary,#57606a);border-radius:999px;padding:2px 8px;font-size:12px;line-height:18px}
.dshsm_badgeUserOnly{background:var(--dsw-alias-bg-layer-2,#f6f8fa)}
.dshsm_badgeWarn{background:var(--dsw-alias-state-warn-bg,#fff8e6);color:var(--dsw-alias-state-warn-primary,#9a6700)}
.dshsm_chevron{color:var(--dsw-alias-label-tertiary,#8b949e);flex:none}
.dshsm_controls{display:flex;align-items:center;gap:8px;padding:0 16px 12px;flex-wrap:wrap}
.dshsm_controls button{font:inherit;font-size:13px;line-height:20px;border-radius:6px;padding:3px 10px;cursor:pointer;border:1px solid var(--dsw-alias-border-l2,#e5e7eb);background:0 0;color:var(--dsw-alias-label-primary,#1f2328)}
.dshsm_controls button:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover,#f3f4f6)}
.dshsm_controls button:disabled{opacity:.5;cursor:default}
.dshsm_danger{color:var(--dsw-alias-state-error-primary,#dc2626);border-color:var(--dsw-alias-state-error-primary,#dc2626)}
.dshsm_state{display:inline-flex;align-items:center;gap:6px;font-size:13px;line-height:20px;color:var(--dsw-alias-label-secondary,#57606a);white-space:nowrap}
.dshsm_state::before{content:"";width:6px;height:6px;border-radius:99px;background:var(--dsw-alias-state-success-primary,#1a7f37)}
.dshsm_stateOff::before{background:var(--dsw-alias-label-dimmed,#d0d7de)}
.dshsm_confirm{display:flex;align-items:center;gap:8px;border-top:1px solid var(--dsw-alias-border-l2,#e5e7eb);padding:10px 16px;font-size:13px;color:var(--dsw-alias-state-error-primary,#dc2626);flex-wrap:wrap}
.dshsm_notice{margin:0;padding:8px 10px;border-radius:8px;font-size:13px;line-height:20px}
.dshsm_noticeError{background:var(--dsw-alias-state-error-bg,#fdecec);color:var(--dsw-alias-state-error-primary,#dc2626)}
.dshsm_noticeOk{background:var(--dsw-alias-state-success-bg,#eaf7ee);color:var(--dsw-alias-state-success-primary,#1a7f37)}
.dshsm_body{border-top:1px solid var(--dsw-alias-border-l2,#e5e7eb);padding:12px 16px;display:flex;flex-direction:column;gap:8px}
.dshsm_field{margin:0;display:flex;gap:8px;font-size:13px;line-height:20px}
.dshsm_field dt{color:var(--dsw-alias-label-tertiary,#8b949e);min-width:76px;margin:0}
.dshsm_field dd{margin:0;color:var(--dsw-alias-label-primary,#1f2328);word-break:break-all}
.dshsm_mono{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12px}
.dshsm_cmd{border:1px solid var(--dsw-alias-border-l2,#e5e7eb);border-radius:8px;overflow:hidden;margin:6px 0}
.dshsm_cmdHead{align-items:center;background:var(--dsw-alias-bg-layer-2,#f6f8fa);cursor:pointer;display:flex;gap:8px;font-size:12px;line-height:20px;padding:5px 10px;user-select:none}
.dshsm_cmdHead:focus-visible{outline:2px solid var(--dsw-alias-brand-primary,#4f6ef7);outline-offset:-2px}
.dshsm_cmdTitle{font-weight:600;color:var(--dsw-alias-label-primary,#1f2328)}
.dshsm_cmdSummary{color:var(--dsw-alias-label-tertiary,#8b949e)}
.dshsm_cmd[data-state=error] .dshsm_cmdHead{background:var(--dsw-alias-state-error-bg,#fdecec)}
.dshsm_cmd[data-state=error] .dshsm_cmdSummary{color:var(--dsw-alias-state-error-primary,#dc2626)}
.dshsm_cmdBody{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12px;line-height:1.55;margin:0;max-height:360px;overflow:auto;padding:10px 12px;white-space:pre-wrap;overflow-wrap:anywhere;tab-size:2}
.dshsm_progress{position:fixed;left:50%;bottom:140px;transform:translateX(-50%);z-index:1000;display:flex;flex-direction:column;gap:6px;max-width:min(520px,calc(100vw - 40px));padding:10px 12px;border:1px solid var(--dsw-alias-border-l2,#e5e7eb);border-radius:10px;background:var(--dsw-alias-bg-layer-3,#fff);box-shadow:0 8px 24px rgba(0,0,0,.14);font-size:13px;line-height:20px;color:var(--dsw-alias-label-primary,#1f2328)}
.dshsm_progress[data-state=error]{border-color:var(--dsw-alias-state-error-primary,#dc2626)}
.dshsm_progressHead{display:flex;align-items:center;gap:8px}
.dshsm_progressTitle{font-weight:600}
.dshsm_progressTime{margin-left:auto;color:var(--dsw-alias-label-tertiary,#8b949e);font-size:12px;font-variant-numeric:tabular-nums}
.dshsm_progressClose{margin-left:auto;border:0;background:0 0;cursor:pointer;color:var(--dsw-alias-label-tertiary,#8b949e);font:inherit;font-size:16px;line-height:1;padding:0 2px}
.dshsm_progressClose:hover{color:var(--dsw-alias-label-primary,#1f2328)}
.dshsm_progressBar{height:3px;border-radius:2px;background:var(--dsw-alias-bg-module-platform,#eef2ff);overflow:hidden}
.dshsm_progressBar::before{content:"";display:block;width:40%;height:100%;border-radius:2px;background:var(--dsw-alias-brand-primary,#4f6ef7);animation:dshsm_progress_slide 1.2s ease-in-out infinite}
@keyframes dshsm_progress_slide{0%{transform:translateX(-110%)}100%{transform:translateX(260%)}}
@media (prefers-reduced-motion: reduce){.dshsm_progressBar::before{animation:none;width:100%;opacity:.45}}
.dshsm_progressPhase{color:var(--dsw-alias-label-secondary,#57606a);overflow-wrap:anywhere}
.dshsm_progressMessage{color:var(--dsw-alias-label-primary,#1f2328);overflow-wrap:anywhere;white-space:pre-wrap;max-height:160px;overflow:auto}
.dshsm_progress[data-state=error] .dshsm_progressMessage{color:var(--dsw-alias-state-error-primary,#dc2626)}
.dshsm_progressCommand{max-width:min(680px,calc(100vw - 40px))}
.dshsm_progressBody{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12px;line-height:1.55;margin:0;max-height:320px;overflow:auto;padding:8px 10px;border-radius:6px;background:var(--dsw-alias-bg-layer-2,#f6f8fa);white-space:pre-wrap;overflow-wrap:anywhere;tab-size:2}
.dshsm_page{box-sizing:border-box;height:100%;color:var(--dsw-alias-label-primary,#1f2328);flex-direction:column;align-items:center;padding:28px clamp(20px,4vw,40px) 48px;display:flex;overflow:auto}
.dshsm_page>*{width:100%;max-width:820px;flex:none}
.dshsm_page>.dshsm_section{margin:0 auto}
`;
		const tagId = "dsh-skill-manager/SkillsSection.module.css";
		if (typeof document !== "undefined" && document.querySelector(`style[data-plugin-css=${JSON.stringify(tagId)}]`) === null) {
			const tag = document.createElement("style");
			tag.setAttribute("data-plugin-css", tagId);
			tag.textContent = css;
			document.head.appendChild(tag);
		}
		const styles = {
			page: "dshsm_page",
			section: "dshsm_section",
			heading: "dshsm_heading",
			intro: "dshsm_intro",
			status: "dshsm_status",
			failure: "dshsm_failure",
			toolbar: "dshsm_toolbar",
			search: "dshsm_search",
			count: "dshsm_count",
			cards: "dshsm_cards",
			card: "dshsm_card",
			cardOpen: "dshsm_cardOpen",
			cardDisabled: "dshsm_cardDisabled",
			cardHeader: "dshsm_cardHeader",
			headText: "dshsm_headText",
			name: "dshsm_name",
			desc: "dshsm_desc",
			trailing: "dshsm_trailing",
			badge: "dshsm_badge",
			badgeUserOnly: "dshsm_badgeUserOnly",
			badgeWarn: "dshsm_badgeWarn",
			chevron: "dshsm_chevron",
			controls: "dshsm_controls",
			danger: "dshsm_danger",
			state: "dshsm_state",
			stateOff: "dshsm_stateOff",
			confirm: "dshsm_confirm",
			notice: "dshsm_notice",
			noticeError: "dshsm_noticeError",
			noticeOk: "dshsm_noticeOk",
			body: "dshsm_body",
			field: "dshsm_field",
			mono: "dshsm_mono",
		};
		//#endregion

		//#region locales
		/** Simplified Chinese dictionary (the key-set source of truth). */
		const zh = {
			nav: "技能",
			heading: "技能",
			intro: "管理当前 DSH 已安装的技能（Skill）：查询、禁用/启用、卸载。安装与升级请在对话中使用 /skill 命令。",
			loading: "正在读取技能…",
			error: "暂时无法读取技能。",
			retry: "重试",
			empty: "暂无技能。",
			emptyFiltered: "没有匹配的技能。",
			searchPlaceholder: "搜索名称或描述…",
			badgeModel: "模型可调用",
			badgeUserOnly: "仅用户",
			badgeDisabled: "已禁用",
			badgeUntracked: "未入账",
			badgeInvalid: "格式非法",
			badgeExternal: "其他根",
			badgeSymlink: "符号链接（已跟随）",
			badgeBrokenSymlink: "链接失效",
			notes: "备注",
			notManaged: "由其他技能根提供，本页只读（不在 ~/.dsh/skills 内）",
			catalogWarning: "注意：技能目录查询失败，列表可能不完整",
			runtimeWarning: "注意：当前 dsh 版本线未经验证，管理动作请先备份",
			enable: "启用",
			disable: "禁用",
			remove: "删除",
			adopt: "收编",
			migrate: "迁移",
			notMigratable: "不可迁移（由 dsh 内置或其他非本地根提供）",
			confirmMigrate: "确认迁入受管根？迁移后即可禁用或卸载。",
			confirmRemove: "确认删除该技能？将保留备份副本。",
			confirm: "确认",
			cancel: "取消",
			whenToUse: "适用场景",
			permission: "调用权限",
			permissionModel: "对话中模型可自动加载",
			permissionUserOnly: "仅用户通过 /名称 手动调用",
			origin: "来源",
			state: "状态",
			path: "位置",
			stateEnabled: "已启用",
			stateDisabled: "已禁用",
			stateMissing: "文件缺失",
			working: "处理中…",
			progressRunning: "正在安装技能",
			progressDone: "安装完成",
			progressFailed: "安装失败",
			progressDismiss: "关闭",
			progressPhaseStart: "准备中",
			progressPhaseResolve: "解析来源",
			progressPhaseFetch: "获取来源",
			progressPhaseValidate: "校验技能",
			progressPhaseCheck: "检查已装版本",
			progressPhaseBackup: "备份旧版本",
			progressPhasePlace: "写入技能根",
			progressPhaseManifest: "记录账本",
			progressPhaseDone: "完成",
			progressPhaseFailed: "失败",
			progressCommandDone: "命令结果",
			progressCommandFailed: "命令失败",
		};
		/** English dictionary, checked complete against the zh key set. */
		const en = {
			nav: "Skills",
			heading: "Skills",
			intro:
				"Manage the skills installed in this DSH deployment: search, disable/enable, remove. Installing and updating stays in the /skill command.",
			loading: "Reading skills…",
			error: "Skills are temporarily unavailable.",
			retry: "Retry",
			empty: "No skills installed.",
			emptyFiltered: "No skill matches this search.",
			searchPlaceholder: "Search name or description…",
			badgeModel: "Model-invocable",
			badgeUserOnly: "User-only",
			badgeDisabled: "Disabled",
			badgeUntracked: "Untracked",
			badgeInvalid: "Invalid",
			badgeExternal: "Other root",
			badgeSymlink: "Symlink (followed)",
			badgeBrokenSymlink: "Broken link",
			notes: "Notes",
			notManaged: "Published from another skill root — read-only here (outside ~/.dsh/skills)",
			catalogWarning: "Note: the skill catalog query failed, so this list may be incomplete",
			runtimeWarning: "Note: this dsh release line is unverified — back up before managing skills",
			enable: "Enable",
			disable: "Disable",
			remove: "Remove",
			adopt: "Adopt",
			migrate: "Migrate",
			notMigratable: "Not migratable (bundled or another non-local root)",
			confirmMigrate: "Move this skill into the managed root? It becomes disableable and removable after the move.",
			confirmRemove: "Remove this skill? A backup copy is kept.",
			confirm: "Confirm",
			cancel: "Cancel",
			whenToUse: "When to use",
			permission: "Invocation",
			permissionModel: "The model may load it automatically",
			permissionUserOnly: "Invoke manually with /name",
			origin: "Source",
			state: "State",
			path: "Location",
			stateEnabled: "Enabled",
			stateDisabled: "Disabled",
			stateMissing: "Files missing",
			working: "Working…",
			progressRunning: "Installing skill",
			progressDone: "Install finished",
			progressFailed: "Install failed",
			progressDismiss: "Dismiss",
			progressPhaseStart: "Preparing",
			progressPhaseResolve: "Resolving source",
			progressPhaseFetch: "Fetching source",
			progressPhaseValidate: "Validating skill",
			progressPhaseCheck: "Checking installed version",
			progressPhaseBackup: "Backing up the old version",
			progressPhasePlace: "Writing to the skill root",
			progressPhaseManifest: "Recording the ledger",
			progressPhaseDone: "Done",
			progressPhaseFailed: "Failed",
			progressCommandDone: "Command result",
			progressCommandFailed: "Command failed",
		};
		//#endregion

		//#region wire
		/** Absolute URL for one manager route, honouring a reverse-proxy base path. */
		function api(path) {
			return new URL(`${ROUTE}${path}`, document.baseURI).toString();
		}

		/** One JSON request against the manager's local routes. */
		async function request(path, options = {}) {
			const response = await fetch(api(path), {
				method: options.method ?? "GET",
				headers: options.body === undefined ? undefined : { "content-type": "application/json" },
				body: options.body === undefined ? undefined : JSON.stringify(options.body),
				cache: "no-store",
			});
			let payload;
			try {
				payload = await response.json();
			} catch {
				payload = undefined;
			}
			if (!response.ok || payload?.ok === false) {
				throw new Error(payload?.error ?? `HTTP ${response.status}`);
			}
			return payload;
		}
		//#endregion

		//#region view
		/** The Skills management section: list, search, enable/disable, remove. */
		function SkillsSection({ t }) {
			const [state, setState] = react.useState({ status: "loading", rows: [] });
			const [query, setQuery] = react.useState("");
			const [catalogNotice, setCatalogNotice] = react.useState(null);
			const [runtimeNotice, setRuntimeNotice] = react.useState(null);
			const [expanded, setExpanded] = react.useState(() => new Set());
			const [busy, setBusy] = react.useState(null);
			const [notice, setNotice] = react.useState(null);
			const [confirming, setConfirming] = react.useState(null);
			const [confirmingMigrate, setConfirmingMigrate] = react.useState(null);
			const [reload, setReload] = react.useState(0);

			react.useEffect(() => {
				let current = true;
				setState((previous) => ({ status: "loading", rows: previous.rows }));
				request("/list").then(
					(payload) => {
						if (!current) return;
						setState({ status: payload.rows.length === 0 ? "empty" : "ready", rows: payload.rows });
						// A failed catalog query means the deployment's own registry could not be
						// read: foreign roots are still listed (the host enumerates them itself),
						// but a project-root or bundled skill may be missing — say so explicitly.
						setCatalogNotice(typeof payload.catalogError === "string" ? payload.catalogError : null);
						// The dsh release line this host runs on. The peer range deliberately
						// covers the whole 0.x line, so an untested runtime now *loads* instead of
						// silently disappearing — which makes saying so the page's job.
						setRuntimeNotice(payload.runtime?.verified === false ? payload.runtime.line ?? "unverified" : null);
					},
					() => {
						if (current) setState({ status: "error", rows: [] });
					},
				);
				return () => {
					current = false;
				};
			}, [reload]);

			const run = async (name, action, ok) => {
				setBusy(name);
				setNotice(null);
				try {
					const result = await action();
					setNotice({ kind: "ok", text: ok(result) });
					setConfirming(null);
					setReload((value) => value + 1);
				} catch (error) {
					setNotice({ kind: "error", text: error.message });
				} finally {
					setBusy(null);
				}
			};

			const toggle = (row, next) =>
				run(
					row.name,
					() => request("/set-enabled", { method: "POST", body: { name: row.name, enabled: next } }),
					(result) =>
						next
							? `${row.name}: ${t("stateEnabled")} — ${result.changed === false ? "no change" : "下一轮对话起生效"}`
							: `${row.name}: ${t("stateDisabled")} — 下一轮对话起生效`,
				);

			const remove = (row) =>
				run(
					row.name,
					() => request("/remove", { method: "POST", body: { name: row.name } }),
					(result) => `${row.name}: ${t("remove")} ✓ ${result.backupPath ?? ""}`,
				);

			const adopt = (row) =>
				run(
					row.name,
					() => request("/adopt", { method: "POST", body: { name: row.name } }),
					(result) => `${row.name}: ${t("adopt")} ✓ ${result.source ?? "local"}`,
				);

			const migrate = (row) =>
				run(
					row.name,
					() => request("/migrate", { method: "POST", body: { name: row.name } }),
					(result) => `${row.name}: ${t("migrate")} ✓ ${result.to ?? ""}`,
				);

			const filter = query.trim().toLowerCase();
			const rows =
				state.status === "ready" && filter !== ""
					? state.rows.filter(
							(row) =>
								row.name.toLowerCase().includes(filter) ||
								String(row.description ?? "").toLowerCase().includes(filter),
						)
					: state.rows;

			const badge = (row) => {
				const marks = [];
				if (!row.managed) marks.push(jsx("span", { className: `${styles.badge} ${styles.badgeWarn}`, children: t("badgeExternal") }, "external"));
				if (row.state === "disabled") marks.push(jsx("span", { className: `${styles.badge} ${styles.badgeWarn}`, children: t("badgeDisabled") }, "disabled"));
				if (row.managed && !row.tracked) marks.push(jsx("span", { className: `${styles.badge} ${styles.badgeWarn}`, children: t("badgeUntracked") }, "untracked"));
				if (!row.valid) marks.push(jsx("span", { className: `${styles.badge} ${styles.badgeWarn}`, children: t("badgeInvalid") }, "invalid"));
				if (row.brokenSymlink === true)
					marks.push(jsx("span", { className: `${styles.badge} ${styles.badgeWarn}`, children: t("badgeBrokenSymlink") }, "broken-symlink"));
				else if (row.symlink === true) marks.push(jsx("span", { className: styles.badge, children: t("badgeSymlink") }, "symlink"));
				marks.push(
					jsx(
						"span",
						{
							className: row.invocation?.modelInvocable ? styles.badge : `${styles.badge} ${styles.badgeUserOnly}`,
							children: row.invocation?.modelInvocable ? t("badgeModel") : t("badgeUserOnly"),
						},
						"invocation",
					),
				);
				return marks;
			};

			const Chevron = (props) =>
				primitives?.IconChevronDownOutlineRegular !== undefined
					? jsx(primitives.IconChevronDownOutlineRegular, props)
					: jsx("span", { className: styles.chevron, "aria-hidden": "true", children: "▾" });

			return jsxs("div", {
				className: styles.section,
				"aria-busy": state.status === "loading" ? "true" : undefined,
				children: [
					jsx("h2", { className: styles.heading, children: t("heading") }),
					jsx("p", { className: styles.intro, children: t("intro") }),
					state.status === "loading"
						? jsx("p", { className: styles.status, children: t("loading") })
						: null,
					state.status === "error"
						? jsxs("div", {
								className: styles.failure,
								children: [
									jsx("p", { role: "alert", children: t("error") }),
									jsx("button", {
										type: "button",
										onClick: () => setReload((value) => value + 1),
										children: t("retry"),
									}),
								],
							})
						: null,
					notice !== null
						? jsx("p", {
								className: `${styles.notice} ${notice.kind === "error" ? styles.noticeError : styles.noticeOk}`,
								role: notice.kind === "error" ? "alert" : "status",
								children: notice.text,
							})
						: null,
					catalogNotice !== null
						? jsx("p", {
								className: `${styles.notice} ${styles.noticeError}`,
								role: "status",
								children: `${t("catalogWarning")}: ${catalogNotice}`,
							})
						: null,
					runtimeNotice !== null
						? jsx("p", {
								className: `${styles.notice} ${styles.noticeError}`,
								role: "status",
								children: `${t("runtimeWarning")}: ${runtimeNotice}`,
							})
						: null,
					state.status === "empty"
						? jsx("p", { className: styles.status, children: t("empty") })
						: null,
					state.status === "ready"
						? jsxs("div", {
								className: styles.toolbar,
								children: [
									jsx("input", {
										className: styles.search,
										type: "search",
										value: query,
										placeholder: t("searchPlaceholder"),
										"aria-label": t("searchPlaceholder"),
										onChange: (event) => setQuery(event.target.value),
									}),
									jsx("span", {
										className: styles.count,
										children: `${rows.length}/${state.rows.length}`,
									}),
								],
							})
						: null,
					state.status === "ready" && rows.length === 0
						? jsx("p", { className: styles.status, children: t("emptyFiltered") })
						: null,
					state.status === "ready" && rows.length > 0
						? jsx("ul", {
								className: styles.cards,
								children: rows.map((row) => {
									const open = expanded.has(row.name);
									const detailId = `dshsm-details-${row.name}`;
									const pending = busy === row.name;
									const enabled = row.state === "enabled";
									return jsxs(
										"li",
										{
											className: [
												styles.card,
												open ? styles.cardOpen : "",
												enabled ? "" : styles.cardDisabled,
											]
												.filter(Boolean)
												.join(" "),
											"data-skill": row.name,
											children: [
												jsxs("button", {
													className: styles.cardHeader,
													type: "button",
													"aria-expanded": open ? "true" : "false",
													"aria-controls": detailId,
													onClick: () =>
														setExpanded((previous) => {
															const next = new Set(previous);
															if (next.has(row.name)) next.delete(row.name);
															else next.add(row.name);
															return next;
														}),
													children: [
														jsxs("span", {
															className: styles.headText,
															children: [
																jsx("span", { className: styles.name, children: row.name }),
																jsx("span", { className: styles.desc, children: row.description }),
															],
														}),
														jsxs("span", {
															className: styles.trailing,
															children: [...badge(row), jsx(Chevron, { className: styles.chevron, "aria-hidden": "true" })],
														}),
													],
												}),
												jsxs("div", {
													className: styles.controls,
													children: row.managed
														? [
																// The control states the CURRENT state and offers the ACTION as a
																// button. A checkbox labelled with the action reads backwards
																// ("checked + 禁用" looks like "disabled is on"), so the state is
																// rendered as text and the button says what clicking will do.
																jsx("span", {
																	className: enabled ? styles.state : `${styles.state} ${styles.stateOff}`,
																	children: enabled ? t("stateEnabled") : t("stateDisabled"),
																}),
																jsx("button", {
																	type: "button",
																	disabled: pending || row.state === "missing",
																	title: enabled ? `${t("disable")} ${row.name}` : `${t("enable")} ${row.name}`,
																	onClick: () => toggle(row, !enabled),
																	children: enabled ? t("disable") : t("enable"),
																}),
																jsx("button", {
																	type: "button",
																	className: styles.danger,
																	disabled: pending,
																	onClick: () => setConfirming(row.name),
																	children: t("remove"),
																}),
																row.tracked
																	? null
																	: jsx("button", {
																			type: "button",
																			disabled: pending,
																			onClick: () => adopt(row),
																			children: t("adopt"),
																		}),
																pending ? jsx("span", { className: styles.count, children: t("working") }) : null,
															]
														: [
																jsx("span", { className: styles.count, children: t("notManaged") }),
																// A row from another root can only be disabled or removed here
																// after it moves into the managed root. Not every read-only row can
																// move: a bundled provider publishes its skills from its own assets,
																// so offering "migrate" there promises an action that cannot work.
																row.migratable === true
																	? jsx("button", {
																			type: "button",
																			disabled: pending,
																			title: `${t("migrate")} ${row.name}`,
																			onClick: () => setConfirmingMigrate(row.name),
																			children: t("migrate"),
																		})
																	: jsx("span", {
																			className: styles.count,
																			title: row.migrateReason ?? "",
																			children: t("notMigratable"),
																		}),
															],
												}),
												confirmingMigrate === row.name
													? jsxs("div", {
															className: styles.confirm,
															children: [
																jsx("span", { children: t("confirmMigrate") }),
																jsx("button", {
																	type: "button",
																	disabled: pending,
																	onClick: () => migrate(row),
																	children: t("confirm"),
																}),
																jsx("button", {
																	type: "button",
																	onClick: () => setConfirmingMigrate(null),
																	children: t("cancel"),
																}),
															],
														})
													: null,
												confirming === row.name
													? jsxs("div", {
															className: styles.confirm,
															children: [
																jsx("span", { children: t("confirmRemove") }),
																jsx("button", {
																	type: "button",
																	className: styles.danger,
																	disabled: pending,
																	onClick: () => remove(row),
																	children: t("confirm"),
																}),
																jsx("button", {
																	type: "button",
																	onClick: () => setConfirming(null),
																	children: t("cancel"),
																}),
															],
														})
													: null,
												open
													? jsxs("div", {
															className: styles.body,
															id: detailId,
															children: [
																row.whenToUse === undefined
																	? null
																	: jsxs("dl", {
																			className: styles.field,
																			children: [
																				jsx("dt", { children: t("whenToUse") }),
																				jsx("dd", { children: row.whenToUse }),
																			],
																		}),
																jsxs("dl", {
																	className: styles.field,
																	children: [
																		jsx("dt", { children: t("permission") }),
																		jsx("dd", {
																			children: row.invocation?.modelInvocable
																				? t("permissionModel")
																				: t("permissionUserOnly"),
																		}),
																	],
																}),
																jsxs("dl", {
																	className: styles.field,
																	children: [
																		jsx("dt", { children: t("state") }),
																		jsx("dd", {
																			children:
																				row.state === "enabled"
																					? t("stateEnabled")
																					: row.state === "disabled"
																						? t("stateDisabled")
																						: t("stateMissing"),
																		}),
																	],
																}),
																jsxs("dl", {
																	className: styles.field,
																	children: [
																		jsx("dt", { children: t("origin") }),
																		jsx("dd", {
																			className: styles.mono,
																			children: `${row.managed ? (row.source ?? "local") : `root: ${row.providerSource ?? "other"}`}${row.ref ? ` @${String(row.ref).slice(0, 12)}` : ""}${row.form === "flat" ? " (flat)" : ""}`,
																		}),
																	],
																}),
																jsxs("dl", {
																	className: styles.field,
																	children: [
																		jsx("dt", { children: t("path") }),
																		jsx("dd", {
																			className: styles.mono,
																			children: row.path ?? "-",
																		}),
																	],
																}),
																// Diagnostics the row carries (invalid frontmatter, symbolic link,
																// a missing file): shown rather than hidden, so a row that will never
																// reach the catalog explains itself.
																Array.isArray(row.notes) && row.notes.length > 0
																	? jsxs("dl", {
																			className: styles.field,
																			children: [
																				jsx("dt", { children: t("notes") }),
																				jsx("dd", { children: row.notes.join(" ") }),
																			],
																		})
																	: null,
															],
														})
													: null,
											],
										},
										row.name,
									);
								}),
							})
						: null,
				],
			});
		}
		//#endregion

		/** Required client services: the settings-section slot ledger and dictionaries. */
		const inject = ["slots", "locale"];

		/**
		 * Result card for a `/skill …` execution, registered into dsh's command card slot.
		 *
		 * dsh's generic card renders the outcome as ONE line and truncates it with `…`,
		 * which hides exactly what a manager reports: the skill list, the doctor summary,
		 * or an error carrying the reason. This card shows the whole text in a scrollable
		 * monospace block and starts open whenever the result has more than one line.
		 * @param props - `node` is the command node (`outcome` null while running).
		 * @returns the card element.
		 */
		function SkillCommandCard({ node }) {
			const outcome = node?.outcome ?? null;
			const running = outcome === null;
			const failed = outcome !== null && outcome.kind === "error";
			const text = typeof outcome?.text === "string" ? outcome.text : "";
			const lines = text === "" ? 0 : text.split("\n").length;
			// `null` means "no manual choice yet". The card is mounted while the command is
			// still running (outcome === null, lines === 0), so freezing the initial `false`
			// from useState would keep a finished multi-line result collapsed forever.
			const [manual, setManual] = react.useState(null);
			const open = manual ?? lines > 1;
			const toggle = () => setManual(!open);
			const summary = running ? "running…" : failed ? "failed" : `${lines} 行结果`;
			return jsxs("div", {
				className: "dshsm_cmd",
				"data-state": running ? "running" : failed ? "error" : "ok",
				children: [
					jsxs("div", {
						className: "dshsm_cmdHead",
						role: "button",
						tabIndex: 0,
						"aria-expanded": open && text !== "",
						onClick: toggle,
						onKeyDown: (event) => {
							if (event.key === "Enter" || event.key === " ") {
								event.preventDefault();
								toggle();
							}
						},
						children: [
							jsx("span", { className: "dshsm_cmdTitle", children: "/skill" }),
							jsx("span", { className: "dshsm_cmdSummary", children: summary }),
						],
					}),
					open && text !== "" ? jsx("pre", { className: "dshsm_cmdBody", children: text }) : null,
				],
			});
		}

		/** Phase keys reported by the host, mapped to dictionary keys. */
		const PHASE_LABEL = {
			start: "progressPhaseStart",
			resolve: "progressPhaseResolve",
			fetch: "progressPhaseFetch",
			validate: "progressPhaseValidate",
			check: "progressPhaseCheck",
			backup: "progressPhaseBackup",
			place: "progressPhasePlace",
			manifest: "progressPhaseManifest",
			done: "progressPhaseDone",
			failed: "progressPhaseFailed",
		};

		/**
		 * Global progress + result overlay for skill operations.
		 *
		 * Why not the chat command card: that card lives in `conversation.chat.commandview`,
		 * which only exists inside a rendered chat. On the home page (blank session) a
		 * `/skill install` therefore ran with NO feedback at all — no spinner, no phase, no
		 * result — until the chat appeared. This overlay registers into the root-scoped
		 * `shell.overlay` list, which the app frame renders on every page, and polls the
		 * plugin's own `/dsh-skills/progress` route (the host records each phase there).
		 *
		 * Polling is cheap (local GET, in-memory answer): 400 ms while an operation runs,
		 * 2 s while idle. A successful result hides itself after 8 s; a failure stays until
		 * dismissed, because an error the user never saw is the same as no error.
		 * @param props - `t` from the plugin locale namespace.
		 * @returns the overlay element, or null when there is nothing to show.
		 */
		function SkillProgressOverlay({ t }) {
			const [progress, setProgress] = react.useState(null);
			const [dismissed, setDismissed] = react.useState(0);
			const timer = react.useRef(null);
			// Where the card sits: ABOVE the composer, with its LEFT EDGE on the chat content
			// column. Both anchors have to be measured — the host publishes composer and column
			// geometry only inside the conversation subtree (`--dsh-chat-content-width` lives on
			// the conversation body), and a root-level overlay cannot inherit those values.
			// The chat column is centered inside the scroll area with that max-width, so its left
			// edge is `scroll.left + (scroll.width - contentWidth) / 2`.
			const [seat, setSeat] = react.useState({ left: "50%", bottom: 140 });

			react.useEffect(() => {
				if (typeof document === "undefined" || typeof window === "undefined") return undefined;
				let composer = null;
				let scroll = null;
				let observer = null;
				const measure = () => {
					composer = composer ?? document.querySelector('[data-conversation-region="composer"]');
					scroll = scroll ?? document.querySelector("[data-conversation-scroll]");
					const composerRect =
						composer !== null && typeof composer.getBoundingClientRect === "function"
							? composer.getBoundingClientRect()
							: null;
					const bottom = composerRect === null ? 140 : Math.round(window.innerHeight - composerRect.top + 12);

					let left = "50%";
					const scrollRect =
						scroll !== null && typeof scroll.getBoundingClientRect === "function"
							? scroll.getBoundingClientRect()
							: null;
					if (scrollRect !== null && scrollRect.width > 0) {
						// Inherited custom property: this is the width the chat column is capped to.
						const raw = window.getComputedStyle(scroll).getPropertyValue("--dsh-chat-content-width");
						const contentWidth = Number.parseFloat(raw);
						const columnWidth =
							Number.isFinite(contentWidth) && contentWidth > 0
								? Math.min(contentWidth, scrollRect.width)
								: scrollRect.width;
						left = Math.round(scrollRect.left + (scrollRect.width - columnWidth) / 2);
					}
					setSeat({
						left: typeof left === "number" && left > 0 ? left : "50%",
						bottom: Number.isFinite(bottom) && bottom > 0 ? bottom : 140,
					});
				};
				measure();
				window.addEventListener("resize", measure);
				if (typeof ResizeObserver === "function") {
					observer = new ResizeObserver(measure);
					if (composer !== null) observer.observe(composer);
				}
				return () => {
					window.removeEventListener("resize", measure);
					observer?.disconnect?.();
				};
			}, []);

			react.useEffect(() => {
				let alive = true;
				const tick = async () => {
					// Idle polling at 1 s: a 2 s first tick could miss the start of a short install
					// entirely (the overlay would only appear once it had already finished).
					let delay = 1000;
					try {
						const response = await fetch(api("/progress"), { cache: "no-store" });
						if (response.ok) {
							const payload = await response.json();
							if (!alive) return;
							setProgress(payload);
							delay = payload?.running === true ? 400 : 1000;
						}
					} catch {
						/* the host may be restarting; the next tick retries */
					}
					if (alive) timer.current = setTimeout(tick, delay);
				};
				tick();
				return () => {
					alive = false;
					if (timer.current !== null) clearTimeout(timer.current);
				};
			}, []);

			const seq = typeof progress?.seq === "number" ? progress.seq : 0;
			const running = progress?.running === true;
			const failed = progress !== null && running === false && progress.ok === false;
			const finishedOk = progress !== null && running === false && progress.ok === true;
			// A settled `/skill` result (`kind: "command"`) is not an operation with phases:
			// it is the answer itself, and the home page has nowhere else to show it.
			const isCommand = progress?.kind === "command";

			react.useEffect(() => {
				if (!finishedOk) return undefined;
				// A command result is content (a 22-skill list), so give it time to be read —
				// but not forever, because in a live session the chat command card already
				// shows the same text and a lingering duplicate would be noise.
				const id = setTimeout(() => setDismissed(seq), isCommand ? 30000 : 8000);
				return () => clearTimeout(id);
			}, [seq, finishedOk, isCommand]);

			// Idle responses carry a sequence number but neither `running` nor `done`; only a
			// real record may draw a card, or a reload would replay an expired record.
			const hasRecord = progress !== null && (progress.running === true || progress.done === true);
			if (!hasRecord || seq === 0 || dismissed === seq) return null;

			const phaseKey = PHASE_LABEL[progress.phase] ?? "progressPhaseStart";
			const seconds = Math.max(0, Math.round((Date.now() - Number(progress.startedAt ?? Date.now())) / 1000));
			const detail = typeof progress.detail === "string" && progress.detail !== "" ? progress.detail : "";
			const title = running
				? t("progressRunning")
				: isCommand
					? failed
						? t("progressCommandFailed")
						: t("progressCommandDone")
					: failed
						? t("progressFailed")
						: t("progressDone");
			const commandLine = isCommand ? `/skill${detail === "" ? "" : ` ${detail}`}` : `${t(phaseKey)}${detail === "" ? "" : ` · ${detail}`}`;
			return jsxs("div", {
				className: isCommand ? "dshsm_progress dshsm_progressCommand" : "dshsm_progress",
				style: {
					left: typeof seat.left === "number" ? `${seat.left}px` : seat.left,
					bottom: `${seat.bottom}px`,
					// Measured means "left edge on the column", so the centering transform must go.
					transform: typeof seat.left === "number" ? "none" : "translateX(-50%)",
				},
				"data-state": running ? "running" : failed ? "error" : "ok",
				"data-kind": isCommand ? "command" : "operation",
				role: "status",
				"aria-live": "polite",
				children: [
					jsxs("div", {
						className: "dshsm_progressHead",
						children: [
							jsx("span", { className: "dshsm_progressTitle", children: title }),
							running ? jsx("span", { className: "dshsm_progressTime", children: `${seconds}s` }) : null,
							!running
								? jsx("button", {
										className: "dshsm_progressClose",
										type: "button",
										title: t("progressDismiss"),
										"aria-label": t("progressDismiss"),
										onClick: () => setDismissed(seq),
										children: "×",
									})
								: null,
						],
					}),
					running ? jsx("div", { className: "dshsm_progressBar" }) : null,
					jsx("div", { className: "dshsm_progressPhase", children: commandLine }),
					progress.message !== null && progress.message !== undefined && progress.message !== ""
						? isCommand
							? jsx("pre", { className: "dshsm_progressBody", children: progress.message })
							: jsx("div", { className: "dshsm_progressMessage", children: progress.message })
						: null,
				],
			});
		}

		/** Left-rail glyph: the host's own skills icon when the primitives seed ships it. */
		const SkillsIcon = (props) => {
			const size =
				props !== null && typeof props === "object" && typeof props.size === "number" && props.size > 0
					? props.size
					: 18;
			if (primitives?.IconSkillOutlineMedium !== undefined) {
				return jsx(primitives.IconSkillOutlineMedium, { ...(props ?? {}), size });
			}
			// Fallback: three stacked planes — a collection of skills.
			return jsx("svg", {
				width: size,
				height: size,
				viewBox: "0 0 24 24",
				fill: "none",
				"aria-hidden": "true",
				focusable: "false",
				children: [
					jsx("path", { key: "a", d: "M12 3.6 20 8l-8 4.4L4 8l8-4.4Z", stroke: "currentColor", strokeWidth: "1.5", strokeLinejoin: "round" }),
					jsx("path", { key: "b", d: "M4 12.2 12 16.6 20 12.2", stroke: "currentColor", strokeWidth: "1.5", strokeLinecap: "round", strokeLinejoin: "round" }),
					jsx("path", { key: "c", d: "M4 16.2 12 20.6 20 16.2", stroke: "currentColor", strokeWidth: "1.5", strokeLinecap: "round", strokeLinejoin: "round" }),
				],
			});
		};

		/**
		 * The rail page: the section the Settings shell used to host, unchanged,
		 * inside the page frame the other sidebar pages use (centred, scrollable).
		 */
		function SkillsPage({ t }) {
			return jsx("div", { className: styles.page, children: jsx(SkillsSection, { t }) });
		}

		/**
		 * Client plugin body: register the Skills page in the main slot and its row in
		 * the left sidebar, right under the plugins row.
		 *
		 * Sidebar order is `order` ascending, then registration order for a tie. The plugins
		 * row is 0 and the service dashboard is 1, so `order: 1` here TIES with the dashboard
		 * and loses to it on registration order (the dashboard's bundle is registered first) —
		 * which put Skills below the dashboard. 0.5 places it deterministically between them:
		 * plugins → skills → service dashboard.
		 * @param ctx - client root context.
		 */
		function apply(ctx) {
			ctx.effect(() => ctx.locale.register(NS, { zh, en }), "dsh-skill-manager: dictionaries");
			const t = ctx.locale.bind(NS);
			ctx.slots.inject("main", function* () {
				yield ctx.slots.register(
					{ name: "main", key: PANEL_ID, locale: NS, inject: () => ({ t }) },
					SkillsPage,
				);
			});
			ctx.slots.inject("sidebar.panellist", () =>
				ctx.slots.register(
					{ name: "sidebar.panellist", id: PANEL_ID, order: 0.5, label: () => t("nav"), locale: NS },
					SkillsIcon,
				),
			);
			// The command card is a dsh-owned child slot. If a future dsh drops it, the
			// page must still load — so the failure is contained and logged.
			try {
				ctx.slots.inject("conversation.chat.commandview", () =>
					ctx.slots.register({ name: "conversation.chat.commandview", key: "skill", locale: NS }, SkillCommandCard),
				);
			} catch (error) {
				ctx.logger?.warn?.("dsh-skill-manager: command result card slot unavailable", error);
			}
			// Root-scoped overlay: the app frame renders `shell.overlay` on every page, so
			// install progress is visible from the home page too, where no chat node exists.
			// Contained like the card above: a missing slot must not take the page down.
			try {
				ctx.slots.inject("shell.overlay", () =>
					ctx.slots.register(
						{ name: "shell.overlay", id: "dsh-skill-manager-progress", order: 60, locale: NS },
						SkillProgressOverlay,
					),
				);
			} catch (error) {
				ctx.logger?.warn?.("dsh-skill-manager: progress overlay slot unavailable", error);
			}
		}

		exports.NS = NS;
		exports.apply = apply;
		exports.inject = inject;
		return module.exports;
	},
});
