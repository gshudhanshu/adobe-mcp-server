import type { Activity } from "../../core/hub.js";
import { ActivityLog } from "../../core/activity-log.js";
import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { BridgeError, HostError } from "../../core/errors.js";
import { appDirs, jsxLiteral, jsxPath, type AppDirs } from "../../core/paths.js";
import { waitForStableFile } from "../../core/image.js";
import { describeStartup, START_WAIT_MS, waitUntilStarted, type Startup } from "../../core/startup.js";
import { AE_WINDOWS, describeDialogs, getDialogs } from "./dialogs.js";
import { findAfterEffects, findHeadlessInstances, sendScriptFile } from "./host.js";
import { backgroundInstalled, userPanelPath } from "./install.js";
import LIB from "./jsx/lib.jsx";
import OPS from "./jsx/ops.jsx";

declare const __VERSION__: string;

export type Transport = "panel" | "cli";

export interface RunOptions {
  /** Name shown in AE's Edit > Undo menu. Omit for read-only jobs (no undo group). */
  undo?: string;
  timeoutMs?: number;
  /** How long to wait for an After Effects that is still starting (on top of timeoutMs). */
  startWaitMs?: number;
  /** Label for the log. */
  label?: string;
  /** Keep the queue locked until AE has finished writing this file (async exports). */
  waitForFile?: string;
  waitForFileTimeoutMs?: number;
}

export interface JobResult<T = unknown> {
  value: T;
  transport: Transport;
  ms: number;
}

const PANEL_FRESH_MS = 3_000;
const PANEL_CLAIM_MS = 1_500;
/** The background runner loads at the end of the start: give it this long before using the command line. */
const RUNNER_LOAD_MS = 10_000;
const JUST_STARTED_S = 120;
const DIALOG_CHECK_AFTER_MS = 5_000;
const DIALOG_CHECK_EVERY_MS = 10_000;

/**
 * Runs ExtendScript inside After Effects.
 *
 * Every call becomes one self-contained job file (library + call + result
 * writer). The job is delivered by the dockable panel when it is open (fast),
 * otherwise through AE's command line (no install needed). Both sides claim a
 * job by renaming its file, so a job can never run twice.
 */
/** How long a timed-out job is reported as possibly still running. */
const LATE_KEEP_MS = 15 * 60_000;

export class AfterEffectsBridge {
  private dirs: AppDirs = appDirs("aftereffects");
  private queue: Promise<unknown> = Promise.resolve();
  private waiting = 0;
  private current?: { label: string; sentAt: number; startedFile: string; startedAt?: number };
  /** Jobs that started, then timed out: AE may still be running them. */
  private late: { label: string; sentAt: number; timedOutAt: number; resultFile: string }[] = [];
  private finishedLate?: { label: string; ok: boolean; secondsAfterTimeout: number; at: number };
  /** What the AdobeMCP panel shows: running command, queue, recent results. */
  readonly panelLog = new ActivityLog("aftereffects", typeof __VERSION__ === "string" ? __VERSION__ : "dev");

  constructor() {
    this.sweep();
  }

  /** Call a function from the AEMCP ops library: AEMCP_OPS[name](args). */
  call<T = unknown>(op: string, args: Record<string, unknown> = {}, opts: RunOptions = {}): Promise<JobResult<T>> {
    return this.run<T>(`return AEMCP_OPS[${jsxLiteral(op)}](args);`, args, { label: op, ...opts });
  }

  /** Run a raw function body. `args` is in scope; `return` a JSON-able value. */
  run<T = unknown>(body: string, args: unknown = {}, opts: RunOptions = {}): Promise<JobResult<T>> {
    // AE runs one script at a time; keep our jobs in order.
    this.waiting++;
    this.panelLog.setQueued(this.waiting);
    const next = this.queue.then(() => { this.waiting--; this.panelLog.setQueued(this.waiting); return this.execute<T>(body, args, opts); });
    this.queue = next.catch(() => undefined);
    return next;
  }

