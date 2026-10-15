/**
 * Mode Manager Extension — wiring (commands, Alt+M shortcut, --start-mode,
 * session hooks, prompt section).
 *
 * Modes, modes.json format, persistence and the pi.events contract
 * (mode-manager:changed / mode-manager:request) are documented in README.md.
 */

import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { DynamicBorder } from "@earendil-works/pi-coding-agent";
import { Container, Key, type SelectItem, SelectList, Text } from "@earendil-works/pi-tui";
import { BUILTIN_MODES, describeMode, loadModes, type Mode, type ModeConfig, modeInstructions } from "./config";
import { MODE_CHANGED_CHANNEL, MODE_REQUEST_CHANNEL, MODE_STATUS_KEY, type ModeState } from "./events";
import { PLANNOTATOR_PHASE_TOOLS, type PlanModeAction, type PlannotatorPhase, requestPlanMode } from "./plannotator";
import {
	ENTRY_TYPE,
	isUnrestricted,
	type ModeEntryData,
	modeCallableTools,
	partitionAllowlist,
	readBranchModeState,
	resolveSavedTools,
	unrestrictedRestoreSet,
	withoutPhaseTools,
} from "./state";

/** Plannotator's plan-mode command: present iff plannotator is loaded. */
const PLANNOTATOR_COMMAND = "plannotator-plan-mode";
const DEFAULT_MODE = "yolo";
/** System prompt section key (must match /^[a-z][a-z0-9_-]*$/). */
const PROMPT_SECTION = "mode_instructions";
const CYCLE_SHORTCUT = Key.alt("m");
/** session_start reasons that honour --start-mode (see the session_start handler). */
const START_MODE_REASONS: ReadonlySet<string> = new Set(["startup", "new"]);

/** Entries on the current branch (root → current leaf), or [] if unavailable. */
function branchEntries(ctx: ExtensionContext): Array<{ type: string; customType?: string; data?: unknown }> {
	try {
		// getEntries() would also see entries recorded on abandoned branches.
		return ctx.sessionManager.getBranch();
	} catch {
		return [];
	}
}

