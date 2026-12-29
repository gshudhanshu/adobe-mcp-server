// Waiting until an app has finished starting.
//
// A script that arrives while an Adobe app is still loading does harm: Illustrator did not
// answer, quit, and Windows started a second copy. So nothing is sent to an app before its
// main window is there, enabled and answering, and its splash screen is gone.
import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { throwIfCancelled } from "./cancel.js";
import { describeAppDialogs, type DialogApp } from "./dialogs.js";

const run = promisify(execFile);

/** Commands wait this long for an app that is starting; status and launch tools answer sooner. */
export const START_WAIT_MS = 120_000;
export const STATUS_WAIT_MS = 45_000;
/** An app that has been open this long is not starting any more. */
const SETTLED_MS = 5 * 60_000;
/** How long after our own launch the process may still be missing. */
const LAUNCH_MS = 90_000;

export type Startup =
  | { state: "ready"; pid?: number; /** Seconds the app has been open, when it was looked up. */ age?: number }
  | { state: "notRunning" }
  | { state: "loading"; seconds: number }
  | { state: "dialog"; description: string };

export interface StartupApp {
  process: string;
  mainClass: string;
  label: string;
}

/** Process name -> the copy that is known to have finished starting. */
const ready = new Map<string, number>();
const launchedAt = new Map<string, number>();
const inFlight = new Map<string, Promise<Startup>>();

/** Remember that we started the app: it can take a while until its process shows up. */
export function noteLaunch(app: StartupApp) {
  ready.delete(app.process);
  launchedAt.set(app.process, Date.now());
}
export const launchedRecently = (app: StartupApp) => Date.now() - (launchedAt.get(app.process) ?? 0) < LAUNCH_MS;

/** Process ids of a program, from the (fast) Windows task list. */
export async function processIds(image: string): Promise<number[]> {
  const { stdout } = await run("tasklist", ["/FI", `IMAGENAME eq ${image}`, "/NH", "/FO", "CSV"], { windowsHide: true, timeout: 15_000 });
  return [...stdout.matchAll(/^"([^"]+)","(\d+)"/gm)].filter((m) => m[1].toLowerCase() === image.toLowerCase()).map((m) => Number(m[2]));
}

/**
 * Wait until the app has finished starting. Returns at once for a copy that is known to be
 * ready: `pid` and `startedAt` (when the caller has them) save looking it up.
 * macOS: AppleScript itself waits for an app that is starting.
 */
export async function waitUntilStarted(app: StartupApp, maxMs: number, known: { pid?: number; startedAt?: number } = {}): Promise<Startup> {
  if (process.platform !== "win32") return { state: "ready" };
  const confirmed = ready.get(app.process);
  if (confirmed && (!known.pid || known.pid === confirmed) && isAlive(confirmed)) return { state: "ready", pid: confirmed };
  if (known.pid && known.startedAt && Date.now() - known.startedAt > SETTLED_MS) {
    ready.set(app.process, known.pid);
    return { state: "ready", pid: known.pid };
  }
  if (!known.pid) {
    const pids = await processIds(`${app.process}.exe`).catch(() => null);
    if (pids && !pids.length && !launchedRecently(app)) return { state: "notRunning" };
  }
  // Several calls can wait for the same start: watch once.
  const key = `${app.process}|${maxMs}`;
  let w = inFlight.get(key);
  if (!w) {
    w = watch(app, maxMs).finally(() => inFlight.delete(key));
    inFlight.set(key, w);
  }
  const res = await w;
  // The AI app may have given up waiting: then the command must not run later by surprise.
  throwIfCancelled(app.label);
  if (res.state === "ready" && res.pid) { ready.set(app.process, res.pid); launchedAt.delete(app.process); }
  return res;
}

/** What to tell the caller when the app did not become ready. */
export function describeStartup(label: string, prefix: string | undefined, s: Startup): { message: string; hint: string } | null {
  if (s.state === "loading") return { message: `${label} is still starting (${s.seconds}s so far). Nothing was sent to it.`, hint: "Wait a moment, then try again: commands wait until it has finished loading." };
  if (s.state === "dialog") return { message: `${s.description} It appeared while ${label} was starting, and ${label} waits for an answer. Nothing was sent to it.`, hint: `${prefix ? `Call ${prefix}_dialogs to see it (with a screenshot), or ask` : "Ask"} the user to answer it, then retry.` };
  return null;
}