  /** What the bridge is waiting on, without asking After Effects (which may be stuck). */
  activity(): Activity {
    const now = Date.now(), sec = (ms: number) => Math.round(ms / 1000);
    for (const l of [...this.late]) {
      if (!fs.existsSync(l.resultFile) && now - l.timedOutAt < LATE_KEEP_MS) continue;
      this.late.splice(this.late.indexOf(l), 1);
      if (fs.existsSync(l.resultFile)) {
        let ok = false;
        try { ok = !!JSON.parse(fs.readFileSync(l.resultFile, "utf8").replace(/^\uFEFF/, "")).ok; } catch { /* unreadable */ }
        try { fs.unlinkSync(l.resultFile); } catch { /* ignore */ }
        this.finishedLate = { label: l.label, ok, secondsAfterTimeout: sec(now - l.timedOutAt), at: now };
      }
    }
    const c = this.current;
    if (c && !c.startedAt && fs.existsSync(c.startedFile)) c.startedAt = now;
    const fl = this.finishedLate;
    return {
      ...(c ? { running: { cmd: c.label, sentSecondsAgo: sec(now - c.sentAt), started: !!c.startedAt, ...(c.startedAt ? { runningForSeconds: sec(now - c.startedAt) } : {}) } } : {}),
      queued: this.waiting,
      timedOut: this.late.map((l) => ({ cmd: l.label, started: true, timedOutSecondsAgo: sec(now - l.timedOutAt), afterSeconds: sec(l.timedOutAt - l.sentAt) })).reverse(),
      ...(fl && now - fl.at < LATE_KEEP_MS ? { finishedLate: { cmd: fl.label, ok: fl.ok, secondsAfterTimeout: fl.secondsAfterTimeout, secondsAgo: sec(now - fl.at) } } : {}),
    };
  }

  panelStatus(): { alive: boolean; info?: Record<string, unknown> } {
    try {
      const raw = fs.readFileSync(this.dirs.heartbeat, "utf8").replace(/^﻿/, "");
      const info = JSON.parse(raw) as Record<string, unknown>;
      const t = Number(info.t ?? 0);
      return { alive: Date.now() - t < PANEL_FRESH_MS, info };
    } catch {
      return { alive: false };
    }
  }

  get previewsDir(): string {
    return this.dirs.previews;
  }

  /** Wait until After Effects has finished starting, and its background runner is up (see startup.ts). */
  async waitUntilStarted(maxMs: number): Promise<Startup> {
    const s = await waitUntilStarted(AE_WINDOWS, maxMs);
    if (s.state === "ready" && s.age !== undefined && s.age < JUST_STARTED_S && !this.panelStatus().alive && backgroundInstalled()) {
      const end = Date.now() + RUNNER_LOAD_MS;
      while (Date.now() < end && !this.panelStatus().alive) await sleep(250);
    }
    return s;
  }

