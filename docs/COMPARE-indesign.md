# InDesign: how we compare (Dec 2026)

Read from the source code and issue trackers of the other InDesign MCPs on 2026-12-14. Use this to plan InDesign support. We have no InDesign tools yet.

Where a claim comes from:

- **code**: read in the project's source
- **issue**: from a bug report, usually with a live test by the reporter
- **README**: the project says so; not checked
- **local**: seen on this machine (InDesign 2023 and 2025 are installed here; InDesign was not run)
- **docs**: Adobe's docs or general knowledge; not checked here

## The projects

| Project | Stars | Last push | How it talks to InDesign | Tools | OS |
|---|---|---|---|---|---|
| **This project** | — | — | nothing yet | 0 | — |
| theloniuser/indesign-uxp-server | 116 | 2026-12-11 | UXP panel → WebSocket → Node bridge (HTTP `/execute`). Runs UXP JavaScript sent as text (`new Function`) | ~135 | Win, mac |
| lucdesign/indesign-mcp-server | 71 | 2026-12-04 | ExtendScript via AppleScript `do script` (temp .jsx file, result through a temp file) | 51 | mac only |
| nutriandrea/adobe-indesign-mcp | 65 | 2026-12-12 | Three ways, all ExtendScript: UXP panel calling `app.doScript`; macOS JXA proxy; Windows COM through one long-lived `cscript` VBS | ~186 (README: 194) | Win, mac |
| zachshallbetter/adobe-mcp (`adobe-mcp-indesign`) | 58 | 2026-12-12 | ExtendScript via `osascript` (mac) / PowerShell COM `DoScript` (Win). UXP backend is optional and "experimental", never run on a real InDesign | ~420 | Win, mac |
| mikechambers/adb-mcp | 758 (whole repo) | 2026-07-08 | UXP panel + socket.io proxy + Python MCP | **1** (`create_document`) | Win, mac |
| Rinellasky/indesign-mcp | 1 | 2026-07-28 | adb-mcp extended. Source is not in the repo, only releases | 99 (README) | Win, mac |
| chris-enea/indesign-mcp | 20 | 2025-06-03 | Python, AppleScript `do script` | ~5 | mac |
| stewberticus/adobe-mcp | 15 | 2025-07-08 | copy of adb-mcp's InDesign plugin | 1 | Win, mac |
| bejaminjones/indesign-mcp | 4 | 2026-05-07 | ExtendScript via `osascript`, `NEVER_INTERACT` set | 26 | mac |
| MoebiusSt/indesign-scripting-mcp | 3 | 2026-12-07 | Python COM (Win). A DOM-lookup server plus `run_jsx` (ExtendScript or UXP script) | 11 + 11 lookup | Win |
| Tlechanteur/indesign-mcp-server-windows | 3 | 2026-07-15 | COM through a `cscript` VBS | 36 | Win |
| JFTavares/indesign-mcp-windows | 1 | 2026-09-18 | Windows port of lucdesign (same tool names), PowerShell COM | 51 | Win |
| TechnoDiance23/indesign-mcp | 1 | 2026-12-14 | PowerShell COM, fixed tools, no inline code. Optional UXP panel that polls a loopback HTTP API | 23 | Win |
| litoondev/indesign-mcp-server-awesome | 0 | 2026-11-25 | COM, ExtendScript, one undo step per tool, backups, write-root guard | ~155 | Win |
| rusanivsky/indesign-audit-mcp | 0 | 2026-08-31 | `osascript`, ExtendScript. Audit tools that say what they did *not* check | 24 | mac |

No project uses CEP or InDesign Server. (code)

**What this tells us:** every project that reports live tests drives ExtendScript from outside, through COM or AppleScript. These include bejaminjones (79 live tests on 21.3), MoebiusSt (tested on 21.6), rusanivsky (21.5) and TechnoDiance23 (22.0). The UXP-only projects are either tiny (adb-mcp) or have open bugs where ExtendScript-style code breaks under UXP (theloniuser). (code, issue, README)

