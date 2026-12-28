# Audition coverage

What the MCP can and can't do in Audition.

**How it connects:** no plugin. The server hands ExtendScript to the Audition that is already open (`Audition.exe /C es.processFile`). Audition's scripting has no access to volume, EQ or effects, so those are written into the session file (`.sesx`), which Audition then opens. **Windows only:** we found no way to do this on macOS that we could test.

| Mark | Meaning |
|---|---|
| ✅ | Dedicated tool, **tested live** (Audition 2027 / 27.0.1, Windows) |
| ☑️ | Dedicated tool, not tested live yet |
| 🧩 | Possible through `au_command` or `au_run_jsx` |
| ⚠️ | Works with a limit, see the note |
| ❌ | **Not possible** |

Last reviewed 2026-12-29.

## Files and sessions

| Feature | Status | Notes |
|---|---|---|
| Connection, version, open documents | ✅ | `au_status` |
| Start Audition; see or close a blocking dialog | ✅ | `au_launch`, `au_dialogs`. Also sees the "quit unexpectedly" question at startup. Commands wait while Audition is still loading |
| Open audio files and sessions | ✅ | `au_open` |
| Save .wav, .aif, .flac, .mp3, .ogg, .ape, .aac, .wma | ✅ | `au_save`. The file is checked on disk |
| Convert sample rate, bit depth, mono/stereo | ✅ | `au_save` with `copy` |
| MP3 bit rate and other format settings | ❌ | Not available to scripts; Audition's own settings are used |
| Save .m4a | ❌ | Audition writes .aac instead, so use that |
| Build a whole session in one call | ✅ | `au_new_session`: tracks, buses, clips, trims, levels, pan, EQ, effects, sends, fades, automation |
| Mix clips with different sample rates | ❌ | Convert first with `au_save`; the tool says so |
| Undo | 🧩 | `au_command` with `Edit.Undo` |

## Mixing

| Feature | Status | Notes |
|---|---|---|
| Track, clip and master volume; pan; mute | ✅ | `au_mix`. Levels measured in the mixdown |
| Track EQ: high and low pass, shelves, five bands | ✅ | `au_mix`, `au_new_session` |
| Effects on tracks, clips, buses and the master | ✅ | With settings, bypass and rack presets |
| Sends, buses, routing | ✅ | |
| Volume and pan automation | ✅ | Tracks and clips |
| Automate effect settings | ❌ | Not built |
| Clip fades and trims | ✅ | Set when the session is written |
| Change these in place, in the open session | ❌ | Audition's scripting has no access. `au_mix` writes a **new** session file and leaves the original as it is |
| Add, remove, rename, mute, solo a track in the open session | ✅ | `au_tracks` |
| Arm a track | ☑️ | `au_tracks` |
| Add, move, remove clips in the open session | ✅ | `au_clips` |
| Select a clip | ☑️ | `au_clips` |
| Loop a clip | ❌ | Setting it in the file has no effect. Add the clip several times |
| Lower music under speech | ✅ | `au_duck`: finds the speech, writes volume automation into a new session. Measured 12 dB lower where asked. Needs ffmpeg |
| Mix down to a file | ✅ | `au_mixdown`, with loudness (LUFS, true peak) |
| Mix down selected clips only | ☑️ | `au_mixdown` with `selectedClips` |
| 5.1 surround sessions | ❌ | Mono and stereo only |

## Effects and editing

| Feature | Status | Notes |
|---|---|---|
| List effects, settings, units, presets | ✅ | `au_effects` |
| Run a file through effects or a rack preset | ✅ | `au_process`, with loudness before and after. All 39 factory rack presets rendered |
| Set the loudness, e.g. -16 LUFS | ✅ | `au_process` with `targetLufs`. Limits peaks only when needed, and says so when the target can't be reached cleanly. Needs ffmpeg |
| Process many files at once | ✅ | `au_process` with `files` and `outDir`, up to 50, about 15 seconds each |
| Shorten pauses | ✅ | `au_trim_silence`, saved as a new file. Needs ffmpeg |
| Settings in dB and Hz | ⚠️ | Amplify, Hard Limiter, Parametric and Graphic EQ, Dynamics, Notch, Studio Reverb, Pitch Shifter. Others take Audition's own 0 to 1 value |
| Effects with a private settings block (Analog Delay, Convolution Reverb, DeEsser ...) | ⚠️ | Default settings or a preset only |
| Sound Lift | ⚠️ | Works, but takes a minute or more |
| Dry/Wet Mixer, Enhance Audio | ❌ | Both crashed Audition 27.0.1 during our mixdowns, so they aren't offered |
| Enhance Speech, third-party VST effects | ❌ | Not in the tools |
| Cut, delete, silence, reverse and other menu commands on a time range | ✅ | `au_command`. Commands that open a dialog wait for you |
| Favorites (Normalize to -3 dB, Fade In, Convert to Mono ...) | ✅ | `au_command` with `op: "favorite"` |
| Markers and ranges | ✅ | Add and remove (some or all) with `au_markers`, read with `au_document_info` |
| Measure loudness, true peak, silence | ✅ | `au_analyze` (needs ffmpeg) |
| Play, stop | ✅ | `au_transport` |
| Pause, seek, loop, record | ☑️ | `au_transport` |
| Spectral selection and healing | ❌ | No access from scripts. The "Auto Heal" favorite works on a time range |
| Your own script | ✅ | `au_run_jsx` |
