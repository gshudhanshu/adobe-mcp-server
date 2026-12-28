# InDesign coverage

What the MCP can and can't do in InDesign.

**How it connects:** no plugin. The server runs ExtendScript in the InDesign that is already open: on Windows through COM, on macOS through AppleScript (**not tested on macOS yet**). A call usually takes about a second.

| Mark | Meaning |
|---|---|
| ✅ | Dedicated tool, **tested live** (InDesign 2027 / 22.0.1, Windows) |
| ☑️ | Dedicated tool, not tested live yet |
| 🧩 | Possible with InDesign's scripting; works through `id_run_jsx`, no dedicated tool |
| ⚠️ | Works with a limit, see the note |
| ❌ | **Not possible** |

Last reviewed 2026-12-29.

**Measurements:** points from the page's top-left corner, or text such as `"10 mm"`. Pages count from 1, whatever number is printed on them. **Undo:** each change is one step named "MCP: ...". **Any property:** props and formats take short names (`fill`, `size`, `align`) and every other InDesign property by its own name, each read back.

## Documents and pages

| Feature | Status | Notes |
|---|---|---|
| Connection, version, open documents; start InDesign; dialogs | ✅ | `id_status`, `id_launch`, `id_dialogs`. Commands wait while InDesign is still loading |
| New document: size, orientation, margins, columns, bleed, facing pages | ✅ | `id_new_document` |
| New document from a preset | ☑️ | `id_new_document` with `preset` |
| Open .indd and .idml | ✅ | `id_open` |
| Save .indd and .idml | ✅ | `id_save` |
| Templates (.indt), saved copies | ☑️ | `id_save` |
| Add, remove and move pages; parent pages; overrides | ✅ | `id_pages` |
| Duplicate a page; change one page's size | ☑️ | `id_pages` |
| Page numbering and sections | ✅ | `id_pages` with `startNumber`, `numberStyle` |
| Layers | ✅ | `id_layers` |
| See a page | ✅ | `id_preview`. Parent pages can't be exported, so preview a page that uses them |
| Undo and redo | ✅ | `id_history` |
| Guides, and grids of columns and rows | ✅ | `id_pages` with `guides` |
| Books: create, order, numbering, synchronize, one PDF | ✅ | `id_book`. InDesign can't undo these |

## Items

| Feature | Status | Notes |
|---|---|---|
| Text frames, rectangles, ellipses, polygons and stars, lines | ✅ | `id_add_item` (ellipse ☑️) |
| Place images; fill or fit the frame | ✅ | `id_add_item`, `id_set_items` |
| Place a page of a PDF | ☑️ | `filePage` |
| Position, size, page | ✅ | `id_set_items`. For a rotated item, set rotation to 0 before changing width or height |
| Fill, stroke, corners, opacity, rotation, shadow, lock | ✅ | `id_set_items` |
| Text wrap, blend mode, inner glow and other effects | ☑️ | `wrap`, `blend`, or the property's own name |
| Duplicate, delete, group, stacking order, align | ✅ | `id_item_op` |
| Ungroup, distribute, outline text | ☑️ | `id_item_op` |
| Free Bezier paths | 🧩 | Illustrator's `ai_draw_path` is the better tool |
| Buttons, forms, animation | 🧩 | |

## Text and tables

| Feature | Status | Notes |
|---|---|---|
| Read, write, insert, format text; by paragraph or found text | ✅ | `id_text` |
| Overset text (text that doesn't fit) | ✅ | Reported by text, item, preview, export and preflight tools |
| Linked text frames | ✅ | `id_item_op` with `thread` |
| Place a text file and add pages until it fits | ✅ | `id_add_item` with `autoflow` (.txt tested; Word and RTF ☑️) |
| Page numbers, breaks, footnotes | ✅ | `id_text` with `special` |
| Find and change, text and GREP | ✅ | `id_find_change` |
| Find and change formatting | ☑️ | `findFormat`, `changeFormat` |
| Paragraph and object styles | ✅ | `id_styles` |
| Character, table and cell styles | ☑️ | `id_styles` |
| Swatches: RGB, CMYK, spot, gradients | ✅ | `id_colors` |
| Tables: create, fill, format cells, add rows, merge | ✅ | `id_table` |
| Tables: remove rows, add or remove columns | ☑️ | `id_table` |
| Install missing fonts | ❌ | They are listed; install them yourself |

## Long documents and output

| Feature | Status | Notes |
|---|---|---|
| Table of contents, hyperlinks, bookmarks | ✅ | `id_references` |
| Update a table of contents | ☑️ | `updateToc` |
| Index: mark every place a word occurs, build and refresh it | ✅ | `id_index`. One document at a time; an index across a whole book is 🧩 |
| Cross-references ("see ... on page 5") | ✅ | `id_references` with `crossRef`, `updateCrossRefs` |
| Conditional text, XML, endnotes | 🧩 | |
| Data merge from CSV | ✅ | `id_data_merge`: write `<<Column>>` in the text |
| Data merge with images | 🧩 | |
| Links: list, relink a folder, embed | ✅ | `id_links` |
| Links: relink one, update changed ones | ☑️ | `id_links` |
| Preflight: text, fonts, links, resolution, RGB | ✅ | `id_preflight` |
| Export PDF (print, interactive, preset, page range), PNG, EPUB | ✅ | `id_export` |
| Export JPG, fixed-layout EPUB, HTML | ☑️ | `id_export` |
| Package for the printer | ✅ | `id_package` |
| Print | 🧩 | |
| Your own script | ✅ | `id_run_jsx` |
