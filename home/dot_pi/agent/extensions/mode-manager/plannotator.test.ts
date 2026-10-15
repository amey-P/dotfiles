import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { PLANNOTATOR_REQUEST_CHANNEL, type PlannotatorPhase, requestPlanMode } from "./plannotator";

type Listener = (data: unknown) => void;

function fakeBus() {
	const listeners = new Map<string, Listener[]>();
	return {
		emit(channel: string, data: unknown) {
			for (const listener of listeners.get(channel) ?? []) listener(data);
		},
		on(channel: string, listener: Listener) {
			listeners.set(channel, [...(listeners.get(channel) ?? []), listener]);
		},
	};
}

interface Request {
	action: string;
	payload: { mode: string };
	respond: (response: unknown) => void;
}

/** Plannotator's handlePlanMode semantics: enter/exit are idempotent. */
function fakePlannotator(bus: ReturnType<typeof fakeBus>, state: { phase: PlannotatorPhase; readyAfter?: number }) {
	const seen: string[] = [];
	let calls = 0;
	bus.on(PLANNOTATOR_REQUEST_CHANNEL, (data) => {
		const request = data as Request;
		seen.push(request.payload.mode);
		calls++;
		if (state.readyAfter !== undefined && calls <= state.readyAfter) {
			request.respond({ status: "unavailable", error: "Plannotator context is not ready yet." });
			return;
		}
		const mode = request.payload.mode;
		if (mode === "enter" && state.phase === "idle") state.phase = "planning";
		if (mode === "exit") state.phase = "idle";
		// Plannotator answers asynchronously.
		queueMicrotask(() => request.respond({ status: "handled", result: { phase: state.phase } }));
	});
	return seen;
}

describe("requestPlanMode", () => {
	test("sends a plan-mode request and returns the phase", async () => {
		const bus = fakeBus();
		const state = { phase: "idle" as PlannotatorPhase };
		const seen = fakePlannotator(bus, state);
		assert.deepEqual(await requestPlanMode(bus, "status"), { status: "handled", phase: "idle" });
		assert.deepEqual(await requestPlanMode(bus, "enter"), { status: "handled", phase: "planning" });
		assert.deepEqual(await requestPlanMode(bus, "enter"), { status: "handled", phase: "planning" }, "idempotent");
		assert.deepEqual(await requestPlanMode(bus, "exit"), { status: "handled", phase: "idle" });
		assert.deepEqual(seen, ["status", "enter", "enter", "exit"]);
	});

	test("request carries the plannotator request shape", async () => {
		const bus = fakeBus();
		let request: (Request & { requestId: string }) | undefined;
		bus.on(PLANNOTATOR_REQUEST_CHANNEL, (data) => {
			request = data as Request & { requestId: string };
			request.respond({ status: "handled", result: { phase: "executing" } });
		});
		assert.deepEqual(await requestPlanMode(bus, "status"), { status: "handled", phase: "executing" });
		assert.equal(request?.action, "plan-mode");
		assert.deepEqual(request?.payload, { mode: "status" });
		assert.equal(typeof request?.requestId, "string");
	});

	test("retries while plannotator is unavailable, then succeeds", async () => {
		const bus = fakeBus();
		const state = { phase: "idle" as PlannotatorPhase, readyAfter: 2 };
		const seen = fakePlannotator(bus, state);
		const outcome = await requestPlanMode(bus, "enter", { retryDelayMs: 1 });
		assert.deepEqual(outcome, { status: "handled", phase: "planning" });
		assert.equal(seen.length, 3);
	});

	test("gives up after the retry budget", async () => {
		const bus = fakeBus();
		fakePlannotator(bus, { phase: "idle", readyAfter: 100 });
		const outcome = await requestPlanMode(bus, "enter", { retries: 2, retryDelayMs: 1 });
		assert.equal(outcome.status, "unavailable");
	});

	test("nobody listening: times out as absent", async () => {
		const outcome = await requestPlanMode(fakeBus(), "status", { timeoutMs: 5 });
		assert.deepEqual(outcome, { status: "absent" });
	});

	test("malformed answers and throwing emitters become errors", async () => {
		const bus = fakeBus();
		bus.on(PLANNOTATOR_REQUEST_CHANNEL, (data) => (data as Request).respond({ status: "handled", result: {} }));
		assert.equal((await requestPlanMode(bus, "status")).status, "error");

		const throwing = {
			emit() {
				throw new Error("stale ctx");
			},
		};
		assert.deepEqual(await requestPlanMode(throwing, "status"), { status: "error", error: "stale ctx" });
	});

	test("first answer wins; later answers are ignored", async () => {
		const bus = fakeBus();
		bus.on(PLANNOTATOR_REQUEST_CHANNEL, (data) => {
			const request = data as Request;
			request.respond({ status: "error", error: "first" });
			request.respond({ status: "handled", result: { phase: "idle" } });
		});
		assert.deepEqual(await requestPlanMode(bus, "status"), { status: "error", error: "first" });
	});
});
