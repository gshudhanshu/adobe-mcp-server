# Media Encoder coverage

What the MCP can and can't do in Media Encoder (27.0 / 2027 or newer, through the UXP plugin).

**Not tested in Media Encoder yet.** The tools follow Adobe's documented API and pass our tests against a stand-in for it. Adobe calls that API a public beta, so details may change. Rows move to ✅ once they have been run in the real app.

| Mark | Meaning |
|---|---|
| ✅ | Dedicated tool, **tested live** |
| ❔ | Dedicated tool, built from Adobe's documentation, **not tested live yet** |
| ❌ | **Not possible.** Media Encoder's API doesn't offer it |

Last reviewed 2026-12-28.

## Queue and jobs

| Feature | Status | Notes |
|---|---|---|
| Connection, version, queue state, current progress | ❔ | `me_status` |
| Add a media file | ❔ | `me_add_job`. Refuses to replace an existing file unless `overwrite` is true |
| Add a Premiere sequence or After Effects composition | ❔ | `me_add_job` with `item`; `me_project_items` lists them (top level of the saved project only) |
| Join several files into one | ❔ | `me_add_job` with `stitch` |
| Image sequence | ❔ | `me_add_job` with `imageFolder` |
| Render only a part, work area, rotation, XMP | ❔ | Media Encoder can't report these back, so the reply lists them under `notReadBack` |
| Several outputs from one source | ❔ | `me_set_job` with `addOutput` |
| Change range, work area, rotation of a waiting job; move it to the top | ❔ | `me_set_job` |
| List jobs, also those added by you or other Adobe apps | ❔ | `me_jobs`. The API has no job list, so jobs are found through the render progress list |
| Log, error text, missing media | ❔ | `me_jobs` with `id` |
| Wait for a job and check its file on disk | ❔ | `me_wait` |
| Start, pause, stop, skip the current job, clear | ❔ | `me_queue`. These act on the whole queue |
| Change a job's preset or output path | ❌ | Add another output or a new job |
| Remove one job | ❌ | Only the whole queue can be cleared |
| Undo | ❌ | Media Encoder has none for the queue |

## Presets

| Feature | Status | Notes |
|---|---|---|
| List formats; find presets; read a preset's settings | ❔ | `me_presets` |
| Use a preset by name, id or `.epr` file | ❔ | Asks for the format when several share a name |
| Create or edit a preset | ❌ | Make it in Media Encoder, then use it by name |

## Watch folders

| Feature | Status | Notes |
|---|---|---|
| List, create, add or remove an output | ❔ | `me_watch_folders` |
| Remove all | ❔ | Needs the number of folders, so none is removed by surprise |
| Remove one watch folder | ❌ | The API only removes all of them |

## Not possible

| Feature | Status | Notes |
|---|---|---|
| Media Encoder 26 and older | ❌ | The API these tools use starts with 27.0 |
| Effects tab of the export settings (Lumetri, overlays, loudness) | ❌ | Save them in a preset |
| Preview image of a source | ❌ | Not in the API |
| Your own script | ❌ | Media Encoder tools have no script escape hatch |
