# Illustrator: how we compare (Dec 2026)

Read from the source code and issue trackers of the other Illustrator MCPs on 2026-12-14. We don't support Illustrator yet. Use this page to plan that support.

Where a claim comes from matters, so each one is tagged:

- **(code)**: read in the repo's source
- **(issue)**: from its issue tracker or release notes
- **(README)**: from the README only
- **(forum)**: from Adobe forums or a help page, not checked against Adobe docs

## The projects

| Project | Stars | Last push | How it talks to Illustrator | Tools |
|---|---|---|---|---|
| **This project** | — | — | Not built yet | 0 |
| ie3jp/illustrator-mcp-server | ~274 | 2026-12-04 | ExtendScript through COM `DoJavaScript` (PowerShell, Windows) / AppleScript `do javascript` (macOS). No plugin (code) | 68 names in code; the README says 66 |
| krVatsal/illustrator-mcp | ~184 | 2026-11-28 | COM `DoJavaScriptFile` via pywin32 (Windows) / osascript (macOS) (code) | 7: `view` (full-screen screenshot), `run` (raw JSX), plus 5 prompt-help tools |
| zachshallbetter/adobe-mcp (`adobe-mcp-illustrator`) | ~58 (suite) | 2026-12-12 | COM `DoJavaScriptFile` / AppleScript `do javascript (read … as «class utf8»)` (code) | ~308 |
| spencerhhubert/illustrator-mcp-server | ~57 | 2024-12-16 (dead) | macOS only. Script pasted inline into `osascript -e` (code) | 2: `view`, `run` |
| Adobe's own MCP (in Illustrator Beta) | — | — | Built into Illustrator Beta 30.4+. HTTP with a per-install key, from Settings > MCP & Tools (forum, README) | ~40 (README, from ie3jp) |
| mikechambers/adb-mcp (`ai-mcp.py`) | ~758 (suite) | 2026-07-08 | CEP panel → socket.io proxy on :3001 → Python MCP (needs `uv`) (code) | 5 |
| seeseal/Illustrator-MCP-Bridge | 0 | 2026-12-10 | CEP panel (WebSocket, starts with Illustrator). Python server (code) | 4 front-door tools over a 125-operation catalog |
| tonykastaneda/slippy | ~3 | 2026-11-30 | **Native C++ plugin (.aip)** with the MCP server inside Illustrator, HTTP on 127.0.0.1:7331 (code) | ~17 shown, ~190 commands |
| gherardo200-glitch/illustrator-mcp | ~10 | 2026-10-15 | COM `DoJavaScript` / osascript (code) | 27 |
| lazyq666/illustrator-mcp-unified | ~1 | 2026-11-06 | Fork of ie3jp, macOS only (README) | 81 |

Smaller ones that also use COM/osascript: kahrcitect, inaniwaudon, Christancho-co (code for the first two).

**Most projects skip the plugin.** 7 of the 10 above call ExtendScript from outside Illustrator: COM on Windows, AppleScript on macOS. That is the same idea as our After Effects bridge.

## Tool names (from code)

- **ie3jp (68):**
  - Read: `get_document_info`, `get_document_structure`, `get_artboards`, `get_layers`, `get_selection`, `get_path_items`, `get_groups`, `get_images`, `get_symbols`, `get_colors`, `get_effects`, `get_guidelines`, `get_text_frame_detail`, `list_text_frames`, `list_fonts`, `list_text_styles`, `list_graphic_styles`, `find_objects`, `get_overprint_info`, `get_separation_info`, `convert_coordinate`
  - Create: `create_document`, `create_rectangle`, `create_ellipse`, `create_line`, `create_path`, `create_text_frame`, `create_path_text`, `create_gradient`, `create_crop_marks`, `place_image`, `place_symbol`, `place_color_chips`, `place_style_guide`, `import_svg_as_editable`
  - Change: `modify_object`, `align_objects`, `group_objects`, `ungroup_objects`, `duplicate_objects`, `delete_objects`, `set_z_order`, `move_to_layer`, `select_objects`, `convert_to_outlines`, `replace_color`, `apply_graphic_style`, `apply_text_style`, `make_trap_stroke`, `resize_for_variation`, `manage_artboards`, `manage_layers`, `manage_swatches`, `manage_linked_images`, `manage_datasets`, `toggle_prepress_view`, `undo`
  - Files: `open_document`, `save_document`, `close_document`, `export`, `export_pdf`
  - Checks: `preflight_check`, `check_contrast`, `check_text_consistency`, `extract_design_tokens`
  - Session: `set_illustrator_version`, `set_workflow`
  - It has **no raw-script tool**.
