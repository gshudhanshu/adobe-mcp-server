# Media Encoder coverage

What the MCP can and can't do in Adobe Media Encoder, and where the limit is Adobe's.

There are two ways in, and the server picks the right one by itself:

- **Release version:** a small hidden runner gives Media Encoder its scripts. Tested live with Media Encoder 2027 (27.0.1) on Windows. macOS uses the same code but is untested.
- **Media Encoder Beta:** a UXP plugin. Adobe [opened UXP plugins only in the Beta](https://community.adobe.com/announcements-509/uxp-now-available-in-adobe-media-encoder-beta-1641441) so far, so the release version can't load one. We haven't tested this way in the app.

| Mark | Meaning |
|---|---|
| ✅ | Dedicated tool, **tested live** |
| 🛠️ | Works, but only through your own script (`me_run_jsx`) |
| ⚠️ | Works partly: see the note |
| ❔ | Built from Adobe's documentation, **not tested live** |
| ❌ | **Not possible**: Adobe gives no way to do it |

Last reviewed 2026-12-29.

## Queue and jobs

| Feature | Release | Beta | Notes |
|---|---|---|---|
| Connection, version, queue state, current progress | ✅ | ❔ | `me_status` |
| Start Media Encoder; see and close its dialogs | ✅ | ❔ | `me_launch`, `me_dialogs` |
| Add a media file | ✅ | ❔ | `me_add_job`. A file Media Encoder can't read is reported with its reason |
| Add a Premiere sequence | ✅ | ❔ | `me_add_job` with `item`. `me_project_items` lists the sequences of every bin; Premiere doesn't open |
| Add an After Effects composition | ⚠️ | ❔ | Built, not tested yet. Scripts get only the ids of top-level comps, not their names |
| Join several files into one | ✅ | ❔ | `me_add_job` with `stitch` |
| Image sequence as source | ✅ | ❔ | `me_add_job` with `imageFolder`. The frame rate comes from Media Encoder (29.97 fps in our test), not from the tool |
| Image sequence as output (PNG, TIFF, …) | ✅ | ❔ | `me_wait` counts the images |
| Render only a part, rotate | ✅ | ❔ | `range`, `rotate`. Media Encoder can't report these back, so the reply lists them under `notReadBack` |
| Work area or in/out points of a sequence | ⚠️ | ❔ | `workArea`. Accepted by Media Encoder; the result isn't tested |
| Replace an existing output file | ❌ | ❔ | The release version would write `name_1` instead, so the tool refuses |
| Include XMP, choose how sequences are imported | ❌ | ❔ | `includeXmp`, `nativeSequences` |
| Crop, output size, frame rate for one job | 🛠️ | ❌ | Better: a preset. Media Encoder carries these over into the next job a script adds |
| Change range or rotation of a waiting job | ⚠️ | ❔ | `me_set_job`. Only the job that was added last |
| Several outputs from one source | ⚠️ | ❔ | Release version: add one job per output. Beta: `me_set_job` with `addOutput` |
| Move a job to the top | ❌ | ❔ | `me_set_job` with `moveToTop` |
| List jobs | ⚠️ | ❔ | `me_jobs`. Release version: jobs added by the MCP, and any job that has rendered since Media Encoder opened. Older waiting jobs can't be seen by scripts |
| Finished file, codec, size, bitrate and error text of a job | ✅ | ❔ | `me_jobs` with `id`, from Media Encoder's own log |
| Wait for a job and check its file on disk | ✅ | ❔ | `me_wait` |
| Start, pause, continue, stop | ✅ | ❔ | `me_queue`. These act on the whole queue, also on your own waiting jobs |
| Skip only the current job | ❌ | ❔ | `me_queue` with `skipCurrent` |
| Clear the queue | ❌ | ❔ | Release version: the tool refuses, because scripts can't see which of your own jobs would go too |
| Change a job's preset or output path | ❌ | ❌ | Add a new job |
| Remove one job | ❌ | ❌ | |
| Undo | ❌ | ❌ | Media Encoder has none for the queue |

## Presets

| Feature | Release | Beta | Notes |
|---|---|---|---|
| List formats; find presets; read a preset's settings | ✅ | ❔ | `me_presets`. The first call takes about 10 seconds, later ones are instant |
| Use a preset by name, id or `.epr` file | ✅ | ❔ | Asks for the format when several share a name |
| Create or edit a preset | ❌ | ❌ | Make it in Media Encoder, then use it by name |

## Watch folders

| Feature | Release | Beta | Notes |
|---|---|---|---|
| Create a watch folder | ❌ | ❔ | Adobe documents a script call for it, but it returns nothing in 27.0.1 |
| List; add or remove an output; remove all | ❌ | ❔ | `me_watch_folders` |
| Remove one watch folder | ❌ | ❌ | |

## Other

| Feature | Release | Beta | Notes |
|---|---|---|---|
| Your own script | ✅ | ❌ | `me_run_jsx`: Media Encoder ExtendScript |
| Works in the background | ✅ | ❔ | Commands don't bring Media Encoder to the front |
| Effects tab of the export settings (Lumetri, overlays, loudness) | ❌ | ❌ | Save them in a preset |
| Preview image of a source | ❌ | ❌ | |
