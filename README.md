# Adobe MCP Server

[![CI](https://github.com/gshudhanshu/adobe-mcp-server/actions/workflows/ci.yml/badge.svg)](https://github.com/gshudhanshu/adobe-mcp-server/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/adobe-mcp-server.svg)](https://www.npmjs.com/package/adobe-mcp-server)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

**Website:** [gshudhanshu.github.io/adobe-mcp-server](https://gshudhanshu.github.io/adobe-mcp-server/), with screenshots, setup for every AI app, and a searchable list of every tool.

Let AI agents (Claude, Cursor, Codex, VS Code…) work inside **Adobe After Effects**, **Premiere Pro**, **Photoshop** and **Illustrator**, in the app you already have open. The agent makes the change, gets back what actually changed, and can look at the result as an image before it says it's done.

| App | What the agent can do | Needs |
|---|---|---|
| **After Effects** 2024–2027 | Build comps, animate layers, keyframes and expressions, effects and presets, text, masks, shapes, 3D, render queue, rendered frame previews, beats and pauses from audio | Nothing (a background runner, recommended, keeps it from coming to the front) |
| **Premiere Pro** 25.6+ *(preview)* | Read projects and timelines, import media, organize bins, build sequences, insert, overwrite, trim, ripple delete, markers, effects, keyframes, transitions, volume, Motion Graphics templates, relink and proxies, metadata, export, FCP XML / OTIO / AAF, transcripts, jump cuts, ducking, audio sync, vertical versions | A small plugin |
| **Photoshop** 24.2+ *(preview)* | Documents, pixel, text, color and adjustment layers, filters, Select Subject, Remove Background, masks, layer styles, canvas and crop, color modes, recorded Actions, pixel measurements, placed images, previews | A small plugin |
| **Illustrator** 2025 *(preview)* | Documents, artboards, layers, shapes, Bezier curves and SVG paths, dashed strokes, text in any installed font (also on a path or inside a shape), Pathfinder, masks, align and distribute, swatches and gradients, placed images, PNG, JPG and SVG export, previews | Nothing (optional status panel) |

- **Checks its own work.** Every change is read back from the app. Each result says *verified*, *partial* (with what didn't apply) or *not applied*. A tool that fails never reports success.
- **Sees the result.** `ae_preview_frame`, `pr_preview_frame`, `ps_preview` and `ai_preview` return an image, so the agent can look before saying it's done.
- **One undo per action.** Each change is a single step in Edit › Undo (or the History panel), named `MCP: …` where the app allows.
- **Shows what it's doing.** In every app a docked Adobe MCP panel shows the running command and recent commands with their result.
- **Uses names, not just numbers.** Refer to comps, layers and items by name, index or a stable id.
- **Handles dialogs.** If a dialog blocks the app, the agent is told what it says and can close it, instead of waiting forever.
- **Windows and macOS.** Open source, MIT. The plugins talk to the server only on 127.0.0.1, with a private token.

## Quick start

1. Install **[Node.js 20 or newer](https://nodejs.org)**.
2. Add the server to your AI app (pick yours below).
3. Set up your Adobe apps with one command, in your own terminal (on Windows, opened with **Run as administrator** for the docked After Effects panel):
   ```
   npx -y adobe-mcp-server@latest install
   ```
   Then restart those apps.
4. Ask your AI: *"Check the After Effects connection"* (or Premiere, Photoshop, Illustrator).

After Effects and Illustrator work even without step 3.

**Optional: [ffmpeg](https://ffmpeg.org)** for the audio tools (jump cuts, ducking, audio sync, beats, loudness). Windows: `winget install ffmpeg`. macOS: `brew install ffmpeg`. Then restart your AI app.

## Things to ask

- **After Effects:** *"Make a 5-second title that fades in and slides up, then show me a frame."*
- **After Effects:** *"Where are the beats in the music layer? Line the title animation up with them."*
- **Premiere Pro:** *"Remove the pauses from this interview, then cut every 'um' using the transcript."*
- **Premiere Pro:** *"Lower the music while someone is speaking, and make a vertical version of this sequence."*
- **Premiere Pro:** *"Line up the camera clip with the separate audio recording."*
- **Photoshop:** *"Remove the background, add a drop shadow, and tell me if any highlights are clipped."*
- **Photoshop:** *"Play my 'Web export' Action on this document."*
- **Illustrator:** *"Draw a heart with smooth curves and run the text 'Forever' along its edge."*

## Install

The same command works in every client:

```
npx -y adobe-mcp-server@latest
```

<details open>
<summary><b>Claude Code</b></summary>

```bash
claude mcp add adobe -s user -- npx -y adobe-mcp-server@latest
```
`-s user` makes it available in every project. Check with `claude mcp list`.
</details>

<details>
<summary><b>Claude Desktop</b></summary>

Open **Settings › Developer › Edit Config** and add:

```json
{
  "mcpServers": {
    "adobe": {
      "command": "npx",
      "args": ["-y", "adobe-mcp-server@latest"]
    }
  }
}
```
Save and fully quit Claude Desktop (tray icon › Quit), then reopen it.
The config file is `%APPDATA%\Claude\claude_desktop_config.json` on Windows and `~/Library/Application Support/Claude/claude_desktop_config.json` on macOS.
</details>

<details>
<summary><b>Cursor</b></summary>

**Settings › MCP › Add new global MCP server**, or edit `~/.cursor/mcp.json`:

```json
{
  "mcpServers": {
    "adobe": { "command": "npx", "args": ["-y", "adobe-mcp-server@latest"] }
  }
}
```
</details>

<details>
<summary><b>VS Code (GitHub Copilot agent mode)</b></summary>

```bash
code --add-mcp "{\"name\":\"adobe\",\"command\":\"npx\",\"args\":[\"-y\",\"adobe-mcp-server@latest\"]}"
```
Or add it to `.vscode/mcp.json`:

```json
{
  "servers": {
    "adobe": { "type": "stdio", "command": "npx", "args": ["-y", "adobe-mcp-server@latest"] }
  }
}
```
</details>

<details>
<summary><b>Windsurf</b></summary>

Edit `~/.codeium/windsurf/mcp_config.json`:

```json
{
  "mcpServers": {
    "adobe": { "command": "npx", "args": ["-y", "adobe-mcp-server@latest"] }
  }
}
```
</details>

<details>
<summary><b>OpenAI Codex CLI</b></summary>

Edit `~/.codex/config.toml`:

```toml
[mcp_servers.adobe]
command = "npx"
args = ["-y", "adobe-mcp-server@latest"]
```
</details>

<details>
<summary><b>Gemini CLI</b></summary>

Edit `~/.gemini/settings.json`:

```json
{
  "mcpServers": {
    "adobe": { "command": "npx", "args": ["-y", "adobe-mcp-server@latest"] }
  }
}
```
</details>

<details>
<summary><b>Any other MCP client</b></summary>

Run `npx -y adobe-mcp-server@latest` as a **stdio** server. To skip downloading on every start, install it once (`npm install -g adobe-mcp-server`) and use `adobe-mcp-server` as the command.
</details>

## Set up all your Adobe apps at once

Run this once in your own terminal (not from inside an AI app). On Windows, open it with **Run as administrator** (signed in as yourself) so the After Effects panel can go into the app's folder. On macOS, run it without `sudo`, so the plugins go into your own Library:

```sh
npx -y adobe-mcp-server@latest install
```

It finds which Adobe apps you have and sets up each one: the Photoshop and Premiere Pro plugins, the Illustrator status panel, and for After Effects the background runner and panel. Then restart those apps. Without admin rights everything except the After Effects files still installs. The sections below cover each app on its own.

## Premiere Pro setup

Premiere Pro has no command-line way to run scripts, so it needs a small UXP plugin (Premiere Pro **25.6 or newer**).

1. **Install the plugin.** Run this in your own terminal (PowerShell, Terminal), not from inside an AI app:
   ```bash
   npx -y adobe-mcp-server@latest install premiere
   ```
   It copies the plugin into Adobe's plugin folder, the same place Creative Cloud puts plugins. No signing, no Developer Mode, no UXP Developer Tool.
2. **Restart Premiere Pro.** The plugin starts with Premiere and connects to the MCP server by itself. To see its status, open **Window › UXP Plugins › Adobe MCP**.
3. Ask your AI: *"Check the Premiere Pro connection"*.

The plugin connects to the MCP server on `127.0.0.1` (port 47653, change it with `ADOBE_MCP_PORT`), using a private token that the installer saves next to it. Nothing else on your computer or network can send it commands. When several AI apps run the server at the same time, they share one connection.

Remove it with `npx -y adobe-mcp-server@latest uninstall premiere`.

## Photoshop setup

Photoshop also uses a small UXP plugin (Photoshop **24.2 or newer**).

1. **Install the plugin.** In your own terminal (not from inside an AI app):
   ```bash
   npx -y adobe-mcp-server@latest install photoshop
   ```
2. **Restart Photoshop.** The plugin loads with Photoshop and connects on its own; you don't need to open its panel (it's under **Plugins › Adobe MCP** if you want to see its status).
3. Ask your AI: *"Check the Photoshop connection"*.

Every change is one history step named "MCP: …", so you can undo it in Photoshop too. Remove it with `npx -y adobe-mcp-server@latest uninstall photoshop`. Feature matrix: [COVERAGE-photoshop.md](COVERAGE-photoshop.md).

## Illustrator setup

Nothing to install. Open Illustrator (tested with 2025; older versions with ExtendScript should work), then ask your AI: *"Check the Illustrator connection"*.

- On Windows the server calls Illustrator through COM; on macOS through AppleScript (`do javascript`). The first call may take a second or two.
- Coordinates are points from the top-left of the active artboard, with y growing downward.
- Every ai_* change is one step in Edit › Undo; `ai_history` undoes it too.
- If Illustrator shows a dialog, scripts wait behind it. `ai_status` says so, and `ai_dialogs` shows it (with a screenshot) or closes it.

**Optional: a docked status panel.** It shows whether your AI app is connected, the command running now, and the recent commands with their result (verified, partly applied or failed, with the error). Commands work without it.

```sh
npx -y adobe-mcp-server@latest install illustrator
```

Restart Illustrator, then open **Window › Extensions › Adobe MCP** and dock it anywhere. Illustrator only offers older-style (CEP) panels to outside developers, and it loads unsigned ones only when `PlayerDebugMode` is on. The installer turns it on for your user account (Windows: `HKCU\Software\Adobe\CSXS.9` to `CSXS.13`; macOS: `com.adobe.CSXS.<n>` defaults). That setting lets any unsigned CEP panel load. To undo: `uninstall illustrator`, then delete the `PlayerDebugMode` values if no other panel needs them.

Feature matrix: [COVERAGE-illustrator.md](COVERAGE-illustrator.md).

## After Effects setup

- **Allow scripts to write files.** In **Edit › Preferences › Scripting & Expressions** (macOS: **After Effects › Settings**), tick **Allow Scripts to Write Files and Access Network**. Results come back through files, so this is required.
- **Recommended: work in the background.** Run `npx -y adobe-mcp-server@latest install` from a terminal opened **as administrator** (macOS: with `sudo`) and restart After Effects. A small startup script then runs commands inside After Effects, so it **never comes to the front** while you work in another program, and commands are about 8× faster (about 100 ms instead of 800 ms). Without it, commands go through After Effects' command line, which brings AE to the front each time; `ae_status` tells you which route is in use.
  - **No restart, no admin:** **File › Scripts › Run Script File…** › `%USERPROFILE%\.adobe-mcp\AdobeMCP-background.jsx` (macOS: `~/Library/Application Support/adobe-mcp/AdobeMCP-background.jsx`) starts it for this session. The server writes this file every time it starts.
- **Optional: the Adobe MCP panel** (**Window › AdobeMCP.jsx**, installed by the same command) shows what's running and the recent commands with their result. Its **Enabled** box pauses the background runner too. Without admin rights, run `%USERPROFILE%\.adobe-mcp\AdobeMCP.jsx` the same way to get it floating.

### Check it works

```bash
npx -y adobe-mcp-server@latest doctor
```
```
After Effects: C:\Program Files\Adobe\Adobe After Effects 2027\Support Files\AfterFX.com (running)
Background runner or panel: active
Premiere plugin: connected (Premiere 27.0.0, plugin 0.6.0) via hub port 47653 [owner]
Photoshop plugin: connected (Photoshop 26.5.0, plugin 0.6.0)
Illustrator: C:\Program Files\Adobe\Adobe Illustrator 2025\Support Files\Contents\Windows\Illustrator.exe (running)
Illustrator round trip: OK in 140 ms (Illustrator 29.3.1, 1 documents open)
Round trip: OK in 97 ms via panel (AE 27.0.1x10, project "MyProject.aep")
```

## Updating

- **Server:** restart your AI app. With `adobe-mcp-server@latest` in its config, `npx` fetches the new version from npm when it starts. If you installed it globally, run `npm install -g adobe-mcp-server` again.
- **Panel:** click **Check for updates** in the Adobe MCP panel. It asks npm and tells you how to update your install; afterwards click **Reload panel**. Reload loads the newest panel code without restarting After Effects.
- **Docked panel in Program Files / Applications:** run `npx -y adobe-mcp-server@latest update` as administrator. It checks the version and refreshes every installed panel file.
- **Premiere and Photoshop plugins:** click **Update plugin** in the Adobe MCP panel (it appears when your server has a newer plugin), or ask your AI to run `pr_update_plugin` or `ps_update_plugin`. Then restart that app. The plugin installs its own files, so this works even when your AI app runs in a sandbox. **Check for updates** in the panel asks npm for a newer server.
- **Automatic notice:** `ae_status` tells your AI when a new version is out. The check runs at most twice a day, and `ADOBE_MCP_NO_UPDATE_CHECK=1` turns it off.

## Uninstall

1. Remove the `adobe` entry from your AI app's MCP config, or run `claude mcp remove adobe`.
2. Remove the app files: `npx -y adobe-mcp-server@latest uninstall aftereffects` (as administrator on Windows; it removes the panel and the background runner), and the same with `premiere`, `photoshop` or `illustrator`.
3. Delete the bridge folder: `%USERPROFILE%\.adobe-mcp` (macOS: `~/Library/Application Support/adobe-mcp`).

## Troubleshooting

| Symptom | Fix |
|---|---|
| `After Effects did not answer` | Enable **Allow Scripts to Write Files and Access Network** (see above). Close any open dialog in AE. |
| `After Effects is showing a dialog` | Ask the AI to call `ae_dialogs`. It returns a screenshot of the dialog and can close it. |
| Timeouts while Media Encoder or Premiere renders an AE comp | Start the background runner or open the Adobe MCP panel (see [After Effects setup](#after-effects-setup)). Commands then go straight to your AE window. |
| After Effects comes to the front on every command | Start the background runner (see [After Effects setup](#after-effects-setup)). `ae_status` shows which route is in use. |
| `Audio analysis needs ffmpeg` | Install ffmpeg and restart your AI app, or set `ADOBE_MCP_FFMPEG` to its full path. |
| Premiere can't transcribe: the language pack is missing | Download it in Premiere (**Window › Text › Transcript**), or ask the AI to import a Whisper transcript file with `pr_transcript`. |
| Jump cuts of a sequence come out as nested pieces | Expected: splitting clips in place needs Premiere 27.1. Cut from the clip instead of the sequence to get normal clips. The original sequence is never changed. |
| `npx` not found (Windows clients) | Use `"command": "cmd", "args": ["/c", "npx", "-y", "adobe-mcp-server@latest"]`. |
| Wrong After Effects version picked | Set `AE_MCP_EXECUTABLE` to the full path of `AfterFX.com` (Windows) or the `.app` (macOS). |
| `The Adobe MCP plugin in Premiere Pro is not connected` | Run `install premiere` **from your own terminal** (an AI app may write to a private copy of AppData that Premiere can't see), then restart Premiere. Check **Window › UXP Plugins › Adobe MCP**. |
| Premiere's Home screen stays in front after the AI opens a project | Close it with the **×** at its top right. Premiere's API can't close it. |
| A Premiere export or preview never finishes | Templates made in After Effects render through After Effects in the background and can stall. `pr_export` returns "rendering" instead of hanging; check later with `pr_export_status`. Other tools keep working. |
| Anything else | Ask the AI to call `ae_logs`, or run `doctor`, and [open an issue](https://github.com/gshudhanshu/adobe-mcp-server/issues). |

## Tools

107 tools: After Effects 24, Premiere Pro 39, Photoshop 21, Illustrator 23. **What works and what Adobe doesn't allow:** [After Effects](COVERAGE.md), [Premiere Pro](COVERAGE-premiere.md), [Photoshop](COVERAGE-photoshop.md), [Illustrator](COVERAGE-illustrator.md).

### After Effects

| Tool | What it does |
|---|---|
| `ae_status` | Connection, version, open project, active comp |
| `ae_project_overview` | All comps (and optionally footage and folders) with ids |
| `ae_comp_info` | Comp settings, layers, markers (paged for big comps, `brief` mode) |
| `ae_layer_info` | Property tree with values, keyframes and expressions (filterable) |
| `ae_list_effects` | Search installed effects, including third-party plug-ins |
| `ae_create_comp` / `ae_set_comp` | Create or change compositions |
| `ae_add_layer` | Text, solid, adjustment, shape (rect, ellipse, polygon, star), null, camera, light, footage |
| `ae_set_layer` | Switches, timing, parent, blend mode, and any property by path, each read back |
| `ae_keyframes` | Keyframes with ease, linear, hold or custom influence |
| `ae_expression` | Set an expression and get back its evaluated value and any error |
| `ae_add_effect` | Apply an effect by name or matchName and set its parameters |
| `ae_markers` | Comp or layer markers |
| `ae_analyze_audio` | Beats, pauses and loudness of a layer or file, as markers if you like (needs ffmpeg) |
| `ae_layer_op` | Duplicate, delete, reorder, select, track matte, precompose |
| `ae_import` | Footage, images, audio, image sequences |
| `ae_preview_frame` | **Render a frame and return it as an image** |
| `ae_render` | Add to the Render Queue with templates, and render |
| `ae_save_project` / `ae_undo` / `ae_launch` | Project housekeeping |
| `ae_dialogs` | Detect a blocking dialog, return a screenshot of it, close it |
| `ae_logs` | Recent commands with timing and errors |
| `ae_run_script` | Run any ExtendScript for gaps the other tools don't cover. Turn it off with `AE_MCP_DISABLE_SCRIPT=1` |

Property paths look like `Position`, `Transform/Opacity`, `Text/Source Text`, or `Effects/Gaussian Blur/Blurriness`. Names are case-insensitive, and matchNames (`ADBE Transform Group/ADBE Position`) work in every language version of After Effects.

### Premiere Pro (preview)

| Tool | What it does |
|---|---|
| `pr_status` | Connection, Premiere version, open project, active sequence, available updates |
| `pr_update_plugin` | Install the newer bundled plugin into Premiere (then restart Premiere) |
| `pr_project_overview` | Bins and items with ids, bin paths and media paths (paged) |
| `pr_list_sequences` | Sequences with ids, size, frame rate, duration, track counts |
| `pr_sequence_info` | Tracks, clips (timeline and source times), effects, markers (paged) |
| `pr_preview_frame` | **Export a sequence frame and return it as an image** |
| `pr_open_project` | Open a project, or create a new one |
| `pr_import` | Import media; returns the new item ids |
| `pr_create_sequence` | New sequence, empty or from clips |
| `pr_save_project` | Save or Save As, checked on disk |
| `pr_place_clip` | Insert or overwrite a project item at a time and track |
| `pr_move_clip` | Move a clip to a time or by an offset |
| `pr_trim_clip` | Change timeline start/end or source in/out |
| `pr_set_clip` | Enable, disable or rename a clip |
| `pr_remove_clips` | Lift or ripple delete; lists every clip that moved |
| `pr_duplicate_clip` | Copy a clip along the timeline or to another track |
| `pr_razor` | Split at a time (Premiere 27.1+) |
| `pr_markers` | Add, edit in place (name, comment, type, color, duration, move) and remove markers |
| `pr_bins` | Create bins, move items into them, rename or delete items |
| `pr_tracks` | Mute, unmute or rename tracks |
| `pr_subsequence` | A new sequence from the part between in and out points |
| `pr_metadata` | Read or set clip XMP metadata (title, description, log note, scene…) |
| `pr_media` | Relink offline media, attach proxies, refresh media |
| `pr_list_effects` | Search installed video/audio effects and transitions (matchNames) |
| `pr_clip_effects` | A clip's effects with every parameter value |
| `pr_effect` | Add or remove an effect |
| `pr_set_params` | Set effect values or keyframes (Motion, Opacity, any effect) |
| `pr_volume` | Clip volume in dB, or volume keyframes for fades |
| `pr_transition` | Add or remove video transitions |
| `pr_insert_mogrt` | Insert a Motion Graphics template (.mogrt) |
| `pr_export` / `pr_export_status` | Render with a preset; the file is checked on disk (and with ffprobe if installed) |
| `pr_export_interchange` | Final Cut Pro XML (Resolve), OpenTimelineIO or AAF (Avid, Pro Tools) |
| `pr_transcript` | Read or create a clip's speech transcript, or import a Whisper one |
| `pr_analyze_audio` | Pauses, beats and tempo, loudness of a clip, file or track (needs ffmpeg) |
| `pr_cut_ranges` | Jump cuts: remove pauses, ranges, or words from the transcript, in a new sequence |
| `pr_duck` | Lower music while someone speaks |
| `pr_sync_audio` | Line clips up by their sound |
| `pr_reframe` | Vertical, square or 4:5 version of a sequence |

Sequences are picked by id or name. If you leave it out, the open sequence is used, and the result says so (`usedActiveSequence`). That way the AI never edits the wrong timeline without knowing.

Clips are addressed as `{ "track": "V1", "start": 4 }` (or `index`), with an optional `name` safety check. Edits apply to the linked audio/video part too, snap to frames, and are each one undo step (`MCP: ...` in Edit › Undo). Every edit reads the timeline back: the result lists what was placed, moved or removed, and anything that didn't come out as asked.

### Photoshop (preview)

| Tool | What it does |
|---|---|
| `ps_status` | Connection, Photoshop version, open documents, available updates |
| `ps_update_plugin` | Install the newer bundled plugin into Photoshop |
| `ps_document_info` | Size, mode, profile, selection, history and the layer tree with ids |
| `ps_new_document` / `ps_open` / `ps_save` / `ps_close` | Documents; save as PSD, PNG, JPG, GIF, BMP (checked on disk) |
| `ps_add_layer` | Pixel, text, solid color, group, or adjustment layer |
| `ps_set_layer` | Name, visibility, opacity, blend mode, lock, move, scale, rotate, text, each read back |
| `ps_layer_op` | Duplicate, delete, select, reorder, merge, rasterize, clipping mask, Remove Background |
| `ps_mask` | Layer masks: add from selection, delete, apply, enable, disable, invert |
| `ps_layer_style` | Drop shadow, inner shadow, outer glow, stroke, color overlay |
| `ps_filter` | Blur, noise, sharpen and more, checked by comparing pixels |
| `ps_selection` | Select rectangle, ellipse, all, layer pixels, subject or sky; fill or clear |
| `ps_canvas` | Image size, canvas size, crop, trim, flatten, rotate, flip, color mode, bit depth, profile |
| `ps_pixels` | Exact colors at points; averages, main colors, brightness and clipping of an area |
| `ps_actions` | List or play your recorded Actions |
| `ps_place_image` | Place a file as a Smart Object, sized and positioned |
| `ps_preview` | See the document or a layer as an image |
| `ps_history` | List, undo, redo |
| `ps_run_js` | Escape hatch: Photoshop UXP JavaScript / batchPlay |

### Illustrator (preview)

| Tool | What it does |
|---|---|
| `ai_status` / `ai_launch` | Connection, version, open documents, what Illustrator is busy with; start Illustrator |
| `ai_dialogs` | See (with a screenshot) or close a dialog that blocks scripts |
| `ai_document_info` / `ai_list_items` | Artboards, layers, counts; items with uuid, type, bounds, fill, stroke, text |
| `ai_new_document` / `ai_open` / `ai_save` / `ai_close` | Documents; save as .ai, .pdf, .eps or .svg (checked on disk) |
| `ai_export` | PNG, JPG or SVG per artboard, without changing the open document |
| `ai_preview` | See an artboard as an image |
| `ai_artboards` / `ai_layers` | Add, remove, resize, rename, fit artboards; add, lock, hide, reorder, delete layers, move items |
| `ai_add_shape` | Rectangle (rounded), ellipse, polygon, star, line, path; dashed strokes, caps and joins |
| `ai_draw_path` | Bezier curves from SVG path data or anchors with handles, and compound paths |
| `ai_add_text` | Point or area text, text on a path or inside a shape, threaded frames; font, size, color, alignment, leading, tracking |
| `ai_set_item` | Position, size, rotation, opacity, blend mode, fill, stroke, name, hidden, locked, stacking, text, each read back |
| `ai_item_op` | Group, ungroup, duplicate, delete, select, clipping mask, compound path, outline text, expand, align, distribute |
| `ai_pathfinder` | Unite, minus front, intersect, exclude, divide, minus back, trim, merge, crop, outline |
| `ai_color` | Swatches, gradients (any stops, angle), replace a color everywhere |
| `ai_place_image` | Place an image, PDF or SVG; embed it or bring SVG in as paths |
| `ai_history` | Undo / redo N steps |
| `ai_run_jsx` | Escape hatch: Illustrator ExtendScript |

## How it works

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

## Development

```bash
npm install && npm run build && npm test
node test/live/client.mjs '[["ae_status"]]'          # call tools against a running AE
node test/live/client.mjs "$(cat test/live/batch1.json)"  # live write tests (use a blank project)
```

## Contributing

Contributions are welcome: bug reports, live-test results on your setup (macOS especially), new tools, and coverage findings. Start with [CONTRIBUTING.md](CONTRIBUTING.md); items marked 🧩 in [COVERAGE.md](COVERAGE.md) make good first pull requests. Report security issues privately ([SECURITY.md](SECURITY.md)).

## Configuration

| Variable | Purpose |
|---|---|
| `AE_MCP_EXECUTABLE` | Path to `AfterFX.com` (Windows) or the `.app` (macOS) if auto-detection picks the wrong version |
| `AE_MCP_DISABLE_SCRIPT=1` | Remove the `ae_run_script` tool |
| `AI_MCP_EXECUTABLE` | Path to `Illustrator.exe` (Windows) or the `.app` (macOS) if auto-detection picks the wrong version |
| `AI_MCP_DISABLE_SCRIPT=1` | Remove the `ai_run_jsx` tool |
| `ADOBE_MCP_APPS` | Which apps' tools to list, e.g. `ai,ps` (default: `ae,pr,ps,ai`). Fewer tools use less of your AI's context |
| `ADOBE_MCP_FFMPEG` | Full path to ffmpeg, if it isn't on the PATH |
| `ADOBE_MCP_HOME` | Override the bridge folder (default `%USERPROFILE%\.adobe-mcp` on Windows, `~/Library/Application Support/adobe-mcp` on macOS) |

If commands time out, enable **Preferences › Scripting & Expressions › Allow Scripts to Write Files and Access Network** in After Effects.

## Roadmap

- [x] After Effects core: comps, layers, keyframes, expressions, effects, preview, render
- [ ] Text animators, shape operators, Essential Graphics / MOGRT export, aerender jobs
- [ ] One-command setup for every MCP client, plus a `.mcpb` bundle
- [x] Premiere Pro: plugin, connection hub, project and timeline reading, import, sequences, frame preview
- [x] Premiere Pro editing: insert/overwrite, move, trim, ripple delete, duplicate, enable, markers (razor on 27.1+)
- [x] Premiere Pro: effects and keyframes, transitions, volume, MOGRTs, export, transcripts
- [x] Premiere Pro from audio: jump cuts, transcript cuts, ducking, audio sync, vertical versions
- [x] Photoshop: documents, layers, text, adjustments, filters, selections, canvas, color modes, Actions, pixel measurements, place image, preview, history
- [x] Photoshop: Select Subject / Sky, Remove Background, layer masks, layer styles
- [ ] Photoshop: Generative Fill, export presets, smart object editing, more adjustments
- [x] Illustrator: documents, artboards, layers, shapes, text, Pathfinder, masks, align, swatches, gradients, placed images, PNG/JPG/SVG export, preview, undo
- [x] Illustrator: Bezier curves and SVG paths, stroke styles, text on paths, threaded text
- [ ] Illustrator: character styles, live effects, Image Trace, symbols, Actions
- [ ] UXP bridge for After Effects once UXP leaves beta

## Credits

Inspired by [Dakkshin/after-effects-mcp](https://github.com/Dakkshin/after-effects-mcp) (MIT). This is an independent implementation.

## License

MIT
