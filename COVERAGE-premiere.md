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
| Create, rename and move bins; rename or delete items | ✅ | `pr_bins`. Bins by id or path (/Footage/Day 1). Premiere allows two bins with the same name; a path that matches both asks for the id |
| Relink offline media, proxies, refresh media | ✅ | `pr_media`. Not undoable in Premiere, so the old path is returned |
| Project / clip metadata (XMP) | ✅ | `pr_metadata`: read the packet or fields, set fields (dc:title, dc:description, xmpDM:logComment, xmpDM:scene…), read back. XMP belongs to the media file: relinking a clip brings the new file's metadata |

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
| Nest clips in place | ❌ | Neither API can do it |
| Sub-sequence from in/out | ✅ | `pr_subsequence` (sets in/out, names the new sequence) |
| Speed / reverse / time remapping | ❌ | Readable only. No supported API changes it |

## Effects, audio, graphics

| Feature | Status | Notes |
|---|---|---|
| List installed video/audio effects and transitions | ✅ | `pr_list_effects` (video with matchNames) |
| Read a clip's effects and every parameter value | ✅ | `pr_clip_effects` |
| Add / remove video effects (by matchName) | ✅ | `pr_effect`, read back with its parameters |
| Add / remove audio effects (by name) | ☑️ | `pr_effect` on an audio clip. Untested live |
| Set parameters: Motion (position, scale, rotation), Opacity, any effect | ✅ | `pr_set_params`. Numbers, points, colors, booleans. Read back |
| Keyframes with linear / hold / bezier | ✅ | `pr_set_params`. Times are seconds from the clip's start |
| Clip volume in dB, volume keyframes (fades) | ✅ | `pr_volume`, exact to 0.01 dB |
| Video transitions (add at start/end with duration and alignment, remove) | ✅ | `pr_transition`. Premiere's API returns empty objects for transitions, so only that one appeared or disappeared is checked, not its exact timing |
| Audio transitions | ❌ | Not in the UXP API |
| Track mute, rename tracks | ✅ | `pr_tracks` |
| Markers (add with name, comment, type, color; remove) | ✅ | `pr_markers` |
| Edit an existing marker in place (name, comment, color, duration, type, move) | ✅ | `pr_markers` `edit` |
| Insert a Motion Graphics Template (.mogrt) | ✅ | `pr_insert_mogrt` |
| Set a template's text | ❔ | `pr_insert_mogrt` text: on 27.0 neither Premiere- nor After Effects-made templates expose their text controls to plugins, so this reports "no such control". Waiting on Adobe |
| Preview/export a sequence with an After Effects-made template | ⚠️ | Renders through After Effects (Dynamic Link). On the test machine it stalled; tools time out cleanly and keep working |
| Masks | ❌ | No API |
| Lumetri Color | ❔ | Should work as an effect by matchName. Untested |

## Audio-driven editing

Needs ffmpeg on the computer. The analysis runs in the server; tested on Premiere 27.0 with synthetic speech, a click track and a second noisy "camera" recording.

| Feature | Status | Notes |
|---|---|---|
| Find pauses, speech, beats, tempo, loudness (LUFS, true peak) | ✅ | `pr_analyze_audio` on a clip, a file, or a timeline track; can add markers |
| Jump cuts: remove pauses or given ranges | ✅ | `pr_cut_ranges` builds a **new sequence**; the original is unchanged. Cutting a sequence gives nested pieces of it, because splitting clips in place needs Premiere 27.1 |
| Edit by transcript: remove words and phrases | ✅ | `pr_cut_ranges` `words` |
| Lower music under speech | ✅ | `pr_duck`, volume keyframes read back |
| Line clips up by their sound | ✅ | `pr_sync_audio`; a 2.37 s test offset was found to the frame. Weak matches are not moved. Clock drift over long recordings is not corrected |
| Vertical, square, 4:5 versions | ✅ | `pr_reframe`: fills the frame around a focus point, with keyframes for a moving subject. Titles and graphics keep their old layout |
| Automatic subject tracking (Auto Reframe) | ❌ | Not in the UXP API; choose focus points from previews |
| Clips with changed speed | ⚠️ | Audio times assume normal speed |

## Captions and export

| Feature | Status | Notes |
|---|---|---|
| Read a clip's transcript, with word times | ✅ | `pr_transcript`, `words: true` |
| Attach a Whisper transcript (or Premiere's own JSON) to a clip | ✅ | `pr_transcript` `importPath`: tested with a file written in openai-whisper's format; whisper.cpp's format is unit-tested only |
| Transcribe with Premiere's speech-to-text | ☑️ | `pr_transcript` `transcribe`. Needs the language pack; without it the tool says so (tested). A full transcription is untested |
| Create a caption track | ❌ ❔ | Not in UXP |
| Export a sequence with a preset (name or .epr), file checked on disk + duration via ffprobe | ✅ | `pr_export`. Long renders return "rendering"; `pr_export_status` checks later |
| Queue in Media Encoder | ☑️ | `pr_export` queue: true. Untested |
| Export FCP XML / OTIO / AAF | ✅ | `pr_export_interchange`, file checked on disk. AAF needs Premiere 26.3+ |

## Platform notes

- **Windows:** tested live.
- **macOS:** the plugin and installer support macOS paths, but it isn't tested on a Mac yet.
- Run `install premiere` from your own terminal. An AI app running in a packaged container may write to a private copy of AppData that Premiere can't see.
