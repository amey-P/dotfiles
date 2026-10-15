/**
 * Wiring tests for the mode-manager extension against a minimal fake pi.
 * Covers the session lifecycle paths (resume, /reload, tree navigation) that
 * the pure state.ts tests cannot see.
 */

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, mock, test } from "node:test";
import modeManagerExtension from "./index";

const ALL = ["read", "bash", "edit", "write", "grep", "find", "ls"];
const CAREFUL = ["read", "grep", "find", "ls"];
const SUBMIT = "plannotator_submit_plan";
/** Registered tools: the built-ins, plus a model-only codemode and plannotator's phase tools. */
const REGISTERED = [
	...ALL.map((name) => ({ name, exposure: "direct" })),
	{ name: "codemode", exposure: "model-only" },
	{ name: SUBMIT, exposure: "direct" },
	{ name: "plannotator_mark_done", exposure: "direct" },
];

type Entry = { type: string; customType?: string; data?: unknown };
type Handler = (event: unknown, ctx: unknown) => unknown;

/** Shared session state that survives across extension instances (like a session file). */
interface Session {
	entries: Entry[];
	active: string[];
}

type Phase = "idle" | "planning" | "executing";

/**
 * Stand-in for plannotator's `plannotator:request` plan-mode handler:
 * idempotent enter/exit, "unavailable" until its session_start ran.
 */
interface FakePlannotator {
	phase: Phase;
	ready: boolean;
	requests: string[];
}

function fakePlannotator(phase: Phase = "idle"): FakePlannotator {
	return { phase, ready: false, requests: [] };
}

/** Let deferred plannotator syncs (setTimeout 0 + request round trips) settle. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

function createHarness(session: Session, options: {
		flag?: string;
		projectTrusted?: boolean;
		hasUI?: boolean;
		select?: (options: string[]) => string | undefined;
		commands?: string[];
		plannotator?: FakePlannotator;
	} = {},) {
	const handlers = new Map<string, Handler[]>();
	const commands = new Map<string, { handler: (args: string, ctx: unknown) => Promise<void> }>();
	const notifications: Array<{ message: string; level: string }> = [];
	const statuses = new Map<string, string | undefined>();
	const listeners = new Map<string, Array<(data: unknown) => void>>();
	const events = {
		emit(channel: string, data: unknown) {
			for (const listener of listeners.get(channel) ?? []) listener(data);
		},
		on(channel: string, listener: (data: unknown) => void) {
			listeners.set(channel, [...(listeners.get(channel) ?? []), listener]);
			return () => {};
		},
	};
	const plannotator = options.plannotator;
	if (plannotator) {
		events.on("plannotator:request", (data) => {
			const request = data as { action: string; payload: { mode: string }; respond: (r: unknown) => void };
			if (request.action !== "plan-mode") return;
			plannotator.requests.push(request.payload.mode);
			if (!plannotator.ready) {
				request.respond({ status: "unavailable", error: "not ready" });
				return;
			}
			// Like plannotator's phase tool scope: add the submit tool when
			// planning starts, release it when planning ends.
			if (request.payload.mode === "enter" && plannotator.phase === "idle") {
				plannotator.phase = "planning";
				if (!session.active.includes(SUBMIT)) session.active = [...session.active, SUBMIT];
			}
			if (request.payload.mode === "exit") {
				if (plannotator.phase === "planning") session.active = session.active.filter((tool) => tool !== SUBMIT);
				plannotator.phase = "idle";
			}
			queueMicrotask(() => request.respond({ status: "handled", result: { phase: plannotator.phase } }));
		});
	}
	const changes: unknown[] = [];
	events.on("mode-manager:changed", (data) => changes.push(data));
	const commandNames = [...(options.commands ?? []), ...(plannotator ? ["plannotator-plan-mode"] : [])];

	const pi = {
		registerFlag() {},
		registerShortcut() {},
		registerCommand(name: string, command: { handler: (args: string, ctx: unknown) => Promise<void> }) {
			commands.set(name, command);
		},
		on(event: string, handler: Handler) {
			handlers.set(event, [...(handlers.get(event) ?? []), handler]);
			return () => {};
		},
		getFlag: () => options.flag,
		getActiveTools: () => [...session.active],
		getAllTools: () => REGISTERED.map((tool) => ({ ...tool })),
		setActiveTools(names: string[]) {
			session.active = names.filter((name) => REGISTERED.some((tool) => tool.name === name));
		},
		getCommands: () => commandNames.map((name) => ({ name })),
		events,
		appendEntry(customType: string, data?: unknown) {
			session.entries.push({ type: "custom", customType, data });
		},
		sendUserMessage() {},
	};

	const selects: Array<{ title: string; options: string[] }> = [];
	const ctx = {
		mode: "rpc",
		hasUI: options.hasUI ?? false,
		cwd: "",
		isProjectTrusted: () => options.projectTrusted ?? true,
		sessionManager: { getBranch: () => session.entries },
		ui: {
			theme: { fg: (_color: string, text: string) => text },
			notify(message: string, level: string) {
				notifications.push({ message, level });
			},
			async select(title: string, choices: string[]) {
				selects.push({ title, options: choices });
				return options.select?.(choices);
			},
			async custom() {
				throw new Error("custom UI must not be used outside TUI mode");
			},
			setStatus(key: string, text: string | undefined) {
				statuses.set(key, text);
			},
		},
	};

	modeManagerExtension(pi as never);

	async function emit(event: string, payload: Record<string, unknown> = {}) {
		const results = [];
		for (const handler of handlers.get(event) ?? []) results.push(await handler({ type: event, ...payload }, ctx));
		return results;
	}

	return {
		ctx,
		events,
		changes,
		notifications,
		selects,
		status: () => statuses.get("mode-manager"),
		emit,
		/** session_start; plannotator (loaded after mode-manager) becomes ready after our handler. */
		start: async (reason = "startup") => {
			const results = await emit("session_start", { reason });
			if (plannotator) plannotator.ready = true;
			return results;
		},
		mode: (args: string) => commands.get("mode")!.handler(args, ctx),
	};
}

