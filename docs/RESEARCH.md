# What other Adobe MCPs do about our gaps (Dec 2026)

Read from their source code, not READMEs. Use this list to choose what to adopt next; every item still needs a live read-back test here.

## Premiere Pro

Every working technique below is ExtendScript or the undocumented QE DOM, run from a **CEP panel**. Premiere's UXP plugins can't call ExtendScript. So adopting any of these means shipping a small CEP helper next to our UXP plugin, with the server routing each tool to one of them (leancoderkavy/premiere-pro-mcp and stxss/premiere-mcp do this). CEP is disabled by default from Dec 2028.

| Gap | Technique | Source |
|---|---|---|
| MOGRT text (After Effects-made templates) | `trackItem.getMGTComponent()`; property value is JSON, replace `"textEditValue"` and `setValue(json, true)` | leancoderkavy `mogrt-text.ts`, hetpatel |
| MOGRT text (Premiere-made templates), **no CEP needed** | Edit a copy of the .mogrt before inserting: zip → project.prgraphic (zip) → .prproj (gzip XML) → base64 UTF-16 JSON `mText`; issue a new `capsuleID` | leancoderkavy `mogrt-bake.ts` |
| Transition read-back | `track.transitions` (start/end ticks) | leancoderkavy, stxss |
| Audio transitions | QE `qeClip.addTransition(qe.project.getAudioTransitionByName(n), atStart, frames, "0", 0.5, false, true)` | leancoderkavy, stxss |
| Link / unlink | select clips, `seq.linkSelection()` / `unlinkSelection()` (unlink needs the whole linked group selected) | leancoderkavy |
| Speed / reverse | QE `qeClip.setSpeed(ratio, ticks, reverse, keepPitch, ripple)`, undocumented (leancoderkavy refuses to use it) | hetpatel |
| Captions | `seq.createCaptionTrack(srtItem, startSec, format)` | leancoderkavy |
| Razor on 27.0 | QE `qeTrack.razor("HH:MM:SS:FF")` (timecode, not ticks) | leancoderkavy |
| Track mute / lock / target | `track.setMute`, `setLocked`, `setTargeted` | several |
| Time remapping, masks, nest in place, closing the Home screen | No one has an API route (one repo uses macOS UI automation) | — |

Adobe staff said UXP MOGRT parameter access is coming (forum, Aug 2026).

## After Effects (things that can move from ❌ to possible)

| Gap | Technique | Source |
|---|---|---|
| Gradient colors | Write a templated `.ffx` (RIFX with XML float stops), `layer.applyPreset()` | AEUX, meszmate/rebound |
| Layer Styles | Try `ADBE Layer Styles/<style>.enabled = true`; else commands 9000–9008 after selecting the layer | surehand, KraftyFX/aex |
| Split layer | `d = l.duplicate(); l.outPoint = t; d.inPoint = t` | surehand, kumo |
| Sequence layers | set `startTime` per layer | aftr |
| Collect Files | copy footage, `item.replace(file)`, save into the folder | VolksRat71, surehand |
| Menu commands in any language | Use command **IDs** (same in every language), verify the result: split 2158, sequence layers 4217, audio to keyframes 4218, collect 2482, auto-trace 3044 | surehand |
| Label colors | `app.preferences.savePrefAsString('Label Preference Color Section 5', 'Label Color ID 2 # N', 'FFRRGGBB', …)` | PROMO |
| OCIO / ACES mode | `app.project.colorManagementSystem = 1; ocioConfigurationFile = …` (undocumented) | scenario-labs |
| 3D model layer | Advanced 3D comp, `layers.add(importItem(glb))` | scenario-labs |
| Loudness | ffmpeg `ebur128` on a render, or Convert Audio to Keyframes | surehand |
| Tracking | track outside AE (OpenCV), write nulls/trackers back | scenario-labs |
| Still impossible | output format/codec (templates only), point↔box text (recreate the layer), footage color profile, Roto Brush, Content-Aware Fill | — |

After Effects gained a UXP API (public beta, AE 27.1). It mirrors the ExtendScript DOM and doesn't close these gaps.

## Photoshop (design basis for M4)

- **Installed here:** Photoshop 2025 (26.5). Sideloading works the same as Premiere: `UXP/PluginsInfo/v1/PS.json`.
- **Other MCPs:**
  - alisaitteke/photoshop-mcp (~1.1k★) uses ExtendScript through COM (Windows) and AppleScript (macOS), so it needs no plugin.
  - mikechambers/adb-mcp (~760★) is UXP-only. Its biggest complaint is installing through the UXP Developer Tool.
- **Plan:** a UXP plugin through our hub, using:
  - `loadEvent: "startup"` so it connects without opening the panel
  - `executeAsModal` + `suspendHistory` for one undo step
  - `imaging.getPixels` for previews

  Fall back to ExtendScript via COM/osascript when the plugin isn't loaded.
- **Check first:**
  - Does an unsigned `PS.json` entry load?
  - Does the startup load connect to the hub?
  - Does `DoJavaScript` work via COM?
