import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { ActivityLog } from "./activity-log.js";
import { describeAppDialogs, getAppDialogs, type DialogApp } from "./dialogs.js";
import { BridgeError, HostError } from "./errors.js";
import type { Activity } from "./hub.js";
import { appDirs, jsxLiteral, jsxPath, type AppDirs } from "./paths.js";
import { describeStartup, launchedRecently, START_WAIT_MS, waitUntilStarted, type Startup } from "./startup.js";

declare const __VERSION__: string;

export interface RunOptions {
  /** true for jobs that change the document (for messages about undo). */
  write?: boolean;
  timeoutMs?: number;
  label?: string;
  /** How long to wait for an app that is still starting (on top of timeoutMs). */
  startWaitMs?: number;
}

const DIALOG_CHECK_AFTER_MS = 3_000;
const DIALOG_CHECK_EVERY_MS = 5_000;
const ALIVE_CHECK_EVERY_MS = 4_000;
const LATE_KEEP_MS = 15 * 60_000;

class AppGoneError extends Error {}

class DialogBlockedError extends Error {
  constructor(public description: string) { super(description); }
}

export interface FoundApp { executable: string; year?: string; running: boolean; pid?: number; startedAt?: number }
/** cleanup: remove anything deliver left next to the job file, once the call is over. */
export interface Delivery { done: Promise<{ error?: string }>; kill: () => void; cleanup?: () => void }

/** What a ScriptBridge needs to know about one app. */
export interface ScriptApp<F extends FoundApp = FoundApp> {
  /** Folder name for its jobs, e.g. "illustrator". */
  key: string;
  /** Name in messages, e.g. "Illustrator". */
  label: string;
  /** Tool prefix, e.g. "ai" (ai_status, ai_launch, ai_dialogs). */
  prefix: string;
  windows: DialogApp;
  /** Environment variable naming the executable. */
  env: string;
  /** Added to an error from a call that changes things. */
  undoHint: string;
  find(force?: boolean): Promise<F | null>;
  deliver(app: F, jobFile: string, runnerDir: string, label: string): Delivery;
  /** Names the running copy when it shows a sign of life by itself. A copy that has answered once needs no more checks. */
  alive?(): string | undefined;
  /** That sign of life only appears once the app can run scripts, so there is no need to check that it has started. */
  aliveIsReady?: boolean;
  /** Extension of the job files. Default .jsx; Animate runs .jsfl. */
  jobExt?: string;
  buildJob(id: string, body: string, args: unknown, resultFile: string, cancelFile: string, startedFile: string): string;
}

/**
 * Runs ExtendScript inside an app that takes script files from outside (COM, AppleScript
 * or its command line). Each call is one job file (library + call + result writer).
 * Calls run one at a time.
 */
export class ScriptBridge<F extends FoundApp = FoundApp> {
  private dirs: AppDirs;
  private queue: Promise<unknown> = Promise.resolve();
  private waiting = 0;
  private answered?: string;
  private current?: { label: string; sentAt: number; startedFile: string; startedAt?: number };
  private late: { label: string; sentAt: number; timedOutAt: number; resultFile: string }[] = [];
  private finishedLate?: { label: string; ok: boolean; secondsAfterTimeout: number; at: number };
  /** What the app's Adobe MCP panel shows: running command, queue, recent results. */
  readonly panelLog: ActivityLog;