describe("mode-manager wiring", () => {
	let root: string;
	let prevAgentDir: string | undefined;

	beforeEach(() => {
		mock.method(console, "error", () => {});
		root = mkdtempSync(join(tmpdir(), "mode-manager-wiring-"));
		prevAgentDir = process.env.PI_CODING_AGENT_DIR;
		process.env.PI_CODING_AGENT_DIR = root;
	});

	afterEach(() => {
		mock.restoreAll();
		if (prevAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = prevAgentDir;
		rmSync(root, { recursive: true, force: true });
	});

	test("persists savedTools with each mode entry", async () => {
		const session: Session = { entries: [], active: [...ALL] };
		const h = createHarness(session);
		h.ctx.cwd = root;
		await h.start();
		await h.mode("careful");
		assert.deepEqual(session.active, CAREFUL);
		assert.deepEqual(session.entries.at(-1)?.data, { mode: "careful", savedTools: ALL });
		await h.mode("yolo");
		assert.deepEqual(session.active, ALL);
		assert.deepEqual(session.entries.at(-1)?.data, { mode: "yolo", savedTools: null, activeTools: ALL });
	});

	// pi rebuilds the active tools on resume and /tree from the last run's
	// loadout in the transcript. After careful + a prompt, then /mode yolo
	// without prompting again, that loadout is still the careful one.
	for (const reason of ["resume", "startup", "reload"]) {
		test(`regression: ${reason} after careful run → /mode yolo restores all tools`, async () => {
			const session: Session = { entries: [], active: [...ALL] };
			const first = createHarness(session);
			first.ctx.cwd = root;
			await first.start();
			await first.mode("careful");
			await first.mode("yolo");

			session.active = [...CAREFUL]; // the last run's (careful) loadout
			const second = createHarness(session);
			second.ctx.cwd = root;
			await second.start(reason);
			assert.equal(second.status(), "Ⓜ yolo");
			assert.deepEqual(session.active, ALL);
		});
	}

	test("regression: /tree to a yolo point whose last run was careful restores all tools", async () => {
		const session: Session = { entries: [], active: [...ALL] };
		const h = createHarness(session);
		h.ctx.cwd = root;
		await h.start();
		await h.mode("careful");
		await h.mode("yolo");
		const yoloPoint = [...session.entries];
		session.entries.push({ type: "message" }); // a yolo prompt, then edited away via /tree

		session.entries = yoloPoint;
		session.active = [...CAREFUL]; // pi restored the careful run's loadout
		await h.emit("session_tree", { newLeafId: "x", oldLeafId: "y" });
		assert.equal(h.status(), "Ⓜ yolo");
		assert.deepEqual(session.active, ALL);
	});

	test("unrestricted restore only adds tools to pi's restored loadout", async () => {
		const session: Session = {
			entries: [{ type: "custom", customType: "mode-manager", data: { mode: "yolo", savedTools: null, activeTools: ["read", "bash"] } }],
			active: ["read", "edit"],
		};
		const h = createHarness(session);
		h.ctx.cwd = root;
		await h.start("resume");
		assert.deepEqual(session.active, ["read", "bash", "edit"]);
	});

	for (const reason of ["resume", "reload"]) {
		test(`regression: ${reason} in careful, then /mode yolo restores all tools`, async () => {
			const session: Session = { entries: [], active: [...ALL] };
			const first = createHarness(session);
			first.ctx.cwd = root;
			await first.start();
			await first.mode("careful");

			// pi restores the restricted set before session_start fires again.
			const second = createHarness(session);
			second.ctx.cwd = root;
			await second.start(reason);
			assert.equal(second.status(), "Ⓜ careful");
			assert.deepEqual(session.active, CAREFUL);

			await second.mode("yolo");
			assert.deepEqual(session.active, ALL);
		});
	}

	test("regression: resume careful → plan → yolo restores all tools", async () => {
		const session: Session = { entries: [], active: [...ALL] };
		const first = createHarness(session);
		first.ctx.cwd = root;
		await first.start();
		await first.mode("careful");

		const second = createHarness(session);
		second.ctx.cwd = root;
		await second.start("resume");
		await second.mode("plan");
		assert.deepEqual(session.active, CAREFUL, "plan leaves the active set to plannotator");
		await second.mode("yolo");
		assert.deepEqual(session.active, ALL);
	});

	test("legacy entry without savedTools falls back to all tools", async () => {
		const session: Session = {
			entries: [{ type: "custom", customType: "mode-manager", data: { mode: "careful" } }],
			active: [...CAREFUL],
		};
		const h = createHarness(session);
		h.ctx.cwd = root;
		await h.start("resume");
		await h.mode("yolo");
		assert.deepEqual(session.active, ALL);
	});

	test("--start-mode switches away from the persisted mode using its saved tools", async () => {
		const session: Session = { entries: [], active: [...ALL] };
		const first = createHarness(session);
		first.ctx.cwd = root;
		await first.start();
		await first.mode("careful");

		const second = createHarness(session, { flag: "yolo" });
		second.ctx.cwd = root;
		await second.start("startup"); // pi -c --start-mode yolo
		assert.equal(second.status(), "Ⓜ yolo");
		assert.deepEqual(session.active, ALL);
	});

	test("session_tree follows the branch: mode, pill and tools", async () => {
		const session: Session = { entries: [], active: [...ALL] };
		const h = createHarness(session);
		h.ctx.cwd = root;
		await h.start();
		await h.mode("careful");
		const carefulBranch = [...session.entries];

		// Navigate to the root (no mode entries): back to yolo, all tools.
		session.entries = [];
		await h.emit("session_tree", { newLeafId: null, oldLeafId: "x" });
		assert.equal(h.status(), "Ⓜ yolo");
		assert.deepEqual(session.active, ALL);

		// Navigate back to the careful branch.
		session.entries = carefulBranch;
		await h.emit("session_tree", { newLeafId: "x", oldLeafId: null });
		assert.equal(h.status(), "Ⓜ careful");
		assert.deepEqual(session.active, CAREFUL);
		await h.mode("yolo");
		assert.deepEqual(session.active, ALL);
	});

	async function beforeAgentStart(h: ReturnType<typeof createHarness>) {
		const event = { systemPrompt: "base", systemPromptOptions: { sections: {} as Record<string, string> } };
		const results = await h.emit("before_agent_start", event);
		return { results, sections: event.systemPromptOptions.sections };
	}

	test("injects mode instructions as a prompt section, never a forced prompt", async () => {
		const session: Session = { entries: [], active: [...ALL] };
		const h = createHarness(session);
		h.ctx.cwd = root;
		await h.start();

		let run = await beforeAgentStart(h);
		assert.deepEqual(run.sections, {}, "yolo has no instructions");
		assert.deepEqual(run.results, [undefined]);

		await h.mode("careful");
		run = await beforeAgentStart(h);
		assert.match(run.sections.mode_instructions, /CAREFUL MODE/);
		assert.deepEqual(run.results, [undefined], "no systemPrompt override returned");
	});

	test("project modes.json is only used in trusted projects", async () => {
		const cwd = join(root, "project");
		mkdirSync(join(cwd, ".pi"), { recursive: true });
		writeFileSync(join(cwd, ".pi", "modes.json"), JSON.stringify({ careful: {} }));

		for (const projectTrusted of [false, true]) {
			const session: Session = { entries: [], active: [...ALL] };
			const h = createHarness(session, { projectTrusted });
			h.ctx.cwd = cwd;
			await h.start();
			await h.mode("careful");
			assert.deepEqual(session.active, projectTrusted ? ALL : CAREFUL, `trusted=${projectTrusted}`);
			assert.equal(
				h.notifications.some((n) => n.message.includes("not trusted")),
				!projectTrusted,
			);
		}
	});

	test("/mode without args uses ui.select outside TUI mode", async () => {
		const session: Session = { entries: [], active: [...ALL] };
		const h = createHarness(session, { hasUI: true, select: (choices) => choices.find((c) => c.startsWith("careful")) });
		h.ctx.cwd = root;
		await h.start();
		await h.mode("");
		assert.equal(h.selects.length, 1);
		assert.deepEqual(
			h.selects[0].options.map((option) => option.split(" ")[0]),
			["yolo", "careful", "plan"],
		);
		assert.equal(h.status(), "Ⓜ careful");
		assert.deepEqual(session.active, CAREFUL);
	});

	test("cancelling the select leaves the mode unchanged", async () => {
		const session: Session = { entries: [], active: [...ALL] };
		const h = createHarness(session, { hasUI: true, select: () => undefined });
		h.ctx.cwd = root;
		await h.start();
		await h.mode("");
		assert.equal(h.status(), "Ⓜ yolo");
		assert.equal(session.entries.length, 0);
	});

	test("plan instructions mention plannotator_submit_plan only when plannotator is installed", async () => {
		for (const installed of [false, true]) {
			const session: Session = { entries: [], active: [...ALL] };
			const h = createHarness(session, { plannotator: installed ? fakePlannotator() : undefined });
			h.ctx.cwd = root;
			await h.start();
			await h.mode("plan");
			const { sections } = await beforeAgentStart(h);
			assert.match(sections.mode_instructions, /PLAN MODE/);
			assert.equal(/plannotator_submit_plan/.test(sections.mode_instructions), installed, `installed=${installed}`);
			const warning = h.notifications.find((n) => n.message.includes("not installed"));
			assert.equal(warning !== undefined, !installed);
			assert.doesNotMatch(warning?.message ?? "", /Tools still applied/);
		}
	});

	for (const reason of ["reload", "resume", "fork"]) {
		test(`--start-mode is ignored on ${reason}: the recorded mode stays`, async () => {
			const session: Session = {
				entries: [{ type: "custom", customType: "mode-manager", data: { mode: "careful", savedTools: ALL } }],
				active: [...CAREFUL],
			};
			const h = createHarness(session, { flag: "yolo" });
			h.ctx.cwd = root;
			await h.start(reason);
			assert.equal(h.status(), "Ⓜ careful");
			assert.deepEqual(session.active, CAREFUL);
		});
	}

	test("--start-mode applies to /new", async () => {
		const session: Session = { entries: [], active: [...ALL] };
		const h = createHarness(session, { flag: "careful" });
		h.ctx.cwd = root;
		await h.start("new");
		assert.equal(h.status(), "Ⓜ careful");
		assert.deepEqual(session.active, CAREFUL);
	});

	test("inherited Object.prototype names are not modes", async () => {
		const session: Session = {
			entries: [{ type: "custom", customType: "mode-manager", data: { mode: "constructor", savedTools: null } }],
			active: [...ALL],
		};
		const h = createHarness(session, { flag: "toString" });
		h.ctx.cwd = root;
		await h.start();
		assert.equal(h.status(), "Ⓜ yolo");
		assert.ok(h.notifications.some((n) => n.message.includes('Unknown --start-mode "toString"')));
		await h.mode("hasOwnProperty");
		assert.equal(h.status(), "Ⓜ yolo");
		assert.ok(h.notifications.some((n) => n.level === "error" && n.message.includes('Unknown mode "hasOwnProperty"')));
	});

	describe("plannotator phase tools stay out of snapshots", () => {
		test("restricting while plannotator plans (toggled by hand) snapshots without its phase tools", async () => {
			const session: Session = { entries: [], active: [...ALL] };
			const p = fakePlannotator("planning");
			const h = createHarness(session, { plannotator: p });
			h.ctx.cwd = root;
			await h.start();
			session.active = [...ALL, SUBMIT];
			await h.mode("careful");
			assert.deepEqual(session.entries.at(-1)?.data, { mode: "careful", savedTools: ALL });
		});

		test("--start-mode over a persisted plan mode snapshots before plannotator releases its tools", async () => {
			const session: Session = {
				entries: [{ type: "custom", customType: "mode-manager", data: { mode: "plan", savedTools: null } }],
				active: [...ALL, SUBMIT],
			};
			const p = fakePlannotator("planning");
			const h = createHarness(session, { plannotator: p, flag: "careful" });
			h.ctx.cwd = root;
			await h.start();
			await settle();
			assert.deepEqual(session.entries.at(-1)?.data, { mode: "careful", savedTools: ALL });
			await h.mode("yolo");
			assert.deepEqual(session.active, ALL);
		});

		test("recorded sets lose phase tools on restore", async () => {
			const session: Session = {
				entries: [
					{ type: "custom", customType: "mode-manager", data: { mode: "careful", savedTools: [...ALL, SUBMIT] } },
				],
				active: [...CAREFUL],
			};
			const h = createHarness(session);
			h.ctx.cwd = root;
			await h.start("resume");
			await h.mode("yolo");
			assert.deepEqual(session.active, ALL);

			session.entries = [
				{ type: "custom", customType: "mode-manager", data: { mode: "yolo", savedTools: null, activeTools: [...ALL, SUBMIT] } },
			];
			session.active = [...CAREFUL];
			await h.emit("session_tree", { newLeafId: "x", oldLeafId: "y" });
			assert.deepEqual(session.active, [...ALL]);
		});

		test("legacy fallback uses direct-exposure tools only", async () => {
			const session: Session = {
				entries: [{ type: "custom", customType: "mode-manager", data: { mode: "careful" } }],
				active: [...CAREFUL],
			};
			const h = createHarness(session);
			h.ctx.cwd = root;
			await h.start("resume");
			await h.mode("yolo");
			assert.deepEqual(session.active, ALL, "no codemode (model-only), no plannotator phase tools");
		});
	});

	describe("allowlist enforcement", () => {
		async function toolCall(h: ReturnType<typeof createHarness>, toolName: string, extra: Record<string, unknown> = {}) {
			const [result] = await h.emit("tool_call", { toolCallId: "c1", toolName, input: {}, ...extra });
			return result as { block?: boolean; reason?: string } | undefined;
		}

		test("blocks calls outside a restricted mode's allowlist, nested calls included", async () => {
			const session: Session = { entries: [], active: [...ALL] };
			const h = createHarness(session);
			h.ctx.cwd = root;
			await h.start();
			assert.equal(await toolCall(h, "bash"), undefined, "yolo blocks nothing");

			await h.mode("careful");
			assert.equal(await toolCall(h, "read"), undefined);
			const blocked = await toolCall(h, "bash");
			assert.equal(blocked?.block, true);
			assert.match(blocked?.reason ?? "", /not allowed in mode "careful"/);
			// e.g. re-activated by the MCP extension after the restriction
			assert.equal((await toolCall(h, "codemode"))?.block, true);
			assert.equal((await toolCall(h, "write", { toolCallId: "c1/1", parentToolCallId: "c1" }))?.block, true);
			assert.equal((await toolCall(h, "plannotator_submit_plan"))?.block, true);

			await h.mode("plan");
			assert.equal(await toolCall(h, "bash"), undefined, "plannotator owns plan mode's scope");
		});

		test("a restricted plannotator mode may call plannotator's phase tools", async () => {
			writeFileSync(join(root, "modes.json"), JSON.stringify({ scoped: { tools: ["read"], plannotator: true } }));
			const session: Session = { entries: [], active: [...ALL] };
			const h = createHarness(session);
			h.ctx.cwd = root;
			await h.start();
			await h.mode("scoped");
			assert.equal(await toolCall(h, "plannotator_submit_plan"), undefined);
			assert.equal(await toolCall(h, "plannotator_mark_done"), undefined);
			assert.equal((await toolCall(h, "bash"))?.block, true);
		});

		test("before_agent_start drops tools re-activated past the allowlist", async () => {
			const session: Session = { entries: [], active: [...ALL] };
			const h = createHarness(session);
			h.ctx.cwd = root;
			await h.start();
			await h.mode("careful");
			session.active = [...CAREFUL, "codemode"]; // the MCP extension re-activated codemode
			await beforeAgentStart(h);
			assert.deepEqual(session.active, CAREFUL);

			await h.mode("yolo");
			session.active = [...ALL, "codemode"];
			await beforeAgentStart(h);
			assert.deepEqual(session.active, [...ALL, "codemode"], "unrestricted modes are left alone");
		});
	});

	describe("plannotator over pi.events", () => {
		test("/mode plan enters planning, /mode yolo leaves it; enter is idempotent", async () => {
			const session: Session = { entries: [], active: [...ALL] };
			const p = fakePlannotator();
			const h = createHarness(session, { plannotator: p });
			h.ctx.cwd = root;
			await h.start();
			await settle();
			assert.deepEqual(p.requests, [], "yolo start sends nothing");

			await h.mode("plan");
			assert.equal(p.phase, "planning");
			await h.mode("careful");
			assert.equal(p.phase, "idle");
			assert.deepEqual(session.active, CAREFUL);
			assert.deepEqual(p.requests, ["enter", "status", "exit"]);

			p.phase = "planning"; // already planning (e.g. pi --plan)
			await h.mode("plan");
			assert.equal(p.phase, "planning", "a redundant enter never toggles planning off");
			assert.equal(h.notifications.filter((n) => n.level === "warning").length, 0);
		});

		test("resume in plan mode enters planning once plannotator is ready", async () => {
			const session: Session = {
				entries: [{ type: "custom", customType: "mode-manager", data: { mode: "plan", savedTools: null } }],
				active: [...ALL],
			};
			const p = fakePlannotator();
			const h = createHarness(session, { plannotator: p });
			h.ctx.cwd = root;
			await h.start("resume");
			await settle();
			assert.equal(h.status(), "Ⓜ plan");
			assert.equal(p.phase, "planning");
			assert.equal(h.notifications.filter((n) => n.level === "warning").length, 0);
		});

		test("an executing plan is neither re-entered nor cancelled", async () => {
			const session: Session = { entries: [], active: [...ALL] };
			const p = fakePlannotator("executing");
			const h = createHarness(session, { plannotator: p });
			h.ctx.cwd = root;
			await h.start();
			await h.mode("plan");
			assert.equal(p.phase, "executing");
			assert.ok(h.notifications.some((n) => n.message.includes("executing a plan")));

			const { sections } = await beforeAgentStart(h);
			assert.equal(sections.mode_instructions, undefined, "plannotator's execution framing wins");

			await h.mode("yolo");
			assert.equal(p.phase, "executing", "leaving plan mode keeps an approved plan executing");
		});

		test("regression: /tree from plan mode to a yolo point leaves planning", async () => {
			const session: Session = { entries: [], active: [...ALL] };
			const p = fakePlannotator();
			const h = createHarness(session, { plannotator: p });
			h.ctx.cwd = root;
			await h.start();
			await h.mode("plan");
			const planBranch = [...session.entries];
			assert.equal(p.phase, "planning");

			session.entries = [];
			await h.emit("session_tree", { newLeafId: null, oldLeafId: "x" });
			await settle();
			assert.equal(h.status(), "Ⓜ yolo");
			assert.equal(p.phase, "idle");

			session.entries = planBranch;
			await h.emit("session_tree", { newLeafId: "x", oldLeafId: null });
			await settle();
			assert.equal(h.status(), "Ⓜ plan");
			assert.equal(p.phase, "planning");
		});

		test("/tree between non-plannotator modes leaves planning toggled by hand alone", async () => {
			const session: Session = { entries: [], active: [...ALL] };
			const p = fakePlannotator();
			const h = createHarness(session, { plannotator: p });
			h.ctx.cwd = root;
			await h.start();
			await h.mode("careful");
			await h.mode("yolo");
			const yoloBranch = [...session.entries];
			p.phase = "planning"; // e.g. /plannotator-plan-mode in yolo

			session.entries = [];
			await h.emit("session_tree", { newLeafId: null, oldLeafId: "x" });
			await settle();
			assert.equal(p.phase, "planning");

			session.entries = yoloBranch.slice(0, 1); // the careful point
			await h.emit("session_tree", { newLeafId: "c", oldLeafId: null });
			await settle();
			assert.equal(h.status(), "Ⓜ careful");
			assert.equal(p.phase, "planning");
			assert.equal(p.requests.includes("exit"), false);
		});

		test("--start-mode careful over a persisted plan mode leaves planning after plannotator starts", async () => {
			const session: Session = {
				entries: [{ type: "custom", customType: "mode-manager", data: { mode: "plan", savedTools: null } }],
				active: [...ALL],
			};
			const p = fakePlannotator("planning");
			const h = createHarness(session, { plannotator: p, flag: "careful" });
			h.ctx.cwd = root;
			await h.start("startup");
			await settle();
			assert.equal(h.status(), "Ⓜ careful");
			assert.equal(p.phase, "idle");
			assert.deepEqual(session.active, CAREFUL);
		});
	});

	describe("published mode state", () => {
		test("emits mode-manager:changed on transitions and restores", async () => {
			const session: Session = { entries: [], active: [...ALL] };
			const p = fakePlannotator();
			const h = createHarness(session, { plannotator: p });
			h.ctx.cwd = root;
			await h.start();
			assert.deepEqual(h.changes.at(-1), { mode: "yolo", plannotator: false });

			await h.mode("plan");
			assert.deepEqual(h.changes.at(-1), { mode: "plan", plannotator: true, plannotatorPhase: "planning" });

			await h.mode("careful");
			assert.deepEqual(h.changes.at(-1), { mode: "careful", plannotator: false, plannotatorPhase: "idle" });

			session.entries = [];
			await h.emit("session_tree", { newLeafId: null, oldLeafId: "x" });
			assert.deepEqual(h.changes.at(-1), { mode: "yolo", plannotator: false, plannotatorPhase: "idle" });
			assert.equal(h.status(), "Ⓜ yolo", "setStatus stays as the built-in footer fallback");
		});

		test("answers mode-manager:request status", async () => {
			const session: Session = { entries: [], active: [...ALL] };
			const h = createHarness(session);
			h.ctx.cwd = root;
			await h.start();
			await h.mode("careful");

			const answers: unknown[] = [];
			h.events.emit("mode-manager:request", { action: "status", respond: (r: unknown) => answers.push(r) });
			h.events.emit("mode-manager:request", { action: "bogus", respond: (r: unknown) => answers.push(r) });
			h.events.emit("mode-manager:request", {
				action: "status",
				respond: () => {
					throw new Error("stale requester");
				},
			});
			assert.deepEqual(answers, [{ status: "handled", result: { mode: "careful", plannotator: false } }]);
		});
	});
});
