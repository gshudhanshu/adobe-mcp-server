// Finding, starting and talking to Illustrator from outside it.
// Windows: COM (Illustrator.Application.DoJavaScriptFile) from a fresh cscript (JScript)
// process per call, or PowerShell where Windows Script Host is switched off.
// macOS: AppleScript `do javascript file`. No plugin is installed in Illustrator.
import { execFile, spawn, type ChildProcess } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { promisify } from "node:util";
import { BridgeError } from "../../core/errors.js";

const run = promisify(execFile);

export interface AiInstall {
  /** Windows: Illustrator.exe. macOS: the .app bundle. */
  executable: string;
  /** e.g. "2025", read from the folder name. */
  year?: string;
  running: boolean;
}

let cache: { at: number; value: AiInstall | null } | null = null;

/**
 * The running Illustrator wins; otherwise the newest installed one. Where Illustrator is
 * is looked up once a minute; force only re-checks whether it is running (fast).
 */
export async function findIllustrator(force = false): Promise<AiInstall | null> {
  if (cache && Date.now() - cache.at < 60_000) {
    if (!force || !cache.value) return cache.value;
    const running = await isRunning();
    if (running === cache.value.running) return cache.value;
    // Started or quit since: look again, a running copy may be a different version.
  }
  let value: AiInstall | null = null;
  if (process.env.AI_MCP_EXECUTABLE) {
    value = { executable: process.env.AI_MCP_EXECUTABLE, running: await isRunning(), year: yearOf(process.env.AI_MCP_EXECUTABLE) };
  } else if (process.platform === "win32") {
    value = await findWindows();
  } else if (process.platform === "darwin") {
    value = await findMac();
  }
  cache = { at: Date.now(), value };
  return value;
}

function yearOf(p: string): string | undefined {
  return /Illustrator (\d{4}|\(Beta\))/i.exec(p)?.[1];
}

async function isRunning(): Promise<boolean> {
  try {
    if (process.platform === "win32") {
      const { stdout } = await run("tasklist", ["/FI", "IMAGENAME eq Illustrator.exe", "/NH"], { windowsHide: true, timeout: 10_000 });
      return /Illustrator\.exe/i.test(stdout);
    }
    const { stdout } = await run("ps", ["-axo", "comm="], { timeout: 5_000 });
    return /Adobe Illustrator[^/]*\.app\/Contents\/MacOS\//.test(stdout);
  } catch {
    return false;
  }
}

async function findWindows(): Promise<AiInstall | null> {
  try {
    const { stdout } = await run("powershell.exe", [
      "-NoProfile", "-NonInteractive", "-Command",
      "Get-Process Illustrator -ErrorAction SilentlyContinue | Where-Object { $_.Path } | Select-Object -First 1 -ExpandProperty Path",
    ], { windowsHide: true, timeout: 10_000 });
    const exe = stdout.trim();
    if (exe) return { executable: exe, running: true, year: yearOf(exe) };
  } catch { /* fall through */ }
  const base = path.join(process.env.ProgramFiles ?? "C:\\Program Files", "Adobe");
  const exe = newest(base, (d) => path.join(base, d, "Support Files", "Contents", "Windows", "Illustrator.exe"));
  return exe ? { executable: exe, running: false, year: yearOf(exe) } : null;
}

