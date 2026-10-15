import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { BUILTIN_MODES } from "./config";
import {
	ENTRY_TYPE,
	isUnrestricted,
	modeCallableTools,
	partitionAllowlist,
	readBranchModeState,
	resolveSavedTools,
	unrestrictedRestoreSet,
	withoutPhaseTools,
} from "./state";

const ALL = ["read", "bash", "edit", "write", "grep", "find", "ls"];
const modeEntry = (data: unknown) => ({ type: "custom", customType: ENTRY_TYPE, data });

describe("readBranchModeState", () => {
	test("empty branch records nothing", () => {
		assert.deepEqual(readBranchModeState([]), {});
	});

	test("uses the last mode entry and ignores other entries", () => {
		const entries = [
			modeEntry({ mode: "careful", savedTools: ALL }),
			{ type: "message" },
			{ type: "custom", customType: "plannotator", data: { phase: "planning" } },
			modeEntry({ mode: "plan", savedTools: ALL }),
			{ type: "custom", customType: "other", data: { mode: "yolo" } },
		];
		assert.deepEqual(readBranchModeState(entries), { mode: "plan", savedTools: ALL });
	});

	test("distinguishes explicit null from a legacy entry without savedTools", () => {
		assert.deepEqual(readBranchModeState([modeEntry({ mode: "yolo", savedTools: null })]), {
			mode: "yolo",
			savedTools: null,
		});
		assert.deepEqual(readBranchModeState([modeEntry({ mode: "careful" })]), { mode: "careful" });
	});

	test("reads the recorded unrestricted activeTools", () => {
		assert.deepEqual(readBranchModeState([modeEntry({ mode: "yolo", savedTools: null, activeTools: ALL })]), {
			mode: "yolo",
			savedTools: null,
			activeTools: ALL,
		});
		assert.deepEqual(readBranchModeState([modeEntry({ mode: "yolo", savedTools: null, activeTools: [1] })]), {
			mode: "yolo",
			savedTools: null,
		});
	});

	test("drops malformed fields", () => {
		assert.deepEqual(readBranchModeState([modeEntry({ mode: 3, savedTools: ["read", 1] })]), {});
		assert.deepEqual(readBranchModeState([modeEntry("careful")]), {});
		assert.deepEqual(readBranchModeState([modeEntry(undefined)]), {});
	});
});

describe("resolveSavedTools", () => {
	const { yolo, plan, careful } = BUILTIN_MODES;

	test("unrestricted modes hold nothing", () => {
		assert.equal(resolveSavedTools(yolo, ALL, ALL), undefined);
		assert.equal(resolveSavedTools(yolo, null, ALL), undefined);
		assert.equal(resolveSavedTools(yolo, undefined, ALL), undefined);
	});

	test("a recorded set wins", () => {
		const recorded = ["read", "bash"];
		assert.deepEqual(resolveSavedTools(careful, recorded, ALL), recorded);
		assert.deepEqual(resolveSavedTools(plan, recorded, ALL), recorded);
	});

	test("regression: resumed restricted mode without a record falls back to all tools, not the active set", () => {
		// Legacy entry from before savedTools was persisted.
		assert.deepEqual(resolveSavedTools(careful, undefined, ALL), ALL);
		// Inconsistent null on a restricted mode.
		assert.deepEqual(resolveSavedTools(careful, null, ALL), ALL);
	});

	test("plannotator mode without a record leaves the scope to plannotator", () => {
		assert.equal(resolveSavedTools(plan, undefined, ALL), undefined);
		assert.equal(resolveSavedTools(plan, null, ALL), undefined);
	});

	test("drops plannotator's phase tools from recorded and fallback sets", () => {
		const withPhase = [...ALL, "plannotator_submit_plan", "plannotator_mark_done"];
		assert.deepEqual(resolveSavedTools(careful, withPhase, ALL), ALL);
		assert.deepEqual(resolveSavedTools(careful, undefined, withPhase), ALL);
	});

	test("returns copies", () => {
		const recorded = ["read"];
		assert.notEqual(resolveSavedTools(careful, recorded, ALL), recorded);
		assert.notEqual(resolveSavedTools(careful, undefined, ALL), ALL);
	});
});

describe("unrestrictedRestoreSet", () => {
	test("recorded sets first, then the rest of the current set, without duplicates", () => {
		assert.deepEqual(unrestrictedRestoreSet(["read", "mcp"], undefined, null, ["read", "bash"], ["bash", "edit"]), [
			"read",
			"bash",
			"edit",
			"mcp",
		]);
	});

	test("never removes a current tool", () => {
		assert.deepEqual(unrestrictedRestoreSet(["read", "grep"]), ["read", "grep"]);
	});
});

describe("withoutPhaseTools", () => {
	test("removes exactly plannotator's phase tools", () => {
		assert.deepEqual(withoutPhaseTools(["read", "plannotator_submit_plan", "plannotator", "plannotator_mark_done"]), [
			"read",
			"plannotator",
		]);
	});

	test("recorded restore sets lose them, the current set keeps them", () => {
		assert.deepEqual(unrestrictedRestoreSet(["plannotator_submit_plan"], ["read", "plannotator_mark_done"]), [
			"read",
			"plannotator_submit_plan",
		]);
	});
});

describe("isUnrestricted", () => {
	test("built-ins", () => {
		assert.equal(isUnrestricted(BUILTIN_MODES.yolo), true);
		assert.equal(isUnrestricted(BUILTIN_MODES.plan), false);
		assert.equal(isUnrestricted(BUILTIN_MODES.careful), false);
		assert.equal(isUnrestricted({ tools: [] }), false);
	});
});

describe("modeCallableTools", () => {
	const phase = new Set(["plannotator_submit_plan"]);

	test("only modes with an allowlist are enforced", () => {
		assert.equal(modeCallableTools(BUILTIN_MODES.yolo, phase), undefined);
		assert.equal(modeCallableTools(BUILTIN_MODES.plan, phase), undefined);
		assert.deepEqual([...(modeCallableTools(BUILTIN_MODES.careful, phase) ?? [])], ["read", "grep", "find", "ls"]);
		assert.deepEqual([...(modeCallableTools({ tools: [] }, phase) ?? [])], []);
	});

	test("plannotator modes may also call the phase tools", () => {
		assert.deepEqual([...(modeCallableTools({ tools: ["read"], plannotator: true }, phase) ?? [])], [
			"read",
			"plannotator_submit_plan",
		]);
	});
});

describe("partitionAllowlist", () => {
	test("splits registered and unknown names, keeping order", () => {
		assert.deepEqual(partitionAllowlist(["ls", "nope", "read"], ALL), { valid: ["ls", "read"], unknown: ["nope"] });
	});
});
