// Finding and starting an app that is driven from outside (COM, AppleScript, command line).
import { execFile, spawn } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { promisify } from "node:util";
import { BridgeError } from "./errors.js";
import type { FoundApp } from "./script-bridge.js";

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

const yearOf = (p: string) => /(?:^|[\\/])Adobe [A-Za-z ]+? (\d{4})/.exec(p)?.[1];

/** The running copy wins, otherwise the newest installed one. */
export function createAppHost(spec: HostSpec): AppHost {
  let cache: { at: number; value: FoundApp | null } | null = null;
  const macRunning = new RegExp(`${spec.label}[^/]*\\.app/Contents/MacOS/`);

  async function running(): Promise<string | true | null> {
    try {
      if (process.platform === "win32") {
        // A second copy started to pass on a script has no window and may already be gone.
        const { stdout } = await run("tasklist", ["/FI", `IMAGENAME eq ${spec.image}`, "/NH", "/FO", "CSV"], { windowsHide: true, timeout: 10_000 });
        return stdout.toLowerCase().includes(`"${spec.image.toLowerCase()}"`) ? true : null;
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
        const { stdout } = await run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command",
          `[Console]::OutputEncoding=[Text.Encoding]::UTF8; Get-Process -Name '${name}' -ErrorAction SilentlyContinue | Where-Object Path | Sort-Object StartTime | Select-Object -First 1 -ExpandProperty Path`,
        ], { windowsHide: true, timeout: 15_000 });
        const exe = stdout.trim();
        if (exe) return { executable: exe, year: yearOf(exe), running: true };
      } catch { /* fall through */ }
    }
    const base = process.platform === "win32" ? path.join(process.env.ProgramFiles ?? "C:\\Program Files", "Adobe") : "/Applications";
    let dirs: string[] = [];
    try { dirs = fs.readdirSync(base).filter((d) => spec.folder.test(d)).sort().reverse(); } catch { /* none */ }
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
        if (!!(await running()) === cache.value.running) return cache.value;
      }
      const value = await look();
      cache = { at: Date.now(), value };
      return value;
    },
    async launch(app, file) {
      if (process.platform === "win32") {
        spawn(app.executable, file ? [file] : [], { detached: true, stdio: "ignore", cwd: path.dirname(app.executable) }).unref();
      } else if (process.platform === "darwin") {
        await run("open", ["-a", app.executable, ...(file ? [file] : [])]);
      } else throw new BridgeError(`${spec.label} is not available on ${process.platform}.`);
      cache = null;
    },
  };
}
