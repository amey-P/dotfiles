# mode-manager

Configured modes that selectively allow tools, cycleable by the user. The
default mode is `yolo` (no restrictions).

## Built-in modes

| Mode      | Tools                         | Notes |
|-----------|-------------------------------|-------|
| `yolo`    | all                           | Default. No gates. |
| `plan`    | managed by plannotator        | Enters Plannotator's plan mode over `pi.events`. Plannotator adds `plannotator_submit_plan`, gates writes to markdown inside cwd, and runs the browser plan review. Without plannotator installed, a plannotator-free instruction set is used instead. |
| `careful` | `read`, `grep`, `find`, `ls`  | Read-only. |

## Usage

```
/mode                 open the mode selector
/mode <name>          switch directly (e.g. /mode plan)
/mode next            cycle to the next mode
Alt+M                 cycle to the next mode
pi --start-mode plan  start in a specific mode
```

`--start-mode` applies when pi starts (fresh or `pi -c` / `--session`) and to
`/new`; `/reload`, `/resume` and `/fork` keep the mode recorded on the branch,
since the user chose it after startup.

The flag is `--start-mode`, not `--mode`: `--mode` is pi's built-in output
format flag (text|json|rpc) and built-in flags shadow extension flags.

Alt+M was chosen because Ctrl+G is pi's `app.editor.external` binding (see
`docs/plans/2026-10-15-mode-manager/shortcut.md`).

## Custom modes

Modes are merged, later wins per name:

1. Built-ins (`config.ts`, `BUILTIN_MODES`).
2. Global `~/.pi/agent/modes.json`.
3. Project `<cwd>/.pi/modes.json`, **only when the project is trusted**
   (`ctx.isProjectTrusted()`); a project file can widen tool access and inject
   prompt text, so untrusted projects are ignored with a warning.

Each entry:

```json
{
  "<name>": {
    "description": "shown in the selector",
    "tools": ["read", "grep"],
    "plannotator": false,
    "instructions": "injected as the <mode_instructions> system prompt section"
  }
}
```

- Omit `tools` for unrestricted; `[]` means no tools.
- `tools` is enforced on every tool call (`tool_call` handler), including
  calls a tool makes through `ctx.executeTool` (e.g. codemode scripts), so a
  tool another extension re-activates (pi's MCP extension activates
  `codemode`) still cannot run. Such tools are also dropped from the active
  set before each run. A mode with both `tools` and `plannotator: true` may
  additionally call plannotator's phase tools (`plannotator_submit_plan`,
  `plannotator_mark_done`).
- `next` is reserved (it is a `/mode` subcommand).
- Validation fails closed: a malformed entry is dropped (and reported), never
  degraded to unrestricted tools.
- Reusing a built-in name overrides the built-in.

This repo tracks a starter `agent/modes.json` with a read-only `review` mode
(P0–P3 findings). `config.test.ts` validates the real file and checks that it
does not shadow a built-in.

## State and persistence

The active mode and the tool set captured before the first restriction are
written as custom session entries on every transition, so resume, `/reload`
and `/tree` navigation restore both from the current branch (`state.ts`).

Unrestricted modes also record the tool set they put in place. pi rebuilds the
active tools on resume and `/tree` from the last *run's* loadout, which is
still restricted when the switch to an unrestricted mode was not followed by a
prompt; restoring such a mode adds the recorded set back (it only adds tools,
never removes what pi restored).

Plannotator's phase tools (`plannotator_submit_plan`, `plannotator_mark_done`)
are never saved or restored: plannotator adds and removes them itself. When a
restricted mode has no usable record (entries from before tool sets were
persisted), the fallback is every registered `direct`-exposure tool.

## Events contract

Other extensions must not import this one (extensions are loaded separately).
They talk to it over `pi.events`; the channel names live in `events.ts` and are
duplicated by consumers (`powerline-statusline/values/mode.ts`). Keep both
sides in sync.

| Channel                 | Direction | Payload |
|-------------------------|-----------|---------|
| `mode-manager:changed`  | emitted   | `ModeState` on every transition and restore |
| `mode-manager:request`  | answered  | `{ action: "status", respond }` → `respond({ status: "handled", result: ModeState })` |

```ts
interface ModeState {
  mode: string;                                       // active mode name
  plannotator: boolean;                               // mode drives plannotator plan mode
  plannotatorPhase?: "idle" | "planning" | "executing"; // last known, absent if unknown
}
```

As a fallback for pi's built-in footer, the mode is also shown via
`ctx.ui.setStatus("mode-manager", "Ⓜ <mode>")`.

### Plannotator

mode-manager drives plannotator through plannotator's own event API
(`plannotator:request` with idempotent `enter` / `exit` / `status` actions,
see `plannotator.ts`), not by dispatching its toggle command. Requests are
serialized; an `unavailable` answer (plannotator's session not started yet) is
retried, and no answer within 5 s means plannotator is absent. An approved plan
that is executing is never cancelled by a mode switch. Switching modes or navigating
with `/tree` only leaves planning when going from a plannotator mode to one
that is not; planning toggled on by hand in another mode is left alone.

## Files

- `index.ts` — wiring: commands, shortcut, flag, session hooks, prompt section.
- `config.ts` — built-ins, `modes.json` loading and validation (pure).
- `state.ts` — session entry encoding and branch restore (pure).
- `plannotator.ts` — plan-mode requests over the event bus.
- `events.ts` — public channel names and `ModeState`.
