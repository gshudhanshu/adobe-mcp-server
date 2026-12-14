# Illustrator coverage

What the MCP can and can't do in Illustrator. Illustrator support is new, so this page grows with each release.

**How it connects:** no plugin. The server runs ExtendScript in the Illustrator that is already open: on Windows through COM (`Illustrator.Application.DoJavaScriptFile`, called from a short-lived `cscript` process, about 0.6–1 s per call), on macOS through AppleScript `do javascript`. Adobe hasn't opened Illustrator's UXP plugins to third parties, so this is the only route that needs no install.

| Mark | Meaning |
|---|---|
| ✅ | Dedicated tool, **tested live** (Illustrator 2025 / 29.3, Windows) |
| 🧩 | Possible with Illustrator's ExtendScript; works today through `ai_run_jsx`, tool planned |
| ⚠️ | Works, with a limit described in the notes |
| ❌ | **Not possible** through scripting, or not reliable enough to offer |
| ❔ | Not confirmed yet. Needs a live test |

**Coordinates:** points, measured from the top-left of the active artboard, with y growing downward (like Photoshop and the screen). Illustrator's own scripting uses y-up; the server converts.

**Undo:** every ai_* call that changes the document is exactly one step in Edit › Undo (tested: undo after a call reverts the whole call). `ai_history` undoes or redoes N steps.

**Alerts:** while a command runs, Illustrator's alerts are switched off, so a script never stops on a warning. Afterwards the previous setting is restored. A dialog that is already open blocks every script; the server notices within a few seconds and says so instead of waiting (see `ai_dialogs`).

Last reviewed 2026-12-14.

## Connection and documents

