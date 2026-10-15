/**
 * Plannotator plan-mode control over pi's shared event bus.
 *
 * Plannotator answers `plannotator:request` events (see
 * @plannotator/pi-extension/plannotator-events.ts, PLANNOTATOR_REQUEST_CHANNEL)
 * with idempotent `enter` / `exit` / `status` plan-mode actions. Driving it
 * this way replaces dispatching its `/plannotator-plan-mode` toggle and
 * guessing its phase from session entries: the answer is plannotator's live
 * phase, so there is no stale-phase window and a redundant enter never
 * toggles planning off.
 *
 * Two non-answers are handled here:
 * - `unavailable`: plannotator is loaded but has no active session context
 *   yet (its own session_start has not run). Retried a few times.
 * - nobody answers: plannotator is not loaded, so `respond` is never called.
 *   A timeout turns that into `absent`.
 */

import { randomUUID } from "node:crypto";

/** Request channel plannotator listens on (plannotator-events.ts). */
export const PLANNOTATOR_REQUEST_CHANNEL = "plannotator:request";

/**
 * Tools plannotator adds for a phase and removes again when it ends
 * (tool-scope.ts: PLAN_SUBMIT_TOOL, PLAN_MARK_DONE_TOOL). They are never part
 * of a mode's own tool set.
 */
export const PLANNOTATOR_PHASE_TOOLS: ReadonlySet<string> = new Set(["plannotator_submit_plan", "plannotator_mark_done"]);

export type PlannotatorPhase = "idle" | "planning" | "executing";
export type PlanModeAction = "enter" | "exit" | "status";

export type PlanModeOutcome =
	| { status: "handled"; phase: PlannotatorPhase }
	| { status: "unavailable" | "error"; error?: string }
	| { status: "absent" };

/** The slice of pi's EventBus this module needs. */
export interface EventEmitterLike {
	emit(channel: string, data: unknown): void;
}

export interface PlanModeRequestOptions {
	/** How long to wait for any answer before treating plannotator as absent. */
	timeoutMs?: number;
	/** Extra attempts after an `unavailable` answer. */
	retries?: number;
	/** Pause between `unavailable` retries. */
	retryDelayMs?: number;
}

/** Matches plannotator's own PLANNOTATOR_TIMEOUT_MS. */
const DEFAULT_TIMEOUT_MS = 5_000;
const DEFAULT_RETRIES = 20;
const DEFAULT_RETRY_DELAY_MS = 25;

function isPhase(value: unknown): value is PlannotatorPhase {
	return value === "idle" || value === "planning" || value === "executing";
}

function normalize(response: unknown): PlanModeOutcome {
	const r = response as { status?: unknown; result?: { phase?: unknown }; error?: unknown } | null;
	if (r?.status === "handled") {
		const phase = r.result?.phase;
		if (isPhase(phase)) return { status: "handled", phase };
		return { status: "error", error: "plannotator answered without a valid phase" };
	}
	const error = typeof r?.error === "string" ? r.error : undefined;
	if (r?.status === "unavailable") return { status: "unavailable", error };
	return { status: "error", error: error ?? "unexpected plannotator response" };
}

function requestOnce(events: EventEmitterLike, action: PlanModeAction, timeoutMs: number): Promise<PlanModeOutcome> {
	return new Promise((resolve) => {
		let settled = false;
		const finish = (outcome: PlanModeOutcome) => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			resolve(outcome);
		};
		const timer = setTimeout(() => finish({ status: "absent" }), timeoutMs);
		try {
			events.emit(PLANNOTATOR_REQUEST_CHANNEL, {
				requestId: randomUUID(),
				action: "plan-mode",
				payload: { mode: action },
				respond: (response: unknown) => finish(normalize(response)),
			});
		} catch (err) {
			finish({ status: "error", error: err instanceof Error ? err.message : String(err) });
		}
	});
}

/**
 * Ask plannotator to enter/exit plan mode or report its phase. Never throws.
 * `enter` is a no-op while planning or executing; `exit` leaves any phase.
 */
export async function requestPlanMode(
	events: EventEmitterLike,
	action: PlanModeAction,
	options: PlanModeRequestOptions = {},
): Promise<PlanModeOutcome> {
	const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
	const retries = options.retries ?? DEFAULT_RETRIES;
	const retryDelayMs = options.retryDelayMs ?? DEFAULT_RETRY_DELAY_MS;
	let outcome = await requestOnce(events, action, timeoutMs);
	for (let attempt = 0; attempt < retries && outcome.status === "unavailable"; attempt++) {
		await new Promise((resolve) => setTimeout(resolve, retryDelayMs));
		outcome = await requestOnce(events, action, timeoutMs);
	}
	return outcome;
}
