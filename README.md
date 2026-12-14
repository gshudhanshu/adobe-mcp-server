# Adobe MCP Server

[![CI](https://github.com/gshudhanshu/adobe-mcp-server/actions/workflows/ci.yml/badge.svg)](https://github.com/gshudhanshu/adobe-mcp-server/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

Let AI agents (Claude, Cursor, Codex, VS Code…) drive **Adobe After Effects**: build comps, animate layers, apply effects, write expressions, and **look at the rendered frame** to check their own work.

Premiere Pro, Photoshop, Illustrator and InDesign are next, on the same core.

- **No plugin required.** It talks to the After Effects that's already open. There's nothing to sign and no CEP debug mode to turn on.
- **Sees its own work.** `ae_preview_frame` returns the rendered frame as an image, so the agent can check what it built before saying it's done.
- **Honest results.** Every write reads the value back from After Effects and reports what changed and what failed. A tool that fails never reports success.
- **One undo per action.** Each change is a single `MCP: …` step in Edit › Undo.
- **Uses names, not just numbers.** Refer to comps and layers by name, index, or a stable `id`. When no comp is given, the active comp is used.
- **Works with AE 2024–2027** on Windows and macOS. A dockable panel is optional and makes commands faster.

## Install

Requires Node.js 20+ and After Effects running.

**Claude Code**
```bash
claude mcp add adobe -- npx -y github:gshudhanshu/adobe-mcp-server
```

**Claude Desktop / Cursor / any MCP client**
```json
{
  "mcpServers": {
    "adobe": { "command": "npx", "args": ["-y", "github:gshudhanshu/adobe-mcp-server"] }
  }
}
```

Check the connection:
```bash
npx -y github:gshudhanshu/adobe-mcp-server doctor
```

### Optional: dockable panel (faster)
```bash
npx -y github:gshudhanshu/adobe-mcp-server install-panel   # run as administrator on Windows
```
Restart After Effects and open **Window › AdobeMCP.jsx**. Without admin rights, run it as a floating window: **File › Scripts › Run Script File…** › `%USERPROFILE%\.adobe-mcp\AdobeMCP.jsx` (macOS: `~/Library/Application Support/adobe-mcp/AdobeMCP.jsx`). It docks like any other panel. When it's open, commands skip the command-line launch.

## Tools

| Tool | What it does |
|---|---|
| `ae_status` | Connection, version, open project, active comp |
| `ae_project_overview` | All comps (and optionally footage and folders) with ids |
| `ae_comp_info` | Comp settings, layers, markers |
| `ae_layer_info` | Property tree with values, keyframes and expressions (filterable) |
| `ae_list_effects` | Search installed effects, including third-party plug-ins |
| `ae_create_comp` / `ae_set_comp` | Create or change compositions |
| `ae_add_layer` | Text, solid, adjustment, shape (rect, ellipse, polygon, star), null, camera, light, footage |
| `ae_set_layer` | Switches, timing, parent, blend mode, and any property by path, each read back |
| `ae_keyframes` | Keyframes with ease, linear, hold or custom influence |
| `ae_expression` | Set an expression and get back its evaluated value and any error |
| `ae_add_effect` | Apply an effect by name or matchName and set its parameters |
| `ae_markers` | Comp or layer markers |
| `ae_layer_op` | Duplicate, delete, reorder, select, track matte, precompose |
| `ae_import` | Footage, images, audio, image sequences |
| `ae_preview_frame` | **Render a frame and return it as an image** |
| `ae_render` | Add to the Render Queue with templates, and render |
| `ae_save_project` / `ae_undo` / `ae_launch` | Project housekeeping |
| `ae_run_script` | Run any ExtendScript for gaps the other tools don't cover. Turn it off with `AE_MCP_DISABLE_SCRIPT=1` |

Property paths look like `Position`, `Transform/Opacity`, `Text/Source Text`, or `Effects/Gaussian Blur/Blurriness` (matchNames work too).

## How it works

```
MCP client ⇄ adobe-mcp-server (Node) ⇄ job file ⇄ After Effects (ExtendScript)
                                         ├─ dockable panel picks it up (fast), or
                                         └─ AfterFX -r / AppleScript DoScriptFile (no install)
```
Each call becomes one self-contained job with a unique id, and its result comes back in a file with that id. Results can't be mixed up or stale. Either the panel or the command line claims a job by renaming it, so a job never runs twice. Dialogs are suppressed while a job runs, so a script can't hang After Effects on a modal dialog.

## Errors and dialogs

- Script errors come back with the message, ExtendScript line and a hint.
- If After Effects is blocked by a dialog, the tool fails fast with the dialog's title; `ae_dialogs` returns a **screenshot of the dialog** and can close it (same as Esc: OK for errors, Cancel for questions).
- Commands that time out are cancelled, so they never run later by surprise.
- `ae_logs` shows recent commands with timing and errors.

## Development

```bash
npm install && npm run build && npm test
node test/live/client.mjs '[["ae_status"]]'          # call tools against a running AE
node test/live/client.mjs "$(cat test/live/batch1.json)"  # live write tests (use a blank project)
```

## Configuration

| Variable | Purpose |
|---|---|
| `AE_MCP_EXECUTABLE` | Path to `AfterFX.com` (Windows) or the `.app` (macOS) if auto-detection picks the wrong version |
| `AE_MCP_DISABLE_SCRIPT=1` | Remove the `ae_run_script` tool |
| `ADOBE_MCP_HOME` | Override the bridge folder (default `%USERPROFILE%\.adobe-mcp` on Windows, `~/Library/Application Support/adobe-mcp` on macOS) |

If commands time out, enable **Preferences › Scripting & Expressions › Allow Scripts to Write Files and Access Network** in After Effects.

## Roadmap

- [x] After Effects core: comps, layers, keyframes, expressions, effects, preview, render
- [ ] Text animators, shape operators, Essential Graphics / MOGRT export, aerender jobs
- [ ] One-command setup for every MCP client, plus a `.mcpb` bundle
- [ ] Premiere Pro (UXP), Photoshop (UXP), InDesign (UXP), Illustrator
- [ ] UXP bridge for After Effects once UXP leaves beta

## Credits

Inspired by [Dakkshin/after-effects-mcp](https://github.com/Dakkshin/after-effects-mcp) (MIT). This is an independent implementation.

## License

MIT
