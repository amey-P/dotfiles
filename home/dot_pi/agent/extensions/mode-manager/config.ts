/**
 * Mode Manager config: built-in modes and modes.json loading/validation.
 *
 * Pure logic (no pi runtime state) so it can be unit-tested; the extension
 * wiring lives in index.ts.
 */

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { CONFIG_DIR_NAME, getAgentDir } from "@earendil-works/pi-coding-agent";

export interface Mode {
	description?: string;
	tools?: string[];
	plannotator?: boolean;
	instructions?: string;
}

export type ModeConfig = Record<string, Mode>;

export const BUILTIN_MODES: ModeConfig = {
	yolo: {
		description: "No restrictions. All tools available. (default)",
	},
	plan: {
		description:
			"Plannotator plan mode: explore, write plan markdown, review in browser, then execute. Plannotator manages the tool scope.",
		plannotator: true,
		instructions: [
			"You are in PLAN MODE. Deeply understand the problem and produce a plan for review.",
			"- Explore the code thoroughly before proposing anything. Do not assume.",
			"- Writes are restricted to markdown files inside the working directory.",
			"- Write the plan to a markdown file, then call plannotator_submit_plan with its path.",
			"- The user reviews the plan in the browser and approves, denies, or annotates it.",
			"- Do not treat denial as failure: address the feedback and submit again.",
		].join("\n"),
	},
	careful: {
		description: "Read-only tools. No bash, no edits, no writes.",
		tools: ["read", "grep", "find", "ls"],
		instructions:
			"You are in CAREFUL MODE (read-only). Only read, grep, find, and ls are available.\n" +
			"- Analyze and report; do not attempt to modify anything.\n" +
			"- If a change is needed, describe it precisely so the user can apply it in another mode.",
	},
};

/**
 * Built-in plan instructions when plannotator is not installed: nothing
 * gates writes and there is no plannotator_submit_plan tool, so do not
 * point the model at either.
 */
export const PLAN_INSTRUCTIONS_WITHOUT_PLANNOTATOR = [
	"You are in PLAN MODE. Deeply understand the problem and produce a plan for review.",
	"- Explore the code thoroughly before proposing anything. Do not assume.",
	"- Do not modify code. Only write the plan, as a markdown file inside the working directory.",
	"- Then stop and ask the user to review the plan before implementing anything.",
].join("\n");

/**
 * Instructions to inject for a mode. The built-in plan instructions name
 * plannotator_submit_plan, so swap them for a plannotator-free variant when
 * plannotator is absent; custom instructions are used as written.
 */
export function modeInstructions(mode: Mode, plannotatorPresent: boolean): string | undefined {
	if (!plannotatorPresent && mode.plannotator && mode.instructions === BUILTIN_MODES.plan.instructions) {
		return PLAN_INSTRUCTIONS_WITHOUT_PLANNOTATOR;
	}
	return mode.instructions;
}

/** Names that cannot be modes because /mode treats them as subcommands. */
export const RESERVED_MODE_NAMES: ReadonlySet<string> = new Set(["next"]);

/**
 * Validate one parsed modes.json entry; undefined means drop it. Fail closed:
 * a malformed restriction must never degrade to unrestricted tools.
 */
export function validateMode(name: string, value: unknown, file: string): Mode | undefined {
	const drop = (reason: string): undefined => {
		console.error(`[mode-manager] Dropping mode "${name}" from ${file}: ${reason}`);
		return undefined;
	};
	if (RESERVED_MODE_NAMES.has(name)) return drop(`"${name}" is reserved by /mode`);
	if (typeof value !== "object" || value === null || Array.isArray(value)) {
		return drop("entry must be an object");
	}
	const mode = value as Record<string, unknown>;
	if ("tools" in mode && !(Array.isArray(mode.tools) && mode.tools.every((tool) => typeof tool === "string"))) {
		return drop('"tools" must be an array of strings');
	}
	if ("plannotator" in mode && typeof mode.plannotator !== "boolean") {
		return drop('"plannotator" must be a boolean');
	}
	for (const key of ["instructions", "description"] as const) {
		if (key in mode && typeof mode[key] !== "string") return drop(`"${key}" must be a string`);
	}
	return mode as Mode;
}

/**
 * Merge a parsed modes.json into target, dropping invalid entries. `dropped`
 * collects each dropped name once, and forgets a name when a later valid
 * entry (e.g. the project file) replaces it.
 */
export function mergeModes(target: ModeConfig, parsed: unknown, file: string, dropped: string[]): void {
	if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
		console.error(`[mode-manager] Ignoring ${file}: expected an object of mode configs`);
		return;
	}
	for (const [name, value] of Object.entries(parsed as Record<string, unknown>)) {
		const mode = validateMode(name, value, file);
		const index = dropped.indexOf(name);
		if (mode) {
			target[name] = mode;
			if (index !== -1) dropped.splice(index, 1);
		} else if (index === -1) {
			dropped.push(name);
		}
	}
}

export interface LoadModesOptions {
	/**
	 * Whether project-local config may be used (ctx.isProjectTrusted()).
	 * A project's modes.json can widen tool access and inject prompt text,
	 * so it is ignored for untrusted projects.
	 */
	projectTrusted: boolean;
}

export interface LoadedModes {
	modes: ModeConfig;
	dropped: string[];
	/** Path of a project modes.json skipped because the project is untrusted. */
	untrustedProjectFile?: string;
}

/**
 * Load modes: built-ins, then global modes.json, then project modes.json
 * when the project is trusted (later wins per key).
 */
export function loadModes(cwd: string, options: LoadModesOptions): LoadedModes {
	// Null prototype: mode names are user data, so a "__proto__" key from
	// modes.json must stay an own entry, and "toString" & co. must not
	// resolve to Object.prototype members.
	const merged: ModeConfig = Object.assign(Object.create(null) as ModeConfig, BUILTIN_MODES);
	const dropped: string[] = [];
	const result: LoadedModes = { modes: merged, dropped };

	const globalPath = join(getAgentDir(), "modes.json");
	if (existsSync(globalPath)) {
		try {
			mergeModes(merged, JSON.parse(readFileSync(globalPath, "utf-8")), globalPath, dropped);
		} catch (err) {
			console.error(`[mode-manager] Failed to parse ${globalPath}: ${err}`);
		}
	}

	const projectPath = join(cwd, CONFIG_DIR_NAME, "modes.json");
	if (existsSync(projectPath)) {
		if (!options.projectTrusted) {
			result.untrustedProjectFile = projectPath;
		} else {
			try {
				mergeModes(merged, JSON.parse(readFileSync(projectPath, "utf-8")), projectPath, dropped);
			} catch (err) {
				console.error(`[mode-manager] Failed to parse ${projectPath}: ${err}`);
			}
		}
	}

	return result;
}

export function describeMode(name: string, mode: Mode): string {
	const parts: string[] = [];
	if (Array.isArray(mode.tools)) {
		parts.push(mode.tools.length > 0 ? `tools: ${mode.tools.join(", ")}` : "tools: none");
	} else {
		parts.push("tools: all");
	}
	if (mode.plannotator) parts.push("plannotator plan");
	if (mode.instructions) parts.push("instructions");
	return [mode.description, parts.join(" | ")].filter(Boolean).join(" — ");
}
