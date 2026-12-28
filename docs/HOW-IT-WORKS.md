# How it works

What happens between your request and the Adobe app, and how results are checked.

## From request to app

```
MCP client ⇄ adobe-mcp-server (Node) ⇄ job file ⇄ After Effects (ExtendScript)
                                         ├─ background runner or panel picks it up (fast, AE stays behind), or
                                         └─ AfterFX -r / AppleScript DoScriptFile (no install; brings AE to the front)
```
Each call becomes one self-contained job with a unique id, and its result comes back in a file with that id. Results can't be mixed up or stale. The runner, the panel or the command line claims a job by renaming it, so a job never runs twice. Dialogs are suppressed while a job runs, so a script can't hang After Effects on a modal dialog.

## Results you can trust

Every change is read back from After Effects, and the result says what really happened:

| `outcome` | Meaning |
|---|---|
| `verified` | Applied, and the value read back matches the request |
| `partial` | Some of it applied; `failed` / `mismatches` say what didn't (e.g. a value out of range, a marker that replaced another) |
| `not_applied` | Nothing was confirmed (reported as an error, never as success) |
| `unknown` | After Effects started the command but never answered (e.g. a long render). Check before retrying; nothing is re-sent automatically |

Each change is one undo step named `MCP: ...`.

## Errors and dialogs

- Script errors come back with the message, ExtendScript line and a hint.
- If After Effects is blocked by a dialog, the tool fails fast with the dialog's title; `ae_dialogs` returns a **screenshot of the dialog** and can close it (same as Esc: OK for errors, Cancel for questions).
- Commands that time out are cancelled, so they never run later by surprise.
- `ae_logs` shows recent commands with timing and errors.

## When an app is busy or stuck

A command never hangs your AI app. If Photoshop, Premiere Pro or After Effects doesn't answer in time, the call ends with a clear message: whether the app never picked the command up (a dialog may be open) or started it and is still working (it may still finish, so don't repeat it blindly).

The status tools (`ae_status`, `pr_status`, `ps_status`) answer even while a command is stuck, and include a `busy` report:

- the command the app is running, and for how long
- how many commands are waiting behind it
- commands that timed out but may still be running, and ones that finished late (with whether they succeeded)
- for After Effects, the text of any open dialog

```json
"busy": {
  "running": { "cmd": "runJs", "started": true, "runningForSeconds": 2 },
  "queued": 1,
  "timedOut": [],
  "summary": "Photoshop has been running \"runJs\" for 2s. 1 more command is waiting behind it. Wait, or check Photoshop for an open dialog, before sending more changes."
}
```
