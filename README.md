<div align="center">

<img src="https://raw.githubusercontent.com/gshudhanshu/adobe-mcp-server/main/site/img/banner.jpg" alt="Adobe MCP Server for After Effects, Premiere Pro, Photoshop and Illustrator. The request &quot;Cut out this shoe and make it leap&quot; next to a leaping running shoe with a vector outline, a keyframed motion path and a transparent cut-out" width="100%">

# Adobe MCP Server

**Tell your AI what you want. It does the work inside After Effects, Premiere Pro, Photoshop, Illustrator, InDesign, Animate, Audition and Media Encoder.**

[![npm](https://img.shields.io/npm/v/adobe-mcp-server.svg?color=1c7c7d)](https://www.npmjs.com/package/adobe-mcp-server)
[![Downloads](https://img.shields.io/npm/dt/adobe-mcp-server.svg?color=1c7c7d)](https://www.npmjs.com/package/adobe-mcp-server)
[![CI](https://github.com/gshudhanshu/adobe-mcp-server/actions/workflows/ci.yml/badge.svg)](https://github.com/gshudhanshu/adobe-mcp-server/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-1c7c7d.svg)](LICENSE)
[![GitHub stars](https://img.shields.io/github/stars/gshudhanshu/adobe-mcp-server?style=social)](https://github.com/gshudhanshu/adobe-mcp-server/stargazers)

[Quick start](#quick-start) · [What to ask](#what-to-ask) · [Tools](#tools) · [Setup help](docs/SETUP.md) · [Website](https://gshudhanshu.github.io/adobe-mcp-server/)

</div>

| Before | After |
|:---:|:---:|
| <img src="https://raw.githubusercontent.com/gshudhanshu/adobe-mcp-server/main/site/img/shoe-before.jpg" alt="A coral running shoe on a cluttered desk" width="420"> | <img src="https://raw.githubusercontent.com/gshudhanshu/adobe-mcp-server/main/site/img/shoe-after.jpg" alt="The same shoe cut out and leaping on a peach backdrop, in front of the headline FASTER" width="420"> |

<p align="center"><sub>A real edit: this server's tools removed the background and added the backdrop, headline and shadows in Photoshop, in 18 calls. Every layer stays editable. The banner artwork and the sample photo were made with ChatGPT.</sub></p>

It works with Claude, Cursor, Codex, VS Code, Gemini, Windsurf and any other app that supports MCP, on Windows and macOS. It's free and open source.

> ⭐ **Don't forget to star this repo** if it saves you time. It helps other editors and designers find it.

## Quick start

**1.** Install [Node.js 20 or newer](https://nodejs.org).

**2.** Add the server to your AI app. For Claude Code:

```bash
claude mcp add adobe -s user -- npx -y adobe-mcp-server@latest
```

Using something else? [Pick your app below](#add-it-to-your-ai-app).

**3.** Set up your Adobe apps. Run this in your own terminal, then restart them:

```bash
npx -y adobe-mcp-server@latest install
```

On Windows, open the terminal with **Run as administrator** so the After Effects files can be installed too.

**4.** For After Effects, turn on **Preferences › Scripting & Expressions › Allow Scripts to Write Files and Access Network**.

Now ask your AI: *"Check the After Effects connection."* If something doesn't work, see [Setup and troubleshooting](docs/SETUP.md).

## What to ask

| App | Try this |
|---|---|
| 🎬 **After Effects** | *"Make a 5-second title that fades in and slides up, then show me a frame."*<br>*"Find the beats in the music layer and line the title animation up with them."* |
| ✂️ **Premiere Pro** | *"Remove the pauses from this interview, then cut every 'um' using the transcript."*<br>*"Lower the music while someone is speaking, and make a vertical version."* |
| 🖼️ **Photoshop** | *"Remove the background, add a drop shadow, and tell me if any highlights are clipped."*<br>*"Play my 'Web export' Action on this document."* |
| ✏️ **Illustrator** | *"Draw a heart with smooth curves and run the text 'Forever' along its edge."* |
| 📖 **InDesign** | *"Lay out this Word file as an A4 booklet with page numbers and a table of contents, then export a PDF."* |
| 🕺 **Animate** | *"Fly this logo in along a curve with a little bounce, then give me an MP4 and an HTML5 version."* |
| 🎧 **Audition** | *"Mix this voice over the music with the Podcast Voice preset, and tell me the loudness."* |

The audio requests (pauses, beats, music levels) need [ffmpeg](https://ffmpeg.org): `winget install ffmpeg` on Windows, `brew install ffmpeg` on macOS.

## Which apps it works with

| App | Versions | What your AI can do | Limits |
|---|---|---|---|
| **After Effects** | 2024–2027 | Comps, layers, keyframes, expressions, effects, text, masks, shapes, 3D, rendering | [Full list](COVERAGE.md) |
| **Premiere Pro** | 25.6+ | Sequences, trims, effects, transitions, titles, transcripts, jump cuts, audio sync, export | [Full list](COVERAGE-premiere.md) |
| **Photoshop** | 24.2+ | Layers, text, masks, filters, Remove Background, layer styles, color modes, Actions | [Full list](COVERAGE-photoshop.md) |
| **Illustrator** | 2025 | Shapes, curves, text on paths, Pathfinder, gradients, artboards, PNG, JPG and SVG export | [Full list](COVERAGE-illustrator.md) |
| **InDesign** | 2027 | Pages, text, styles, tables, images, GREP, contents, index, books, data merge, preflight, packaging, PDF and EPUB | [Full list](COVERAGE-indesign.md) |
| **Animate** | 2027 | Drawing, symbols, tweens, easing, motion paths, camera, sounds, code, video, sprite sheets, HTML5 and SWF | [Full list](COVERAGE-animate.md) |
| **Audition** | 2027, Windows | Build and mix sessions, EQ, effects, rack presets, automation, lowering music under speech, loudness targets, many files at once, export | [Full list](COVERAGE-audition.md) |
| **Media Encoder** | 2027 | Queue files and Premiere sequences, join clips, image sequences, presets, progress, checked results | [Full list](COVERAGE-mediaencoder.md) |

Each list shows what works, what works partly, and what Adobe doesn't allow.

## Why use this one

- **It checks its own work.** Every change is read back from the app, so a tool that fails never reports success.
- **It can see the result.** The AI gets a preview image and can fix mistakes before saying it's done.
- **Easy to undo.** Each change is a single undo step, named `MCP: …` where the app allows.
- **It waits for the app.** If an app is still loading, commands wait until it is ready instead of failing.
- **It stays out of your way.** With the setup above, After Effects and Animate keep working in the background while you use other programs.
- **It doesn't get stuck silently.** If a dialog blocks the app, your AI is told what it says and can close it.
- **It stays on your computer.** The plugins accept commands only from your own machine, protected by a private token.

Curious how? Read [How it works](docs/HOW-IT-WORKS.md).

## Add it to your AI app

<details>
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

## Tools

201 tools: After Effects 24, Premiere Pro 39, Photoshop 21, Illustrator 23, InDesign 30, Animate 30, Audition 21, Media Encoder 13. **What works and what Adobe doesn't allow:** [After Effects](COVERAGE.md), [Premiere Pro](COVERAGE-premiere.md), [Photoshop](COVERAGE-photoshop.md), [Illustrator](COVERAGE-illustrator.md), [InDesign](COVERAGE-indesign.md), [Animate](COVERAGE-animate.md), [Audition](COVERAGE-audition.md), [Media Encoder](COVERAGE-mediaencoder.md).

<details>
<summary><b>After Effects</b>: all 24 tools</summary>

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

</details>

<details>
<summary><b>Premiere Pro</b>: all 39 tools</summary>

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

</details>

<details>
<summary><b>Photoshop</b>: all 21 tools</summary>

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

</details>

<details>
<summary><b>Illustrator</b>: all 23 tools</summary>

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

</details>

<details>
<summary><b>InDesign</b>: all 30 tools</summary>

| Tool | What it does |
|---|---|
| `id_status` / `id_launch` / `id_dialogs` | Connection, version, open documents; start InDesign; see or close a dialog |
| `id_document_info` | Pages, margins, parents, layers, and problems: text that doesn't fit, missing fonts and links |
| `id_new_document` / `id_open` / `id_save` / `id_close` | Documents, in points or mm; .indd, .indt and .idml |
| `id_pages` / `id_layers` | Add, move, remove pages; parent pages, margins, guides, numbering; layers |
| `id_list_items` | Items with id, position, text, image resolution |
| `id_add_item` | Text, image, shape, line, or a text document that adds pages until it fits |
| `id_set_items` / `id_item_op` | Position and style; duplicate, group, align, stack, link text frames |
| `id_text` / `id_find_change` | Read, write and format text; page numbers, footnotes; find and change with GREP |
| `id_styles` / `id_colors` | Paragraph, character, object, table and cell styles; swatches, spot colors, gradients |
| `id_table` | Create, fill, format, add rows, merge cells |
| `id_references` | Table of contents, cross-references, hyperlinks, bookmarks |
| `id_index` / `id_book` | Index; several documents as one book with running page numbers and one PDF |
| `id_data_merge` | One page per row of a CSV file |
| `id_links` / `id_preflight` / `id_package` | Placed files; check before printing; collect everything for the printer |
| `id_export` / `id_preview` | PDF, PNG, JPG, EPUB, HTML; see a page as an image |
| `id_history` | Undo and redo |
| `id_run_jsx` | Escape hatch: InDesign ExtendScript |

</details>

<details>
<summary><b>Animate</b>: all 30 tools</summary>

| Tool | What it does |
|---|---|
| `an_status` / `an_launch` / `an_dialogs` | Connection, open documents; start Animate; see or close a dialog |
| `an_document_info` | Stage, scenes, library, publish profiles |
| `an_new_document` / `an_open` / `an_save` / `an_close` | HTML5 Canvas, ActionScript 3.0, WebGL and VR documents |
| `an_set_document` / `an_scenes` | Stage size, frame rate, background; scenes |
| `an_timeline` / `an_layers` / `an_frames` | Read a timeline; layers, folders, masks, rigging; keyframes, lengths, labels |
| `an_items` / `an_draw` / `an_add_text` / `an_place` | List what is on the stage; draw shapes and SVG paths; add text; place library items |
| `an_set_item` / `an_item_op` | Position, color, filters, blend modes, text style; align, group, combine shapes, trace, break apart |
| `an_animate` | **Keyframes for an item in one call**, with easing, full turns and motion paths |
| `an_tween` | Classic, shape and motion tweens between existing keyframes; turn a tween into frames |
| `an_library` / `an_import` | Library items, linkage, compression, unused items; import images, sequences, SVG and sounds |
| `an_script` / `an_sound` / `an_camera` | Code on frames; sounds on the timeline; camera moves |
| `an_export` | MP4 with sound, transparent MOV and WebM, GIF, PNG, SVG, SWF, sprite sheets, texture atlases |
| `an_publish` | Publish, with compiler errors by layer and line; read and change publish settings |
| `an_preview` | See frames or a symbol as images |
| `an_run_jsfl` | Escape hatch: Animate JSFL |

</details>

<details>
<summary><b>Audition</b>: all 21 tools (Windows)</summary>

| Tool | What it does |
|---|---|
| `au_status` / `au_launch` / `au_dialogs` | Connection, open documents; start Audition; see or close a dialog |
| `au_document_info` | Length, format, markers, tracks, clips, and the full mix of a session |
| `au_open` / `au_save` / `au_close` | Audio files and sessions; convert format, sample rate, bit depth |
| `au_new_session` | Build a whole session in one call: tracks, buses, clips, levels, EQ, effects, sends, fades, automation |
| `au_mix` | Change levels, EQ, effects and automation of a session, saved as a new file |
| `au_effects` / `au_process` | List effects, settings and presets; run one or many files through a chain of them, to a loudness target such as -16 LUFS |
| `au_duck` / `au_trim_silence` | Lower music under speech; shorten long pauses |
| `au_mixdown` | Export a session, with its loudness |
| `au_tracks` / `au_clips` / `au_markers` | Edit the open session; add and remove markers |
| `au_command` | Any of Audition's menu commands and favorites, on a time range |
| `au_transport` / `au_analyze` | Play, stop, record; loudness, true peak, silence |
| `au_run_jsx` | Escape hatch: Audition ExtendScript |

</details>

<details>
<summary><b>Media Encoder</b>: all 13 tools</summary>

| Tool | What it does |
|---|---|
| `me_status` / `me_launch` / `me_dialogs` | Connection, version, queue state, progress; start Media Encoder; see and close dialogs |
| `me_presets` | List export formats, find presets, read a preset's settings |
| `me_project_items` | Sequences of a Premiere project or comps of an After Effects project, without opening it |
| `me_add_job` | Queue a file, a sequence or comp, several files joined, or an image sequence; range, rotation |
| `me_jobs` / `me_wait` | Status, progress, codec and error text; wait for a job and check its file on disk |
| `me_set_job` | Change the range or rotation of a waiting job |
| `me_queue` | Start, pause, stop |
| `me_run_jsx` | Escape hatch: Media Encoder ExtendScript |
| `me_watch_folders` / `me_update_plugin` | Media Encoder Beta only: watch folders; update the plugin |

</details>

## What's next

- **Media Encoder:** After Effects comps, live tests in the Beta
- **After Effects:** text animators, Motion Graphics template export
- **Photoshop:** Generative Fill, smart object editing
- **Illustrator:** character styles, live effects, Image Trace

Want something sooner? [Open an issue](https://github.com/gshudhanshu/adobe-mcp-server/issues) and say what you'd use it for.

## Contributing

Bug reports, test results on your setup (macOS especially) and new tools are all welcome. Start with [CONTRIBUTING.md](CONTRIBUTING.md); items marked 🧩 in [COVERAGE.md](COVERAGE.md) make good first pull requests. Report security issues privately ([SECURITY.md](SECURITY.md)).

<details>
<summary><b>Build and test it yourself</b></summary>

```bash
npm install && npm run build && npm test
node test/live/client.mjs '[["ae_status"]]'          # call tools against a running AE
node test/live/client.mjs "$(cat test/live/batch1.json)"  # live write tests (use a blank project)
```

</details>

## Credits and license

Inspired by [Dakkshin/after-effects-mcp](https://github.com/Dakkshin/after-effects-mcp) (MIT). This is an independent implementation. Not affiliated with or endorsed by Adobe.

[MIT](LICENSE)

---

<p align="center">⭐ <b>Finding it useful? <a href="https://github.com/gshudhanshu/adobe-mcp-server">Star the repo on GitHub</a></b> and share it with an editor or designer you know.</p>
