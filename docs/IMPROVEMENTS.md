# What to improve next (December 2026)

Kept current from the weekly [competitor watch](COMPETITORS.md): new features others ship land here.

Based on a survey of other Adobe MCP servers and scripting projects (After Effects: 11 repos; Premiere Pro, Photoshop and Illustrator servers; Adobe's API typings and forums), checked against our own coverage docs. Effort: **S** about a day, **M** a few days, **L** a week or more. "Unverified" means a source claims it but nobody has run it here yet.

## The competitive picture

- **Adobe is building its own MCP.** Announced at MAX on 2026-11-10 for Photoshop, Illustrator, Premiere and After Effects, private beta in early 2027 ([The Next Web](https://thenextweb.com/news/adobe-mcp-integrations-photoshop-premiere-ai-agents)). Our case: available today, every write read back and verified, one server for four apps, open source.
- **Other servers are wide but shallow.** The largest Premiere server has about 450 tools; [alisaitteke/photoshop-mcp](https://github.com/alisaitteke/photoshop-mcp) about 127. Several cut down instead: [PSForge](https://github.com/deermiya/PSForge) went from 61 to 6 tools plus a batch tool. Our 92 tools with compact schemas are a reasonable middle; past ~40 per app, lazy loading by app (already `ADOBE_MCP_APPS`) matters more.
- **Where others are ahead:** server-side media analysis (silence, beats, transcripts), checkpoints, contact-sheet previews, generative fill, Bezier drawing.

## Tier 1: high value, small effort

| # | App | Improvement | Why an agent needs it | How | Effort |
|---|---|---|---|---|---|
| 1 | Premiere | **Bins, track mute, edit markers in place, sub-sequence, XMP metadata** | Organizing a project is half of editing | All in the official UXP API (checked in [premierepro.d.ts](https://github.com/adobe/premierepro-types/blob/main/src/premierepro.d.ts)): `createBinAction`, `setMute`, marker `createSet*Action`, `createSubsequence`, `getXMPMetadata` / `createSetXMPMetadataAction` | S |
| 2 | Premiere | **Export FCP XML, OTIO, AAF** | Hand the edit to Resolve/Avid; lets the agent diff timelines | `ProjectConverter.exportAsFinalCutProXML`, `exportAsOpenTimelineIO`, `exportAAF` (26.3+) | S |
| 3 | Premiere | **Relink offline media, proxies** | Moved footage is the most common broken-project case | `changeMediaFilePath`, `attachProxy`, `isOffline`. Not undoable: read back and log the old path first | S |
| 4 | Illustrator | **Bezier drawing + SVG path data** (`ai_draw_path`) | The only way to draw anything organic: logos, icons, curves | `setEntirePath`, then `leftDirection` / `rightDirection` per point; parse SVG `d` server-side with [svgpath](https://github.com/fontello/svgpath) into cubics; several subpaths become a compound path. Same idea in [jinkeda/Illustrator_MCP](https://glama.ai/mcp/servers/jinkeda/Illustrator_MCP) | S–M |
| 5 | Illustrator | **Dashes, caps, joins, miter** on shapes | Basic stroke styling | `strokeDashes`, `strokeCap`, `strokeJoin`, `strokeMiterLimit` on `ai_add_shape` / `ai_set_item` | S |
| 6 | Illustrator | **Text on a path, threaded text** | Badges, labels, multi-column layouts | `textFrames.pathText(path, …)`, `areaText(path, orientation, baseFrame)` | S |
| 7 | Photoshop | **Read pixels / region stats** | Lets the agent check its own work numerically (colors, clipping, empty areas) | `imaging.getPixels` with `sourceBounds`; we already use getPixels | S |
| 8 | Photoshop | **Play Actions, color mode / bit depth / profile** | Reuse the user's own recorded workflows; print vs web output | `Action.play()`, `doc.changeMode`, `bitsPerChannel`, `convertProfile` | S |
| 9 | All | **Actions in Illustrator too** (`ai_actions`) | Same as above, and the route to several menu-only features | `app.loadAction` → `doScript` → `unloadAction`. Forum reports of crashes: run with a timeout | S |
| 10 | After Effects | **Gotchas as an MCP resource**, verified on our setup | Fewer failed `ae_run_script` attempts | Start from [Engine-Room's list](https://github.com/Engine-Room-Games/after-effects-mcp) (e.g. justification on 26.3, `layer.audioLevels`), keep only what we reproduce | S |

## Tier 2: high value, medium effort

| # | App | Improvement | Why | How | Effort |
|---|---|---|---|---|---|
| 11 | Premiere | **Silence detection and jump cuts** | The most common agent edit: talking-head cleanup | ffmpeg `silencedetect` on the clip's media server-side, ranges rounded to frames, then our ripple delete. Return a plan first, apply on approval | M |
| 12 | Premiere / AE | **Local transcription (whisper.cpp) imported as Premiere's own transcript** | Works without Premiere's language packs; drives filler-word and pause removal | whisper.cpp with word timestamps → `Transcript.importFromJSON` (shape unverified: round-trip `exportToJSON` first) | M |
| 13 | AE / Premiere | **Audio analysis: beats, peaks, loudness** | Beat-synced animation and cuts, loudness checks (closes most of AE's "waveform ❌") | Pure WAV parser in Node with an ffmpeg fallback; output markers or keyframes. Seen in [a-y-ibrahim/after-effects-mcp](https://github.com/a-y-ibrahim/after-effects-mcp) | S–M |
| 14 | After Effects | **Contact sheet and reference diff in `ae_preview_frame`** | Judge motion and timing from one image instead of many calls | `times[]` + grid built in a temp comp; diff via Difference blend against a reference. Tile size 1/√N keeps token cost flat | S–M |
| 15 | After Effects | **Checkpoint / revert a comp, snapshot diff** | Undo is unreliable across many calls and the user's own edits | Duplicate the comp into an "MCP Checkpoints" folder; revert restores layers into the original comp (same id) | M |
| 16 | After Effects | **Background render with `aerender`, ffmpeg for codecs** | Rendering no longer blocks AE; closes "choose the codec ❌" | Spawn `aerender`, a status tool tails its log; transcode the lossless output with ffmpeg | M |
| 17 | Photoshop | **Generative Fill / remove / text to image** | The feature users ask for most | batchPlay `syntheticFill` (`serviceID: "clio"`, `workflowType: "in_painting"`, prompt) on a selection; confirmed working Jan 2026 ([forum](https://forums.creativeclouddeveloper.com/t/can-i-use-generative-fill-in-uxp-photoshop-plugin/11638)). Verify a new layer appeared; handle no credits / signed out | M |
| 18 | Photoshop | **Brush strokes along a path** (moves "painting ❌" to ⚠️) | Hand-drawn marks, signatures, outlines | `doc.pathItems.add()` then `PathItem.strokePath(ToolType.BRUSH)` (23.3+); open subpaths untested | S–M |
| 19 | Photoshop | **Export TIFF / PDF / per-layer PNG**, smart objects | Delivery formats; replacing a mockup's contents | batchPlay `save` as TIFF; duplicate + trim + saveAs for per-layer; `placedLayerReplaceContents` (known silent no-ops: read back) | M |
| 20 | Illustrator | **PDF copy** (moves ❌ to ⚠️), Image Trace, Blend | Common deliverable; logo tracing; blends | PDF: save, Save As PDF, close, reopen the .ai (needs a saved document). Trace: `placedItem.trace()` + tracingOptions. Blend: menu `Path Blend Make`, steps via a generated Action | M |
| 21 | All | **Batch tool with validate-first** | Fewer round trips, no half-built scenes | Validate every op before the first write; on failure remove what the call created. ~60 layers per call is reported safe in AE | M |
| 22 | Premiere | **Sync clips by audio** (waveform alignment) | Multicam and separate-audio shoots: line up a clip inside a longer recording | Cross-correlate the two audio tracks with ffmpeg-decoded samples server-side, then move the clip. Shipped by [hetpatel-11](https://github.com/hetpatel-11/Adobe_Premiere_Pro_MCP) (Dec 2026) | M |
| 23 | Premiere | **Speech ducking** | Music drops under dialogue automatically | Speech ranges from the transcript or silence detection, then volume keyframes on the music track. Shipped by [CaYatur](https://github.com/CaYatur/PremiereProMCP) 1.3.2 | M |
| 24 | Premiere | **Edit by transcript** (delete words → ripple cuts) | Talking-head edits the way editors think about them | Map transcript word times to ranges, then our ripple delete. Shipped by CaYatur 1.3.2 | M |
| 25 | Premiere | **Reframe** for vertical (9:16) versions | Shorts and Reels from one edit | New sequence at 9:16, then position/scale per clip; Auto Reframe itself is not in the UXP API (to check). Shipped by CaYatur 1.3.2 | M |

## Tier 3: later

- Per-character styling and paragraph/character styles in Illustrator and Photoshop (M).
- Photoshop: more adjustments (curves, color balance, gradient map, LUT) and layer styles (gradient overlay, bevel, satin, pattern) (S each, key names to record first); artboards (M); shapes beyond rectangle/ellipse (L, reported broken).
- Illustrator: spot/global swatches, symbols, apply existing brushes, relink and missing links, variables / data-driven graphics, live effects (drop shadow, offset path).
- After Effects: data-driven templates (`populate_template`, localization), keyframe retime that keeps easing, wiggle baked to keyframes as a Wiggler substitute, C4D import (`importFile` + Cineware, unverified).
- Premiere: Lumetri by matchName (needs a live test), loudness QC and music ducking, scene and beat markers.
- Read-only / destructive annotations on every tool (MCP tool hints) so clients can auto-approve reads.

## Still not possible (confirmed by the survey)

- **After Effects:** Graph Editor, Wiggler / Motion Sketch / Smoother panels, running the tracker, Mocha, Roto Brush or Content-Aware Fill, point↔box text conversion in place (rebuild-and-copy is an unverified substitute), setting the output codec directly, Dynamic Link, writing to CC Libraries.
- **Premiere:** masks, time remapping keyframes, nesting in place, audio transitions and speed changes under UXP (only through the unsupported QE DOM, which Adobe calls unsupported), text of After Effects-made MOGRTs.
- **Photoshop:** dialog-only features (Liquify, Filter Gallery, Select and Mask, Export As dialog), pressure-sensitive freehand painting, Generative Expand / Upscale until someone records a working descriptor.
- **Illustrator:** creating brushes or width profiles, Shape Builder, Gradient Mesh creation, the Recolor Artwork wheel, Generative Recolor / Text to Vector.

## Suggested order

1. Premiere organizing + interchange export (items 1–3): one plugin update, all documented API.
2. Illustrator drawing (items 4–6): the biggest gap for design work.
3. Photoshop pixels, Actions, color mode (items 7–8) and Illustrator Actions (9).
4. Server-side media analysis shared by AE and Premiere (11–13): one ffmpeg/whisper module, three features.
5. Then generative fill, contact sheets, checkpoints and background renders.
