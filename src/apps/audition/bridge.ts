import { spawn } from "node:child_process";
import { appEnvironment } from "../../core/app-env.js";
import { createAppHost } from "../../core/app-host.js";
import type { DialogApp } from "../../core/dialogs.js";
import { BridgeError } from "../../core/errors.js";
import { buildScriptJob, ScriptBridge, type Delivery, type FoundApp, type RunOptions } from "../../core/script-bridge.js";
import BASE from "../../core/jsx/base.jsx";
import OPS from "./jsx/ops.jsx";

export const AU_WINDOWS: DialogApp = { process: "Adobe Audition", mainClass: "audition*", startup: true, label: "Audition" };

export const auditionHost = createAppHost({
  label: "Audition", env: "AU_MCP_EXECUTABLE", image: "Adobe Audition.exe", folder: /^Adobe Audition \d/i, winExe: "Adobe Audition.exe",
});

/**
 * Audition has no COM interface. Starting its program again with `/C es.processFile "<file>"`
 * passes the file to the copy that is open, runs it there and ends. (Windows; Audition 27.0.1.)
 */
function deliver(app: FoundApp, jobFile: string): Delivery {
  if (process.platform !== "win32") throw new BridgeError("Audition tools work on Windows only.", "Adobe offers no way to pass a script to an open Audition on macOS that we could test.");
  const child = spawn(app.executable, ["/C", "es.processFile", `"${jobFile}"`], { windowsVerbatimArguments: true, stdio: "ignore", windowsHide: true, env: appEnvironment() });
  const done = new Promise<{ error?: string }>((resolve) => {
    child.on("error", (e) => resolve({ error: e.message }));
    child.on("exit", () => resolve({}));
  });
  return { done, kill: () => { try { child.kill(); } catch { /* gone */ } } };
}

export class AuditionBridge extends ScriptBridge {
  /** While Audition loads a session's media, reading it can fail with "The object is invalid": try reads again. */
  override async call<T = unknown>(op: string, args: Record<string, unknown> = {}, opts: RunOptions = {}): Promise<T> {
    for (let left = opts.write ? 0 : 6; ; left--) {
      try { return await super.call<T>(op, args, opts); } catch (e) {
        if (left <= 0 || !/object is invalid|Unknown error exception/i.test((e as Error).message)) throw e;
        await new Promise((r) => setTimeout(r, 400));
      }
    }
  }

  constructor() {
    super({
      key: "audition", label: "Audition", prefix: "au", windows: AU_WINDOWS, env: "AU_MCP_EXECUTABLE",
      undoHint: "Check the document with au_document_info before retrying.",
      find: auditionHost.find, deliver,
      buildJob: (id, body, args, result, cancel, started) => buildScriptJob({ library: `${BASE}\n${OPS}` }, id, body, args, result, cancel, started),
    });
  }
}
