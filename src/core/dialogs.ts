import { execFile } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);

/** Which app's windows to look at. */
export interface DialogApp {
  /** Process name without .exe, e.g. "AfterFX", "Illustrator". */
  process: string;
  /** Wildcard for the main window's class, e.g. "AE_CApplication*", "illustrator". */
  mainClass: string;
  /** The app can ask something while it starts, before its main window exists ("quit unexpectedly" after a crash). */
  startup?: boolean;
  /** Name used in messages, e.g. "After Effects". */
  label: string;
}

export interface AeDialog {
  hwnd: number;
  title: string;
  cls?: string;
  /** PNG of the dialog (when requested), for reading text AE draws itself. */
  screenshot?: string;
  /** Any text Windows exposes for the dialog (AE draws some dialogs itself, so this can be empty). */
  text: string[];
}

export interface DialogState {
  /** true when AE's main window is disabled, i.e. a modal dialog is blocking scripts. */
  blocked: boolean;
  dialogs: AeDialog[];
  supported: boolean;
}

// Win32 probe: finds the app's windows, checks whether the main window is disabled
// (= a modal dialog is up), and collects owned popup windows plus their text.
const PROBE = String.raw`
$ErrorActionPreference = 'Stop'
if (-not ('AeMcpWin' -as [type])) {
Add-Type -TypeDefinition @'
using System; using System.Text; using System.Collections.Generic; using System.Runtime.InteropServices;
public static class AeMcpWin {
  public delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr l);
  [DllImport("user32.dll")] public static extern bool EnumChildWindows(IntPtr p, EnumProc cb, IntPtr l);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern bool IsWindowEnabled(IntPtr h);
  [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern IntPtr GetWindow(IntPtr h, uint cmd);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h, uint m, IntPtr w, IntPtr l);
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L, T, R, B; }
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr h, IntPtr hdc, uint flags);
  public static string Text(IntPtr h) { var s = new StringBuilder(1024); GetWindowText(h, s, 1024); return s.ToString(); }
  public static string Cls(IntPtr h) { var s = new StringBuilder(256); GetClassName(h, s, 256); return s.ToString(); }
  public static List<IntPtr> Top(HashSet<uint> pids) {
    var r = new List<IntPtr>();
    EnumWindows((h, l) => { uint p; GetWindowThreadProcessId(h, out p); if (pids.Contains(p) && IsWindowVisible(h)) r.Add(h); return true; }, IntPtr.Zero);
    return r;
  }
  public static List<string> ChildTexts(IntPtr h) {
    var r = new List<string>();
    EnumChildWindows(h, (c, l) => { var t = Text(c); if (t.Length > 0 && IsWindowVisible(c) && !t.StartsWith("OS_") && !t.StartsWith("DroverLord")) r.Add(t); return true; }, IntPtr.Zero);
    return r;
  }
  public static bool HasButton(IntPtr h) {
    bool r = false;
    EnumChildWindows(h, (c, l) => { if (IsWindowVisible(c) && Cls(c) == "Button" && Text(c).Length > 0) r = true; return !r; }, IntPtr.Zero);
    return r;
  }
}
'@
}
$pids = New-Object 'System.Collections.Generic.HashSet[uint32]'
Get-Process $env:AEMCP_PROC -ErrorAction SilentlyContinue | ForEach-Object { [void]$pids.Add([uint32]$_.Id) }
$wins = [AeMcpWin]::Top($pids)
$main = $wins | Where-Object { [AeMcpWin]::Cls($_) -like $env:AEMCP_MAINCLS } | Select-Object -First 1
$blocked = $false
if ($main) { $blocked = -not [AeMcpWin]::IsWindowEnabled($main) }
$dialogs = @()
foreach ($w in $wins) {
  if ($main -and $w -eq $main) { continue }
  $owner = [AeMcpWin]::GetWindow($w, 4)
  if ($main -and $owner -ne $main) { continue }
  # A modal dialog is enabled while its owner is disabled; skip tool palettes otherwise.
  if (-not $blocked) { continue }
  if (-not [AeMcpWin]::IsWindowEnabled($w)) { continue }
  $dialogs += [pscustomobject]@{ hwnd = [int64]$w; title = [AeMcpWin]::Text($w); cls = [AeMcpWin]::Cls($w); text = @([AeMcpWin]::ChildTexts($w) | Select-Object -First 20) }
}
# While the app starts there is only a splash screen; a dialog on top of it belongs to that.
$starting = $false
if (-not $main -and $env:AEMCP_STARTUP) {
  foreach ($w in $wins) {
    if ([AeMcpWin]::Cls($w) -ne '#32770' -or [AeMcpWin]::Text($w) -eq '' -or -not (($wins -contains [AeMcpWin]::GetWindow($w, 4)) -or [AeMcpWin]::HasButton($w))) { continue }
    $starting = $true; $blocked = $true
    $dialogs += [pscustomobject]@{ hwnd = [int64]$w; title = [AeMcpWin]::Text($w); cls = '#32770'; text = @([AeMcpWin]::ChildTexts($w) | Select-Object -First 20) }
  }
}
# Floating ScriptUI palettes are owned windows too. Keep real dialogs: standard
# Windows dialogs (#32770) and AE's own message boxes (titled "After Effects").
$real = @($dialogs | Where-Object { $_.cls -eq '#32770' -or $_.title -match $env:AEMCP_LABEL -or $_.title -eq '' })
if ($real.Count -gt 0) { $dialogs = $real }
__ACTION__
if ($env:AEMCP_SHOT -and $dialogs.Count -gt 0) {
  Add-Type -AssemblyName System.Drawing
  $i = 0
  foreach ($d in $dialogs) {
    $r = New-Object AeMcpWin+RECT
    [void][AeMcpWin]::GetWindowRect([IntPtr]$d.hwnd, [ref]$r)
    $w = $r.R - $r.L; $h = $r.B - $r.T
    if ($w -le 0 -or $h -le 0) { continue }
    $bmp = New-Object System.Drawing.Bitmap($w, $h)
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $hdc = $g.GetHdc(); [void][AeMcpWin]::PrintWindow([IntPtr]$d.hwnd, $hdc, 2); $g.ReleaseHdc($hdc)
    $file = Join-Path $env:AEMCP_SHOT ("dialog-" + $i + ".png"); $bmp.Save($file, [System.Drawing.Imaging.ImageFormat]::Png)
    $g.Dispose(); $bmp.Dispose()
    $d | Add-Member -NotePropertyName screenshot -NotePropertyValue $file
    $i++
  }
}
[pscustomobject]@{ blocked = $blocked; dialogs = @($dialogs) } | ConvertTo-Json -Depth 4 -Compress
`;

