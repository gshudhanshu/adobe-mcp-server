# Photoshop: how we compare (Dec 2026)

Read from the source code and issue trackers of the other Photoshop MCPs on 2026-12-14. Use this to decide what to build next.

| Project | Stars | How it talks to Photoshop | Tools |
|---|---|---|---|
| **This project** (v0.4.1) | — | UXP plugin, loads at Photoshop start, through our hub | 19 |
| alisaitteke/photoshop-mcp | ~1.1k | ExtendScript through COM (Windows) / AppleScript (macOS); no plugin. Optional UXP panel | ~110 + 18 "recipes" |
| mikechambers/adb-mcp | ~760 | UXP plugin + a separate Node socket proxy + Python MCP (needs `uv`) | ~60 |
| loonghao/photoshop-python-api-mcp-server | ~370 | Python, COM, Windows only | ~8 + raw JSX |

## Feature by feature

✅ = has a tool · 🧩 = only through a raw-script tool · — = missing

| Feature | Ours | alisaitteke | adb-mcp |
|---|---|---|---|
| Documents: new, open, save, close, info | ✅ | ✅ | ✅ |
| Save as PSD/PNG/JPG, file checked on disk | ✅ (checked) | ✅ | ✅ |
| Export As / per-layer PNG / artboard export | 🧩 | ✅ | ✅ layers as PNG |
| Preview image (document or layer) | ✅ | ✅ | ✅ |
| Undo / redo / history | ✅ | ✅ | — |
| Pixel, text, solid, group layers | ✅ | ✅ | ✅ |
| Multi-line / paragraph text, per-range styling | 🧩 | ✅ ranges | ✅ multi-line |
| Text edits: contents, size, font, color, alignment | ✅ | ✅ | ✅ |
| List / install fonts | — | ✅ | ✅ list |
| Layer properties, move, scale, rotate | ✅ (read back) | ✅ | ✅ |
| Flip layer, align, fit to document | 🧩 | ✅ fit | ✅ flip, align |
| Duplicate, delete, reorder, merge, rasterize, clipping mask | ✅ | ✅ | ✅ |
| Adjustment layers: brightness, hue/sat, vibrance, exposure, levels, B&W, photo filter, invert | ✅ | ✅ | partly |
| Curves, color balance, gradient map, LUT, auto levels/contrast, desaturate | 🧩 | ✅ | color balance |
| Filters: blur, noise, sharpen, high pass, … | ✅ (pixel-checked) | ✅ | blur only |
| Selections: rect, ellipse, all, invert, from layer, fill, clear | ✅ | ✅ | ✅ |
| Polygon selection; expand / contract / feather; save selection | partly (feather) | ✅ | polygon |
| **Select Subject / Select Sky** | ✅ | ✅ subject | ✅ both |
| **Remove Background** | ✅ | ✅ recipe | ✅ |
| **Layer masks** (from selection, delete, apply, gradient) | ✅ (no gradient) | ✅ | ✅ |
| **Layer styles** (drop shadow, stroke, gradient overlay) | ✅ (no gradient overlay) | ✅ | ✅ |
| **Smart objects** (convert, edit, replace contents) | place only | ✅ | — |
| Place image | ✅ (sized, positioned, checked) | ✅ | ✅ |
| **Generative Fill / Expand / Remove / Generate Image / Upscale** | — | ✅ (several open bugs) | ✅ fill, generate, harmonize |
| Content-Aware Fill, Sky Replacement, Neural Filters | — | ✅ | — |
| Play Actions | 🧩 | ✅ | — |
| Artboards, datasets, image stacks | 🧩 | ✅ | — |
| Clipboard copy/paste | — | — | ✅ |
| Raw script escape hatch | ✅ UXP JS + batchPlay | ✅ JSX | ✅ batchPlay |
| Multi-step "recipes" (passport photo, web export, watermark, …) | — | ✅ 18 | — |

## Where we're ahead

These are the problems in their issue trackers right now:

- **Writes are checked.** Open alisaitteke issues say tools "report success but produce no visible change", and that content-aware fill and hue/saturation "return ok:true without changing pixels". Our writes read their result back, and filters compare pixels before and after.
- **Failures roll back.** Each command is one history step, and a failure undoes its partial changes. Their open issue: commands that "silently no-op".
- **No frozen dialogs from the old scripting bridge.** Open issue there: "Modal dialogs from Photoshop freeze the script permanently". UXP runs in-process with `executeAsModal`, so this doesn't happen the same way.
- **Easy install.** adb-mcp needs the UXP Developer Tool, a separate proxy process and Python `uv`. Its issues are mostly "can't connect" and "plugin fails to load with Photoshop 26.5". Ours loads at Photoshop start, with one command, and was tested on 26.5.
- **No telemetry.** alisaitteke sends analytics by default (opt out with `ANALYTICS_DISABLED=1`). We send nothing.
- **One server for AE, Premiere and Photoshop.**

## Where they're ahead

- **Tool count:** about 110 tools vs our 17. A named tool is far more reliable for an AI than raw script.
- **Adobe AI features:** Select Subject, Remove Background, Generative Fill.
- **Distribution:**
  - npm package
  - "Install in Cursor / VS Code" one-click badges
  - a `.mcpb` bundle for Claude Desktop
  - a Cursor marketplace plugin
  - a docs site with a tool explorer
  - a built-in chat window
- **Old Photoshop versions** work through COM without a plugin. Ours needs 24.2+ (2023).

## What to build next (in order)

Each item is a batchPlay descriptor that adb-mcp or alisaitteke already uses, so the risk is low. We add the read-back.

1. ✅ Done in 0.4.1. **Select Subject, Select Sky, Remove Background:** `autoCutout`, `selectSky`, `removeBackground`. Verify through selection bounds or the new mask. High demand, small code.
2. ✅ Done in 0.4.1. **Layer masks:** add from selection or reveal/hide all, delete, apply, enable/disable. Verify through the layer's `hasUserMask`.
3. ✅ Done in 0.4.1 (no gradient overlay yet). **Layer styles:** drop shadow, stroke, outer glow, color overlay, gradient overlay via `set` on `layerEffects`. Read back through `get` on the layer.
4. **Generative Fill / Expand / Remove / Generate Image:** `syntheticFill` (and `syntheticTextToImage`), `serviceID: "clio"`. Verify that a new generated layer appears. Needs internet, a signed-in Adobe account and credits. Their bug list shows the descriptor shape changes between versions, so add a capability check and clear errors.
5. **Export:** Export As PNG/JPG/WebP at a size, each layer as PNG, artboards. Files checked on disk.
6. **Smart objects:** convert to, replace contents, edit contents (opens a .psb document).
7. **More adjustments:** curves, color balance, gradient map, LUT, auto levels/contrast, desaturate.
8. **Selection tools:** polygon, expand/contract/feather/smooth, save/load selection.
9. **Text:** paragraph (box) text, per-range styling, font list.
10. **Actions:** list action sets and play one.
11. **Distribution:** npm publish, a `.mcpb` bundle, and "Install in Cursor / VS Code" badges in the README. This helps all three apps, not just Photoshop.