- **zachshallbetter (~308):** almost every menu area. Examples: `pathfinder`, `make_blend`, `make_envelope`, `trace_image`, `make_live_paint`, `apply_effect`, `apply_3d_effect`, `export_for_screens`, `export_svg`, `play_action`, `execute_menu_command`, `find_menu_commands`, `select_tool`, `execute_illustrator_code`.
- **adb-mcp (5):** `get_documents`, `get_active_document_info`, `open_file`, `export_png`, `execute_extend_script`. Its `execute_extend_script` example is After Effects code (`app.project.activeItem`), copied from the AE server.
- **krVatsal / spencerhhubert:** `view` (screenshot of the screen) and `run` (any JSX). krVatsal adds `get_prompt_suggestions`, `get_system_prompt`, `get_prompting_tips`, `get_advanced_template`, `help`.
- **seeseal:** `illustrator_verify_connection`, `illustrator_search_tools`, `illustrator_get_tool_schema`, `illustrator_invoke_tool`. Its catalog covers documents, artboards, layers, shapes, text ranges, color, effects (LiveEffect XML), Pathfinder, symbols, image trace, Export for Screens, and data merge.

## Feature by feature

✅ = has a tool · 🧩 = only through a raw-script tool · — = missing

| Feature | ie3jp | zachshallbetter | adb-mcp | krVatsal |
|---|---|---|---|---|
| Documents: new, open, save, close, info | ✅ | ✅ | open, info | 🧩 |
| Export PNG / SVG / PDF, file checked on disk | ✅ checked | ✅ | PNG, `fileExists` | 🧩 |
| Preview image | via export | via export | via export | ✅ screenshot of the whole screen |
| Artboards | ✅ | ✅ | — | 🧩 |
| Layers | ✅ | ✅ | — | 🧩 |
| Shapes and paths | ✅ | ✅ (+ star, polygon, spiral, grid) | — | 🧩 |
| Text: point, area, on a path, styles | ✅ | ✅ | — | 🧩 |
| Fill, stroke, swatches, gradients | ✅ | ✅ | — | 🧩 |
| Pathfinder, compound paths, clipping masks | partly | ✅ | — | 🧩 |
| Live effects (drop shadow, blur, 3D) | read only, opacity and blend | ✅ `applyEffect` XML | — | 🧩 |
| Blends, envelopes, Live Paint, image trace | — | ✅ | — | 🧩 |
| Symbols | ✅ | ✅ | — | 🧩 |
| Variables and data sets (data merge) | ✅ | ✅ | — | 🧩 |
| Print checks: preflight, overprint, separations, crop marks | ✅ | partly | — | — |
| Actions, menu commands | — | ✅ | 🧩 | 🧩 |
| Undo | ✅ `undo` (N steps) | menu command | — | — |
| Raw script escape hatch | — | ✅ | ✅ | ✅ |

## How they handle our four rules

| Rule | What they do |
|---|---|
| **Writes read back** | ie3jp does this best. `modify_object` reads every property back and lists mismatches in `failed` (code). Its release notes list many fixed false successes: group fills that didn't reach children, color profiles that didn't apply, partial failures reported as success, and paragraph alignment always reported as "right" (issue). The others mostly return what they sent. |
| **One undo step per change** | **Only the native plugin (slippy) guarantees this.** It runs each call through a hidden menu command so Illustrator gives it one named undo step (code). ExtendScript has no undo-group API in Illustrator, unlike InDesign (`doScript` with `UndoModes.ENTIRE_SCRIPT`) or Photoshop (`suspendHistory`). ie3jp's README says "undo steps follow Illustrator's history, not MCP calls". **Must test live:** how many undo steps does one `DoJavaScript` call make? |
| **No modal dialogs** | zachshallbetter and ie3jp set `app.userInteractionLevel = DONTDISPLAYALERTS` around scripts (code). A dialog the *user* has open still blocks COM and AppleScript. gherardo's issue #2: the macOS "is it running" check hangs (AppleEvent -1712) and reports "not running". |
| **One-command install** | COM/osascript projects: `npx -y <pkg>` and nothing in Illustrator (README). ie3jp also ships a `.mcpb` bundle and a Claude Code plugin. CEP projects need `PlayerDebugMode` plus a symlink or copy (adb-mcp, seeseal; code and README). slippy needs an admin copy into `Program Files\…\Plug-ins` and, on macOS, a notarized build (README). |

