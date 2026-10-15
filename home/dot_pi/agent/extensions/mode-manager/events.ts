/**
 * Mode-manager's public surface for other extensions.
 *
 * Extensions are loaded separately, so consumers must not import this file:
 * powerline-statusline/values/mode.ts duplicates these strings. Keep both
 * sides in sync.
 */

import type { PlannotatorPhase } from "./plannotator";

/** Emitted on every mode transition and restore, payload: ModeState. */
export const MODE_CHANGED_CHANNEL = "mode-manager:changed";
/**
 * Request channel: `{ action: "status", respond }` is answered with
 * `respond({ status: "handled", result: ModeState })`.
 */
export const MODE_REQUEST_CHANNEL = "mode-manager:request";
/** ctx.ui.setStatus key (`Ⓜ <mode>`), the fallback for pi's built-in footer. */
export const MODE_STATUS_KEY = "mode-manager";

export interface ModeState {
	/** Active mode name. */
	mode: string;
	/** Whether the active mode drives plannotator's plan mode. */
	plannotator: boolean;
	/** Plannotator's phase as of mode-manager's last request; absent when unknown. */
	plannotatorPhase?: PlannotatorPhase;
}
