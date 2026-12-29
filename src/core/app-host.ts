// Finding and starting an app that is driven from outside (COM, AppleScript, command line).
import { execFile, spawn } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { promisify } from "node:util";
import { appEnvironment } from "./app-env.js";
import { BridgeError } from "./errors.js";
import type { FoundApp } from "./script-bridge.js";
import { noteLaunch, processIds } from "./startup.js";

const run = promisify(execFile);

export interface HostSpec {
  label: string;
  /** Environment variable that names the executable. */
  env: string;
  /** Windows image name, e.g. "InDesign.exe". */
  image: string;
  /** Install folders, e.g. /^Adobe InDesign \d/i. */
  folder: RegExp;
  /** Path of the program inside its Windows install folder. */
  winExe: string;
  /** Oldest supported release year. */
  minYear?: number;
}

export interface AppHost {
  find(force?: boolean): Promise<FoundApp | null>;
  launch(app: FoundApp, file?: string): Promise<void>;
}

const yearOf = (p: string) => /(?:^|[\\/])Adobe [A-Za-z ]+? (\d{4}|\(Beta\))/.exec(p)?.[1];

/** The running copy wins, otherwise the newest installed one. */
export function createAppHost(spec: HostSpec): AppHost {
  let cache: { at: number; value: FoundApp | null } | null = null;
  const macRunning = new RegExp(`${spec.label}[^/]*\\.app/Contents/MacOS/`);

  /** Process ids on Windows, the .app on macOS, null when it is not running. */
  async function running(): Promise<string | number[] | null> {
    try {
      if (process.platform === "win32") {
        // A second copy started to pass on a script has no window and may already be gone.
        const pids = await processIds(spec.image);
        return pids.length ? pids : null;
      }
      const { stdout } = await run("ps", ["-axo", "comm="], { timeout: 5_000 });
      const line = stdout.split("\n").find((l) => macRunning.test(l));
      return line ? line.slice(0, line.indexOf(".app/") + 4) : null;
    } catch {
      return null;
    }
  }

  async function look(): Promise<FoundApp | null> {
    const run1 = await running();
    const env = process.env[spec.env];
    if (env) return { executable: env, year: yearOf(env), running: !!run1 };
    if (typeof run1 === "string") return { executable: run1, year: yearOf(run1), running: true };
    if (process.platform === "win32" && run1) {
      try {
        const name = spec.image.replace(/\.exe$/i, "");
        // The path, the process id and the start time, to know whether it can still be loading.
        const { stdout } = await run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command",
          `[Console]::OutputEncoding=[Text.Encoding]::UTF8; Get-Process -Name '${name}' -ErrorAction SilentlyContinue | Where-Object Path | Sort-Object StartTime | Select-Object -First 1 | ForEach-Object { "$($_.Id)|$([DateTimeOffset]::new($_.StartTime).ToUnixTimeMilliseconds())|$($_.Path)" }`,
        ], { windowsHide: true, timeout: 15_000 });
        const [pid, at, exe] = stdout.trim().split("|");
        if (exe) return { executable: exe, year: yearOf(exe), running: true, pid: Number(pid), startedAt: Number(at) };
      } catch { /* fall through */ }
    }
    const base = process.platform === "win32" ? path.join(process.env.ProgramFiles ?? "C:\\Program Files", "Adobe") : "/Applications";
    let dirs: string[] = [];
    try { dirs = fs.readdirSync(base).filter((d) => spec.folder.test(d)).sort((a, b) => Number(/\(Beta\)/i.test(a)) - Number(/\(Beta\)/i.test(b)) || b.localeCompare(a)); } catch { /* none */ }
    for (const d of dirs) {
      if (spec.minYear && Number(/(\d{4})/.exec(d)?.[1] ?? 9999) < spec.minYear) continue;
      const exe = process.platform === "win32" ? path.join(base, d, spec.winExe) : path.join(base, d, `${d}.app`);
      if (fs.existsSync(exe)) return { executable: exe, year: yearOf(exe), running: !!run1 };
    }
    return null;
  }

  return {
    async find(force = false) {
      if (cache && Date.now() - cache.at < 60_000) {
        if (!force || !cache.value) return cache.value;
        // Started or quit since? Then look again: a running copy may be another version.
        const now = await running(), pid = cache.value.pid;
        if (!!now === cache.value.running && (!pid || !Array.isArray(now) || now.includes(pid))) return cache.value;
      }
      const value = await look();
      cache = { at: Date.now(), value };
      return value;
    },
    async launch(app, file) {
      if (process.platform === "win32") {
        noteLaunch({ process: spec.image.replace(/\.exe$/i, ""), mainClass: "", label: spec.label });
        startDetached(app.executable, file ? [file] : []);
      } else if (process.platform === "darwin") {
        await run("open", ["-a", app.executable, ...(file ? [file] : [])]);
      } else throw new BridgeError(`${spec.label} is not available on ${process.platform}.`);
      cache = null;
    },
  };
}

/** Start a program that stays open when this server ends. */
export function startDetached(exe: string, args: string[]) {
  const child = spawn(exe, args, { detached: true, stdio: "ignore", windowsHide: false, cwd: path.dirname(exe), env: appEnvironment() });
  child.on("error", () => { /* the launch tool reports that the app did not appear */ });
  child.unref();
}
