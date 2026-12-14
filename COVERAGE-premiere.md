# Premiere Pro coverage

What the MCP can and can't do in Premiere Pro (25.6 or newer, through the UXP plugin). Premiere support is new, so this page grows with each release.

| Mark | Meaning |
|---|---|
| ✅ | Dedicated tool, **tested live** (Premiere 27.0, Windows) |
| 🔜 | Possible with Premiere's UXP API; tool planned |
| ⏳ | Only in a newer Premiere (or beta) |
| ❌ | **Not possible.** No Premiere API exposes it |
| ❔ | Not confirmed yet. Needs a live test |

Last reviewed 2026-12-14.

## Project

| Feature | Status | Notes |
|---|---|---|
| Connection, version, open project, active sequence | ✅ | `pr_status` |
| List bins and items (ids, bin paths, media paths, offline) | ✅ | `pr_project_overview`, paged |
| Open or create a project | ✅ | `pr_open_project` |
| Save / Save As (checked on disk) | ✅ | `pr_save_project` |
| Import media | ✅ | `pr_import`. Each file is checked to be in the project afterwards |
| Create, rename and move bins | 🔜 | |
| Relink offline media, proxies | 🔜 | |
| Project / clip metadata (XMP) | 🔜 | |

## Sequences and timeline

| Feature | Status | Notes |
|---|---|---|
| List sequences (size, frame rate, duration, tracks) | ✅ | `pr_list_sequences` |
| Read tracks, clips (timeline and source in/out), disabled state, effects, markers | ✅ | `pr_sequence_info`, paged |
| Create a sequence (empty or from clips) | ✅ | `pr_create_sequence` |
| See a frame of the timeline | ✅ | `pr_preview_frame` |
| Insert / overwrite a clip (video and audio) | ✅ | `pr_place_clip`. Reports every clip that shifted |
| Move a clip (linked parts move together) | ✅ | `pr_move_clip` |
| Trim: timeline start/end, source in/out | ✅ | `pr_trim_clip`. Each value is read back |
| Enable / disable, rename | ✅ | `pr_set_clip` |
| Lift / ripple delete | ✅ | `pr_remove_clips`. Clips that moved on **any** track are listed |
| Duplicate a clip (same or other track) | ✅ | `pr_duplicate_clip` |
| Razor / split | ⏳ | `pr_razor` is ready; Premiere adds the API in 27.1. On 27.0 it refuses and changes nothing |
| Link / unlink clips | ❌ ❔ | Not in the UXP API (ExtendScript only) |
| Nest clips in place | ❌ | Neither API can do it. A sub-sequence from in/out is possible 🔜 |
| Speed / reverse / time remapping | ❌ | Readable only. No supported API changes it |

## Effects, audio, graphics

| Feature | Status | Notes |
|---|---|---|
| Apply / remove effects, set parameters and keyframes | 🔜 | Matched by matchName, so it works in every language |
| Video transitions | 🔜 | |
| Audio transitions | ❌ ❔ | Not found in the UXP API |
| Volume and keyframes, track mute | 🔜 | |
| Markers (add with name, comment, type, color; remove) | ✅ | `pr_markers` |
| Edit an existing marker in place | 🔜 | Remove and re-add works today |
| Motion Graphics Templates (insert, set text) | 🔜 | Text values need Premiere 27.0 |
| Masks | ❌ | No API |
| Lumetri Color | ❔ | Should work as an effect by matchName. Untested |

## Captions and export

| Feature | Status | Notes |
|---|---|---|
| Transcribe a clip, export transcript | 🔜 | Premiere 26.5+ |
| Create a caption track | ❌ ❔ | Not in UXP |
| Export a sequence (Media Encoder or in-app), file checked on disk | 🔜 | |
| Export FCP XML / OTIO / AAF | 🔜 | |

## Platform notes

- **Windows:** tested live.
- **macOS:** the plugin and installer support macOS paths, but it isn't tested on a Mac yet.
- Run `install premiere` from your own terminal. An AI app running in a packaged container may write to a private copy of AppData that Premiere can't see.
