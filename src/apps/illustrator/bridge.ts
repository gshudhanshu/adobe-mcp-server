import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { BridgeError, HostError } from "../../core/errors.js";
import { describeAppDialogs, getAppDialogs, type DialogApp } from "../../core/dialogs.js";
import type { Activity } from "../../core/hub.js";
import { ActivityLog } from "../../core/activity-log.js";
import { appDirs, jsxLiteral, jsxPath, type AppDirs } from "../../core/paths.js";
import { deliverJob, findIllustrator } from "./host.js";
import LIB from "./jsx/lib.jsx";
import OPS from "./jsx/ops.jsx";

declare const __VERSION__: string;

export const AI_WINDOWS: DialogApp = { process: "Illustrator", mainClass: "illustrator", label: "Illustrator" };

export interface RunOptions {
  /** true for jobs that change the document (for messages about undo). */
  write?: boolean;
  timeoutMs?: number;
  label?: string;
}

const DIALOG_CHECK_AFTER_MS = 3_000;
const DIALOG_CHECK_EVERY_MS = 5_000;
const LATE_KEEP_MS = 15 * 60_000;

class DialogBlockedError extends Error {
  constructor(public description: string) { super(description); }
}

/**
 * Runs ExtendScript inside Illustrator. Each call is one job file (library + call +
 * result writer) handed over through COM / AppleScript. One call is one undo step in
 * Illustrator (tested on 29.3). Calls run one at a time.
 */
export class IllustratorBridge {
  private dirs: AppDirs = appDirs("illustrator");
  private queue: Promise<unknown> = Promise.resolve();
  private waiting = 0;
  private current?: { label: string; sentAt: number; startedFile: string; startedAt?: number };
  private late: { label: string; sentAt: number; timedOutAt: number; resultFile: string }[] = [];
  private finishedLate?: { label: string; ok: boolean; secondsAfterTimeout: number; at: number };
  /** What the Adobe MCP panel in Illustrator shows: running command, queue, recent results. */
  readonly panelLog = new ActivityLog("illustrator", typeof __VERSION__ === "string" ? __VERSION__ : "dev");

  constructor() {
    this.sweep();
  }

  get previewsDir(): string {
    return this.dirs.previews;
  }

  /** Call a function from the ops library: AIMCP_OPS[name](args). */
  call<T = unknown>(op: string, args: Record<string, unknown> = {}, opts: RunOptions = {}): Promise<T> {
    return this.run<T>(`return AIMCP_OPS[${jsxLiteral(op)}](args);`, args, { label: op, ...opts });
  }

  /** Run a raw function body; `args` is in scope; `return` a JSON-able value. */
  run<T = unknown>(body: string, args: unknown = {}, opts: RunOptions = {}): Promise<T> {
    this.waiting++;
    this.panelLog.setQueued(this.waiting);
    const next = this.queue.then(() => { this.waiting--; this.panelLog.setQueued(this.waiting); return this.execute<T>(body, args, opts); });
    this.queue = next.catch(() => undefined);
    return next;
  }

  /** What the bridge is waiting on, without asking Illustrator. */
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

  private async execute<T>(body: string, args: unknown, opts: RunOptions): Promise<T> {
    const ai = await findIllustrator(true);
    if (!ai) throw new BridgeError("Illustrator was not found.", "Install Illustrator, or set AI_MCP_EXECUTABLE to Illustrator.exe.");
    if (!ai.running) throw new BridgeError("Illustrator is not running.", "Call ai_launch (or open Illustrator), wait until it has loaded, then try again.");
    // A dialog the user has open blocks scripts: if the job hasn't started after a few
    // seconds, waitForResult checks for one and cancels the job instead of waiting.

    const id = `${Date.now()}-${randomUUID().slice(0, 8)}`;
    const jobFile = path.join(this.dirs.jobs, `${id}.jsx`);
    const resultFile = path.join(this.dirs.results, `${id}.json`);
    const cancelFile = path.join(this.dirs.jobs, `${id}.cancel`);
    const startedFile = path.join(this.dirs.jobs, `${id}.started`);
    const timeoutMs = opts.timeoutMs ?? 60_000;
    fs.writeFileSync(jobFile, "\uFEFF" + buildAiJob(id, body, args, resultFile, cancelFile, startedFile), "utf8");

    const label = opts.label ?? "script";
    const sentAt = Date.now();
    this.current = { label, sentAt, startedFile };
    this.panelLog.begin(label);
    let logged = false;
    const { done, kill } = deliverJob(ai, jobFile, this.dirs.root);
    let deliveryError: string | undefined;
    void done.then((r) => { deliveryError = r.error; });
    try {
      const raw = await this.waitForResult(resultFile, startedFile, timeoutMs, () => deliveryError);
      const res = JSON.parse(raw.replace(/^\uFEFF/, "")) as { ok: boolean; result?: T; error?: { message: string; hint?: string; line?: number } };
      if (!res.ok) {
        const he = new HostError(res.error?.message ?? "Unknown Illustrator error", res.error?.hint, res.error?.line);
        if (opts.write) {
          he.outcome = "not_applied";
          he.hint = (he.hint ? he.hint + " " : "") + "If anything changed before the error, ai_history undo reverts this whole call.";
        }
        throw he;
      }
      this.panelLog.end(label, true, res.result);
      logged = true;
      return res.result as T;
    } catch (e) {
      if (!logged) this.panelLog.end(label, false, undefined, (e as Error).message);
      if (e instanceof TimeoutError && fs.existsSync(startedFile)) {
        this.late.push({ label, sentAt, timedOutAt: Date.now(), resultFile });
        throw new BridgeError(
          `Illustrator started "${label}" but did not finish within ${Math.round(timeoutMs / 1000)}s. It may still be running and finish later.`,
          "Don't repeat it blindly: call ai_status to see what Illustrator is busy with, and check the document before retrying.",
          opts.write ? "unknown" : undefined,
        );
      }
      if (e instanceof TimeoutError || e instanceof DialogBlockedError) {
        try { fs.writeFileSync(cancelFile, "cancelled"); } catch { /* ignore */ }
        kill();
        const dialog = e instanceof DialogBlockedError ? e.description : describeAppDialogs(AI_WINDOWS, await getAppDialogs(AI_WINDOWS));
        throw dialog
          ? new BridgeError(`${dialog} Scripts can't run until it is closed. The command was cancelled and will not run later.`, "Call ai_dialogs to see it (with a screenshot) or close it, or ask the user to click it, then retry.")
          : new BridgeError(`Illustrator did not answer within ${Math.round(timeoutMs / 1000)}s. The command was cancelled and will not run later.`, "Illustrator may be busy (opening a large file, rendering). Check it, then retry.");
      }
      throw e;
    } finally {
      this.current = undefined;
      for (const f of [jobFile, startedFile, cancelFile]) {
        // Keep the job if Illustrator may still pick it up (it skips itself via the cancel file).
        if (f === jobFile && fs.existsSync(cancelFile) && !fs.existsSync(resultFile)) continue;
        if (f === cancelFile && !fs.existsSync(resultFile)) continue;
        try { fs.unlinkSync(f); } catch { /* already gone */ }
      }
      if (fs.existsSync(resultFile) && !this.late.some((l) => l.resultFile === resultFile)) {
        try { fs.unlinkSync(resultFile); } catch { /* ignore */ }
      }
    }
  }

