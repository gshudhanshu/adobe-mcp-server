import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { appEnvironment } from "../../core/app-env.js";
import { createAppHost } from "../../core/app-host.js";
import type { DialogApp } from "../../core/dialogs.js";
import { ScriptBridge, type Delivery, type FoundApp } from "../../core/script-bridge.js";
import { appDirs, jsxLiteral } from "../../core/paths.js";
import { runnerInstalled } from "./install.js";
import BASE from "../../core/jsx/base.jsx";
import OPS from "./jsx/ops.jsx";

export const AN_WINDOWS: DialogApp = { process: "Animate", mainClass: "Adobe Animate*", startup: true, label: "Animate" };

export const animateHost = createAppHost({
  label: "Animate", env: "AN_MCP_EXECUTABLE", image: "Animate.exe", folder: /^Adobe Animate( CC)? \d/i, winExe: "Animate.exe",
});

const RUNNER_FRESH_MS = 3_000;
/** The runner looks for jobs many times a second; if a job is still there after this, it is gone. */
const RUNNER_CLAIM_MS = 1_500;
/** How long an installed runner may need to load after Animate's window is ready, and when that can still be the case. */
const RUNNER_LOAD_MS = 15_000;
const JUST_STARTED_MS = 2 * 60_000;
/** Process ids of the Animate whose runner did not come: Animate sometimes starts without its extensions. */
const withoutRunner = new Set<number | undefined>();

export interface RunnerState { alive: boolean; version?: string; id?: string }

/** The hidden extension inside Animate writes runner.json every second. */
export function runnerState(runnerDir: string, now = Date.now()): RunnerState {
  try {
    const file = path.join(runnerDir, "runner.json");
    const r = JSON.parse(fs.readFileSync(file, "utf8")) as { t: number; version?: string; id?: string };
    return { alive: now - Math.max(r.t, fs.statSync(file).mtimeMs) < RUNNER_FRESH_MS, version: r.version, id: r.id };
  } catch { return { alive: false }; }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const gone = async (file: string, ms: number) => {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(20)) if (!fs.existsSync(file)) return true;
  return !fs.existsSync(file);
};

/** Starting Animate again with a .jsfl file passes the file to the copy that is open. Animate comes to the front. */
function runFromCommandLine(app: FoundApp, file: string): { done: Promise<{ error?: string }>; kill(): void } {
  const [cmd, args] = process.platform === "win32"
    ? [app.executable, [file, "-AlwaysRunJSFL"]]
    : ["open", ["-g", "-a", app.executable, file]];
  const child = spawn(cmd, args, { stdio: "ignore", windowsHide: true, cwd: process.platform === "win32" ? path.dirname(app.executable) : undefined, env: appEnvironment() });
  const done = new Promise<{ error?: string }>((resolve) => {
    child.on("error", (e) => resolve({ error: e.message }));
    child.on("exit", () => resolve({}));
  });
  return { done, kill: () => { try { child.kill(); } catch { /* gone */ } } };
}

/** Leave the job for the runner inside Animate if there is one, else use the command line. */
export function deliver(app: FoundApp, jobFile: string, runnerDir: string): Delivery {
  let stopped = false, stop: () => void = () => undefined;
  const cli = jobFile.replace(/\.jsfl$/, ".cli.jsfl"); // a name the runner leaves alone
  const work = async (): Promise<{ error?: string }> => {
    if (!runnerState(runnerDir).alive && runnerInstalled() && !withoutRunner.has(app.pid) && Date.now() - (app.startedAt ?? Date.now()) < JUST_STARTED_MS) {
      for (const end = Date.now() + RUNNER_LOAD_MS; !runnerState(runnerDir).alive && Date.now() < end && !stopped;) await sleep(100);
      if (!runnerState(runnerDir).alive) withoutRunner.add(app.pid);
    }
    if (runnerState(runnerDir).alive && await gone(jobFile, RUNNER_CLAIM_MS)) return {};
    if (stopped) return {};
    try { fs.renameSync(jobFile, cli); } catch { return {}; } // taken in the last moment
    const c = runFromCommandLine(app, cli);
    stop = c.kill;
    return await c.done;
  };
  return { done: work(), kill: () => { stopped = true; stop(); }, cleanup: () => { try { fs.unlinkSync(cli); } catch { /* not made, or gone */ } } };
}

/**
 * JSFL has no File object and no JSON. The body is compiled inside try, because a syntax
 * error in the file itself would open an alert in Animate instead of coming back here.
 */
export function buildJsflJob(library: string, id: string, body: string, args: unknown, resultFile: string, cancelFile: string, startedFile: string): string {
  const uri = (f: string) => `FLfile.platformPathToURI(${jsxLiteral(f)})`;
  const ascii = (s: string) => s.replace(/[\u007f-\uffff]/g, (c) => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"));
  return `(function () {
if (FLfile.exists(${ascii(uri(cancelFile))})) return;
FLfile.write(${ascii(uri(startedFile))}, "1");
try { fl.showIdleMessage(false); } catch (e0) {}
var __alerts = fl.suppressAlerts;
fl.suppressAlerts = true; // else a question from Animate would stop the script
${library}
var __res, __t0 = new Date().getTime(), __line = 1e9;
try {
  try { throw new Error(); } catch (e2) { __line = e2.lineNumber + 1; } // the script starts one line further down
  var __fn = eval(${ascii(jsxLiteral(`(function (args) {\n${body}\n})`))});
  __res = { ok: true, result: __fn(${ascii(jsxLiteral(args))}) };
} catch (e) {
  __res = { ok: false, error: { message: String((e && e.message) || e), hint: e && e.hint, line: !e || e.ours ? undefined : (e.lineNumber > __line ? e.lineNumber - __line : e.lineNumber), ours: e && e.ours } };
}
fl.suppressAlerts = __alerts;
__res.id = ${jsxLiteral(id)};
__res.ms = new Date().getTime() - __t0;
var __text;
try { __text = AIMCP.stringify(__res); }
catch (e1) { __text = '{"ok":false,"error":{"message":"The script ran, but its result could not be read. Return plain values."}}'; }
var __out = ${ascii(uri(resultFile))};
FLfile.write(__out + ".tmp", __text);
FLfile.copy(__out + ".tmp", __out);
FLfile.remove(__out + ".tmp");
})();
`;
}

export class AnimateBridge extends ScriptBridge {
  constructor() {
    super({
      key: "animate", label: "Animate", prefix: "an", windows: AN_WINDOWS, env: "AN_MCP_EXECUTABLE", jobExt: ".jsfl",
      undoHint: "Look at the timeline with an_timeline before retrying: some of the change may have been made.",
      find: animateHost.find, deliver,
      alive: () => { const r = runnerState(appDirs("animate").root); return r.alive ? r.id : undefined; },
      buildJob: (id, body, args, result, cancel, started) => buildJsflJob(`${BASE}\n${OPS}`, id, body, args, result, cancel, started),
    });
  }
}
