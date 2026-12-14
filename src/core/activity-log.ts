// What a server process is doing for one app, written where that app's panel can read
// it (<bridge root>/<app>/activity-<pid>.json). After Effects and Illustrator commands can
// arrive without passing through their panel (command line / COM), so the panel learns
// about them here. One file per server process: several AI apps may each run a server.
import * as fs from "node:fs";
import * as path from "node:path";
import { appDirs } from "./paths.js";

export type ActivityResult = "verified" | "partial" | "failed" | "ok";

export interface ActivityEntry {
  cmd: string;
  /** When it finished (ms since epoch). */
  at: number;
  ms: number;
  result: ActivityResult;
  error?: string;
}

export interface ActivityFile {
  pid: number;
  version: string;
  /** Last write (ms since epoch). Rewritten every few seconds while a command runs. */
  updated: number;
  running: { cmd: string; since: number } | null;
  queued: number;
  recent: ActivityEntry[];
}

const KEEP = 25;
const BEAT_MS = 4_000;

/** verified / partial / not_applied for a write receipt; undefined for anything else. */
export function outcomeOf(value: unknown): "verified" | "partial" | "not_applied" | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const v = value as { applied?: unknown; failed?: unknown; mismatches?: unknown };
  if (!Array.isArray(v.applied) && !Array.isArray(v.failed) && !Array.isArray(v.mismatches)) return undefined;
  const failed = Array.isArray(v.failed) ? v.failed.length : 0;
  const applied = Array.isArray(v.applied) ? v.applied.length : 0;
  const mismatched = Array.isArray(v.mismatches) ? v.mismatches.length : 0;
  return failed && !applied ? "not_applied" : failed || mismatched ? "partial" : "verified";
}

export function resultOf(ok: boolean, value?: unknown): ActivityResult {
  if (!ok) return "failed";
  const o = outcomeOf(value);
  return o === "not_applied" ? "failed" : o ?? "ok";
}

// A server that was killed (not closed) can't delete its file: remove those of dead processes.
function pruneDead(dir: string) {
  let names: string[] = [];
  try { names = fs.readdirSync(dir); } catch { return; }
  for (const n of names) {
    const m = /^activity-(\d+)\.json(\.tmp)?$/.exec(n);
    if (!m || Number(m[1]) === process.pid) continue;
    try { process.kill(Number(m[1]), 0); continue; } catch (e) { if ((e as NodeJS.ErrnoException).code === "EPERM") continue; }
    try { fs.unlinkSync(path.join(dir, n)); } catch { /* another server got it */ }
  }
}

export class ActivityLog {
  readonly file: string;
  private recent: ActivityEntry[] = [];
  private running: { cmd: string; since: number } | null = null;
  private queued = 0;
  private beat?: NodeJS.Timeout;

  constructor(app: string, private version = "dev", dir = appDirs(app).root) {
    this.file = path.join(dir, `activity-${process.pid}.json`);
    process.once("exit", () => { try { fs.unlinkSync(this.file); } catch { /* gone */ } });
    pruneDead(dir);
    // Written at startup too, so a panel shows "connected" before the first command.
    this.write();
  }

  setQueued(n: number) {
    if (n === this.queued) return;
    this.queued = n;
    this.write();
  }

  begin(cmd: string) {
    this.running = { cmd, since: Date.now() };
    this.write();
    clearInterval(this.beat);
    this.beat = setInterval(() => this.write(), BEAT_MS);
    this.beat.unref?.();
  }

  end(cmd: string, ok: boolean, value?: unknown, error?: string) {
    clearInterval(this.beat);
    const since = this.running?.since ?? Date.now();
    this.running = null;
    this.recent.unshift({ cmd, at: Date.now(), ms: Date.now() - since, result: resultOf(ok, value), ...(error ? { error: error.slice(0, 300) } : {}) });
    this.recent.length = Math.min(this.recent.length, KEEP);
    this.write();
  }

  snapshot(): ActivityFile {
    return { pid: process.pid, version: this.version, updated: Date.now(), running: this.running, queued: this.queued, recent: this.recent };
  }

  private write() {
    const text = JSON.stringify(this.snapshot());
    try {
      const tmp = `${this.file}.tmp`;
      fs.writeFileSync(tmp, text, "utf8");
      fs.renameSync(tmp, this.file);
    } catch {
      // Windows can refuse the rename while a reader (a panel, antivirus) has the file open.
      try { fs.writeFileSync(this.file, text, "utf8"); } catch { /* a status file must never break a tool */ }
    }
  }
}
