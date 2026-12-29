# Setup, updating and troubleshooting

New here? Start with the [quick start](../README.md#quick-start). This page has the details for each app.

[All apps at once](#set-up-all-your-adobe-apps-at-once) · [After Effects](#after-effects-setup) · [Premiere Pro](#premiere-pro-setup) · [Photoshop](#photoshop-setup) · [Illustrator](#illustrator-setup) · [InDesign](#indesign-setup) · [Animate](#animate-setup) · [Audition](#audition-setup) · [Media Encoder](#media-encoder-setup) · [Settings](#configuration) · [Updating](#updating) · [Uninstall](#uninstall) · [Troubleshooting](#troubleshooting)

## Set up all your Adobe apps at once

Run this once in your own terminal (not from inside an AI app). On Windows, open it with **Run as administrator** (signed in as yourself) so the After Effects panel can go into the app's folder. On macOS, run it without `sudo`, so the plugins go into your own Library:

```sh
npx -y adobe-mcp-server@latest install
```

It finds which Adobe apps you have and sets up each one: the Photoshop and Premiere Pro plugins, the Illustrator status panel, the Animate and Media Encoder background runners, and for After Effects the background runner and panel. Then restart those apps. Without admin rights everything except the After Effects files still installs. The sections below cover each app on its own.

## After Effects setup

- **Allow scripts to write files.** In **Edit › Preferences › Scripting & Expressions** (macOS: **After Effects › Settings**), tick **Allow Scripts to Write Files and Access Network**. Results come back through files, so this is required.
- **Recommended: work in the background.** Run `npx -y adobe-mcp-server@latest install` from a terminal opened **as administrator** (macOS: with `sudo`) and restart After Effects. A small startup script then runs commands inside After Effects, so it **never comes to the front** while you work in another program, and commands are about 8× faster (about 100 ms instead of 800 ms). Without it, commands go through After Effects' command line, which brings AE to the front each time; `ae_status` tells you which route is in use.
  - **No restart, no admin:** **File › Scripts › Run Script File…** › `%USERPROFILE%\.adobe-mcp\AdobeMCP-background.jsx` (macOS: `~/Library/Application Support/adobe-mcp/AdobeMCP-background.jsx`) starts it for this session. The server writes this file every time it starts.
- **Optional: the Adobe MCP panel** (**Window › AdobeMCP.jsx**, installed by the same command) shows what's running and the recent commands with their result. Its **Enabled** box pauses the background runner too. Without admin rights, run `%USERPROFILE%\.adobe-mcp\AdobeMCP.jsx` the same way to get it floating.

### Check it works

```bash
npx -y adobe-mcp-server@latest doctor
```
```
After Effects: C:\Program Files\Adobe\Adobe After Effects 2027\Support Files\AfterFX.com (running)
Background runner or panel: active
Premiere plugin: connected (Premiere 27.0.0, plugin 0.6.0) via hub port 47653 [owner]
Photoshop plugin: connected (Photoshop 26.5.0, plugin 0.6.0)
Illustrator: C:\Program Files\Adobe\Adobe Illustrator 2025\Support Files\Contents\Windows\Illustrator.exe (running)
Illustrator round trip: OK in 140 ms (Illustrator 29.3.1, 1 documents open)
Round trip: OK in 97 ms via panel (AE 27.0.1x10, project "MyProject.aep")
```

## Premiere Pro setup

Premiere Pro has no command-line way to run scripts, so it needs a small UXP plugin (Premiere Pro **25.6 or newer**).

1. **Install the plugin.** Run this in your own terminal (PowerShell, Terminal), not from inside an AI app:
   ```bash
   npx -y adobe-mcp-server@latest install premiere
   ```
   It copies the plugin into Adobe's plugin folder, the same place Creative Cloud puts plugins. No signing, no Developer Mode, no UXP Developer Tool.
2. **Restart Premiere Pro.** The plugin starts with Premiere and connects to the MCP server by itself. To see its status, open **Window › UXP Plugins › Adobe MCP**.
3. Ask your AI: *"Check the Premiere Pro connection"*.

The plugin connects to the MCP server on `127.0.0.1` (port 47653, change it with `ADOBE_MCP_PORT`), using a private token that the installer saves next to it. Nothing else on your computer or network can send it commands. When several AI apps run the server at the same time, they share one connection.

Remove it with `npx -y adobe-mcp-server@latest uninstall premiere`.

## Photoshop setup

Photoshop also uses a small UXP plugin (Photoshop **24.2 or newer**).

1. **Install the plugin.** In your own terminal (not from inside an AI app):
   ```bash
   npx -y adobe-mcp-server@latest install photoshop
   ```
2. **Restart Photoshop.** The plugin loads with Photoshop and connects on its own; you don't need to open its panel (it's under **Plugins › Adobe MCP** if you want to see its status).
3. Ask your AI: *"Check the Photoshop connection"*.

Every change is one history step named "MCP: …", so you can undo it in Photoshop too. Remove it with `npx -y adobe-mcp-server@latest uninstall photoshop`. Feature matrix: [COVERAGE-photoshop.md](../COVERAGE-photoshop.md).

## Illustrator setup

Nothing to install. Open Illustrator (tested with 2025; older versions with ExtendScript should work), then ask your AI: *"Check the Illustrator connection"*.

- On Windows the server calls Illustrator through COM; on macOS through AppleScript (`do javascript`). The first call may take a second or two.
- Coordinates are points from the top-left of the active artboard, with y growing downward.
- Every ai_* change is one step in Edit › Undo; `ai_history` undoes it too.
- If Illustrator shows a dialog, scripts wait behind it. `ai_status` says so, and `ai_dialogs` shows it (with a screenshot) or closes it.

**Optional: a docked status panel.** It shows whether your AI app is connected, the command running now, and the recent commands with their result (verified, partly applied or failed, with the error). Commands work without it.

```sh
npx -y adobe-mcp-server@latest install illustrator
```

Restart Illustrator, then open **Window › Extensions › Adobe MCP** and dock it anywhere. Illustrator only offers older-style (CEP) panels to outside developers, and it loads unsigned ones only when `PlayerDebugMode` is on. The installer turns it on for your user account (Windows: `HKCU\Software\Adobe\CSXS.9` to `CSXS.13`; macOS: `com.adobe.CSXS.<n>` defaults). That setting lets any unsigned CEP panel load. To undo: `uninstall illustrator`, then delete the `PlayerDebugMode` values if no other panel needs them.

Feature matrix: [COVERAGE-illustrator.md](../COVERAGE-illustrator.md).

## InDesign setup

Nothing to install. Open InDesign (tested with 2027), then ask your AI: *"Check the InDesign connection"*.

- On Windows the server calls InDesign through COM; on macOS through AppleScript (not tested on macOS yet).
- Every id_* change is one step in Edit › Undo; `id_history` undoes it too.
- The id_* tools are listed only if InDesign is installed. If yours is in an unusual place, set `ID_MCP_EXECUTABLE`.

Feature matrix: [COVERAGE-indesign.md](../COVERAGE-indesign.md).

## Animate setup

It works without installing anything, but then each command brings Animate to the front. To let it work in the background, add the small runner and restart Animate:

```sh
npx -y adobe-mcp-server@latest install animate
```

Then ask your AI: *"Check the Animate connection"*. Tested with Animate 2027 on Windows; macOS uses the same code but is untested.

- The runner is an invisible CEP extension that hands scripts to Animate. Like the Illustrator panel it is unsigned, so the installer turns on `PlayerDebugMode` for your user account (see [Illustrator setup](#illustrator-setup)).
- MP4, MOV, WebM and GIF need [ffmpeg](https://ffmpeg.org).
- Animate's scripting has **no undo**. Save a copy before big changes (`an_save` with `copy`), or use Ctrl+Z in Animate.
- `an_status` says "runner installed but not answering"? Close Animate and start it with `an_launch` or from the Start menu.
- The an_* tools are listed only if Animate is installed. If yours is in an unusual place, set `AN_MCP_EXECUTABLE`.

Feature matrix: [COVERAGE-animate.md](../COVERAGE-animate.md).

## Audition setup

Nothing to install. **Windows only.** Open Audition (tested with 2027), then ask your AI: *"Check the Audition connection"*.

- Volume, EQ and effects are changed in the session file, because Audition gives scripts no access to them. `au_mix` writes a new `.sesx` and never touches your original.
- Loudness and silence measurements need [ffmpeg](https://ffmpeg.org).
- The au_* tools are listed only if Audition is installed. If yours is in an unusual place, set `AU_MCP_EXECUTABLE`.

Feature matrix: [COVERAGE-audition.md](../COVERAGE-audition.md).

## Media Encoder setup

1. Install the background runner from your own terminal (no administrator rights needed):
   ```bash
   npx -y adobe-mcp-server@latest install mediaencoder
   ```
2. When nothing is rendering, restart Media Encoder. There is no panel to open.

Then ask your AI: *"Check the Media Encoder connection"*. Tested with Media Encoder 2027 on Windows; macOS uses the same code but is untested.

- The runner is an invisible CEP extension that hands scripts to Media Encoder. Like the Illustrator panel it is unsigned, so the installer turns on `PlayerDebugMode` for your user account (see [Illustrator setup](#illustrator-setup)).
- The queue is shared: starting it also renders waiting jobs you added yourself.
- **Installed version 0.7.0's plugin and found no panel?** That was our mistake: Adobe loads plugins only in **Media Encoder Beta**. Run the installer again to get the runner. If you have the Beta, the installer adds the plugin too; open **Adobe MCP** once from its **Window** menu.
- The me_* tools are listed only if Media Encoder is installed. If yours is in an unusual place, set `ME_MCP_EXECUTABLE`.
- Remove it with `npx -y adobe-mcp-server@latest uninstall mediaencoder`.

Feature matrix: [COVERAGE-mediaencoder.md](../COVERAGE-mediaencoder.md).

## Configuration

| Variable | Purpose |
|---|---|
| `AE_MCP_EXECUTABLE` | Path to `AfterFX.com` (Windows) or the `.app` (macOS) if auto-detection picks the wrong version |
| `AE_MCP_DISABLE_SCRIPT=1` | Remove the `ae_run_script` tool |
| `AI_MCP_EXECUTABLE` | Path to `Illustrator.exe` (Windows) or the `.app` (macOS) if auto-detection picks the wrong version |
| `AI_MCP_DISABLE_SCRIPT=1` | Remove the `ai_run_jsx` tool |
| `ID_MCP_EXECUTABLE`, `AN_MCP_EXECUTABLE`, `AU_MCP_EXECUTABLE`, `ME_MCP_EXECUTABLE` | The same for InDesign, Animate, Audition and Media Encoder |
| `ID_MCP_DISABLE_SCRIPT=1`, `AU_MCP_DISABLE_SCRIPT=1` | Remove `id_run_jsx` or `au_run_jsx` |
| `ADOBE_MCP_APPS` | Which apps' tools to list, e.g. `ai,ps` (default: `ae,pr,ps,ai`, plus `id`, `an`, `au` and `me` if installed). Fewer tools use less of your AI's context |
| `ADOBE_MCP_FFMPEG` | Full path to ffmpeg, if it isn't on the PATH |
| `ADOBE_MCP_HOME` | Override the bridge folder (default `%USERPROFILE%\.adobe-mcp` on Windows, `~/Library/Application Support/adobe-mcp` on macOS) |

If commands time out, enable **Preferences › Scripting & Expressions › Allow Scripts to Write Files and Access Network** in After Effects.

## Updating

- **Server:** restart your AI app. With `adobe-mcp-server@latest` in its config, `npx` fetches the new version from npm when it starts. If you installed it globally, run `npm install -g adobe-mcp-server` again.
- **Panel:** click **Check for updates** in the Adobe MCP panel. It asks npm and tells you how to update your install; afterwards click **Reload panel**. Reload loads the newest panel code without restarting After Effects.
- **Docked panel in Program Files / Applications:** run `npx -y adobe-mcp-server@latest update` as administrator. It checks the version and refreshes every installed panel file.
- **Premiere and Photoshop plugins:** click **Update plugin** in the Adobe MCP panel (it appears when your server has a newer plugin), or ask your AI to run `pr_update_plugin` or `ps_update_plugin`. Then restart that app. The plugin installs its own files, so this works even when your AI app runs in a sandbox. **Check for updates** in the panel asks npm for a newer server.
- **Automatic notice:** `ae_status` tells your AI when a new version is out. The check runs at most twice a day, and `ADOBE_MCP_NO_UPDATE_CHECK=1` turns it off.

## Uninstall

1. Remove the `adobe` entry from your AI app's MCP config, or run `claude mcp remove adobe`.
2. Remove the app files: `npx -y adobe-mcp-server@latest uninstall aftereffects` (as administrator on Windows; it removes the panel and the background runner), and the same with `premiere`, `photoshop`, `illustrator`, `animate` or `mediaencoder`.
3. Delete the bridge folder: `%USERPROFILE%\.adobe-mcp` (macOS: `~/Library/Application Support/adobe-mcp`).

## Troubleshooting

| Symptom | Fix |
|---|---|
| `After Effects did not answer` | Enable **Allow Scripts to Write Files and Access Network** (see above). Close any open dialog in AE. |
| `… is still starting. Nothing was sent to it` | Normal on a slow start. Commands wait up to 2 minutes until the app has finished loading; ask the AI to try again. If the app shows a question while it loads ("quit unexpectedly"), answer it first. |
| `After Effects is showing a dialog` | Ask the AI to call `ae_dialogs`. It returns a screenshot of the dialog and can close it. |
| Timeouts while Media Encoder or Premiere renders an AE comp | Start the background runner or open the Adobe MCP panel (see [After Effects setup](#after-effects-setup)). Commands then go straight to your AE window. |
| After Effects comes to the front on every command | Start the background runner (see [After Effects setup](#after-effects-setup)). `ae_status` shows which route is in use. |
| `Audio analysis needs ffmpeg` | Install ffmpeg and restart your AI app, or set `ADOBE_MCP_FFMPEG` to its full path. |
| Premiere can't transcribe: the language pack is missing | Download it in Premiere (**Window › Text › Transcript**), or ask the AI to import a Whisper transcript file with `pr_transcript`. |
| Jump cuts of a sequence come out as nested pieces | Expected: splitting clips in place needs Premiere 27.1. Cut from the clip instead of the sequence to get normal clips. The original sequence is never changed. |
| `npx` not found (Windows clients) | Use `"command": "cmd", "args": ["/c", "npx", "-y", "adobe-mcp-server@latest"]`. |
| Wrong After Effects version picked | Set `AE_MCP_EXECUTABLE` to the full path of `AfterFX.com` (Windows) or the `.app` (macOS). |
| `The Adobe MCP plugin in Premiere Pro is not connected` | Run `install premiere` **from your own terminal** (an AI app may write to a private copy of AppData that Premiere can't see), then restart Premiere. Check **Window › UXP Plugins › Adobe MCP**. |
| Premiere's Home screen stays in front after the AI opens a project | Close it with the **×** at its top right. Premiere's API can't close it. |
| A Premiere export or preview never finishes | Templates made in After Effects render through After Effects in the background and can stall. `pr_export` returns "rendering" instead of hanging; check later with `pr_export_status`. Other tools keep working. |
| Anything else | Ask the AI to call `ae_logs`, or run `doctor`, and [open an issue](https://github.com/gshudhanshu/adobe-mcp-server/issues). |