  private async execute<T>(body: string, args: unknown, opts: RunOptions): Promise<JobResult<T>> {
    const startup = await this.waitUntilStarted(opts.startWaitMs ?? START_WAIT_MS);
    const problem = describeStartup("After Effects", "ae", startup);
    if (problem) throw new BridgeError(problem.message, problem.hint, opts.undo ? "not_applied" : undefined);
    if (startup.state === "notRunning" && !this.panelStatus().alive && !process.env.AE_MCP_EXECUTABLE) {
      throw new BridgeError("After Effects is not running.", "Start After Effects (or call ae_launch) and try again.", opts.undo ? "not_applied" : undefined);
    }
    const id = `${Date.now()}-${randomUUID().slice(0, 8)}`;
    const jobFile = path.join(this.dirs.jobs, `${id}.jsx`);
    const resultFile = path.join(this.dirs.results, `${id}.json`);
    const cancelFile = path.join(this.dirs.jobs, `${id}.cancel`);
    const startedFile = path.join(this.dirs.jobs, `${id}.started`);
    const timeoutMs = opts.timeoutMs ?? 60_000;
    // UTF-8 BOM so AE reads non-ASCII text (names, paths) correctly.
    fs.writeFileSync(jobFile, "\uFEFF" + buildJob(id, body, args, resultFile, opts.undo, cancelFile), "utf8");

    const started = Date.now();
    this.current = { label: opts.label ?? "script", sentAt: started, startedFile };
    this.panelLog.begin(this.current.label);
    let transport: Transport = "cli";
    let delivered = false;
    try {
      transport = await this.deliver(jobFile);
      delivered = true;
      const raw = await this.waitForResult(resultFile, timeoutMs, startedFile);
      const res = JSON.parse(raw.replace(/^\uFEFF/, "")) as {
        ok: boolean; result?: T; error?: { message: string; hint?: string; line?: number };
      };
      if (!res.ok) {
        const he = new HostError(res.error?.message ?? "Unknown After Effects error", res.error?.hint, res.error?.line);
        // The job stopped at an error; earlier steps of the same job may have applied.
        if (opts.undo) {
          he.outcome = "not_applied";
          he.hint = (he.hint ? he.hint + " " : "") + `If part of it did apply, it is one undo step named "${opts.undo}"; check before retrying.`;
        }
        throw he;
      }
      if (opts.waitForFile) await this.waitForOutput(opts.waitForFile, opts.waitForFileTimeoutMs ?? 60_000);
      this.log({ id, label: opts.label, transport, ms: Date.now() - started, ok: true });
      this.panelLog.end(opts.label ?? "script", true, res.result);
      return { value: res.result as T, transport, ms: Date.now() - started };
    } catch (e) {
      let err = e;
      if (e instanceof TimeoutError && fs.existsSync(startedFile)) {
        this.late.push({ label: opts.label ?? "script", sentAt: started, timedOutAt: Date.now(), resultFile });
        err = new BridgeError(
          `After Effects started this command but did not finish within ${Math.round(timeoutMs / 1000)}s. It may still be running (a long render or a dialog it opened) and finish later.`,
          "Don't repeat it blindly: check the project with ae_comp_info / ae_logs or ae_dialogs first." + (opts.undo ? ` If it applied, it is one undo step named "${opts.undo}".` : ""),
          opts.undo ? "unknown" : undefined,
        );
      } else if (e instanceof TimeoutError || e instanceof DialogBlockedError) {
        // AE may still run the job once it is free: tell the job to skip itself.
        try { fs.writeFileSync(cancelFile, "cancelled"); } catch { /* ignore */ }
        const dialog = e instanceof DialogBlockedError ? e.description : describeDialogs(await getDialogs());
        const headless = !dialog && transport === "cli" ? await findHeadlessInstances() : [];
        err = headless.length
          ? new BridgeError(
            `After Effects did not answer within ${Math.round(timeoutMs / 1000)}s. Media Encoder or Premiere is rendering through a hidden After Effects, which can keep scripts from reaching your AE window.`,
            "Open the AdobeMCP panel in After Effects (Window > AdobeMCP.jsx, or File > Scripts > Run Script File... > " + userPanelPath() + ") so commands go straight to your AE window, or wait for the render to finish. The cancelled command will not run later.",
          )
          : dialog
          ? new BridgeError(`${dialog} Scripts can't run until it is closed.`, "Read the dialog text above. Call ae_dialogs with action \"dismiss\" to close it (same as Esc/Cancel), or ask the user to click it, then retry.")
          : new BridgeError(
            `After Effects did not answer within ${Math.round(timeoutMs / 1000)}s.`,
            "AE may be rendering or busy. If it keeps happening, enable Preferences > Scripting & Expressions > \"Allow Scripts to Write Files and Access Network\".",
          );
      }
      const msg = (err as Error).message;
      this.log({ id, label: opts.label, transport, ms: Date.now() - started, ok: false, error: msg });
      this.panelLog.end(opts.label ?? "script", false, undefined, msg);
      throw err;
    } finally {
      this.current = undefined;
      // Leave an undelivered-but-queued CLI job on disk if it timed out: deleting it
      // would make AE show "file not found" later. Old files are swept at startup.
      const remove = [resultFile, `${jobFile}.panel`, startedFile];
      if (!delivered || fs.existsSync(resultFile) || !fs.existsSync(cancelFile)) remove.push(jobFile, `${jobFile}.cli`);
      for (const f of remove) {
        try { fs.unlinkSync(f); } catch { /* already gone */ }
      }
    }
  }

  /**
   * Wait for a result. If AE shows a dialog *before* our job started, the dialog is
   * blocking us: fail fast. If the job already started, the dialog belongs to the
   * job (e.g. an "Open Project" progress window): keep waiting.
   */
  private async waitForResult(file: string, timeoutMs: number, startedFile: string): Promise<string> {
    const deadline = Date.now() + timeoutMs;
    let nextDialogCheck = Date.now() + DIALOG_CHECK_AFTER_MS;
    let delay = 15;
    while (Date.now() < deadline) {
      if (fs.existsSync(file)) return fs.readFileSync(file, "utf8");
      if (Date.now() >= nextDialogCheck && !fs.existsSync(startedFile)) {
        const d = describeDialogs(await getDialogs());
        if (d && !fs.existsSync(startedFile)) {
          if (fs.existsSync(file)) return fs.readFileSync(file, "utf8");
          throw new DialogBlockedError(d);
        }
        nextDialogCheck = Date.now() + DIALOG_CHECK_EVERY_MS;
      }
      await sleep(delay);
      delay = Math.min(delay * 1.5, 150);
    }
    throw new TimeoutError();
  }