## Common bugs in their issues

- **False success:**
  - gherardo #1: export says `exported: true` but writes nothing when the folder doesn't exist.
  - ie3jp: color profile assignment "did nothing" while reporting success. The tool was removed in v1.10: "Illustrator's scripting cannot reliably assign a color profile".
  - ie3jp v1.13: in a long Illustrator session, reading text color or size fails at random. The old code filled in defaults and reported success. Restarting Illustrator clears it.
  - ie3jp: Illustrator sometimes ignores an overprint assignment without an error, so the trap tool now reads it back.
  - slippy BUGS.md: a Warp effect showed in the Appearance panel but drew nothing, because integers were stored where reals were needed.
- **Speed and hangs:**
  - ie3jp v1.11: writing text while Illustrator is in the background took **about 4 minutes per call**. Text tools now bring Illustrator to the front first. Other tools stay in the background.
  - ie3jp also maps AppleEvent errors -1712 (timeout) and -2741 (Illustrator busy) to plain messages (code).
- **Windows COM:**
  - seeseal removed its COM transport: "releasing the COM connection crashed Illustrator 31" (access violation) (README). That was one long-lived Python COM client.
  - ie3jp starts a fresh PowerShell process for each call, and a contributor ran every tool on Windows with Illustrator 30.7 (issue #64). Illustrator 2027 (31.0) and Beta 31.1 are **untested** there.
- **Encoding:**
  - adb-mcp pastes the path into JSX as `"${path}"` (code). Windows backslashes and quotes break it.
  - spencerhhubert escapes `"` but not `\` before putting the script inside AppleScript (code). Any backslash in the script breaks.
  - ie3jp writes JSX files with a UTF-8 BOM and runs them with `$.evalFile` (code). zachshallbetter reads the file `as «class utf8»` (code). Both avoid the problem.
  - ie3jp fixed SVG export to UTF-8 so Japanese text stays readable (issue).
- **Versions:**
  - ie3jp: "Can it be used for AI 2022?" It now allows 2020+ (v24), because every API it uses exists since v24 (issue #47).
  - ARM Windows: "third-party plugins aren't currently supported in the native ARM version of Illustrator" (forum, Nov 2026). CEP and native plugins don't load there. Whether COM works on ARM is unknown.
  - CEP panels showing as blank grey boxes in Illustrator 30.8 (forum, Aug 2026).
- **Install:**
  - adb-mcp #31: the Illustrator server doesn't show up in Claude Desktop on Windows, though the proxy and panel connect. It is still open.
  - zachshallbetter #447: the npm package failed to start because of a missing export in its core package.
  - ie3jp: `npx illustrator-mcp-server` kept a stale cached version. The fix was `@latest`.

## Illustrator's scripting options today (Dec 2026)

| Route | Status | Notes |
|---|---|---|
| **UXP plugins** | **Not open to third parties** | Adobe's UXP support matrix lists Photoshop, Premiere, InDesign, After Effects and Media Encoder, but not Illustrator (Adobe blog, archived). A community expert expects a public beta in "spring 2027". That date is secondhand (forum). |
| **ExtendScript via COM (Windows)** | Works | `New-Object -ComObject Illustrator.Application`, then `.DoJavaScript(src)` or `.DoJavaScriptFile(path)`. No panel needed (code: ie3jp, krVatsal, zachshallbetter, gherardo, kahrcitect). The ProgID has no version, so you can't pick between two installed versions (code comment, ie3jp). |
| **ExtendScript via AppleScript (macOS)** | Works | `tell application "Adobe Illustrator" to do javascript …`. Asks once for Automation permission (code: ie3jp, zachshallbetter, krVatsal). |
| **CEP panel** | Works, but legacy | Needs `PlayerDebugMode` or a signed ZXP. It can start with Illustrator (`<StartOn>`, as seeseal does). Blank-panel reports in 30.8, and no ARM support. |
| **Native C++ plugin (.aip)** | Works, heavy | Gives one undo step per call and no dialogs (slippy). Needs the Illustrator SDK, a build for each platform, an admin install into Program Files, and Developer ID notarization on macOS. |
| **Adobe's built-in MCP** | Beta only | Illustrator Beta 30.4+. Copy the URL and key from MCP & Tools. ie3jp's comparison says it can't create objects or documents and can export but not save (README, "user reports as of April 2026"). |
| **Command line** | Not useful | Illustrator has no `-r script` flag like After Effects. Not checked further. |

## Recommended route for us

**ExtendScript from outside Illustrator. Use COM on Windows and AppleScript on macOS, with no plugin.** We don't use the hub. It works like our After Effects bridge, but with `DoJavaScriptFile` in place of `AfterFX -r`.

Why:

- **Install:** it is the only route that meets "one command, no signing, no developer mode" today. UXP isn't available, CEP needs debug mode, and a native plugin needs notarization and admin rights.
- **Reach:** every working competitor that people use runs this way. ie3jp (274★) has proven it on Windows and macOS with Illustrator 2020–2026.
- **Reuse:** our AE JSX job pattern carries over: a UTF-8 BOM job file, a JSON result file, a timeout, and the Win32 dialog probe (`src/apps/aftereffects/dialogs.ts`) to refuse to send work while a dialog is open.

Do these things:

- **Call path:** start a short-lived PowerShell for each call (ie3jp's way) instead of keeping one COM client open, because seeseal saw a crash when a COM link was released. Run calls one at a time.
- **Alerts:** wrap every job in `userInteractionLevel = DONTDISPLAYALERTS` and restore it afterwards.
- **Text writes:** bring Illustrator to the front only for tools that write text.
- **Undo:** measure it first. If one `DoJavaScript` call is one undo step, we're done. If not, report `undo_steps` honestly and offer `ai_undo` with a count. Don't claim one step.
- **Later:** watch for Illustrator UXP (maybe 2027). When it ships, move to a UXP plugin on our hub, like Photoshop, and keep COM as the fallback.

**Check first:**

1. Undo steps per `DoJavaScript` call (1 rectangle, 3 rectangles, a text frame).
2. COM on Illustrator 2027 (31.x) and on Windows ARM.
3. Behaviour when the user has a dialog open: does the call hang or get rejected, and does our dialog probe catch it?
4. Whether `DoJavaScript` launches Illustrator when it is closed. We'd rather say "not running".

## A first tool list (18)

Every write reads its result back and returns `verified` / `partial` / `not_applied`.

| Tool | Does | Read-back |
|---|---|---|
| `ai_status` | Running?, version, open documents, active document, any dialog open | — |
| `ai_document_info` | Size, color mode, profile, artboards, layers, item counts, fonts, links | — |
| `ai_list_items` | Items as a tree, with uuid, type, name, bounds, fill/stroke, locked/hidden. Filter by layer, type, name, selection | — |
| `ai_new_document` | Size, units, RGB/CMYK, number of artboards | doc exists, mode, size |
| `ai_open` / `ai_save` / `ai_close` | Save as .ai/.pdf/.svg; close refuses unsaved changes unless told | file on disk, size > 0 |
| `ai_export` | PNG/JPG/SVG/PDF, an artboard or all of them, or selected items (Export for Screens) | files on disk |
| `ai_preview` | PNG of an artboard or item, returned as an image | — |
| `ai_artboards` | Add, remove, resize, rename, reorder, fit to artwork | artboard rects |
| `ai_layers` | Add, rename, delete, lock, hide, reorder, move items to a layer | layer list |
| `ai_add_shape` | Rectangle (rounded), ellipse, polygon, star, line, path from points | uuid, bounds |
| `ai_add_text` | Point, area or path text, with font, size, color, alignment. Refuses unknown fonts | contents, font, size |
| `ai_set_item` | Position, size, rotation, opacity, blend mode, fill, stroke, name, lock/hide, z-order | every property |
| `ai_item_op` | Group, ungroup, duplicate, delete, clipping mask, compound path, outline text, align, distribute | counts and uuids |
| `ai_pathfinder` | Unite, minus front, intersect, exclude, divide (menu commands on the selection) | new item count and bounds |
| `ai_color` | Swatches (add, edit, delete), gradients (sorted stops), replace one color everywhere | swatch list, gradient stops |
| `ai_place_image` | Place or embed an image or SVG, sized and positioned | item bounds, link path |
| `ai_undo` | Undo or redo N steps | steps done |
| `ai_run_jsx` | Raw ExtendScript escape hatch | — |

**Next:** effects via `applyEffect` XML, symbols, data sets (variables + CSV), image trace, actions and menu commands, and preflight (fonts, links, RGB in CMYK).

## Not possible (honest list)

These are from code comments and issues in other projects. Each one still needs a live check here.

| Feature | Why |
|---|---|
| Assign a color profile | Scripting ignores it. ie3jp removed the tool for this reason |
| Read the full Appearance stack (multiple fills/strokes, effect settings) | The DOM shows only the first fill and stroke, plus opacity and blend mode (ie3jp's `get_effects` comment). We can *apply* effects with LiveEffect XML, but can't read them back. So effect writes would be `partial` at best |
| One undo step per change, guaranteed | There is no undo-group API in ExtendScript. Only a native plugin can do it (see above) |
| Generative features (Text to Vector, Generative Recolor, Generative Shape Fill) | No scripting API |
| Recolor Artwork, Puppet Warp, Perspective drawing, Shape Builder, Width tool | These are interactive tools or dialogs. Menu commands open a dialog or need the mouse |
| Pick one Illustrator version on Windows when two are running | The COM ProgID has no version |
| Windows ARM build of Illustrator | No third-party plugins (forum). COM is unknown |
| Fast text writes with Illustrator in the background | About 4 minutes per call (ie3jp). We must bring it to the front |
| Live view of the canvas | No API. We render a PNG export instead |

## Where we'd be ahead

- **One server for AE, Premiere, Photoshop and Illustrator.** Only zachshallbetter covers several apps, and its npm package broke on start (#447).
- **Read-back on every write**, not just the tools someone found bugs in.
- **Dialog probe before each call**, so a user's open dialog doesn't freeze the server. No COM/osascript competitor checks for this.
- **No telemetry, no Python, no proxy.**

## Where they'd be ahead

- **ie3jp:** 66 tools, strong print and prepress tools, 8 README languages, an npm package, a `.mcpb` bundle, and a Claude plugin listing ("Design Bridge by IE3").
- **zachshallbetter:** ~308 tools, plus a list of menu-command ids and tool ids that we could reuse (MIT, from AiCommandPalette).
- **Adobe's own MCP:** built into Illustrator, so it will likely ship in the release version at some point.

## Notes for the InDesign research

Short notes from the first pass, before the scope changed:

- **adb-mcp InDesign** has a UXP panel (`uxp/id`, host `"ID"`, `minVersion 20.2.0`, `manifestVersion 5`). It uses a socket.io WebSocket client to `localhost:3001` (code). So InDesign UXP can open an outgoing WebSocket. It has a panel entrypoint only, with no startup load. The README says to reload it through the UXP Developer Tool after every restart. `id-mcp.py` has **1 tool**: `create_document` (code). Issue #22: "Cannot connect to InDesign in Windows" (closed).
- **Adobe UXP support matrix:** UXP 9.3.0 → InDesign 21.4, 9.0.3 → 21.0, 8.0.1 → 20.2.1 (Adobe developer blog, archived Jul 2026).
- **Other InDesign candidates found:**
  - lucdesign/indesign-mcp-server (~71★)
  - nutriandrea/adobe-indesign-mcp (~65★, "194 tools", UXP plugin + macOS JXA)
  - chris-enea/indesign-mcp
  - bejaminjones/indesign-mcp (osascript)
  - MoebiusSt/indesign-scripting-mcp (COM)
  - JFTavares/indesign-mcp-windows (COM, 51 tools)
  - Rinellasky/indesign-mcp (99 tools)
  - zachshallbetter `packages/indesign`
