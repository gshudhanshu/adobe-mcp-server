# Adobe MCP Server: multi-app plan

Status: **draft for review** · 2026-12-14
Scope: After Effects (done), then Premiere Pro, Photoshop, Illustrator and InDesign on one shared core.

This plan is based on a study of the leading Adobe MCPs:
- leancoderkavy/premiere-pro-mcp (source)
- hetpatel-11/Adobe_Premiere_Pro_MCP (source and issues)
- ayushozha/AdobePremiereProMCP (source and issues)
- mikechambers/adb-mcp (source and issues)
- adobe/premierepro-types (the official UXP typings up to 27.1 beta)
- the ExtendScript references

---

## 1. What we learned

### How each app can be controlled today

| App | Scripting API | Can it run without a plugin? | Plan |
|---|---|---|---|
| After Effects | ExtendScript (UXP is beta in 27.1, GA ~Q2 2027) | **Yes**: `AfterFX -r` (Win), AppleScript `DoScriptFile` (Mac) | ✅ Done. Optional panel for speed |
| Premiere Pro | **UXP** (GA since 25.6) + legacy ExtendScript/QE (CEP panel only) | **No**: no command line, no COM | UXP plugin (`.ccx`) connects to our server |
| Photoshop | UXP + ExtendScript | **Yes**: COM `DoJavaScript` (Win), AppleScript `do javascript` (Mac) | Zero-install ExtendScript first, UXP later for batchPlay/Firefly |
| Illustrator | ExtendScript (UXP beta ~Q2 2027) | **Yes**: COM `DoJavaScript` / AppleScript | Zero-install ExtendScript |
| InDesign | UXP + ExtendScript | **Yes**: COM `DoScript` / AppleScript `do script` | Zero-install ExtendScript (UXP `.idjs` via DoScript later) |

**Our edge:** four of the five apps work with **nothing to install**. Every competitor needs a CEP/UXP panel per app, and panel installation is the #1 source of user complaints (unsigned CEP rejected by Premiere 26.5, PlayerDebugMode as a DWORD instead of a string, Developer Mode, UXP Developer Tool reloads after every restart).

### Mistakes competitors made that we must not repeat

1. **False success.** This is their largest bug class: tools returned `ok` when nothing changed. Examples are ripple delete, effects applied through QE that didn't render, transitions, export with no file written, and a move that shifted only the video side of a linked clip.
   - **Rule:** verify against the final state *after* the whole operation, including linked audio/video. Never treat "didn't throw" as success.
2. **Wrong target.** Falling back to the *active* sequence edited the wrong timeline in 14+ tools. Mapping DOM index to QE index hit gaps and transitions.
   - **Rule:** require explicit ids, and never silently fall back.
