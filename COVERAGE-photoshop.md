# Photoshop coverage

What the MCP can and can't do in Photoshop (24.2 or newer, through the UXP plugin). Photoshop support is new, so this page grows with each release.

| Mark | Meaning |
|---|---|
| ✅ | Dedicated tool, **tested live** (Photoshop 26.5, Windows) |
| 🧩 | Possible with Photoshop's UXP API or batchPlay; works today through `ps_run_js`, tool planned |
| ❌ | **Not possible.** No Photoshop API exposes it |
| ❔ | Not confirmed yet. Needs a live test |

Every change is one history step ("MCP: …"); if a command fails, the step is rolled back. Last reviewed 2026-12-14.

## Documents

| Feature | Status | Notes |
|---|---|---|
| Connection, version, open documents | ✅ | `ps_status`. The plugin loads when Photoshop starts; no panel needed |
| Document info and layer tree | ✅ | `ps_document_info`: size, mode, bit depth, profile, selection, history, layers with ids and paths |
| New document | ✅ | `ps_new_document` |
| Open file | ✅ | `ps_open` (Camera Raw files may open the Camera Raw dialog) |
| Save PSD, PNG, JPG, GIF, BMP | ✅ | `ps_save`, file checked on disk. PNG/JPG are saved as a copy |
| Close | ✅ | `ps_close` |
| Export As / Save for Web, PDF, TIFF | 🧩 | batchPlay |
| Image size, canvas size, crop, trim, flatten, rotate, flip | ✅ | `ps_canvas` |
| Preview as image | ✅ | `ps_preview` (whole document or one layer) |
| Undo / redo / history | ✅ | `ps_history` |
| Color mode, bit depth, ICC profile conversion | ✅ | `ps_canvas` `convert`: RGB, CMYK, grayscale, Lab; 8/16 bit (32 untested) |

## Layers

| Feature | Status | Notes |
|---|---|---|
| Pixel, text, solid color, group layers | ✅ | `ps_add_layer` |
| Adjustment layers: brightness/contrast, hue/saturation, vibrance, exposure, levels, black & white, photo filter, invert | ✅ | `ps_add_layer` type adjustment (tested: hue/saturation, brightness/contrast) |
| Curves, color balance, gradient map, selective color, LUT | 🧩 | batchPlay descriptors |
| Name, visibility, opacity, fill, blend mode, lock | ✅ | `ps_set_layer`, read back |
| Move, scale, rotate | ✅ | `ps_set_layer` (position read back from bounds) |
| Text contents, size, font, color, justification | ✅ | `ps_set_layer` text |
| Text: per-character styling, warp, text on path | 🧩 | batchPlay |
| Duplicate, delete, reorder, group, merge, rasterize, clipping mask | ✅ | `ps_layer_op`, `ps_add_layer` group |
| Place image as Smart Object (embedded or linked) | ✅ | `ps_place_image` |
| Edit Smart Object contents, replace contents | 🧩 | batchPlay `placedLayerEditContents` / `placedLayerReplaceContents` |
| Layer masks: add (from selection, reveal/hide all), delete, apply, enable/disable, invert | ✅ | `ps_mask`, mask state read back |
| Vector masks | 🧩 | batchPlay |
| Layer styles: drop shadow, inner shadow, outer glow, stroke, color overlay; hide one; clear all | ✅ | `ps_layer_style`, other styles kept, values read back |
| Gradient overlay, bevel & emboss, satin, pattern overlay | 🧩 | batchPlay on `layerEffects` |
| Shape layers and paths | 🧩 | batchPlay |
| Artboards | 🧩 | batchPlay |

## Pixels

| Feature | Status | Notes |
|---|---|---|
| Selections: all, none, invert, rectangle, ellipse, from layer | ✅ | `ps_selection` |
| Fill or clear a selection | ✅ | `ps_selection` fill / clear |
| Filters: Gaussian blur, motion blur, noise, unsharp mask, sharpen, high pass, median, dust & scratches, despeckle | ✅ | `ps_filter`, checked by comparing pixels before and after (tested: Gaussian blur) |
| Other filters, Filter Gallery, Liquify | 🧩 / ❌ | Most filters via batchPlay; Liquify and Filter Gallery open dialogs ❌ |
| Select Subject, Select Sky | ✅ | `ps_selection` op subject / sky (on-device AI); empty result reported as a mismatch |
| Remove Background | ✅ | `ps_layer_op` removeBackground (adds a mask; a Background layer is converted first) |
| Generative Fill / Expand, Neural Filters | ❌ ❔ | Cloud features with dialogs and credits; no scripting route confirmed |
| Content-Aware Fill | 🧩 ❔ | batchPlay `fill` with content-aware |
| Painting brush strokes | ❌ | No API draws strokes. Pixels can be written with `imaging.putPixels` 🧩 |
| Read pixel colors; average, main colors, brightness, clipping, transparency of an area | ✅ | `ps_pixels`, document or one layer |

## Automation

| Feature | Status | Notes |
|---|---|---|
| Run any UXP JavaScript / batchPlay | ✅ | `ps_run_js` (turn off with `PS_MCP_DISABLE_SCRIPT=1`) |
| List and play recorded Actions | ✅ | `ps_actions`, one undo step. An Action with dialogs or stops waits for the user |
| Plugin self-update | ✅ | `ps_update_plugin` / panel button (0.4.0 → 0.4.1 tested live) |
| macOS | ❔ | Code paths support it; not tested on a Mac yet |