  /** Wait for a file AE writes asynchronously (e.g. saveFrameToPng), still holding the queue. */
  private async waitForOutput(file: string, timeoutMs: number): Promise<void> {
    try {
      await waitForStableFile(file, timeoutMs);
    } catch {
      const d = describeDialogs(await getDialogs());
      throw new BridgeError(
        d ? `${d}` : `After Effects did not write ${path.basename(file)}.`,
        d ? "Call ae_dialogs with action \"dismiss\", then retry." : "Check that the folder is writable and the comp renders.",
      );
    }
  }

  private log(entry: Record<string, unknown>) {
    try {
      const file = path.join(this.dirs.root, "jobs.log");
      try { if (fs.statSync(file).size > 1_000_000) fs.renameSync(file, `${file}.1`); } catch { /* new file */ }
      fs.appendFileSync(file, JSON.stringify({ t: new Date().toISOString(), ...entry }) + "\n");
    } catch { /* logging must never break a tool */ }
  }

  /** Last `n` log entries (newest last). */
  readLog(n = 30): unknown[] {
    try {
      const lines = fs.readFileSync(path.join(this.dirs.root, "jobs.log"), "utf8").trim().split("\n");
      return lines.slice(-n).map((l) => JSON.parse(l));
    } catch {
      return [];
    }
  }

  /** Remove job/result leftovers older than an hour. */
  private sweep() {
    const cutoff = Date.now() - 3_600_000;
    for (const dir of [this.dirs.jobs, this.dirs.results, this.dirs.previews]) {
      try {
        for (const f of fs.readdirSync(dir)) {
          const p = path.join(dir, f);
          try { if (fs.statSync(p).mtimeMs < cutoff) fs.unlinkSync(p); } catch { /* ignore */ }
        }
      } catch { /* ignore */ }
    }
  }

  /** Let the panel claim the job; if it doesn't, claim it ourselves and use the CLI. */
  private async deliver(jobFile: string): Promise<Transport> {
    if (this.panelStatus().alive) {
      const deadline = Date.now() + PANEL_CLAIM_MS;
      while (Date.now() < deadline) {
        if (!fs.existsSync(jobFile)) return "panel";
        await sleep(25);
      }
    }
    const claimed = `${jobFile}.cli`;
    try {
      fs.renameSync(jobFile, claimed);
    } catch {
      return "panel"; // the panel won the race
    }
    const ae = await findAfterEffects();
    if (!ae) {
      throw new BridgeError("Could not find After Effects on this computer.", "Set AE_MCP_EXECUTABLE to the path of AfterFX.com (Windows) or the .app (macOS).");
    }
    if (!ae.running) {
      // The process list may be stale; refresh once before giving up.
      const fresh = await findAfterEffects(true);
      await sendScriptFile(fresh ?? ae, claimed);
    } else {
      await sendScriptFile(ae, claimed);
    }
    return "cli";
  }
}

class TimeoutError extends Error {}
class DialogBlockedError extends Error {
  constructor(public description: string) { super(description); }
}

function sleep(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}

/** Build the self-contained ExtendScript job. */
export function buildJob(id: string, body: string, args: unknown, resultFile: string, undo?: string, cancelFile?: string): string {
  const out = jsxPath(resultFile);
  return `(function () {
${cancelFile ? `if (new File(${jsxLiteral(jsxPath(cancelFile))}).exists) return; // timed out on the MCP side
(function () { var s = new File(${jsxLiteral(jsxPath(cancelFile.replace(/\.cancel$/, ".started")))}); s.open("w"); s.write("1"); s.close(); })();` : ""}
${LIB}
${OPS}
var __res, __t0 = new Date().getTime();
${undo ? `app.beginUndoGroup(${jsxLiteral(undo)});` : ""}
try { app.beginSuppressDialogs(); } catch (__e0) {}
try {
  var __val = (function (args) {
${body}
  })(${jsxLiteral(args)});
  __res = { ok: true, result: __val };
} catch (e) {
  __res = { ok: false, error: { message: String((e && e.message) || e), hint: e && e.hint, line: e && !e.ours ? e.line : undefined } };
}
try { app.endSuppressDialogs(false); } catch (__e1) {}
${undo ? "try { app.endUndoGroup(); } catch (__e2) {}" : ""}
__res.id = ${jsxLiteral(id)};
__res.ms = new Date().getTime() - __t0;
var __f = new File(${jsxLiteral(out + ".tmp")});
__f.encoding = "UTF-8";
__f.open("w");
__f.write(AEMCP.stringify(__res));
__f.close();
__f.rename(${jsxLiteral(resultFile.split(/[\\/]/).pop())});
})();
`;
}