/** Instant (no process list): signal 0 only asks whether the process exists. */
function isAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === "EPERM"; }
}

async function watch(app: StartupApp, maxMs: number): Promise<Startup> {
  const t0 = Date.now();
  const wait = launchedRecently(app) ? Math.max(0, LAUNCH_MS - (t0 - launchedAt.get(app.process)!)) : 0;
  const out = await new Promise<string>((resolve) => {
    const child = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", WATCH], {
      windowsHide: true, stdio: ["ignore", "pipe", "ignore"],
      env: { ...process.env, AEMCP_PROC: app.process, AEMCP_MAINCLS: app.mainClass, AEMCP_MAX: String(maxMs), AEMCP_APPEAR: String(Math.min(wait, maxMs)), AEMCP_SETTLED: String(SETTLED_MS) },
    });
    let text = "";
    const timer = setTimeout(() => child.kill(), maxMs + 30_000);
    child.stdout.on("data", (d) => { text += String(d); });
    child.on("error", () => { clearTimeout(timer); resolve(""); });
    child.on("close", () => { clearTimeout(timer); resolve(text); });
  });
  const seconds = Math.round((Date.now() - t0) / 1000);
  try {
    const r = JSON.parse(out.trim()) as { state: string; pid?: number; age?: number; title?: string; text?: string[] | string };
    if (r.state === "ready") return { state: "ready", pid: r.pid, age: r.age };
    if (r.state === "notRunning") return { state: "notRunning" };
    if (r.state === "dialog") {
      const text = Array.isArray(r.text) ? r.text : r.text ? [r.text] : [];
      const description = describeAppDialogs({ ...app }, { blocked: true, supported: true, dialogs: [{ hwnd: 0, title: r.title ?? "", text }] });
      return { state: "dialog", description: description ?? `${app.label} is showing a dialog.` };
    }
    return { state: "loading", seconds };
  } catch {
    // PowerShell is blocked or failed: don't stand in the way of apps that work without this check.
    return { state: "ready" };
  }
}