| Feature | Status | Notes |
|---|---|---|
| Status, version, open documents, what is running | ✅ | `ai_status`. Says if a command is still running or timed out, and names an open dialog |
| Docked status panel in Illustrator | ⚠️ | Optional CEP panel (`install illustrator`): connection, running command, recent results. Needs `PlayerDebugMode` because it is unsigned |
| Start Illustrator | ✅ | `ai_launch` (optionally opening a file). Commands refuse to start Illustrator by accident |
| See or close a blocking dialog | ✅ | `ai_dialogs`. Illustrator draws its dialog text itself, so `read` returns a screenshot. `dismiss` presses Cancel where there is one, otherwise OK. Windows only |
| Document info | ✅ | `ai_document_info`: size, color mode, artboards, layer tree, item counts, selection, fonts used |
| New document (RGB/CMYK, size, artboards) | ✅ | `ai_new_document` |
| Open .ai, .pdf, .eps, .svg | ✅ | `ai_open` |
| Save in place, Save As .ai / .pdf / .eps / .svg | ✅ | `ai_save`, file checked on disk. Like File › Save As, the open document becomes the new file |
| Close (refuses unsaved changes unless told) | ✅ | `ai_close` |
| Export PNG, JPG (scale, transparency, quality) | ✅ | `ai_export`, clipped to an artboard; `"all"` writes one file per artboard. The document is left as it was |
| Export SVG per artboard | ✅ | `ai_export`, clipped to the artboard, text as outlines, images embedded. The document is left as it was |
| Export a PDF **copy** without switching the document | ❌ | Scripting has no "save a copy". Save As PDF (`ai_save`) switches the open document to the PDF. Export for Screens writes PDFs without switching, but it finishes after the script returns and fails intermittently with a "Could not export content" alert, so it isn't offered |
| Export for Screens (asset export, multiple scales) | ❌ ❔ | Same asynchronous behaviour as above; reachable through `ai_run_jsx` at your own risk |
| Preview an artboard as an image | ✅ | `ai_preview` (doesn't change the document or the active artboard) |
| Undo / redo N steps | ✅ | `ai_history` |
| Print, packaging, Document Setup dialog | ❌ | Need dialogs or have no scripting route |

## Artboards and layers

| Feature | Status | Notes |
|---|---|---|
| Add, remove, resize/move, rename artboards | ✅ | `ai_artboards`. Adding one keeps the current artboard active, so coordinates don't jump |
| Set the active artboard | ✅ | `ai_artboards` op setActive |
| Fit an artboard to its artwork or to given items | ✅ | `ai_artboards` op fitToArt |
| Add layers and sublayers, rename, delete | ✅ | `ai_layers` |
| Lock, unlock, hide, show, activate, reorder | ✅ | `ai_layers`. Hidden and locked layers are opened for the change and restored afterwards |
| Move items to a layer | ✅ | `ai_layers` op moveItems |
| Layer colour, template layers, print/preview flags | 🧩 | `layer.color`, `layer.printable`, `layer.preview` |

## Drawing

| Feature | Status | Notes |
|---|---|---|
| Rectangle, rounded rectangle, ellipse | ✅ | `ai_add_shape`; bounds read back |
| Polygon, star | ✅ | `ai_add_shape` (center + radius, sides / points) |
| Line, open or closed path from points | ✅ | `ai_add_shape` (straight segments) |
| Bezier curves with handles, SVG path data (all commands incl. arcs), compound paths | ❔ | `ai_draw_path`; anchors and bounds read back. Parser unit-tested; needs a live test |
| Fill and stroke color (hex, CMYK, gray, swatch, spot), stroke width | ✅ | Set explicitly on every new shape: new paths would otherwise copy the last style used |
| Dashes, caps, joins, miter limit | ❔ | `strokeStyle` on `ai_add_shape`, `ai_draw_path`, `ai_set_item`; read back. Needs a live test |
| Brushes, width profiles, symbols sprayer | ❌ | No scripting access to brush strokes or width profiles |

## Text

| Feature | Status | Notes |
|---|---|---|
| Point text, area text | ✅ | `ai_add_text`; x, y is the top-left of the text |
| Font, size, color, alignment, leading, tracking | ✅ | Fonts use PostScript names. An unknown font is refused, with the closest installed names |
| Edit text, font, size, alignment later | ✅ | `ai_set_item` |
| Outline text | ✅ | `ai_item_op` op outlineText |
| Per-character / per-word styling | 🧩 | `textRange.characters[i].characterAttributes` |
| Paragraph and character styles | 🧩 | `document.paragraphStyles`, `characterStyles` |
| Text on a path, text inside any shape, threaded text | ❔ | `ai_add_text` `onPath`, `inShape`, `threadFrom`. Needs a live test |
| OpenType features, variable font axes | ❔ | Partly exposed in characterAttributes |

## Changing artwork

| Feature | Status | Notes |
|---|---|---|
| Move (absolute or by offset), resize, scale, rotate | ✅ | `ai_set_item`; position and size read back |
| Opacity, blend mode, name, hide, lock, stacking order | ✅ | `ai_set_item`. Changing a locked item is refused with a clear reason |
| Fill / stroke of paths, compound paths, groups and text | ✅ | `ai_set_item` (a group's fill reaches every path in it) |
| Group, ungroup | ✅ | `ai_item_op` |
| Duplicate (with offset), delete, select | ✅ | `ai_item_op`. Duplicates keep the original's name; refer to them by uuid |
| Clipping mask, release | ✅ | `ai_item_op` (topmost item becomes the mask) |
| Compound path, release | ✅ | `ai_item_op` |
| Expand appearance | ✅ | `ai_item_op` op expand (menu command `expandStyle`, which every Pathfinder call also uses) |
| Align (left/center/right/top/middle/bottom) to selection or artboard | ✅ | `ai_item_op` op align |
| Distribute horizontally or vertically | ✅ | `ai_item_op` op distribute |
| Pathfinder: unite, minus front, intersect, exclude, divide, minus back, trim, merge, crop, outline | ✅ | `ai_pathfinder`. All ten menu commands tested live; unite, minus front and exclude also through the tool. Says when shapes don't overlap |
| Offset path, outline stroke, simplify | 🧩 ❔ | Menu commands (`OffsetPath v22`, `Outline Stroke`); offset needs a dialog-free route |
| Live effects (drop shadow, blur, distort) | 🧩 ❔ | `item.applyEffect(xml)`; needs per-effect XML |
| Image Trace | 🧩 | `placedItem.trace()` + `tracingOptions` |
| Recolor Artwork, Shape Builder, Live Paint, Blend tool, Mesh | ❌ | Interactive tools with no scripting API |

## Color

| Feature | Status | Notes |
|---|---|---|
| List swatches and gradients | ✅ | `ai_color` op listSwatches |
| Add / delete swatches | ✅ | `ai_color` |
| Linear and radial gradients with any number of stops, applied to items | ✅ | `ai_color` op gradient; stop positions and colors read back |
| Gradient angle | ✅ | `ai_color` angle (Illustrator's convention: 0 = left to right, 90 = bottom to top). Setting the gradient's own `angle` property has no effect from scripts, so the tool rotates the fill instead |
| Replace one color everywhere | ✅ | `ai_color` op replace (fills, strokes and text; exact RGB match) |
| Spot colors, global swatches | 🧩 | `document.spots.add()` |
| Color groups, Recolor Artwork | 🧩 ❌ | Swatch groups are scriptable; Recolor Artwork is not |

## Images and placed files

| Feature | Status | Notes |
|---|---|---|
| Place an image, PDF or SVG, sized and positioned | ✅ | `ai_place_image` (linked) |
| Embed it | ✅ | `ai_place_image` embed:true |
| Bring an SVG in as editable paths | ✅ | `ai_place_image` editable:true |
| Relink, update links, list missing links | 🧩 | `placedItems[i].file`, `relink()` |
| Generative Recolor, Text to Vector, other AI features | ❌ | Cloud features with no scripting route |

## Automation

| Feature | Status | Notes |
|---|---|---|
| Run any ExtendScript | ✅ | `ai_run_jsx` (turn off with `AI_MCP_DISABLE_SCRIPT=1`). Runs as one undo step, with the server's helpers in scope |
| Play recorded Actions | 🧩 | `app.doScript(action, set)` |
| Variables / data-driven graphics | 🧩 | `document.variables`, `dataSets` |
| macOS | ❔ | Code path (AppleScript `do javascript`) written; not tested on a Mac yet |
| Windows with Script Host disabled by policy | ⚠️ | Falls back to PowerShell automatically; calls then take a few seconds longer |