3. **Port fights.** Claude Desktop starts several copies of a server, and a fixed WebSocket port caused contention (premiere-pro-mcp #964/#992).
   - **Rule:** one hub owner plus relay (see §2).
4. **Windows specifics:**
   - MSIX AppData virtualization (we hit this too, already fixed).
   - Premiere's WebSocket crashes on Windows 26.3 (adb-mcp #32), so a polling fallback is needed.
   - PowerShell ACL checks time out under antivirus.
5. **Localization.** Matching effects and properties by English display names broke non-English hosts.
   - **Rule:** use matchName first, with display name only as a fallback.
6. **Huge payloads.** One sequence read was about 206k tokens.
   - **Rule:** paginate, cap sizes, and offer summary modes. Our AE `ae_comp_info` on a 290-layer comp needs this too.
7. **Duplicate edits after timeouts.**
   - **Rule:** idempotency keys on mutating calls. Never re-send a mutation automatically.
8. **Too many unverified tools.** 453 to 1,066 tools listed, most never run live.
   - **Rule:** ship verified tools only, keep a small default set plus tool search, and maintain a COVERAGE.md per app.
9. **Schema with top-level `anyOf`** broke every Claude request.
   - **Rule:** a CI test checks every tool schema.

---

## 2. Architecture

```
                         ┌──────────────── adobe-mcp-server (Node) ────────────────┐
 MCP client  ── stdio ──►│ tool registry (per-app packs + adobe_search_tools)       │
 (Claude, Cursor, …)     │ shared: receipts · idempotency · logs · dialogs · images │
                         │                                                          │
                         │  ExtendScript runner ──┬─ AE: AfterFX -r / panel (done)  │
                         │   (job files, ids)     ├─ PS/AI/ID: COM (Win) /          │
                         │                        │           AppleScript (Mac)     │
                         │  Plugin hub (WS) ──────┴─ Premiere UXP plugin (.ccx)     │
                         │   127.0.0.1, token     ◄── (later: AE/PS/ID UXP)         │
                         └──────────────────────────────────────────────────────────┘
```

### 2.1 Shared core (`src/core`)
- **ExtendScript runner,** generalized from the AE bridge:
  - one job file per call with a unique id
  - a self-contained library and atomic result file
  - cancel and started markers, a sweep of old jobs, and a serialized queue per app
- **Delivery adapters,** one per app:
  - `AfterFX -r`
  - COM: a PowerShell one-liner `New-Object -ComObject Photoshop.Application` → `DoJavaScriptFile`, running **one long-lived PowerShell host per app** so each call doesn't pay the 300–800 ms start-up cost (to be measured)
  - AppleScript (`osascript`)
- **Plugin hub,** a localhost WebSocket server:
  - binds 127.0.0.1 only, with a random per-install token in `~/.adobe-mcp/hub.json`
  - rejects connections that carry an `Origin` header
  - request ids, a versioned `hello` with app plus capabilities, heartbeats, 1 MB frame caps
  - an HTTP long-poll fallback for Premiere on Windows
- **Multi-instance:** the first server process takes a lock file and owns the hub port. Later processes become thin relays to the owner instead of fighting for the port. If the owner exits, the next one takes over.
- **Results:** every mutating tool returns a receipt:
  - `verified`: the change was read back and matches
  - `committed_unverified`: the change was made, but the readback couldn't confirm it
  - `not_applied`: refused before any change (safe to retry)
  - `unknown`: timeout or disconnect; inspect before retrying
- **Shared tools:** `adobe_status` (all apps), `adobe_search_tools`, `adobe_dialogs`, `adobe_logs`.
- **Packs:** `ADOBE_MCP_APPS=ae,pr,ps` decides which app tools are listed. The default is apps that are installed.

### 2.2 Premiere Pro adapter (UXP)
- **Plugin:** `plugins/premiere-uxp`, manifest v5, `premierepro` ≥ 25.6, `network.domains: "all"` (it must be the bare string), and `localFileSystem: "request"`.
- **Connection:** on load it reads the hub port and token, connects, and sends `hello`. Over a single connection it then runs commands dispatched from a map (`{id, cmd, args}` → `{id, ok, result|error, receipt}`).
- **Undo:** every mutation runs inside `project.lockedAccess(() => project.executeTransaction(cb, "MCP: …"))`, which gives one named undo step.
- **Install:**
  - `npx … install premiere` copies the plugin to `UXP/Plugins/External/<id>_<version>` and registers it in `UXP/PluginsInfo/v1/PPRO.json`, which is what Creative Cloud does for a `.ccx`. Verified: Premiere loads it at startup with no Creative Cloud app, UDT or Developer Mode. It must run from the user's own terminal: a packaged AI app writes to a private copy of AppData.
  - The doctor verifies the plugin is connected.
  - Fallback: double-click the `.ccx` (Creative Cloud shows a "not from Marketplace" warning).
- **ExtendScript-only gaps** (link/unlink, caption track from file, MOGRT parameter enumeration, auto-reframe, razor before 27.1): **phase 2**, via an *optional* signed CEP helper panel. Not in v1.

### 2.3 Photoshop / Illustrator / InDesign adapters
- Same pattern as After Effects: an ExtendScript library, ops, and readback, delivered by COM or AppleScript.
- Each app gets its own `*-lib.jsx` and `*-ops.jsx`, plus `preview` (export a downscaled PNG of the document) and dialog handling.
- **Photoshop UXP** (batchPlay, Firefly generative fill) is a later add-on through the same hub as Premiere.

---

## 3. Premiere Pro v1 tool set (verified tools only)

Target: about 35 tools, all tested live on Premiere 27.0. Tool names start with `pr_`.

| Area | Tools | API |
|---|---|---|
| Status | `pr_status` (version, project, sequences, plugin connection) | UXP |
| Project | `pr_project_overview` (bins/items, paginated), `pr_import`, `pr_create_bin`, `pr_move_items`, `pr_save_project` | UXP |
| Sequences | `pr_list_sequences`, `pr_sequence_info` (tracks/clips, paginated, explicit `sequenceId`), `pr_create_sequence` (from preset or from clips), `pr_set_sequence` (settings, in/out, work area, playhead), `pr_open_sequence` | UXP |
| Editing | `pr_insert_clip` / `pr_overwrite_clip`, `pr_move_clip`, `pr_trim_clip`, `pr_remove_clips` (lift or ripple; verified by rereading neighbors), `pr_set_clip_enabled`, `pr_duplicate_clip`, `pr_razor` (27.1+ UXP; refused with a clear message on older builds) | UXP |
| Effects | `pr_list_effects`, `pr_add_effect` (matchName first), `pr_remove_effect`, `pr_set_effect_params`, `pr_keyframes` (opacity, scale, position, volume, any parameter) | UXP |
| Transitions | `pr_add_transition` (video), `pr_remove_transition` | UXP |
| Audio | `pr_set_volume` (with keyframes), `pr_mute_track` | UXP |
| Markers | `pr_markers` (add, list, update, remove; comment, chapter, colors) | UXP |
| Captions | `pr_transcribe` (26.5+), `pr_export_transcript` | UXP |
| Graphics | `pr_insert_mogrt` with text values (27.0 `MogrtText`) | UXP |
| See the work | `pr_preview_frame` (`Exporter.exportSequenceFrame`, downscaled, returned as an image) | UXP |
| Export | `pr_export` (EncoderManager: immediate, or queued to AME; the file is verified on disk), `pr_export_xml` (FCPXML / OTIO / AAF) | UXP |
| Safety | `pr_undo`, `pr_run_uxp` (escape hatch, off unless enabled) | UXP |

**Not in v1, and written up in `COVERAGE-premiere.md`:**
- speed and time remapping (no API in UXP; the QE route is contested)
- masks
- in-place nesting
- link/unlink
- audio transitions
- text without MOGRTs

---

## 4. Install and update experience

| Step | Command |
|---|---|
| Add to your AI app | `claude mcp add adobe -s user -- npx -y adobe-mcp-server` (npm), with copy-paste configs for every client (already in the README) |
| Check everything | `npx adobe-mcp-server doctor` lists every installed Adobe app, how it's reached, a round-trip time, and the plugin/panel status |
| Premiere plugin | `npx adobe-mcp-server install premiere` (UPIA), or double-click `adobe-mcp.ccx` |
| AE panel (optional) | `npx adobe-mcp-server install-panel` |
| Update | Restart the AI app (npx fetches the latest). The panel has **Check for updates / Reload panel**. The Premiere plugin shows the same "update available" banner, and `update` reinstalls the `.ccx` |
| One-click bundle | `.mcpb` for Claude Desktop (tested on Windows and macOS before we claim it works) |

---

## 5. Milestones

| # | Milestone | Done when |
|---|---|---|
| M0 | **AE hardening** from these lessons | ✅ paging (`ae_comp_info`, `ae_project_overview`); outcome receipts on all AE writes; case-insensitive and matchName lookups + non-English tip; schema CI test. Live-tested on AE 27.0. npm publish waits on your npm account |
| M1 | **Core hub + Premiere read-only** | ✅ Hub (token, Origin check, owner/relay takeover, offline tests); UXP plugin installs without CC/UDT and auto-connects at Premiere start; `pr_status`, `pr_project_overview`, `pr_list_sequences`, `pr_sequence_info`, `pr_preview_frame` plus `pr_open_project`, `pr_import`, `pr_create_sequence`, `pr_save_project`, all verified live on Premiere 27.0 (Windows) |
| M2 | **Premiere editing** | ✅ `pr_place_clip`, `pr_move_clip`, `pr_trim_clip`, `pr_set_clip`, `pr_remove_clips` (lift/ripple), `pr_duplicate_clip`, `pr_markers` verified live on 27.0 incl. linked audio and cross-track ripple reporting; `pr_razor` refuses cleanly until 27.1 |
| M3 | **Premiere effects, export, graphics** | ✅ effects + keyframes, volume, transitions, MOGRT insert, export (file + ffprobe duration, non-blocking with `pr_export_status`), transcript read. MOGRT text not exposed by Premiere 27.0 |
| M4 | **Photoshop** | ✅ UXP plugin that loads at Photoshop start (no panel, no signing), 17 tools: documents, layers, text, adjustments, filters (pixel-checked), selections, canvas, place, preview, history; one history step per change with rollback on error. 27/27 live checks on Photoshop 26.5. COM fallback not needed |
| M5 | **Illustrator + InDesign (zero-install)** | Core document, object, text and export tools, previews |
| M6 | **Launch** | npm, `.mcpb`, MCP Registry / Glama / Smithery listings, demo GIFs for each app, a short video, translated README |

Each milestone ships on its own and updates the coverage docs. Nothing is listed as working until it has been run live.

---

## 6. Decisions needed from you

1. **npm publishing.** Publishing as `adobe-mcp-server` gives `npx -y adobe-mcp-server` and faster starts. It needs your npm account (you run `npm login` once; I never handle the password).
2. **Premiere minimum version: 25.6+ only (UXP).** Older versions would need the CEP panel that users struggle to install. Recommendation: 25.6+ only.
3. **Order after Premiere.** Photoshop next (largest audience), or InDesign (the field is empty, nobody has more than about 70 stars)?
4. **Escape hatches.** `ae_run_script` is on by default today. Should the raw-script tools for new apps be **off by default** (safer, like premiere-pro-mcp) or on (more capable)?

## 7. Risks

- **UXP API drift.** Premiere's API changed between 25.6, 26.3, 26.5 and 27.0 (for example `Application` was removed in 27.0). Mitigation: feature-detect methods at runtime and report capabilities in `hello`.
- **The `.ccx` trust warning** may put some users off. Mitigation: clear README screenshots, and the UPIA command install.
- **COM latency for Photoshop / Illustrator / InDesign** is unmeasured. Mitigation: a persistent PowerShell host per app, and a UXP plugin if that's still too slow.
- **No Mac to test on.** The AppleScript paths stay marked "untested" until someone with a Mac verifies them (we'll ask contributors).
