// Handing script files to an app from outside it: COM on Windows (a fresh cscript process per
// call, or PowerShell where Windows Script Host is switched off), AppleScript on macOS.
import { spawn, type ChildProcess } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { BridgeError } from "./errors.js";
import type { Delivery } from "./script-bridge.js";

// One short-lived process per call. A long-lived COM client crashed Illustrator 31 when
// it was released (seeseal/Illustrator-MCP-Bridge); a fresh process avoids that.
// cscript starts in milliseconds (PowerShell takes 1.5-5 s), so it is the default.
// "Call was rejected by callee" means Illustrator is busy: retry for a while.
const runnerJs = (progId: string, call: string) => `var job = WScript.Arguments(0), label = WScript.Arguments(1), ai = null, i;
for (i = 0; i < 40 && !ai; i++) {
  try { ai = new ActiveXObject("${progId}"); }
  catch (e) { if (i === 39) { WScript.StdErr.WriteLine("COM: " + e.message); WScript.Quit(2); } WScript.Sleep(250); }
}
for (i = 0; i < 120; i++) {
  try { ${call}; WScript.Quit(0); }
  catch (e) {
    var m = e.message + " (0x" + (e.number >>> 0).toString(16) + ")";
    if (/80010001|rejected|busy/i.test(m) && i < 119) { WScript.Sleep(500); continue; }
    WScript.StdErr.WriteLine(m); WScript.Quit(3);
  }
}
`;

const runnerPs = (progId: string, call: string) => `
param([string]$Job, [string]$Label)
$ErrorActionPreference = 'Stop'
$ai = $null
for ($i = 0; $i -lt 40; $i++) {
  try { $ai = New-Object -ComObject ${progId}; break }
  catch { if ($i -eq 39) { throw }; Start-Sleep -Milliseconds 250 }
}
for ($i = 0; $i -lt 120; $i++) {
  try { [void]${call}; break }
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

export interface ComTarget {
  label: string;
  /** e.g. "Illustrator.Application". */
  progId: string;
  /** JScript and PowerShell calls; `job` / `$Job` is the file, `label` / `$Label` the command's name, `ai` / `$ai` the app. */
  js: string;
  ps: string;
  /** macOS: AppleScript for this job. */
  appleScript(jobFile: string): string;
}

/**
 * Hand a job file to an app over COM (Windows) or AppleScript (macOS). `done` resolves once
 * the script call returns (or fails to be delivered); the job itself writes its result file.
 * `kill` stops the caller if we stop waiting.
 */
export function deliverCom(target: ComTarget, jobFile: string, runnerDir: string, label: string): Delivery {
  let current: ChildProcess;
  let killed = false;
  const kill = () => { killed = true; try { current.kill(); } catch { /* gone */ } };
  if (process.platform === "win32") {
    const js = path.join(runnerDir, "run-job.js"), ps = path.join(runnerDir, "run-job.ps1");
    ensure(js, runnerJs(target.progId, target.js));
    ensure(ps, runnerPs(target.progId, target.ps));
    const viaPs = () => launch("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", ps, "-Job", jobFile, "-Label", label]);
    const cscript = path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "cscript.exe");
    const first = noScriptHost ? viaPs() : launch(cscript, ["//nologo", js, jobFile, label]);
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
    const l = launch("osascript", ["-e", target.appleScript(jobFile)]);
    current = l.child;
    return { done: l.done.then((r) => (r.spawnError ? { error: r.spawnError } : r.code ? { error: cleanComError(r.stderr) || `exit code ${r.code}` } : {})), kill };
  }
  throw new BridgeError(`${target.label} is not available on ${process.platform}.`);
}

/** Quote text for AppleScript. */
export const appleQuote = (s: string) => s.replace(/\\/g, "\\\\").replace(/"/g, '\\"');

/** COM wraps script errors in long PowerShell text: keep the useful line. */
export function cleanComError(s: string): string {
  const line = s.split(/\r?\n/).map((l) => l.trim()).find((l) => l && !/^(At |\+|CategoryInfo|FullyQualifiedErrorId)/.test(l));
  return (line ?? s.trim()).replace(/^Exception calling "\w+".*?:\s*/i, "").replace(/^"|"$/g, "");
}
