/**
 * Mode Manager session state: what gets persisted in session entries and how
 * the mode and saved tool set are rebuilt from the current branch.
 *
 * Pure logic (no pi runtime state) so it can be unit-tested; the extension
 * wiring lives in index.ts.
 */

import type { Mode } from "./config";
import { PLANNOTATOR_PHASE_TOOLS } from "./plannotator";

export const ENTRY_TYPE = "mode-manager";

/**
 * Data recorded with every mode change. `savedTools` is the active tool set
 * captured before the first restriction (restored by unrestricted modes);
 * null means no restriction is in effect. Entries written before savedTools
 * was persisted lack the key entirely.
 *
 * `activeTools` is recorded for unrestricted modes only: the tool set the
 * mode put in place. pi rebuilds the active tools on resume and /tree from
 * the last *run's* loadout in the transcript, which can still be a restricted
 * one when the switch to the unrestricted mode was not followed by a prompt;
 * this set lets the restore put the unrestricted tools back.
 */
export interface ModeEntryData {
	mode: string;
	savedTools: string[] | null;
	activeTools?: string[];
}

/** Mode state recorded on the branch; savedTools undefined = not recorded (legacy entry). */
export interface BranchModeState {
	mode?: string;
	savedTools?: string[] | null;
	activeTools?: string[];
}

function isStringArray(value: unknown): value is string[] {
	return Array.isArray(value) && value.every((item) => typeof item === "string");
}

interface EntryLike {
	type: string;
	customType?: string;
	data?: unknown;
}

/** Last mode-manager entry on the branch (root → leaf order), parsed defensively. */
export function readBranchModeState(entries: readonly EntryLike[]): BranchModeState {
	for (let i = entries.length - 1; i >= 0; i--) {
		const entry = entries[i];
		if (entry.type !== "custom" || entry.customType !== ENTRY_TYPE) continue;
		const data = entry.data;
		if (typeof data !== "object" || data === null) return {};
		const { mode, savedTools, activeTools } = data as { mode?: unknown; savedTools?: unknown; activeTools?: unknown };
		const state: BranchModeState = {};
		if (typeof mode === "string") state.mode = mode;
		if (savedTools === null) state.savedTools = null;
		else if (isStringArray(savedTools)) state.savedTools = savedTools;
		if (isStringArray(activeTools)) state.activeTools = activeTools;
		return state;
	}
	return {};
}

/**
 * A tool set without plannotator's phase tools. Plannotator adds and removes
 * those itself; a snapshot that kept them would re-add them after the phase
 * ended (or outside plannotator's control).
 */
export function withoutPhaseTools(tools: readonly string[]): string[] {
	return tools.filter((tool) => !PLANNOTATOR_PHASE_TOOLS.has(tool));
}

/** A mode that restores the pre-restriction tool set (no allowlist, no plannotator scope). */
export function isUnrestricted(mode: Mode): boolean {
	return !Array.isArray(mode.tools) && !mode.plannotator;
}

/**
 * The savedTools value to hold after restoring `mode` from the branch.
 *
 * - Unrestricted modes hold nothing: the restriction (if any) is over.
 * - A recorded set is used, minus plannotator's phase tools.
 * - A restricted mode with no usable record (legacy entry, or inconsistent
 *   null) falls back to `fallbackTools` (the caller passes the registered
 *   direct-exposure tools), so a later unrestricted mode never "restores" the
 *   restricted set that resume/reload left active. Phase tools are dropped
 *   here too.
 * - Plannotator modes without an allowlist keep whatever was recorded:
 *   plannotator owns their tool scope, and a legacy entry cannot tell whether
 *   a restriction preceded them.
 */
export function resolveSavedTools(
	mode: Mode,
	recorded: string[] | null | undefined,
	fallbackTools: readonly string[],
): string[] | undefined {
	if (isUnrestricted(mode)) return undefined;
	if (Array.isArray(recorded)) return withoutPhaseTools(recorded);
	if (Array.isArray(mode.tools)) return withoutPhaseTools(fallbackTools);
	return undefined;
}

/**
 * The tool set to activate when restoring an unrestricted mode: every
 * recorded unrestricted set (minus plannotator's phase tools), in order, plus
 * whatever else is currently active (pi's restored loadout, which may still
 * be a restricted one), without duplicates. Only adds tools: an unrestricted
 * mode never takes away what pi restored.
 */
export function unrestrictedRestoreSet(
	current: readonly string[],
	...recorded: ReadonlyArray<readonly string[] | null | undefined>
): string[] {
	const result: string[] = [];
	const seen = new Set<string>();
	for (const set of [...recorded.map((set) => withoutPhaseTools(set ?? [])), current]) {
		for (const tool of set) {
			if (seen.has(tool)) continue;
			seen.add(tool);
			result.push(tool);
		}
	}
	return result;
}

/**
 * Tools a restricted mode may call: its allowlist, plus plannotator's phase
 * tools when the mode also drives plannotator (plannotator adds them on top
 * of the allowlist). Undefined for modes without an allowlist.
 */
export function modeCallableTools(mode: Mode, phaseTools: ReadonlySet<string>): ReadonlySet<string> | undefined {
	if (!Array.isArray(mode.tools)) return undefined;
	return new Set([...mode.tools, ...(mode.plannotator ? phaseTools : [])]);
}

/** Split a mode's allowlist into registered and unknown tool names. */
export function partitionAllowlist(
	allowlist: readonly string[],
	registered: readonly string[],
): { valid: string[]; unknown: string[] } {
	const known = new Set(registered);
	return {
		valid: allowlist.filter((tool) => known.has(tool)),
		unknown: allowlist.filter((tool) => !known.has(tool)),
	};
}