export default function modeManagerExtension(pi: ExtensionAPI): void {
	let modes: ModeConfig = {};
	let activeMode: string = DEFAULT_MODE;
	/** Plannotator's phase as of its last answer (undefined: unknown/absent). */
	let plannotatorPhase: PlannotatorPhase | undefined;
	/**
	 * Active tool set captured before the first restriction, restored by
	 * unrestricted modes. Persisted with every mode entry so resume, /reload
	 * and tree navigation rebuild it instead of snapshotting an already
	 * restricted set.
	 */
	let savedTools: string[] | undefined;

	/**
	 * Own-property lookup: names come from the session file, /mode arguments
	 * and --start-mode, and must never resolve to inherited properties
	 * ("toString", "constructor", "__proto__").
	 */
	function getMode(name: string): Mode | undefined {
		return Object.hasOwn(modes, name) ? modes[name] : undefined;
	}

	function allToolNames(): string[] {
		return pi.getAllTools().map((tool) => tool.name);
	}

	/**
	 * Fallback "unrestricted" set when nothing was recorded: the registered
	 * tools declared to the model (`direct` exposure). Codemode, tool_search
	 * and hidden/deferred tools are activated by their own extensions, not
	 * by a mode restore.
	 */
	function directToolNames(): string[] {
		return pi
			.getAllTools()
			.filter((tool) => tool.exposure === "direct")
			.map((tool) => tool.name);
	}

	// NOTE: named "start-mode", not "mode": --mode is a built-in pi flag
	// (output format text|json|rpc) and built-ins shadow extension flags.
	pi.registerFlag("start-mode", {
		description: "Mode to start in (see /mode). Modes come from modes.json; default: yolo",
		type: "string",
	});

	// ── Status pill ──────────────────────────────────────────────────────

	function statusText(ctx: ExtensionContext): string {
		const theme = ctx.ui.theme;
		const color =
			activeMode === "yolo"
				? "error"
				: activeMode === "plan"
					? "accent"
					: activeMode === "careful"
						? "success"
						: "accent";
		return theme.fg(color, `Ⓜ ${activeMode}`);
	}

	function modeState(): ModeState {
		return {
			mode: activeMode,
			plannotator: getMode(activeMode)?.plannotator === true,
			...(plannotatorPhase !== undefined ? { plannotatorPhase } : {}),
		};
	}

	/** Publish the mode state for other extensions (e.g. the powerline footer). */
	function publishState(): void {
		pi.events.emit(MODE_CHANGED_CHANNEL, modeState());
	}

	/**
	 * Status text for pi's built-in footer (fallback for consumers that do not
	 * listen on MODE_CHANGED_CHANNEL), plus the state event.
	 */
	function updateStatus(ctx: ExtensionContext): void {
		ctx.ui.setStatus(MODE_STATUS_KEY, statusText(ctx));
		publishState();
	}

	pi.events.on(MODE_REQUEST_CHANNEL, (data) => {
		const request = data as { action?: unknown; respond?: unknown } | null;
		if (request?.action !== "status" || typeof request.respond !== "function") return;
		try {
			request.respond({ status: "handled", result: modeState() });
		} catch {
			// The requester's instance was replaced (stale ctx); nothing to answer.
		}
	});

	// ── Plannotator integration ──────────────────────────────────────────

	function plannotatorInstalled(): boolean {
		return pi.getCommands().some((cmd) => cmd.name === PLANNOTATOR_COMMAND);
	}


	/**
	 * Plannotator requests run one at a time, in order: a deferred session
	 * sync and a user mode switch must not interleave their enter/exit.
	 */
	let plannotatorQueue: Promise<unknown> = Promise.resolve();
	function enqueue<T>(task: () => Promise<T>): Promise<T> {
		const run = plannotatorQueue.then(task, task);
		plannotatorQueue = run.catch(() => undefined);
		return run;
	}

	/**
	 * One plan-mode request over pi's event bus. Returns the phase, or
	 * undefined (with a warning when `name` is given) if plannotator is not
	 * loaded or did not answer.
	 */
	async function planMode(action: PlanModeAction, ctx: ExtensionContext, name?: string): Promise<PlannotatorPhase | undefined> {
		if (!plannotatorInstalled()) return undefined;
		const outcome = await requestPlanMode(pi.events, action);
		if (outcome.status === "handled") {
			if (outcome.phase !== plannotatorPhase) {
				plannotatorPhase = outcome.phase;
				publishState();
			}
			return outcome.phase;
		}
		if (name !== undefined) {
			const reason = outcome.status === "absent" ? "no answer" : (outcome.error ?? outcome.status);
			ctx.ui.notify(`Mode "${name}": plannotator plan mode ${action} failed (${reason}).`, "warning");
		}
		return undefined;
	}

	/**
	 * Enter plannotator planning. Idempotent: a no-op while already planning,
	 * and never cancels the execution of an approved plan.
	 */
	async function enterPlannotatorPlanning(name: string, ctx: ExtensionContext): Promise<void> {
		if (!plannotatorInstalled()) {
			ctx.ui.notify(
				`Mode "${name}": plannotator not installed (npm:@plannotator/pi-extension).`,
				"warning",
			);
			return;
		}
		const phase = await planMode("enter", ctx, name);
		if (phase === "executing") {
			ctx.ui.notify(`Mode "${name}": plannotator is executing a plan; not re-entering planning.`, "warning");
		}
	}

	/**
	 * Leave plannotator planning (plannotator restores its pre-planning tool
	 * set). Only planning is left: an approved plan keeps executing.
	 */
	async function exitPlannotatorPlanning(ctx: ExtensionContext): Promise<void> {
		if ((await planMode("status", ctx)) === "planning") await planMode("exit", ctx, activeMode);
	}

	/**
	 * Bring plannotator in line with the active mode once every session_start
	 * / session_tree handler has run: plannotator only accepts requests after
	 * its own session_start, and re-derives its phase from the branch in its
	 * own session_tree, both of which run after ours. Enter for plannotator
	 * modes; with `exit`, leave planning for other modes and re-apply their
	 * allowlist over the set plannotator restored.
	 */
	function deferPlannotatorSync(ctx: ExtensionContext, options: { exit: boolean }): void {
		if (!plannotatorInstalled()) return;
		void enqueue(async () => {
			await new Promise((resolve) => setTimeout(resolve, 0));
			try {
				const mode = getMode(activeMode);
				if (!mode) return;
				if (mode.plannotator) {
					await enterPlannotatorPlanning(activeMode, ctx);
				} else if (options.exit && (await planMode("status", ctx)) === "planning") {
					await planMode("exit", ctx, activeMode);
					if (Array.isArray(mode.tools)) setAllowlist(activeMode, mode.tools, ctx);
				}
			} catch {
				// The session was replaced while waiting (stale ctx): the new
				// session runs its own sync.
			}
		});
	}

	// ── Mode application ─────────────────────────────────────────────────

	function applyToolAllowlist(name: string, mode: Mode, ctx: ExtensionContext): void {
		if (!Array.isArray(mode.tools)) {
			if (mode.plannotator) {
				// Plan mode has no tool scope of its own: leave the active set
				// untouched so plannotator composes its scope on whatever is
				// currently active. Keep savedTools intact for a later restore
				// (e.g. careful → plan → yolo still returns the pre-restriction
				// set).
				return;
			}
			// Truly unrestricted mode: restore the snapshot taken before
			// restricting.
			if (savedTools !== undefined) {
				pi.setActiveTools(withoutPhaseTools(savedTools));
				savedTools = undefined;
			}
			return;
		}

		// First restriction in this session: snapshot the current (unrestricted) set.
		// Plannotator's phase tools are plannotator's to add and remove.
		if (savedTools === undefined) {
			savedTools = withoutPhaseTools(pi.getActiveTools());
		}
		setAllowlist(name, mode.tools, ctx);
	}

	function setAllowlist(name: string, allowlist: string[], ctx: ExtensionContext): void {
		const { valid, unknown } = partitionAllowlist(allowlist, allToolNames());
		if (unknown.length > 0) {
			ctx.ui.notify(`Mode "${name}": unknown tools ignored: ${unknown.join(", ")}`, "warning");
		}
		pi.setActiveTools(valid);
	}

	function recordMode(name: string, mode: Mode): void {
		const data: ModeEntryData = { mode: name, savedTools: savedTools ?? null };
		// pi restores the last run's loadout on resume and /tree, which may
		// predate this switch: record the unrestricted set so the restore can
		// put it back.
		if (isUnrestricted(mode)) data.activeTools = withoutPhaseTools(pi.getActiveTools());
		pi.appendEntry(ENTRY_TYPE, data);
	}

	/**
	 * Rebuild mode, saved tools, active allowlist and status pill from the
	 * last mode entry on the current branch (default mode when none).
	 * Returns the restored mode name. Plannotator is synced separately
	 * (deferPlannotatorSync): it cannot be asked from inside these handlers.
	 */
	function restoreFromBranch(ctx: ExtensionContext, options: { notify: boolean }): string {
		const recorded = readBranchModeState(branchEntries(ctx));
		const recordedMode = recorded.mode !== undefined ? getMode(recorded.mode) : undefined;
		const name = recordedMode && recorded.mode !== undefined ? recorded.mode : DEFAULT_MODE;
		const mode = recordedMode ?? getMode(DEFAULT_MODE) ?? BUILTIN_MODES[DEFAULT_MODE];
		const previousMode = activeMode;
		const previousSaved = savedTools;

		savedTools = resolveSavedTools(mode, recorded.savedTools, directToolNames());
		if (Array.isArray(mode.tools)) {
			setAllowlist(name, mode.tools, ctx);
		} else if (isUnrestricted(mode)) {
			// pi has restored the last run's loadout on this branch, which can
			// still be restricted (switched to this mode without prompting
			// since). Add back the set this mode recorded, a restriction held
			// in memory (tree navigation), or one recorded for a mode that no
			// longer exists.
			const current = pi.getActiveTools();
			const restore = unrestrictedRestoreSet(
				current,
				previousSaved,
				Array.isArray(recorded.savedTools) ? recorded.savedTools : undefined,
				recorded.activeTools,
			);
			if (restore.length !== current.length) pi.setActiveTools(restore);
		}
		activeMode = name;
		updateStatus(ctx);
		if (options.notify && name !== previousMode) ctx.ui.notify(`Mode restored: ${name}`, "info");
		return name;
	}

	/**
	 * Switch modes. Plannotator is driven inline (awaited) unless
	 * `deferPlannotator` is set, which session_start needs: plannotator cannot
	 * answer before its own session_start handler has run.
	 */
	async function applyMode(name: string, ctx: ExtensionContext, options: { deferPlannotator?: boolean } = {}): Promise<void> {
		const mode = getMode(name);
		if (!mode) {
			ctx.ui.notify(`Unknown mode "${name}". Available: ${Object.keys(modes).join(", ")}`, "error");
			return;
		}
		if (name === activeMode) {
			ctx.ui.notify(`Mode "${name}" is already active.`, "info");
			return;
		}

		// Exit the previous mode: if it owned plannotator plan mode and
		// planning is still in progress, leave it first (plannotator restores
		// its base tool set on release, before our allowlist applies).
		const previous = getMode(activeMode);
		const leavePlannotator = previous?.plannotator === true && !mode.plannotator;
		if (leavePlannotator && !options.deferPlannotator) {
			await enqueue(() => exitPlannotatorPlanning(ctx));
		}

		// Apply the new mode's tool allowlist (for plan mode there is none:
		// plannotator composes its scope on whatever is active).
		applyToolAllowlist(name, mode, ctx);

		activeMode = name;
		recordMode(name, mode);
		updateStatus(ctx);
		ctx.ui.notify(`Mode: ${name}${mode.description ? ` — ${mode.description}` : ""}`, "info");

		if (options.deferPlannotator) {
			deferPlannotatorSync(ctx, { exit: leavePlannotator });
		} else if (mode.plannotator) {
			await enqueue(() => enterPlannotatorPlanning(name, ctx));
		}
	}

	function modeOrder(): string[] {
		return Object.keys(modes).sort((a, b) =>
			a === DEFAULT_MODE ? -1 : b === DEFAULT_MODE ? 1 : a.localeCompare(b),
		);
	}

	async function cycleMode(ctx: ExtensionContext): Promise<void> {
		const order = modeOrder();
		const index = order.indexOf(activeMode);
		const next = order[(index === -1 ? 0 : index + 1) % order.length];
		await applyMode(next, ctx);
	}

	// ── Selector UI ──────────────────────────────────────────────────────

	async function showSelector(ctx: ExtensionContext): Promise<void> {
		if (!ctx.hasUI) {
			ctx.ui.notify(`Available modes: ${modeOrder().join(", ")}. Use /mode <name>.`, "info");
			return;
		}

		const items: SelectItem[] = modeOrder().map((name) => ({
			value: name,
			label: name === activeMode ? `${name}  (active)` : name,
			description: describeMode(name, modes[name]),
		}));

		// The custom component needs the terminal UI; RPC clients get the
		// generic select dialog instead.
		if (ctx.mode !== "tui") {
			const labels = items.map((item) => `${item.label} — ${item.description}`);
			const choice = await ctx.ui.select("Select Mode", labels);
			const index = choice === undefined ? -1 : labels.indexOf(choice);
			if (index !== -1) await applyMode(items[index].value, ctx);
			return;
		}

		const result = await ctx.ui.custom<string | null>((tui, theme, _kb, done) => {
			const container = new Container();
			container.addChild(new DynamicBorder((str) => theme.fg("accent", str)));
			container.addChild(new Text(theme.fg("accent", theme.bold("Select Mode"))));

			const selectList = new SelectList(items, Math.min(items.length, 10), {
				selectedPrefix: (text) => theme.fg("accent", text),
				selectedText: (text) => theme.fg("accent", text),
				description: (text) => theme.fg("muted", text),
				scrollInfo: (text) => theme.fg("dim", text),
				noMatch: (text) => theme.fg("warning", text),
			});
			selectList.onSelect = (item) => done(item.value);
			selectList.onCancel = () => done(null);
			container.addChild(selectList);

			container.addChild(
				new Text(theme.fg("dim", "↑↓ navigate • enter select • esc cancel • next mode: Alt+M")),
			);
			container.addChild(new DynamicBorder((str) => theme.fg("accent", str)));

			return {
				render(width: number) {
					return container.render(width);
				},
				invalidate() {
					container.invalidate();
				},
				handleInput(data: string) {
					selectList.handleInput(data);
					tui.requestRender();
				},
			};
		});

		if (result) await applyMode(result, ctx);
	}

	// ── Command & shortcut ───────────────────────────────────────────────

	pi.registerCommand("mode", {
		description: "Switch mode (no args: selector, 'next': cycle, or a mode name)",
		getArgumentCompletions: (prefix) => {
			const names = modeOrder().filter((name) => name.startsWith(prefix) && name !== activeMode);
			if (names.length === 0) return null;
			return names.map((name) => ({
				value: name,
				label: name,
				description: describeMode(name, modes[name]),
			}));
		},
		handler: async (args, ctx) => {
			const arg = args?.trim();
			if (!arg) {
				await showSelector(ctx);
				return;
			}
			if (arg === "next") {
				await cycleMode(ctx);
				return;
			}
			await applyMode(arg, ctx);
		},
	});

	pi.registerShortcut(CYCLE_SHORTCUT, {
		description: "Cycle to the next mode",
		handler: async (ctx) => {
			await cycleMode(ctx);
		},
	});

	// ── Allowlist enforcement ────────────────────────────────────────────

	/**
	 * Other extensions can re-activate tools after a restriction: pi's
	 * built-in MCP extension activates `codemode` / `tool_search` after our
	 * session_start and on (re)connects, and codemode scripts call any
	 * callable tool. setActiveTools alone is therefore not a guarantee; every
	 * call (nested ctx.executeTool calls included, which also go through
	 * tool_call) is checked against the active mode's allowlist.
	 */
	pi.on("tool_call", (event) => {
		const mode = getMode(activeMode);
		const callable = mode && modeCallableTools(mode, PLANNOTATOR_PHASE_TOOLS);
		if (!callable || callable.has(event.toolName)) return undefined;
		return {
			block: true,
			reason: `Tool "${event.toolName}" is not allowed in mode "${activeMode}" (allowed: ${[...callable].join(", ") || "none"}).`,
		};
	});

	/** Drop tools other extensions activated past the allowlist since it was applied. */
	function trimToAllowlist(): void {
		const mode = getMode(activeMode);
		const callable = mode && modeCallableTools(mode, PLANNOTATOR_PHASE_TOOLS);
		if (!callable) return;
		const active = pi.getActiveTools();
		const allowed = active.filter((tool) => callable.has(tool));
		if (allowed.length !== active.length) pi.setActiveTools(allowed);
	}

	// ── System prompt instructions ───────────────────────────────────────

	pi.on("before_agent_start", async (event, ctx) => {
		// Keep tools the mode would block out of the run's loadout, so the
		// model is not offered them in the first place.
		trimToAllowlist();
		const mode = getMode(activeMode);
		const instructions = mode && modeInstructions(mode, plannotatorInstalled());
		if (!instructions) return;
		// While plannotator is executing an approved plan, its own execution
		// framing supersedes ours: activeMode stays "plan" through execution,
		// and re-injecting the plan-mode instructions would contradict it.
		if (mode.plannotator && (await enqueue(() => planMode("status", ctx))) === "executing") return;
		// A named section (rendered as <mode_instructions>) rather than a forced
		// systemPrompt: pi keeps the structured prompt, other extensions'
		// changes compose, and a mode switch becomes a section patch. The
		// options are rebuilt per run, so modes without instructions simply
		// omit the section.
		event.systemPromptOptions.sections[PROMPT_SECTION] = instructions;
	});

	// ── Session lifecycle ────────────────────────────────────────────────

	pi.on("session_start", async (event, ctx) => {
		const loaded = loadModes(ctx.cwd, { projectTrusted: ctx.isProjectTrusted() });
		modes = loaded.modes;
		if (loaded.untrustedProjectFile) {
			ctx.ui.notify(`Ignoring ${loaded.untrustedProjectFile}: project is not trusted.`, "warning");
		}
		// In-memory state belongs to the previous session (if any); the
		// branch is the source of truth from here on.
		savedTools = undefined;
		if (loaded.dropped.length > 0) {
			ctx.ui.notify(`Invalid modes dropped: ${loaded.dropped.join(", ")}`, "warning");
		}

		// --start-mode picks the mode a session starts in: honoured when pi
		// starts (fresh, or `pi -c` / `--session`) and for /new, which has no
		// mode of its own yet. /reload, /resume and /fork keep the mode
		// recorded on the branch: the user chose it after startup.
		const flag = START_MODE_REASONS.has(event.reason) ? pi.getFlag("start-mode") : undefined;
		let override: string | undefined;
		if (typeof flag === "string" && flag) {
			if (getMode(flag)) override = flag;
			else ctx.ui.notify(`Unknown --start-mode "${flag}". Available: ${Object.keys(modes).join(", ")}`, "warning");
		}

		// Restore the mode recorded on this branch first, so a --start-mode
		// switch runs applyMode's exit-previous logic (e.g. leaving a
		// persisted plan mode leaves plannotator planning) against the real
		// previous mode and saved tools. Plannotator re-syncs its own phase on
		// resume; entering is idempotent, so a plannotator mode just makes
		// sure it is planning (or still executing). Other modes do not exit
		// plannotator here: plannotator's own --plan flag may have started it.
		const restored = restoreFromBranch(ctx, { notify: override === undefined });
		if (override !== undefined && override !== restored) {
			await applyMode(override, ctx, { deferPlannotator: true });
		} else {
			deferPlannotatorSync(ctx, { exit: false });
		}
	});

	// /tree navigation: pi has already restored the branch's tool set from the
	// transcript; re-derive mode, saved tools, allowlist and pill from it too,
	// then bring plannotator in line with the restored mode (enter for
	// plannotator modes, leave planning for the others).
	pi.on("session_tree", async (_event, ctx) => {
		const left = getMode(activeMode);
		const restored = getMode(restoreFromBranch(ctx, { notify: true }));
		// Same rule as applyMode: only leave planning when moving from a
		// plannotator mode to one that is not. Planning the user toggled on
		// by hand in another mode is not ours to end.
		deferPlannotatorSync(ctx, { exit: left?.plannotator === true && restored?.plannotator !== true });
	});

	// Defensive: make modes available even before session_start.
	if (Object.keys(modes).length === 0) {
		modes = Object.assign(Object.create(null) as ModeConfig, BUILTIN_MODES);
	}
}
