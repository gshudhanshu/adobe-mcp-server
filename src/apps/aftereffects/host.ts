import { execFile } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { promisify } from "node:util";
import { startDetached } from "../../core/app-host.js";
import { BridgeError } from "../../core/errors.js";
import { noteLaunch } from "../../core/startup.js";
import { AE_WINDOWS } from "./dialogs.js";

const run = promisify(execFile);

export interface AeInstall {
  /** Windows: AfterFX.com/.exe. macOS: the .app bundle. */
  executable: string;
  /** e.g. "2027" when it can be read from the folder name. */
  year?: string;
  running: boolean;
}

let cache: { at: number; value: AeInstall | null } | null = null;

/** Locate the After Effects instance to talk to (the running one wins). */
export async function findAfterEffects(force = false): Promise<AeInstall | null> {
  if (!force && cache && Date.now() - cache.at < 15_000) return cache.value;
  let value: AeInstall | null = null;
  if (process.env.AE_MCP_EXECUTABLE) {
    value = { executable: process.env.AE_MCP_EXECUTABLE, running: true, year: yearOf(process.env.AE_MCP_EXECUTABLE) };
  } else if (process.platform === "win32") {
    value = await findWindows();
  } else if (process.platform === "darwin") {
    value = await findMac();
  }
  cache = { at: Date.now(), value };
  return value;
}

function yearOf(p: string): string | undefined {
  return /After Effects (\d{4}|\(Beta\))/i.exec(p)?.[1];
}

async function findWindows(): Promise<AeInstall | null> {
  try {
    const { stdout } = await run("powershell.exe", [
      "-NoProfile", "-NonInteractive", "-Command",
      "Get-Process AfterFX -ErrorAction SilentlyContinue | Where-Object { $_.Path } | Sort-Object StartTime | Select-Object -First 1 -ExpandProperty Path",
    ], { windowsHide: true, timeout: 10_000 });
    const exe = stdout.trim();
    if (exe) {
      const com = exe.replace(/AfterFX\.exe$/i, "AfterFX.com");
      return { executable: fs.existsSync(com) ? com : exe, running: true, year: yearOf(exe) };
    }
  } catch { /* fall through to installed copies */ }
  const base = path.join(process.env.ProgramFiles ?? "C:\\Program Files", "Adobe");
  const installed = listInstalled(base, (d) => path.join(base, d, "Support Files", "AfterFX.com"));
  return installed ? { executable: installed, running: false, year: yearOf(installed) } : null;
}

async function findMac(): Promise<AeInstall | null> {
  try {
    const { stdout } = await run("ps", ["-axo", "comm="], { timeout: 5_000 });
    const line = stdout.split("\n").find((l) => /Adobe After Effects[^/]*\.app\/Contents\/MacOS\//.test(l));
    if (line) {
      const app = line.slice(0, line.indexOf(".app/") + 4);
      return { executable: app, running: true, year: yearOf(app) };
    }
  } catch { /* ignore */ }
  const installed = listInstalled("/Applications", (d) => {
    const appName = fs.existsSync(path.join("/Applications", d)) ? fs.readdirSync(path.join("/Applications", d)).find((f) => /^Adobe After Effects.*\.app$/.test(f)) : undefined;
    return appName ? path.join("/Applications", d, appName) : "";
  });
  return installed ? { executable: installed, running: false, year: yearOf(installed) } : null;
}

/** Newest "Adobe After Effects <year>" folder whose target file exists. */
function listInstalled(base: string, target: (dir: string) => string): string | null {
  if (!fs.existsSync(base)) return null;
  const dirs = fs.readdirSync(base).filter((d) => /^Adobe After Effects/i.test(d)).sort().reverse();
  for (const d of dirs) {
    const t = target(d);
    if (t && fs.existsSync(t)) return t;
  }
  return null;
}

/**
 * Windows: hidden After Effects instances started by Dynamic Link (Media Encoder /
 * Premiere rendering an AE comp) run as `AfterFX.exe -m`. While one is running,
 * `AfterFX -r` may hand scripts to it instead of the visible AE window.
 */
export async function findHeadlessInstances(): Promise<number[]> {
  if (process.platform !== "win32") return [];
  try {
    const { stdout } = await run("powershell.exe", [
      "-NoProfile", "-NonInteractive", "-Command",
      "Get-CimInstance Win32_Process -Filter \"Name='AfterFX.exe'\" | Where-Object { $_.CommandLine -match '\\s-m(\\s|$)' } | ForEach-Object { $_.ProcessId }",
    ], { windowsHide: true, timeout: 15_000 });
    return stdout.split(/\s+/).filter(Boolean).map(Number);
  } catch {
    return [];
  }
}

/**
 * Hand a script file to the running After Effects. Returns once AE has
 * accepted it; the script itself runs asynchronously inside AE.
 */
export async function sendScriptFile(ae: AeInstall, scriptPath: string): Promise<void> {
  if (!ae.running) {
    throw new BridgeError(
      "After Effects is not running.",
      "Start After Effects (or call ae_launch) and try again.",
    );
  }
  if (process.platform === "win32") {
    await run(ae.executable, ["-r", scriptPath], { windowsHide: true, timeout: 30_000 });
    return;
  }
  if (process.platform === "darwin") {
    const esc = (s: string) => s.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
    await run("osascript", ["-e", `tell application "${esc(ae.executable)}" to DoScriptFile "${esc(scriptPath)}"`], { timeout: 30_000 });
    return;
  }
  throw new BridgeError(`After Effects is not available on ${process.platform}.`);
}

/** Start After Effects (optionally opening a project). */
export async function launchAfterEffects(ae: AeInstall, projectPath?: string): Promise<void> {
  if (process.platform === "win32") {
    const exe = ae.executable.replace(/AfterFX\.com$/i, "AfterFX.exe");
    noteLaunch(AE_WINDOWS);
    startDetached(exe, projectPath ? [projectPath] : []);
    return;
  }
  if (process.platform === "darwin") {
    await run("open", projectPath ? ["-a", ae.executable, projectPath] : ["-a", ae.executable]);
    return;
  }
  throw new BridgeError(`After Effects is not available on ${process.platform}.`);
}
