# Animate coverage

What the MCP can and can't do in Animate.

**How it connects:** through JSFL, Animate's own scripting language. `npx -y adobe-mcp-server@latest install animate` adds a small background runner, so commands run while you keep working in another program. Without the runner everything still works, but each command brings Animate to the front.

| Mark | Meaning |
|---|---|
| ✅ | Dedicated tool, **tested live** (Animate 2027 / 27.0.1, Windows) |
| ☑️ | Dedicated tool, not tested live yet |
| 🧩 | Possible through `an_run_jsfl` |
| ⚠️ | Works with a limit, see the note |
| ❌ | **Not possible** |

Last reviewed 2026-12-29. macOS uses the same code but has not been tested.

## Documents

| Feature | Status | Notes |
|---|---|---|
| Connection, version, open documents | ✅ | `an_status` |
| Start Animate; see or close a blocking dialog | ✅ | `an_launch`, `an_dialogs`. Also sees the recovery question after a crash |
| New HTML5 Canvas and ActionScript 3.0 documents | ✅ | `an_new_document` |
| WebGL glTF, VR Panorama and VR 360 documents | ✅ | `an_new_document`. Adobe calls these beta |
| New AIR documents (desktop, Android, iOS) | ❌ | Animate makes none from a script |
| Stage size, frame rate, background | ✅ | `an_set_document` |
| Open, save, save a copy, close | ✅ | `an_save` checks that the file is complete on disk. `an_close` refuses to lose unsaved work unless told to |
| Scenes: add, rename, duplicate, delete, reorder | ✅ | `an_scenes`. Canvas documents have one scene only |
| **Undo** | ❌ | Animate's scripting has no undo. Use Ctrl+Z in Animate, or save a copy first |

## Drawing and items

| Feature | Status | Notes |
|---|---|---|
| Rectangles, ovals, polygons, stars, lines, SVG paths | ✅ | `an_draw`, many in one call |
| Solid, gradient and bitmap fills; solid and dashed strokes | ✅ | |
| Text: font, size, color, spacing, wrap, styling part of it | ✅ | `an_add_text`, `an_set_item` |
| Dynamic and input text | ✅ | Can be given a name for code |
| Position, size, scale, rotation, skew, alpha, tint, brightness, blend modes | ✅ | `an_set_item`, each value read back |
| Filters: blur, drop shadow, glow, bevel, adjust color | ⚠️ | On text, movie clips and buttons. Animate puts none on graphic symbols |
| Group, break apart, duplicate, flip, align, distribute, space, match size, order | ✅ | `an_item_op` |
| Union, intersect, punch, crop; smooth and optimize curves | ✅ | `an_item_op` |
| Straighten curves, turn lines into fills | ☑️ | `an_item_op` |
| Trace a bitmap, turn an item into a bitmap | ✅ | `an_item_op` |
| Move single points of a drawing | 🧩 | |
| Brushes, variable-width strokes, art brushes | ❌ | Not in the tools |

## Timeline and animation

| Feature | Status | Notes |
|---|---|---|
| Read a timeline: layers, keyframes, tweens, labels, code | ✅ | `an_timeline` |
| Layers: add, rename, reorder, duplicate, folders, lock, hide | ✅ | `an_layers` |
| Mask and guide layers | ✅ | Set the masked layer's `parent` to the mask |
| Frames: length, keyframes, insert, remove, copy, move, reverse, labels | ✅ | `an_frames` |
| Animate an item with keyframes in one call | ✅ | `an_animate`: position, scale, rotation over full turns, color, holds |
| Move along a curve, turning with it | ✅ | `an_animate` with SVG path data |
| Easing: named eases, bounce, elastic, custom curves | ✅ | |
| Classic and shape tweens; turn a tween into keyframes | ✅ | `an_tween` |
| Motion tweens (Animate's "motion object") | ⚠️ | Can be created and removed. Animate gives scripts no way to set their keyframes, so `an_animate` uses classic tweens |
| Camera: pan, zoom, rotate, tint, color | ✅ | `an_camera` |
| Layer depth (parallax with the camera) | ⚠️ | Can be set. It is missing from previews and videos when an item uses filters or blend modes |
| Layer parenting (rigging) | ✅ | `an_layers` with `rigParent` |
| Bones, Asset Warp, shape hints, lip sync | ❌ | Animate gives scripts no access |
| Code on frames (JavaScript or ActionScript) | ✅ | `an_script` |

## Library, sound and import

| Feature | Status | Notes |
|---|---|---|
| List, find unused, rename, move, duplicate, delete | ✅ | `an_library`. Refuses to delete what is still used unless told to |
| New symbols, linkage names, 9-slice, compression | ✅ | `an_library` |
| Update an item from its source file; save a bitmap or sound to disk | ✅ | `an_library` |
| Place symbols and bitmaps without touching your clipboard | ✅ | `an_place` |
| Import images, image sequences, SVG and sounds | ✅ | `an_import` |
| Import .ai and .psd | ☑️ | Animate's own import settings are used |
| Import video | ❌ | Animate opens a wizard for it |
| Sounds on the timeline: stream, event, start, stop, loops | ✅ | `an_sound` |
| Sound fades and panning | ⚠️ | ActionScript documents only. Not heard in MP4 exports |
| Volume envelopes | ❌ | Not in the tools |

## Preview, export and publish

| Feature | Status | Notes |
|---|---|---|
| See frames, or one symbol, as images | ✅ | `an_preview`, with filters and blend modes |
| MP4 with the timeline's sounds | ✅ | `an_export`. Needs ffmpeg. Sounds land on their exact frame |
| MOV (ProRes 4444) and WebM with transparency, GIF | ✅ | `an_export`. Needs ffmpeg |
| PNG, PNG sequence, SVG, SWF | ✅ | `an_export` |
| Sprite sheets and texture atlases | ✅ | `an_export` with `symbols` |
| Movie clips that play inside videos and frame exports | ❌ | Animate shows their first frame. Use graphic symbols instead |
| Code (`stop()`, buttons) in videos | ❌ | Only the timeline is drawn |
| Publish HTML5 Canvas, SWF, WebGL and VR | ✅ | `an_publish`. ActionScript errors come back with layer, frame and line |
| Read and change publish settings | ✅ | `an_publish` |
| Sign and package AIR, Android or iOS apps | ❌ | Not in the tools |
| Your own script | ✅ | `an_run_jsfl`. Errors name the line in your script |

## Good to know

- **Advanced layers:** Animate crashed once in our tests after a script had switched them off. No tool does that; avoid it in your own scripts.
- **Canvas** turns spaces in layer names into underscores. The tools accept both spellings.
- **A missing font:** Animate would quietly use another one. The tools refuse it and say which font is missing.