  private async waitForResult(file: string, startedFile: string, timeoutMs: number, deliveryError: () => string | undefined): Promise<string> {
    const deadline = Date.now() + timeoutMs;
    let nextDialogCheck = Date.now() + DIALOG_CHECK_AFTER_MS;
    let delay = 15;
    let failedAt = 0;
    while (Date.now() < deadline) {
      if (fs.existsSync(file)) {
        try { return fs.readFileSync(file, "utf8"); } catch { /* being renamed */ }
      }
      const err = deliveryError();
      if (err) {
        // The COM call failed; give a result file that was written at the same moment a chance.
        if (!failedAt) failedAt = Date.now();
        else if (Date.now() - failedAt > 300) {
          throw new BridgeError(`Illustrator could not run the command: ${err}`, "Check that Illustrator is open and not showing a dialog, then retry.");
        }
      }
      if (Date.now() >= nextDialogCheck && !fs.existsSync(startedFile)) {
        const d = describeAppDialogs(AI_WINDOWS, await getAppDialogs(AI_WINDOWS));
        if (d && !fs.existsSync(startedFile) && !fs.existsSync(file)) throw new DialogBlockedError(d);
        nextDialogCheck = Date.now() + DIALOG_CHECK_EVERY_MS;
      }
      await new Promise((r) => setTimeout(r, delay));
      delay = Math.min(delay * 1.5, 120);
    }
    throw new TimeoutError();
  }

  /** Remove job files left by earlier runs (older than a day). */
  private sweep() {
    const old = Date.now() - 24 * 3600_000;
    for (const dir of [this.dirs.jobs, this.dirs.results, this.dirs.previews]) {
      try {
        for (const f of fs.readdirSync(dir)) {
          const p = path.join(dir, f);
          try { if (fs.statSync(p).mtimeMs < old) fs.unlinkSync(p); } catch { /* ignore */ }
        }
      } catch { /* missing */ }
    }
  }
}

class TimeoutError extends Error {}

/**
 * The job Illustrator runs: skip if cancelled, mark started, switch off alerts, use
 * artboard coordinates, run the call, restore settings, write the result atomically.
 */
export function buildAiJob(id: string, body: string, args: unknown, resultFile: string, cancelFile: string, startedFile: string): string {
  const out = jsxPath(resultFile);
  return `(function () {
if (new File(${jsxLiteral(jsxPath(cancelFile))}).exists) return;
(function () { var s = new File(${jsxLiteral(jsxPath(startedFile))}); s.open("w"); s.write("1"); s.close(); })();
${LIB}
${OPS}
var __res, __t0 = new Date().getTime();
var __ui = app.userInteractionLevel, __cs = app.coordinateSystem;
try { app.userInteractionLevel = UserInteractionLevel.DONTDISPLAYALERTS; } catch (__e0) {}
try { app.coordinateSystem = CoordinateSystem.ARTBOARDCOORDINATESYSTEM; } catch (__e1) {}
try {
  var __val = (function (args) {
${body}
  })(${jsxLiteral(args)});
  __res = { ok: true, result: __val };
} catch (e) {
  __res = { ok: false, error: { message: String((e && e.message) || e), hint: e && e.hint, line: e && e.line } };
}
try { app.coordinateSystem = __cs; } catch (__e2) {}
try { app.userInteractionLevel = __ui; } catch (__e3) {}
__res.id = ${jsxLiteral(id)};
__res.ms = new Date().getTime() - __t0;
var __f = new File(${jsxLiteral(out + ".tmp")});
__f.encoding = "UTF-8";
__f.open("w");
__f.write(AIMCP.stringify(__res));
__f.close();
__f.rename(${jsxLiteral(resultFile.split(/[\\/]/).pop())});
})();
`;
}
