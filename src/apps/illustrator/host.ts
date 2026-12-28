// Finding, starting and talking to Illustrator from outside it.
// Windows: COM (Illustrator.Application.DoJavaScriptFile) from a fresh cscript (JScript)
// process per call, or PowerShell where Windows Script Host is switched off.
// macOS: AppleScript `do javascript file`. No plugin is installed in Illustrator.
import { execFile, spawn } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { promisify } from "node:util";
import { appleQuote, deliverCom } from "../../core/com-job.js";
import { BridgeError } from "../../core/errors.js";
import type { Delivery } from "../../core/script-bridge.js";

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
    spawn(ai.executable, file ? [file] : [], { detached: true, stdio: "ignore", windowsHide: false, cwd: path.dirname(ai.executable) }).unref();
    return;
  }
  if (process.platform === "darwin") {
    await run("open", file ? ["-a", ai.executable, file] : ["-a", ai.executable]);
    return;
  }
  throw new BridgeError(`Illustrator is not available on ${process.platform}.`);
}

/** Run a job file in Illustrator. */
export function deliverJob(_ai: AiInstall, jobFile: string, runnerDir: string, label: string): Delivery {
  return deliverCom({
    label: "Illustrator", progId: "Illustrator.Application",
    js: "ai.DoJavaScriptFile(job)", ps: "$ai.DoJavaScriptFile($Job)",
    appleScript: (f) => `tell application id "com.adobe.illustrator" to do javascript file (POSIX file "${appleQuote(f)}")`,
  }, jobFile, runnerDir, label);
}