// One process that looks every 0.3 s and prints one line of JSON when it knows.
const WATCH = String.raw`
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
Add-Type -TypeDefinition @'
using System; using System.Text; using System.Collections.Generic; using System.Runtime.InteropServices;
public static class AeMcpStart {
  public delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr l);
  [DllImport("user32.dll")] public static extern bool EnumChildWindows(IntPtr p, EnumProc cb, IntPtr l);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern bool IsWindowEnabled(IntPtr h);
  [DllImport("user32.dll")] public static extern bool IsHungAppWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern IntPtr GetWindow(IntPtr h, uint c);
  [DllImport("user32.dll")] public static extern int GetWindowLong(IntPtr h, int i);
  // Animate draws its own buttons: a dialog with a title bar that has switched off the window it belongs to.
  public static bool Asks(IntPtr h) { var o = GetWindow(h, 4); return o != IntPtr.Zero && IsWindowVisible(o) && !IsWindowEnabled(o) && (GetWindowLong(h, -16) & 0xC00000) == 0xC00000; }
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  public static uint Pid(IntPtr h) { uint p; GetWindowThreadProcessId(h, out p); return p; }
  public static string Text(IntPtr h) { var s = new StringBuilder(1024); GetWindowText(h, s, 1024); return s.ToString(); }
  public static string Cls(IntPtr h) { var s = new StringBuilder(256); GetClassName(h, s, 256); return s.ToString(); }
  public static List<IntPtr> Top(HashSet<uint> pids) {
    var r = new List<IntPtr>();
    EnumWindows((h, l) => { if (pids.Contains(Pid(h)) && IsWindowVisible(h)) r.Add(h); return true; }, IntPtr.Zero);
    return r;
  }
  public static List<string> Children(IntPtr h, bool buttons) {
    var r = new List<string>();
    EnumChildWindows(h, (c, l) => { var t = Text(c); if (t.Length > 0 && !t.StartsWith("OS_") && IsWindowVisible(c) && (!buttons || Cls(c) == "Button")) r.Add(t.Replace("&", "")); return true; }, IntPtr.Zero);
    return r;
  }
}
'@
function Say($o) { $o | ConvertTo-Json -Compress; exit }
$clock = [Diagnostics.Stopwatch]::StartNew(); $good = 0; $asked = 0; $seen = $false
$settled = [int]$env:AEMCP_SETTLED / 1000; $known = @{}
# After Effects also runs hidden to render for Premiere and Media Encoder ("AfterFX.exe -m"): not the app the user sees.
function Test-Hidden($p) {
  if ($p.ProcessName -ne 'AfterFX') { return $false }
  if (-not $known.ContainsKey($p.Id)) { try { $known[$p.Id] = (Get-CimInstance Win32_Process -Filter "ProcessId=$($p.Id)").CommandLine -match '\s-m(\s|$)' } catch { $known[$p.Id] = $false } }
  $known[$p.Id]
}
while ($clock.ElapsedMilliseconds -lt [int]$env:AEMCP_MAX) {
  $procs = @(Get-Process $env:AEMCP_PROC -ErrorAction SilentlyContinue | Where-Object { -not (Test-Hidden $_) })
  if (-not $procs.Count) {
    if ($seen -or $clock.ElapsedMilliseconds -ge [int]$env:AEMCP_APPEAR) { Say @{ state = 'notRunning' } }
    Start-Sleep -Milliseconds 300; continue
  }
  $seen = $true
  $pids = New-Object 'System.Collections.Generic.HashSet[uint32]'; $age = @{}
  foreach ($p in $procs) { [void]$pids.Add([uint32]$p.Id); try { $age[[uint32]$p.Id] = ((Get-Date) - $p.StartTime).TotalSeconds } catch { $age[[uint32]$p.Id] = 0 } }
  $wins = [AeMcpStart]::Top($pids)
  $main = $wins | Where-Object { [AeMcpStart]::Cls($_) -like $env:AEMCP_MAINCLS } | Select-Object -First 1
  if ($main) {
    $id = [AeMcpStart]::Pid($main)
    if ($age[$id] -gt $settled) { Say @{ state = 'ready'; pid = $id; age = $age[$id] } }
  } elseif (-not @($age.Values | Where-Object { $_ -le $settled }).Count) { Say @{ state = 'ready'; pid = $procs[0].Id; age = $settled } }
  # A question while starting ("quit unexpectedly ..."): a standard dialog with buttons.
  $dlg = $wins | Where-Object { [AeMcpStart]::Cls($_) -eq '#32770' -and [AeMcpStart]::IsWindowEnabled($_) -and ([AeMcpStart]::Children($_, $true).Count -gt 0 -or [AeMcpStart]::Asks($_)) } | Select-Object -First 1
  if ($dlg) { $asked++ } else { $asked = 0 }
  if ($asked -ge 8) { Say @{ state = 'dialog'; title = [AeMcpStart]::Text($dlg); text = @([AeMcpStart]::Children($dlg, $false) | Select-Object -First 12) } }
  # A version whose main window has another class: after a while any normal window will do.
  if (-not $main) {
    $main = $wins | Where-Object { $age[[AeMcpStart]::Pid($_)] -gt 90 -and [AeMcpStart]::Text($_) -and [AeMcpStart]::Cls($_) -notmatch 'Splash|^#32770$' } | Select-Object -First 1
    if ($main) { $id = [AeMcpStart]::Pid($main) }
  }
  $splash = $wins | Where-Object { [AeMcpStart]::Cls($_) -match 'Splash' } | Select-Object -First 1
  if ($main -and -not $splash -and -not $dlg -and [AeMcpStart]::IsWindowEnabled($main) -and -not [AeMcpStart]::IsHungAppWindow($main)) { $good++ } else { $good = 0 }
  if ($good -ge 5) { Say @{ state = 'ready'; pid = $id; age = $age[$id] } }
  Start-Sleep -Milliseconds 300
}
Say @{ state = 'loading' }
`;