async function findMac(): Promise<AiInstall | null> {
  try {
    const { stdout } = await run("ps", ["-axo", "comm="], { timeout: 5_000 });
    const line = stdout.split("\n").find((l) => /Adobe Illustrator[^/]*\.app\/Contents\/MacOS\//.test(l));
    if (line) {
      const app = line.slice(0, line.indexOf(".app/") + 4);
      return { executable: app, running: true, year: yearOf(app) };
    }
  } catch { /* fall through */ }
  const app = newest("/Applications", (d) => path.join("/Applications", d, `${d}.app`));
  return app ? { executable: app, running: false, year: yearOf(app) } : null;
}

function newest(base: string, exeFor: (dir: string) => string): string | null {
  try {
    const dirs = fs.readdirSync(base).filter((d) => /^Adobe Illustrator/i.test(d)).sort().reverse();
    // Prefer numbered releases over Beta.
    dirs.sort((a, b) => Number(/\(Beta\)/i.test(a)) - Number(/\(Beta\)/i.test(b)));
    for (const d of dirs) {
      const exe = exeFor(d);
      if (fs.existsSync(exe)) return exe;
    }
  } catch { /* no Adobe folder */ }
  return null;
}

/** Start Illustrator (optionally opening a file). Returns at once. */
export async function launchIllustrator(ai: AiInstall, file?: string): Promise<void> {
  if (process.platform === "win32") {
    spawn(ai.executable, file ? [file] : [], { detached: true, stdio: "ignore", windowsHide: false }).unref();
    return;
  }
  if (process.platform === "darwin") {
    await run("open", file ? ["-a", ai.executable, file] : ["-a", ai.executable]);
    return;
  }
  throw new BridgeError(`Illustrator is not available on ${process.platform}.`);
}

// One short-lived process per call. A long-lived COM client crashed Illustrator 31 when
// it was released (seeseal/Illustrator-MCP-Bridge); a fresh process avoids that.
// cscript starts in milliseconds (PowerShell takes 1.5-5 s), so it is the default.
// "Call was rejected by callee" means Illustrator is busy: retry for a while.
const RUNNER_JS = `var job = WScript.Arguments(0), ai = null, i;
for (i = 0; i < 40 && !ai; i++) {
  try { ai = new ActiveXObject("Illustrator.Application"); }
  catch (e) { if (i === 39) { WScript.StdErr.WriteLine("COM: " + e.message); WScript.Quit(2); } WScript.Sleep(250); }
}
for (i = 0; i < 120; i++) {
  try { ai.DoJavaScriptFile(job); WScript.Quit(0); }
  catch (e) {
    var m = e.message + " (0x" + (e.number >>> 0).toString(16) + ")";
    if (/80010001|rejected|busy/i.test(m) && i < 119) { WScript.Sleep(500); continue; }
    WScript.StdErr.WriteLine(m); WScript.Quit(3);
  }
}
`;

const RUNNER_PS = String.raw`
param([string]$Job)
$ErrorActionPreference = 'Stop'
$ai = $null
for ($i = 0; $i -lt 40; $i++) {
  try { $ai = New-Object -ComObject Illustrator.Application; break }
  catch { if ($i -eq 39) { throw }; Start-Sleep -Milliseconds 250 }
}
for ($i = 0; $i -lt 120; $i++) {
  try { [void]$ai.DoJavaScriptFile($Job); break }
  catch {
    $m = $_.Exception.Message
    if ($m -match '0x80010001|rejected|busy' -and $i -lt 119) { Start-Sleep -Milliseconds 500; continue }
    [Console]::Error.WriteLine($m); exit 3
  }
}
`;

/** Set when Windows Script Host turned out to be disabled: use PowerShell from then on. */
let noScriptHost = false;

function ensure(file: string, text: string) {
  if (!fs.existsSync(file) || fs.readFileSync(file, "utf8") !== text) fs.writeFileSync(file, text, "utf8");
}

function launch(cmd: string, args: string[]): { child: ChildProcess; done: Promise<{ code: number | null; stderr: string; spawnError?: string }> } {
  const child = spawn(cmd, args, { windowsHide: true });
  let stderr = "";
  child.stderr?.on("data", (d) => { stderr += String(d); });
  const done = new Promise<{ code: number | null; stderr: string; spawnError?: string }>((resolve) => {
    child.on("error", (e) => resolve({ code: null, stderr, spawnError: e.message }));
    child.on("exit", (code) => resolve({ code, stderr }));
  });
  return { child, done };
}

/**
 * Hand a job file to Illustrator. `done` resolves once the script call returns (or fails
 * to be delivered); the job itself writes its result file. `kill` stops the caller if we
 * stop waiting.
 */
export function deliverJob(ai: AiInstall, jobFile: string, runnerDir: string): { done: Promise<{ error?: string }>; kill: () => void } {
  if (!ai.running) {
    throw new BridgeError("Illustrator is not running.", "Start Illustrator (or call ai_launch), wait until it has finished loading, then try again.");
  }
  let current: ChildProcess;
  let killed = false;
  const kill = () => { killed = true; try { current.kill(); } catch { /* gone */ } };
  if (process.platform === "win32") {
    const js = path.join(runnerDir, "run-job.js"), ps = path.join(runnerDir, "run-job.ps1");
    ensure(js, RUNNER_JS);
    ensure(ps, RUNNER_PS);
    const viaPs = () => launch("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", ps, "-Job", jobFile]);
    const cscript = path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "cscript.exe");
    const first = noScriptHost ? viaPs() : launch(cscript, ["//nologo", js, jobFile]);
    current = first.child;
    const done = first.done.then(async (r) => {
      // Windows Script Host can be switched off by policy: fall back to PowerShell.
      if (!noScriptHost && !killed && (r.spawnError || /Script Host|disabled|blocked by/i.test(r.stderr)) && !/^COM:|0x8/.test(r.stderr)) {
        noScriptHost = true;
        const second = viaPs();
        current = second.child;
        r = await second.done;
      }
      if (r.spawnError) return { error: r.spawnError };
      return r.code ? { error: cleanComError(r.stderr) || `exit code ${r.code}` } : {};
    });
    return { done, kill };
  }
  if (process.platform === "darwin") {
    const esc = (s: string) => s.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
    const l = launch("osascript", ["-e", `tell application id "com.adobe.illustrator" to do javascript file (POSIX file "${esc(jobFile)}")`]);
    current = l.child;
    return { done: l.done.then((r) => (r.spawnError ? { error: r.spawnError } : r.code ? { error: cleanComError(r.stderr) || `exit code ${r.code}` } : {})), kill };
  }
  throw new BridgeError(`Illustrator is not available on ${process.platform}.`);
}

/** COM wraps script errors in long PowerShell text: keep the useful line. */
export function cleanComError(s: string): string {
  const line = s.split(/\r?\n/).map((l) => l.trim()).find((l) => l && !/^(At |\+|CategoryInfo|FullyQualifiedErrorId)/.test(l));
  return (line ?? s.trim()).replace(/^Exception calling "DoJavaScriptFile".*?:\s*/i, "").replace(/^"|"$/g, "");
}
