# After Effects coverage

This page lists what the MCP can and can't do in After Effects, and how. It's kept honest on purpose. If you find something wrong, [open an issue](https://github.com/gshudhanshu/adobe-mcp-server/issues).

| Mark | Meaning |
|---|---|
| ✅ | Dedicated tool, **tested live** (AE 27.0, Windows) |
| 🛠️ | Dedicated tool using a workaround (no direct API). Not yet tested live |
| ☑️ | Dedicated tool, not yet tested live |
| 🧩 | Scriptable, but no dedicated tool yet. Works today through `ae_run_script` and is planned as a tool |
| ⚙️ | Only through an After Effects menu command (`app.executeCommand`). Acts on the current selection, may open a dialog, and command IDs differ between UI languages |
| ❌ | **Not possible.** Adobe's scripting API doesn't expose it |
| ❔ | Not confirmed in Adobe's scripting docs. Needs a live test |

Sources: [After Effects Scripting Guide](https://ae-scripting.docsforadobe.dev/) and our own live tests. Last reviewed 2026-12-14.

## Project

| Feature | Status | How |
|---|---|---|
| Project info, list comps and footage | ✅ | `ae_status`, `ae_project_overview` |
| Save, Save As | ✅ | `ae_save_project` |
| New / open / close project | 🧩 | `app.newProject()`, `app.open()`, `project.close()` (tested via `ae_run_script`) |
| Save a Copy, save as an older version | ⚙️ ❔ | Menu command |
| Reduce project, consolidate, remove unused footage | 🧩 | `reduceProject`, `consolidateFootage`, `removeUnusedFootage` |
| Collect Files | 🛠️ | `ae_collect_files` copies footage, relinks it and saves the project into a folder (image sequences are skipped) |
| Folders, labels, comments | 🧩 | `addFolder`, `parentFolder`, `label`, `comment`. Custom label colors and names 🛠️ `ae_label_colors` (written to preferences; AE may need a restart to show them) |
| Bit depth, working color space, linear blending | 🧩 | `bitsPerChannel`, `workingSpace`, `linearBlending`, … |
| OCIO/ACES color management mode | 🛠️ | `ae_color_settings` (undocumented `colorManagementSystem` / `ocioConfigurationFile`, read back) |
| Expression engine, time display | 🧩 | `expressionEngine`, `timeDisplayType`, … |
| GPU, Multi-Frame Rendering | 🧩 | `gpuAccelType`, `setMultiFrameRenderingConfig` (resets after the script) |
| Undo / redo | ✅ | `ae_undo` (each MCP change is one undo step) |

## Import and footage

| Feature | Status | How |
|---|---|---|
| Import footage, images, audio | ✅ | `ae_import` (optionally adds to a comp) |
| Image sequences | ☑️ | `ae_import` with `sequence: true` |
| PSD / AI as a comp, .aep | 🧩 | `ImportOptions.importAs` |
| Premiere Pro project, C4D files | ❔ | May work through `importFile` |
| Interpret footage (alpha, frame rate, fields, pulldown, loop) | 🧩 | `FootageSource` properties |
| Per-footage color profile | ❌ ❔ | Not exposed |
| Proxies | 🧩 | `setProxy…`, `useProxy` |
| Replace footage, relink missing | 🧩 | `replace()`, one item at a time. Batch "find missing" ❌ |

## Compositions

| Feature | Status | How |
|---|---|---|
| Create comp | ✅ | `ae_create_comp` |
| Size, duration, frame rate, background, work area, playhead, motion blur switch | ✅ | `ae_set_comp` |
| Renderer (Classic 3D / Advanced 3D), shutter angle, frame blending, resolution | 🧩 | `renderer`, `shutterAngle`, `frameBlending`, `resolutionFactor` |
| Guides | 🧩 | `addGuide`, `setGuide` |
| Comp markers | ✅ | `ae_markers` |
| Open in viewer | ✅ | `ae_set_comp` with `open: true` |
| Precompose | ✅ | `ae_layer_op precompose` |
| Duplicate comp | 🧩 | `CompItem.duplicate()` |

## Layers

| Feature | Status | How |
|---|---|---|
| Text, solid, adjustment, shape, null, camera, light, footage layers | ✅ | `ae_add_layer` |
| Vertical text, parametric mesh layers | 🧩 | `addVerticalText` (24.2+), `addParametricMesh` (26.3+) |
| 3D model layers | ❔ | Partly. Creating one isn't documented |
| Name, switches, timing, 3D, label, blend mode, parent | ✅ | `ae_set_layer` attributes |
| Quality, sampling, collapse transformations, auto-orient, stretch | 🧩 | Layer properties |
| Time remapping | 🧩 | `timeRemapEnabled`, then keyframe "Time Remap" with `ae_keyframes` |
| Track mattes | ✅ | `ae_layer_op trackMatte` |
| Duplicate, delete, reorder, select | ✅ | `ae_layer_op` |
| Copy layer to another comp | 🧩 | `copyToComp()` |
| Split layer | 🛠️ | `ae_split_layer` (duplicate plus in/out points, checked) |
| Sequence Layers assistant | 🛠️ | `ae_sequence_layers` (sets `startTime`, with overlap) |
| Layer styles (drop shadow, stroke, …) | 🛠️ | `ae_layer_style` turns one on (scripting first, then the menu command by id) and checks it. Its values are set with `ae_set_layer` |

## Animation and properties

| Feature | Status | How |
|---|---|---|
| Set any property by path (transform, effect, text, shape) | ✅ | `ae_set_layer` properties, each value read back |
| Read the property tree with values, keyframes, expressions | ✅ | `ae_layer_info` |
| Keyframes with ease / linear / hold / custom influence | ✅ | `ae_keyframes` |
| Spatial tangents, roving, auto-bezier, keyframe labels | 🧩 | `setSpatialTangentsAtKey`, `setRovingAtKey`, … |
| Expressions, with error reporting | ✅ | `ae_expression` returns the value and AE's error text |
| Separate dimensions | 🧩 | `dimensionsSeparated` |
| Dropdown menu control items | 🧩 | `setPropertyParameters` |
| Wiggler, Motion Sketch, Smoother panels | ❌ | UI panels. Emulated with keyframes or `wiggle()` expressions |
| Graph Editor | ❌ | UI only. The ease values it shows are ✅ through `ae_keyframes` |

## Masks and shapes

| Feature | Status | How |
|---|---|---|
| Rectangle, ellipse, polygon, star shape layers with fill and stroke | ✅ | `ae_add_layer type: shape` |
| Custom bezier paths, groups, gradients | 🧩 | Shape match names |
| Shape operators (repeater, trim paths, offset, wiggle, merge, round corners) | 🧩 | `ADBE Vector Filter - …` (planned as a tool) |
| Gradient color stops | ❔ | Reportedly not settable |
| Masks (create, vertices, mode, feather, expansion, invert) | 🧩 | `ADBE Mask Atom` plus `Shape` (planned as a tool) |
| Variable-width mask feather | 🧩 | `Shape.feather…` arrays |
| Mask tracking | ❌ ❔ | No API |

## Text

| Feature | Status | How |
|---|---|---|
| Text, font, size, fill/stroke color, tracking, leading, alignment | ✅ | `ae_add_layer` style and `ae_set_layer "Text/Source Text"` |
| Paragraph (box) text | ☑️ | `ae_add_layer` with `boxSize` |
| Per-character / per-paragraph styling | 🧩 | `characterRange()`, `paragraphRange()` (24.3+) |
| Box auto-fit, vertical alignment, overflow | 🧩 | 24.6+ |
| Convert between point and box text | ❌ | Read-only in the API |
| Installed fonts, replace fonts | 🧩 | `app.fonts` (24.0+), `replaceFont` (24.5+) |
| Text animators and selectors | 🧩 | `ADBE Text Animator` (planned as a tool) |
| Text on a path | 🧩 ❔ | Path options → mask index |

## Effects

| Feature | Status | How |
|---|---|---|
| Search installed effects (third-party included) | ✅ | `ae_list_effects` |
| Apply an effect by name or matchName and set parameters | ✅ | `ae_add_effect` reads back every parameter |
| Change or keyframe effect parameters later | ✅ | `ae_set_layer` / `ae_keyframes` with `Effects/<name>/<param>` |
| Layer parameters (e.g. Set Matte source) | 🧩 | Set the layer index. `setInputLayerAndStage` in 26.5+ |
| Effect presets (.ffx) | 🧩 | `applyPreset`, which applies to the *selected* layers |
| Curves and other custom-data parameters | ❌ ❔ | Not settable from scripts |
| Lumetri Color | 🧩 ❔ | Numeric parameters work. Curves, color wheels and LUT choice are unverified |

## 3D

| Feature | Status | How |
|---|---|---|
| Cameras, lights (incl. spot, ambient) | ✅ | `ae_add_layer` |
| Environment light, light source layer | 🧩 | `lightType`, `lightSource` (24.3+) |
| Camera and light options, depth of field | ✅ | `ae_set_layer` properties, e.g. `Camera Options/Zoom` |
| Materials, extrusion, bevel | 🧩 | Material/extrusion option groups. Material assignment is 27.1 beta |

## Tracking and analysis

| Feature | Status | How |
|---|---|---|
| Scene edit detection | 🧩 | `doSceneEditDetection` (22.3+) |
| Apply Warp Stabilizer / 3D Camera Tracker | ✅ | `ae_add_effect`. Analysis starts on its own |
| Wait for or control the stabilizer / camera tracker analysis | ❌ ❔ | Not exposed |
| Run the point tracker, face tracking, Mocha | ❌ | No API. Existing tracker data is readable |
| Roto Brush propagation, Content-Aware Fill | ❌ | No API |
| Auto-trace, Convert Audio to Keyframes, Create Nulls from Paths | ⚙️ | Convert Audio to Keyframes and Create Shapes from Vector/Text are 🛠️ `ae_layer_command` (command id, new layers checked). Auto-trace opens a dialog |

## Audio

| Feature | Status | How |
|---|---|---|
| Audio levels and keyframes | ✅ | `ae_set_layer` / `ae_keyframes` with "Audio/Audio Levels" |
| Mute | ✅ | `ae_set_layer` |
| Read waveform / loudness data | 🛠️ | `ae_layer_command` audioToKeyframes gives per-frame amplitude keyframes. True loudness (LUFS) is still ❌ in AE: measure a render with ffmpeg |

## Essential Graphics and MOGRT

| Feature | Status | How |
|---|---|---|
| Add properties and layers to Essential Graphics, name controllers | 🧩 | `addToMotionGraphicsTemplate[As]` (15.0+ / 16.1+ / 18.0+) |
| Export .mogrt | 🧩 | `exportAsMotionGraphicsTemplate` (planned as a tool) |

## Rendering and output

| Feature | Status | How |
|---|---|---|
| Add a comp to the Render Queue, set the output path, render | ✅ | `ae_render` (blocks AE while rendering) |
| Render Settings and Output Module templates | ☑️ | `ae_render` template names |
| List templates, save templates | 🧩 | `templates`, `saveAsTemplate` |
| Choose the output format or codec directly | ❌ | Adobe: the format "is not settable". Use templates |
| Send to Media Encoder | 🧩 | `queueInAME()`. AME uses its last-used preset |
| Background render (`aerender`) | 🧩 | External command line (planned) |
| Single frame as an image (preview) | ✅ | `ae_preview_frame` returns the image to the AI. 32-bpc projects may come out dark ❔ |

## Preview and interface

| Feature | Status | How |
|---|---|---|
| Move the playhead | ✅ | `ae_set_comp` `time` |
| Viewer zoom, fast previews, channels, exposure, guides, rulers | 🧩 | `app.activeViewer…options` |
| RAM preview / playback | ⚙️ ❔ | No API |
| Workspaces, most panels | ⚙️ ❔ | Menu commands |
| Preferences | 🧩 | `app.preferences` (some need a restart) |
| Purge caches, memory limits | 🧩 | `app.purge`, `setMemoryUsageLimits` |
| Dialogs that block AE | ✅ | `ae_dialogs`: screenshot plus close (Windows) |

## Collaboration

| Feature | Status | How |
|---|---|---|
| Team Projects | 🧩 ❔ | API exists. Whether the service still runs is unverified |
| Frame.io, Creative Cloud Libraries | ❌ | Not in the scripting API |
| Dynamic Link | ❌ | Only an item's link id is readable |

## Summary of hard limits (❌)

1. **Output format and codec** can only be chosen through Output Module templates.
2. **Trackers and AI tools:** running point, face, mask or Mocha tracking, Roto Brush propagation and Content-Aware Fill. Stabilizer and camera-tracker analysis can be started (by applying the effect) but not monitored.
3. **Interactive panels:** Graph Editor, Wiggler, Motion Sketch, Smoother. Their results can be emulated.
4. **Custom-data effect controls** such as Curves.
5. **Converting point ↔ box text.**
6. **Frame.io, Libraries, audio waveform data.**

## Platform notes

- **Windows:** everything above, including dialog screenshots.
- **macOS:** command-line delivery uses AppleScript `DoScriptFile`, and the panel works the same way. Dialog detection isn't available yet. Not yet tested live on a Mac.