  constructor(private readonly app: ScriptApp<F>) {
    this.dirs = appDirs(app.key);
    this.panelLog = new ActivityLog(app.key, typeof __VERSION__ === "string" ? __VERSION__ : "dev");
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

  /** What the bridge is waiting on, without asking the app. */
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

  /** Wait until the app has finished starting (see startup.ts). */
  async waitUntilStarted(maxMs: number): Promise<Startup> {
    const found = await this.app.find(true);
    if (!found) return { state: "notRunning" };
    if (!found.running && !launchedRecently(this.app.windows)) return { state: "notRunning" };
    return await waitUntilStarted(this.app.windows, maxMs, found);
  }

  private async execute<T>(body: string, args: unknown, opts: RunOptions): Promise<T> {
    const { label: name, prefix } = this.app;
    const alive = this.app.alive?.(), t0 = Date.now();
    if (!alive || (alive !== this.answered && !this.app.aliveIsReady)) {
      const startup = await this.waitUntilStarted(opts.startWaitMs ?? START_WAIT_MS);
      const problem = describeStartup(name, prefix, startup);
      if (problem) throw new BridgeError(problem.message, problem.hint, opts.write ? "not_applied" : undefined);
    }
    let found = await this.app.find(Date.now() - t0 > 1_500); // looked just now, unless it had to wait
    if (found && !found.running) found = await this.app.find(true);
    if (!found) throw new BridgeError(`${name} was not found.`, `Install ${name}, or set ${this.app.env} to its executable.`);
    if (!found.running) throw new BridgeError(`${name} is not running.`, `Call ${prefix}_launch (or open ${name}), then try again.`);
    // A dialog the user has open blocks scripts: if the job hasn't started after a few
    // seconds, waitForResult checks for one and cancels the job instead of waiting.

    const id = `${Date.now()}-${randomUUID().slice(0, 8)}`;
    const jobFile = path.join(this.dirs.jobs, `${id}${this.app.jobExt ?? ".jsx"}`);
    const resultFile = path.join(this.dirs.results, `${id}.json`);
    const cancelFile = path.join(this.dirs.jobs, `${id}.cancel`);
    const startedFile = path.join(this.dirs.jobs, `${id}.started`);
    const timeoutMs = opts.timeoutMs ?? 60_000;
    // Written under another name first: an app that watches the folder must not see half a file.
    fs.writeFileSync(`${jobFile}.tmp`, "\uFEFF" + this.app.buildJob(id, body, args, resultFile, cancelFile, startedFile), "utf8");
    fs.renameSync(`${jobFile}.tmp`, jobFile);

    const label = opts.label ?? "script";
    const sentAt = Date.now();
    this.current = { label, sentAt, startedFile };
    this.panelLog.begin(label);
    let logged = false;
    const { done, kill, cleanup } = this.app.deliver(found, jobFile, this.dirs.root, label);
    let deliveryError: string | undefined;
    void done.then((r) => { deliveryError = r.error; });
    try {
      const raw = await this.waitForResult(resultFile, startedFile, timeoutMs, () => deliveryError);
      const res = JSON.parse(raw.replace(/^\uFEFF/, "")) as { ok: boolean; result?: T; error?: { message: string; hint?: string; line?: number; ours?: boolean } };
      if (!res.ok) {
        const he = new HostError(res.error?.message ?? `Unknown ${name} error`, res.error?.hint, res.error?.line);
        if (opts.write) {
          he.outcome = "not_applied";
          // A refusal of ours says what to do by itself; most come before anything was changed.
          if (!res.error?.ours) he.hint = (he.hint ? he.hint + " " : "") + this.app.undoHint;
        }
        throw he;
      }
      this.answered = this.app.alive?.();
      this.panelLog.end(label, true, res.result);
      logged = true;
      return res.result as T;
    } catch (e) {
      if (!logged) this.panelLog.end(label, false, undefined, (e as Error).message);
      if (e instanceof AppGoneError) {
        this.answered = undefined;
        throw new BridgeError(
          `${name} closed while it ran "${label}". It crashed, or someone quit it.`,
          `Unsaved changes are gone unless ${name} offers to recover them. Open it with ${prefix}_launch, look at what was saved, and don't repeat the same command unchanged.`,
          opts.write ? "unknown" : undefined,
        );
      }
      if (e instanceof TimeoutError && fs.existsSync(startedFile)) {
        this.late.push({ label, sentAt, timedOutAt: Date.now(), resultFile });
        throw new BridgeError(
          `${name} started "${label}" but did not finish within ${Math.round(timeoutMs / 1000)}s. It may still be running and finish later.`,
          `Don't repeat it blindly: call ${prefix}_status to see what ${name} is busy with, and check the document before retrying.`,
          opts.write ? "unknown" : undefined,
        );
      }
      if (e instanceof TimeoutError || e instanceof DialogBlockedError) {
        try { fs.writeFileSync(cancelFile, "cancelled"); } catch { /* ignore */ }
        kill();
        const dialog = e instanceof DialogBlockedError ? e.description : describeAppDialogs(this.app.windows, await getAppDialogs(this.app.windows));
        throw dialog
          ? new BridgeError(`${dialog} Scripts can't run until it is closed. The command was cancelled and will not run later.`, `Call ${prefix}_dialogs to see it (with a screenshot) or close it, or ask the user to click it, then retry.`)
          : new BridgeError(`${name} did not answer within ${Math.round(timeoutMs / 1000)}s. The command was cancelled and will not run later.`, `${name} may be busy (opening a large file, rendering). Check it, then retry.`);
      }
      throw e;
    } finally {
      this.current = undefined;
      cleanup?.();
      for (const f of [jobFile, startedFile, cancelFile]) {
        // Keep the job if the app may still pick it up (it skips itself via the cancel file).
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
    let nextAliveCheck = Date.now() + ALIVE_CHECK_EVERY_MS;
    let delay = 15;
    let failedAt = 0;
    while (Date.now() < deadline) {
      if (fs.existsSync(file)) {
        try {
          const text = fs.readFileSync(file, "utf8");
          // An app that cannot rename files (Animate) copies the result into place: wait for all of it.
          if (/\}\s*$/.test(text)) { JSON.parse(text.replace(/^\uFEFF/, "")); return text; }
        } catch (e) {
          if (e instanceof SyntaxError && Date.now() - fs.statSync(file).mtimeMs > 2_000) return fs.readFileSync(file, "utf8");
        }
      }
      const err = deliveryError();
      if (err) {
        // The COM call failed; give a result file that was written at the same moment a chance.
        if (!failedAt) failedAt = Date.now();
        else if (Date.now() - failedAt > 300) {
          throw new BridgeError(`${this.app.label} could not run the command: ${err}`, `Check that ${this.app.label} is open and not showing a dialog, then retry.`);
        }
      }
      if (Date.now() >= nextDialogCheck && !fs.existsSync(startedFile)) {
        const d = describeAppDialogs(this.app.windows, await getAppDialogs(this.app.windows));
        if (d && !fs.existsSync(startedFile) && !fs.existsSync(file)) throw new DialogBlockedError(d);
        nextDialogCheck = Date.now() + DIALOG_CHECK_EVERY_MS;
      }
      if (Date.now() >= nextAliveCheck) {
        const app = await this.app.find(true).catch(() => null);
        if (app && !app.running && !fs.existsSync(file)) throw new AppGoneError();
        nextAliveCheck = Date.now() + ALIVE_CHECK_EVERY_MS;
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
 * The script file an app runs: skip if cancelled, mark started, prepare (e.g. switch off
 * alerts), run the call, restore settings, write the result atomically.
 */
export function buildScriptJob(
  parts: { library: string; before?: string; after?: string },
  id: string, body: string, args: unknown, resultFile: string, cancelFile: string, startedFile: string,
): string {
  const out = jsxPath(resultFile);
  return `(function () {
if (new File(${jsxLiteral(jsxPath(cancelFile))}).exists) return;
(function () { var s = new File(${jsxLiteral(jsxPath(startedFile))}); s.open("w"); s.write("1"); s.close(); })();
${parts.library}
var __res, __t0 = new Date().getTime();
${parts.before ?? ""}
try {
  var __val = (function (args) {
${body}
  })(${jsxLiteral(args)});
  __res = { ok: true, result: __val };
} catch (e) {
  __res = { ok: false, error: { message: String((e && e.message) || e), hint: e && e.hint, line: e && !e.ours ? e.line : undefined, ours: e && e.ours } };
}
${parts.after ?? ""}
__res.id = ${jsxLiteral(id)};
__res.ms = new Date().getTime() - __t0;
// An error out here would open an alert in the app and block it.
var __text;
try { __text = AIMCP.stringify(__res); }
catch (__e4) { __text = '{"id":' + ${jsxLiteral(jsxLiteral(id))} + ',"ok":false,"error":{"message":"The script ran, but its result could not be read. Return plain values."}}'; }
var __f = new File(${jsxLiteral(out + ".tmp")});
__f.encoding = "UTF-8";
__f.open("w");
__f.write(__text);
__f.close();
__f.rename(${jsxLiteral(resultFile.split(/[\\/]/).pop())});
})();
`;
}