async function probe(app: DialogApp, action = "", shotDir?: string): Promise<DialogState> {
  if (process.platform !== "win32") return { blocked: false, dialogs: [], supported: false };
  try {
    const { stdout } = await run(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", PROBE.replace("__ACTION__", action)],
      { windowsHide: true, timeout: 30_000, env: { ...process.env, AEMCP_PROC: app.process, AEMCP_MAINCLS: app.mainClass, AEMCP_LABEL: app.label, AEMCP_STARTUP: app.startup ? "1" : "", ...(shotDir ? { AEMCP_SHOT: shotDir } : {}) } },
    );
    const parsed = JSON.parse(stdout.trim() || "{}") as { blocked?: boolean; dialogs?: AeDialog[] | AeDialog };
    const dialogs = Array.isArray(parsed.dialogs) ? parsed.dialogs : parsed.dialogs ? [parsed.dialogs] : [];
    return {
      blocked: !!parsed.blocked,
      dialogs: dialogs.map((d) => ({ ...d, text: Array.isArray(d.text) ? d.text : d.text ? [String(d.text)] : [] })),
      supported: true,
    };
  } catch {
    return { blocked: false, dialogs: [], supported: false };
  }
}

/** Is the app showing a modal dialog? (Windows only; macOS reports supported=false.) */
export function getAppDialogs(app: DialogApp, screenshotDir?: string): Promise<DialogState> {
  return probe(app, "", screenshotDir);
}

/**
 * Close blocking dialogs the way the window's close button / Esc would.
 * For error boxes this equals OK; for questions it equals Cancel, so it never
 * confirms anything destructive. Returns what was open before closing.
 */
export async function dismissAppDialogs(app: DialogApp): Promise<DialogState> {
  // WM_CLOSE first (what Esc does: Cancel on questions). An alert with only an OK button
  // ignores WM_CLOSE (Illustrator), so then press OK (WM_COMMAND IDOK).
  return probe(app, `foreach ($d in $dialogs) { [void][AeMcpWin]::PostMessage([IntPtr]$d.hwnd, 0x0010, [IntPtr]::Zero, [IntPtr]::Zero) }
Start-Sleep -Milliseconds 400
# Never press the default button of a startup question: Audition's is "Open the recovered session".
foreach ($d in $dialogs) { if (-not $starting -and [AeMcpWin]::IsWindow([IntPtr]$d.hwnd)) { [void][AeMcpWin]::PostMessage([IntPtr]$d.hwnd, 0x0111, [IntPtr]1, [IntPtr]::Zero) } }`);
}

/** One-line description for error messages. */
export function describeAppDialogs(app: DialogApp, state: DialogState): string | null {
  if (!state.blocked) return null;
  if (!state.dialogs.length) return `${app.label} is showing a modal dialog.`;
  return state.dialogs
    .map((d) => {
      const body = d.text.filter((t) => !/^(OK|Cancel|Yes|No|Don't Save|Save)$/i.test(t)).join(" ").trim();
      return `${app.label} is showing a dialog "${d.title || app.label}"${body ? `: ${body}` : ""}.`;
    })
    .join(" ");
}
