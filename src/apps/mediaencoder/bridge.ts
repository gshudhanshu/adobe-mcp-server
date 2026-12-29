import * as fs from "node:fs";
import * as path from "node:path";
import { createAppHost } from "../../core/app-host.js";
import type { DialogApp } from "../../core/dialogs.js";
import { BridgeError } from "../../core/errors.js";
import type { Hub } from "../../core/hub.js";
import BASE from "../../core/jsx/base.jsx";
import { appDirs } from "../../core/paths.js";
import { buildScriptJob, ScriptBridge, type FoundApp, type RunOptions } from "../../core/script-bridge.js";
import { describeStartup, launchedRecently, START_WAIT_MS } from "../../core/startup.js";
import { betaInstalled, runnerInstalled } from "./install.js";
import OPS from "./jsx/ops.jsx";

export const ME_WINDOWS: DialogApp = { process: "Adobe Media Encoder", mainClass: "Adobe Media Encoder*", startup: true, label: "Media Encoder" };

export const mediaEncoderHost = createAppHost({
  label: "Media Encoder", env: "ME_MCP_EXECUTABLE", image: "Adobe Media Encoder.exe", folder: /^Adobe Media Encoder/i, winExe: "Adobe Media Encoder.exe",
});

/** How to set up the background runner, in one line. */
export const RUNNER_HOWTO = "Run: npx -y adobe-mcp-server@latest install mediaencoder, then restart Media Encoder when nothing is rendering.";
const FRESH_MS = 5_000;
/** After Media Encoder has loaded, its extensions can take this much longer. */
const RUNNER_LOAD_MS = 30_000;

export interface Beat { t: number; session: number; version: string }

/** The runner's last sign of life. It writes one every second, except while Media Encoder is busy. */
export function readBeat(root = appDirs("mediaencoder").root): Beat | null {
  try { return JSON.parse(fs.readFileSync(path.join(root, "runner.json"), "utf8").replace(/^\uFEFF/, "")) as Beat; } catch { return null; }
}
/** The runner belongs to the copy that is open now: a fresh sign of life, or it started after that copy did. */
export function beatIsCurrent(b: Beat | null, app: { running: boolean; startedAt?: number } | null, now = Date.now()): boolean {
  if (!b) return false;
  if (now - b.t < FRESH_MS) return true;
  return !!app?.running && !!app.startedAt && b.session >= app.startedAt;
}

/**
 * Commands for the release version of Media Encoder, which has no plugin panels. A small runner
 * inside Media Encoder watches the jobs folder, so a call only has to leave its file there.
 */
export class MediaEncoderBridge extends ScriptBridge {
  constructor() {
    super({
      key: "mediaencoder", label: "Media Encoder", prefix: "me", windows: ME_WINDOWS, env: "ME_MCP_EXECUTABLE",
      undoHint: "Check the queue with me_jobs before retrying.",
      find: mediaEncoderHost.find,
      deliver: () => ({ done: new Promise(() => { /* the runner picks the file up */ }), kill: () => { /* nothing to stop */ } }),
      alive: () => { const b = readBeat(); return b && Date.now() - b.t < FRESH_MS ? String(b.session) : undefined; },
      aliveIsReady: true,
      buildJob: (id, body, args, result, cancel, started) => buildScriptJob({ library: `${BASE}\n${OPS}` }, id, body, args, result, cancel, started),
    });
  }

  override async run<T = unknown>(body: string, args: unknown = {}, opts: RunOptions = {}): Promise<T> {
    if (!beatIsCurrent(readBeat(), null)) {
      const r = await this.waitForRunner(opts.startWaitMs ?? START_WAIT_MS);
      if (r) throw new BridgeError(r.message, r.hint, opts.write ? "not_applied" : undefined);
    }
    return await super.run<T>(body, args, opts);
  }

  /** null when the runner answers; otherwise what is in the way. `orElse` ends the wait early (the plugin has connected). */
  async waitForRunner(maxMs: number, orElse: () => Promise<boolean> = async () => false): Promise<{ message: string; hint: string; starting?: boolean; closed?: boolean } | null> {
    const t0 = Date.now();
    let app: FoundApp | null = await mediaEncoderHost.find(true);
    if (beatIsCurrent(readBeat(), app)) return null;
    if (!app) return { message: "Media Encoder was not found.", hint: "Install it, or set ME_MCP_EXECUTABLE.", closed: true };
    if (!app.running && !launchedRecently(ME_WINDOWS)) return { message: "Media Encoder is not running.", hint: "Call me_launch, then try again.", closed: true };
    const problem = describeStartup("Media Encoder", "me", await this.waitUntilStarted(maxMs));
    if (problem) return { ...problem, starting: true };
    if (!runnerInstalled() && !(await orElse())) return { message: "Media Encoder is open, but the Adobe MCP runner is not installed.", hint: RUNNER_HOWTO };
    app = await mediaEncoderHost.find(true);
    const young = !app?.startedAt || Date.now() - app.startedAt < 180_000;
    for (const end = Math.min(t0 + maxMs, Date.now() + (young ? RUNNER_LOAD_MS : 3_000)); ;) {
      if (beatIsCurrent(readBeat(), app)) return null;
      if (await orElse()) return null;
      if (Date.now() >= end) break;
      await new Promise((r) => setTimeout(r, 300));
    }
    return { message: "Media Encoder is open, but the Adobe MCP runner in it does not answer.", hint: "It loads when Media Encoder starts: restart Media Encoder when nothing is rendering. " + RUNNER_HOWTO };
  }
}

export type Route = "plugin" | "script";

/** The plugin (Media Encoder Beta) when it is connected, otherwise the runner. Throws with what to do when neither answers. */
export async function pickRoute(hub: Pick<Hub, "waitFor">, bridge: MediaEncoderBridge, maxMs = START_WAIT_MS): Promise<Route> {
  const plugin = async () => !!(await hub.waitFor("mediaencoder", 0));
  const runner = beatIsCurrent(readBeat(), null);
  if (runner && !betaInstalled()) return "script";
  if (await plugin()) return "plugin";
  if (runner) return "script";
  const problem = await bridge.waitForRunner(maxMs, plugin);
  if (await plugin()) return "plugin";
  if (problem) throw new BridgeError(problem.message, problem.hint, "not_applied");
  return "script";
}