### Install steps, and what goes wrong

| Project | Install | Install problems in their issues |
|---|---|---|
| theloniuser | `npm install`, start the bridge, load `plugin/` in the UXP Developer Tool, open the panel | The manifest's `host` is an object, not an array. The panel then fails ("Could not find panel mainPanel"), and some builds crash InDesign (#7). Calls that never return (#3, #4). |
| nutriandrea | `npx -y indesign-nutria-mcp`. Then one of: the UXP panel via UXP Developer Tool, `./start-bridge.sh` on mac, or `COM_BRIDGE_ENABLED=true` on Windows. Also a `.mcpb` bundle and an MCP Registry entry | Port 8120 already in use, so the whole server exits (#52). Non-ASCII text garbled through the VBS bridge (#48, #51). |
| zachshallbetter | `claude mcp add indesign -- npx -y adobe-mcp-indesign`. Nothing to install in InDesign | Status tools launch the app when it isn't running (#431). Published package and `main` out of sync (#433). |
| adb-mcp | `uv`, a Node proxy, UXP Developer Tool. The plugin must be reloaded after every InDesign restart (README) | "Cannot connect to InDesign in Windows" (#22). |
| Rinellasky | One PowerShell line. Installs a `.dxt`, downloads a prebuilt proxy, and installs a `.ccx` with Adobe's `UnifiedPluginInstallerAgent.exe /install`. You still start the proxy and click **Connect** | none filed |
| lucdesign / JFTavares | clone, `npm install`, point the client at `index.js`. mac needs the Automation permission | none filed |

## Feature by feature

✅ = has a tool · 🧩 = only through a raw-script tool · — = missing

| Feature | nutriandrea | zachshallbetter | theloniuser | lucdesign | litoondev |
|---|---|---|---|---|---|
| Documents: new, open, save, close, info | ✅ | ✅ | ✅ | ✅ | ✅ |
| Pages: add, delete, move, duplicate | ✅ | ✅ | ✅ | ✅ | ✅ |
| Parent (master) pages: create, apply, override | ✅ | ✅ | ✅ | 🧩 | ✅ apply |
| Text frames, threading, overset check | ✅ | ✅ | ✅ | ✅ (no overset) | ✅ with rollback |
| Paragraph / character / object styles | ✅ | ✅ | ✅ | ✅ | ✅ |
| Find/change, text and GREP | ✅ | ✅ | ✅ text | ✅ | ✅ |
| Images: place, fit, link status, relink | ✅ (bug: `imageLink`) | ✅ | ✅ | place only | ✅ |
| Tables | ✅ 15 tools | ✅ | ✅ | create, fill | ✅ |
| Swatches / colors | ✅ | ✅ | ✅ | ✅ | ✅ |
| Layers | ✅ | ✅ | ✅ | ✅ | 🧩 |
| Export PDF with a preset | ✅ | ✅ | ✅ | ✅ | ✅ |
| Export IDML | — | ✅ | — | — | — |
| Page to PNG/JPG | ✅ preview tool | ✅ | ✅ (was broken) | ✅ | ✅ JPEG |
| Package for print | ✅ | ✅ | ✅ | ✅ | — |
| Preflight | ✅ | ✅ | ✅ | ✅ | ✅ invariants |
| Data merge (native) | ✅ 5 tools | ✅ 5 tools | ✅ 1 tool | ✅ 1 tool (likely broken, see below) | — |
| Template fill (`{{field}}` text) | ✅ recipe | — | — | — | ✅ |
| Books, TOC, index, cross-references, footnotes | ✅ | ✅ | ✅ books | — | — |
| XML, interactive PDF, EPUB | ✅ | ✅ | — | EPUB | — |
| Undo / undo group | ✅ | ✅ | — | — | ✅ one step per tool |
| Preview image returned to the AI | ✅ | — (file only) | — | — | — |
| Raw script | ✅ ExtendScript | ✅ ExtendScript | ✅ UXP JS | ✅ ExtendScript | ✅ |
| Writes read back and checked | partly | partly | no | no | ✅ for text |

(code, by tool name and handler body)

## Common bugs in their issues and code

These are the mistakes we must not repeat.

| Bug | Where | Lesson |
|---|---|---|
| **DOM names that don't exist.** `imageLink` (should be `itemLink`), `ExportFormat.JPEG_FORMAT` (should be `JPG`), `Font.fontStyle` (should be `fontStyleName`), `document.undoable`, `app.scriptPreferences.undoMode` | nutriandrea #47, #50, and comments in its code | LLM-written ExtendScript guesses names. Each tool needs one live test. |
| **Page.exportFile doesn't exist.** Export is on the document, with a page range | theloniuser #5, #8; nutriandrea comment | Set `pngExportRange = EXPORT_RANGE` and `pageString`, then `doc.exportFile`. |
| **Page range silently ignored.** Without `EXPORT_RANGE`, `pageString` is ignored: one file per page, and the first file "looks like a success". Asked for pages 8,10,12,14 and got pages 1–4 | rusanivsky `render.jsx`; theloniuser #5 | Delete the target file first. Check it exists after. Use absolute page positions (`"+8"`), not page names: section numbering changes the names. |
| **Localized preset names.** PDF presets were looked up by English name, so every export failed on non-English InDesign | theloniuser #5 comment | Match presets by name *or* by settings; list them first. |
| **Text encoding.** VBS reads the temp .jsx in the ANSI code page. Umlauts, €, Japanese arrive garbled, and a write reports success with broken text | nutriandrea #48, #51 | Pass the script as a COM string, or write UTF-8 with BOM and read it as UTF-8. Read text back after every write. |
| **Modal dialogs block everything.** COM returns "a modal dialog or alert is active". Saving an untitled doc without a path opens Save As. Opening many files shows a color-profile dialog per file | MoebiusSt gotchas; nutriandrea troubleshooting | Set `userInteractionLevel = NEVER_INTERACT` and restore it. Require a path on first save. Turn off `colorSettings.mismatchAskWhenOpening` while opening. |
| **Undo group commits even on error.** With `UndoModes.ENTIRE_SCRIPT`, a script that throws still leaves its partial changes as one undo step | MoebiusSt gotcha, tested on 21.6; litoondev says "partial changes may remain" | On failure, undo that step ourselves on the target document, then report `not_applied`. |
| **Wrong document.** The user switches documents between calls, so `app.activeDocument` changes. Undo can hit the wrong file | MoebiusSt gotcha | Address documents by full path or id in every call. |
| **UXP DOM is not ExtendScript.** `collection[i]` is undefined (use `.item(i)`), `File` is not defined, some methods return Promises, enums compare by reference | theloniuser #2, #5; zachshallbetter architecture doc | Don't send ExtendScript text to the UXP engine. |
| **New frames get a black stroke.** New items take the document's default 1 pt black stroke. `strokeWeight = "0pt"` throws while `pointSize` wants a string | theloniuser #6 | Set stroke to `[None]` on create unless asked. Normalize units. |
| **Fonts.** `app.fonts.itemByName("Family\tStyle")` says "installed" for a style that doesn't exist. Reading 664 fonts one by one took more than 30 s; `everyItem()` took 0.7 s | MoebiusSt gotcha; nutriandrea #50 | Read the full name list once with `everyItem()` and match exactly. |
| **Paragraph style bleed.** Replacing `paragraph.contents` including its trailing `\r` moves the style onto the next paragraph | MoebiusSt gotcha | Replace only the characters before the paragraph mark. |
| **Status tool launches the app.** COM `GetObject`/`CreateObject` starts InDesign | zachshallbetter #431 | Check the process first; never launch from a status call. |
| **Port clash kills the server.** A second copy can't bind the bridge port and the MCP process exits | nutriandrea #52 | Our hub already handles this; keep it that way. |
| **Folder listing is slow.** `Folder.getFiles()` on a temp folder with 2,838 entries took 51.6 s | rusanivsky `render.jsx` | Never list folders inside InDesign to check an export. |

## InDesign scripting today (late 2026)

Versions seen in issues and READMEs: 2025 = 20.x, 2026 = 21.x (21.6 is the newest seen), 2027 = 22.0. (issue, README)

| Question | Answer | Source |
|---|---|---|
| When did UXP plugins arrive? | InDesign 18.5 (2023). UXP *scripts* (`.idjs`) came first, in 18.0. The bundled plugin manager says `minVersion 18.5.0`. InDesign 2025 ships `.idjs` samples | docs; local (bundled manifests, `Scripts Panel/Samples/UXPScript`) |
| Does a WebSocket client work? | Yes. theloniuser and nutriandrea panels use `new WebSocket("ws://127.0.0.1:…")`. Reporters on Windows InDesign 2024 and 2025 say "Plugin connected" | code; issue (theloniuser #3, #4) |
| Does `loadEvent: "startup"` work? | **Unknown.** No InDesign plugin in any project uses it. Adobe's own bundled manifests set it only for Photoshop hosts. adb-mcp and nutriandrea tell users to open the panel | code; local. **Must test.** |
| PluginsInfo file name | **`ID.json`**, not `IDSN.json`. InDesign 20.3.1's UXP log reads `%APPDATA%\Adobe\UXP\PluginsInfo\v1\ID.json`. It then also scans `UXP\Plugins\External` and rejects folders whose `host.app` isn't `ID` | local (`%APPDATA%\Adobe\InDesign\Logs\UXPLogs_*.log`) |
| Host code | `IDSN` is the product code (in the same log and in the UXP host DLL). The manifest uses `"app": "ID"`, and `host` must be an **array** | local; issue (theloniuser #7) |
| Can a UXP plugin run ExtendScript? | Probably yes: `app.doScript(code, ScriptLanguage.JAVASCRIPT)`. nutriandrea's panel does this and calls the panel its "recommended" setup. No issue confirms or denies it. zachshallbetter chose to shim ExtendScript in UXP instead | code. **Must test.** |
| Can COM run a UXP script? | Yes: `DoScript(code, ScriptLanguage.UXPSCRIPT)` (= 1431522407). But it returns nothing, so results go through `app.insertLabel` / `extractLabel`. `setTimeout` and `fetch` never fire inside it | code + gotcha (MoebiusSt) |
| Undo grouping | `app.doScript(body, ScriptLanguage.JAVASCRIPT, undefined, UndoModes.ENTIRE_SCRIPT, "name")`. Pass the body as a string so the result comes back. It commits even on error (see above); `doc.undo()` then removes it (MoebiusSt test). `doc.undoName` / `undoHistory` are used by zachshallbetter; nutriandrea found no usable undo depth. From a UXP plugin, theloniuser avoids `app.doScript` with an undo mode because of "risk of deadlock" (a code comment, no test shown) | code; gotcha |
| Read-back | The DOM is fully readable: `geometricBounds`, `contents`, `overflows`, `appliedParagraphStyle`, `itemLink.status`, `everyItem()` for bulk reads | code (all projects) |
| Suppress dialogs | `app.scriptPreferences.userInteractionLevel = UserInteractionLevels.NEVER_INTERACT` (`1699311169`). It is an app-wide setting, so restore it after. For opening: `app.colorSettings.mismatchAskWhenOpening = false`. For export: pass `showingOptions = false`. Missing fonts and links on open: covered by `NEVER_INTERACT`; read them after with `doc.fonts` and `doc.links` | code (nutriandrea, bejaminjones, rusanivsky, MoebiusSt) |
| Preflight | `app.preflightProcesses.add(doc, profile)`, then wait and read results. The `[Basic]` profile has 32 of 38 rules off, so "0 errors" says little | code (rusanivsky) |
| Export PDF | `doc.exportFile(ExportFormat.PDF_TYPE, file, false, app.pdfExportPresets.itemByName(n))`, with `pdfExportPreferences.pageRange` | code |
| Export page PNG/JPG | `ExportFormat.PNG_FORMAT` / `ExportFormat.JPG` on the **document**, with `pngExportRange = EXPORT_RANGE` and `pageString`. Save and restore the user's export preferences. This is our preview | code (rusanivsky, nutriandrea) |
| Export IDML | `ExportFormat.INDESIGN_MARKUP` | code (zachshallbetter) |
| Package | `doc.packageForPrint(...)` with 14 positional arguments, including `includeIdml` and `includePdf`. It returns `false` and copies nothing if preflight fails | code (nutriandrea) |
| Data merge DOM | `doc.dataMergeProperties.selectDataSource(file)`, `.dataMergeFields`, `.dataMergePreferences`, `.mergeRecords()`. Placeholders: `doc.dataMergeTextPlaceholders.add(story, offset, field)`, plus image and QR code placeholders. theloniuser calls a one-shot UXP `doc.dataMerge(csv, page, …)` | code (nutriandrea, zachshallbetter, theloniuser) |

## Recommended route

**Plugin-free first: ExtendScript through COM `DoScript` on Windows and AppleScript `do script` on macOS.** Add a UXP plugin later, only if we need it.

Why:

- **It is what works.** Every live-tested competitor uses it. The UXP-only code has open bugs from DOM differences.
- **Zero install in InDesign.** No sideload, no signing, no panel to open, no `loadEvent` question. That gives the easiest "one-command install" we have.
- **All versions.** It works on InDesign 2023–2027, not just 18.5+.
- **We already do it.** Our After Effects path is ExtendScript. The JSON polyfill, result wrapping and job handling carry over.
- **The undo and dialog controls are ExtendScript features.** `UndoModes.ENTIRE_SCRIPT` and `NEVER_INTERACT` are the documented ExtendScript route.
- **Better AI output.** Models know the ExtendScript InDesign DOM far better than the UXP one, so the raw-script escape hatch will work more often.

Costs, and how we handle them:

| Cost | Fix |
|---|---|
| A process per call is slow (PowerShell start-up) | Keep one long-lived COM host process (nutriandrea's persistent `cscript`, MoebiusSt's Python). Or, if it is simpler, attach from Node with a small PowerShell loop over stdin. |
| Text encoding on Windows | Send the script as a COM string, not as a file read in the ANSI code page. Test with `Grüße`, `€`, `表`. |
| macOS needs the Automation permission | One prompt on first use. Say so in the README. |
| A dialog already open blocks COM | Detect the "modal dialog" error and report it clearly. Don't retry. |
| No push events from InDesign (selection change, document change) | We don't need them for the rules we have. This is the main reason to add a UXP plugin later. |

How the UXP route compares, if we build it later:

| | COM / AppleScript | UXP plugin (like our Photoshop one) |
|---|---|---|
| Install | nothing in InDesign | write `ID.json` + a folder in `UXP\Plugins\External` (untested); or a `.ccx` through `UnifiedPluginInstallerAgent` (Rinellasky) |
| Auto-connect at start | n/a | unknown (`loadEvent`) |
| Versions | 2023–2027 | 18.5+ |
| Undo group / dialogs | ExtendScript features, proven | through `app.doScript(…, UndoModes.ENTIRE_SCRIPT)` from UXP; untested |
| Events, live selection | no | yes |
| Same hub as PS/PR | no (direct, like AE) | yes |

**Check first** (one session with InDesign 2025 open):

1. Does COM `DoScript` return a JSON string round-trip with non-ASCII text?
2. Does `ENTIRE_SCRIPT` + our own `doc.undo()` on error leave the document clean?
3. Does `NEVER_INTERACT` stop the missing-font, missing-link and profile dialogs on `app.open`?
4. Does a page PNG export at 72–150 dpi finish fast enough for previews?
5. For later: does an unsigned folder in `UXP\Plugins\External` with `ID.json` load? Does `loadEvent: "startup"` work? Does `app.doScript(…, JAVASCRIPT)` from UXP run ExtendScript?

## First tool list (19 tools)

Every write uses one undo step, reads its result back and returns `verified`, `partial` or `not_applied`. A failure undoes its own step. Every call names its document by path or id.

| # | Tool | Does | Reads back |
|---|---|---|---|
| 1 | `indesign_status` | version, running or not, open documents. Never launches InDesign | — |
| 2 | `indesign_document_info` | pages, spreads, parent pages, styles, swatches, layers, fonts (missing ones flagged), links (missing / out of date), overset frames | — |
| 3 | `indesign_document_open` | open without dialogs; report missing fonts and links | document is open, plus the lists |
| 4 | `indesign_document_create` | size, units, margins, columns, bleed, facing pages, page count | document preferences |
| 5 | `indesign_document_save` | save / save as / save a copy (path required if untitled); also IDML | file on disk, `doc.saved` |
| 6 | `indesign_pages` | add, delete, move, duplicate, apply parent, resize | page count and order |
| 7 | `indesign_parent_pages` | create, duplicate, apply, override parent items on a page | applied parent per page |
| 8 | `indesign_frame_create` | text, rectangle, ellipse, graphic frame; fill, stroke (none by default), layer | `geometricBounds`, fill, stroke |
| 9 | `indesign_frame_edit` | move, resize, rotate, fill, stroke, corner, z-order, layer, lock, delete | the changed properties |
| 10 | `indesign_text_set` | set, insert or append text in a frame or story; thread frames | text read back; `overflows` |
| 11 | `indesign_find_change` | text and GREP, scoped, count before change; resets find preferences | match count before and after |
| 12 | `indesign_styles` | create, edit, apply paragraph / character / object / table / cell styles | style on the target text or item |
| 13 | `indesign_swatches` | create and list colors, tints, gradients | swatch values |
| 14 | `indesign_image_place` | place a file into a frame or new frame; fit options | link status, frame bounds |
| 15 | `indesign_links` | list, relink, update, embed | link status |
| 16 | `indesign_table` | create from rows, header rows, merge cells, cell fill and style | rows, columns, cell text |
| 17 | `indesign_data_merge` | select a CSV, list fields, add placeholders, merge to a new document or PDF, check overset | record count, page count, overset |
| 18 | `indesign_export` | PDF (preset by name, page range), PNG/JPG pages, IDML, package, preflight report | file on disk (deleted first) |
| 19 | `indesign_preview` | one page or spread as PNG, returned as an image | — |
| + | `indesign_run_script` | ExtendScript, in an undo group; optional UXP script | whatever the script returns |
| + | `indesign_undo` | undo/redo on a named document | `undoName` |

## Data merge and templates

This is probably the main reason people want AI in InDesign: catalogs, price lists, certificates, business cards, translations.

| Project | What it offers | Notes |
|---|---|---|
| nutriandrea | `dataMerge_selectDataSource`, `_listFields`, `_mergeRecords`, `_export`, `_removeDataSource`; recipe `recipe_flowTextStory` | `mergeRecords` doesn't report how many records merged. `alertWhenOverset` defaults to `true`, which can show an alert. (code) |
| zachshallbetter | `data_merge`, `add_data_merge_placeholder` (text, image, QR code), `manage_data_merge`, `set_data_merge_options`, `export_data_merge_pdf` | The fullest native data merge. It can set up the template, not only run it. (code) |
| litoondev | `read_data_file` (xlsx, xls, csv, json in Node), `scan_merge_fields`, `preview_merge`, `merge_data_to_document`, `create_template_from_page`, `apply_template_content`, `name_text_frames`, `duplicate_page_with_content` | Not native data merge. It replaces `{{Column}}` text, one row at a time, in one undo step. It reads Excel, which native merge can't. (code) |
| lucdesign / JFTavares | `data_merge` (one call, merges and exports) | Uses `dataMergeSource` and `exportRecords(RecordsToMerge…)`. No other project uses these and we couldn't find them in the DOM. Likely broken. (code; not tested) |
| theloniuser | `data_merge` | Before merging, it reads the CSV header in Node and checks that every `<<field>>` in the document has a column. Then it calls UXP `doc.dataMerge(csv, page, …)`. Its header parser splits on commas, so quoted commas break it. It doesn't check the result. (code) |
| Rinellasky | "templates & data merge", "fill named frames with text and images from structured data" | README only; no source. |
| adb-mcp, TechnoDiance23 | — | |

**What we should offer:**

1. **Native data merge**, verified: count records in the CSV, merge, then check the new document's page count against `records ÷ recordsPerPage` and list overset frames. Turn off `alertWhenOverset`.
2. **Template fill without Data Merge**: fill frames by script label or `{{field}}` text, from rows we read in Node (CSV, XLSX, JSON). This is more flexible: one row per page, duplicate pages, images per row. Read every frame back and flag overset.
3. **Placeholder set-up tool**: turn a sample document into a template (text, image and QR code fields).
4. **Translate in place**: export all stories with ids, accept translated text, write it back without touching the paragraph marks, report overset. This is adb-mcp's most-asked feature (#10), and no one has built it.

## Not possible (or not worth it)

| Thing | Why |
|---|---|
| Live pixels of the page without a file | The DOM has no render call. Previews must go through a PNG/JPG export to disk. (code: everyone exports) |
| Closing a dialog that is already open | COM refuses all calls until it is closed. Only UI automation could do it. (MoebiusSt gotcha) |
| Exporting one page from the `Page` object | `Page.exportFile` doesn't exist. Export the document with a page range. (issue) |
| Reliable undo history | The DOM gives the last undo name and an `undo()` call, but no trustworthy depth. (code: nutriandrea) |
| Rolling back a failed script automatically | `ENTIRE_SCRIPT` commits even on error. We undo it ourselves. (gotcha) |
| Firefly features (Generative Expand, Text to Image) | No scripting API found in any project. InDesign 2025 ships a `genaipanel` UXP plugin, but it is Adobe's own. (local; not checked further) |
| Native data merge from Excel | Data merge reads delimited text only. Convert in Node first. (docs) |
| Activating Adobe Fonts or installing fonts | bejaminjones dropped `import_font` and `list_fonts` and filed an issue about their limits (#5). (issue title only) |
| Timers and `fetch` inside a UXP script run by COM | The event loop isn't pumped during `DoScript`. (gotcha) |
| Status check without launching InDesign through COM alone | Check the process list first. (issue #431) |
| InDesign Server | Separate product and license. Nobody targets it. Out of scope. |

## Where we can be ahead

- **Checked writes.** Only litoondev reads back (text only). theloniuser's `export_pdf` reported success with the wrong pages. lucdesign returns a fixed "completed" string.
- **Clean failures.** No one else undoes the partial step on error.
- **No hangs.** Set `NEVER_INTERACT` on every path. nutriandrea skips it on mac and UXP.
- **Easy install.** The plugin-free route needs nothing in InDesign. The competitors' issues are mostly "can't connect" and "plugin won't load".
- **One server for AE, Premiere, Photoshop and InDesign.** Only zachshallbetter has a suite, and it shares no hub between apps.
