// Apps with a plugin (Premiere Pro, Photoshop, Media Encoder): the plugin connects while the
// app is still loading, or a while after. Wait for both before sending a command.
import { BridgeError } from "./errors.js";
import type { AppInfo, Hub } from "./hub.js";
import { describeStartup, launchedRecently, processIds, START_WAIT_MS, waitUntilStarted, type StartupApp } from "./startup.js";

export interface PluginApp extends StartupApp { key: string }

export const PLUGIN_APPS = {
  premiere: { key: "premiere", process: "Adobe Premiere Pro", mainClass: "Premiere Pro", label: "Premiere Pro" },
  photoshop: { key: "photoshop", process: "Photoshop", mainClass: "Photoshop", label: "Photoshop" },
  mediaencoder: { key: "mediaencoder", process: "Adobe Media Encoder", mainClass: "Adobe Media Encoder*", label: "Media Encoder" },
} satisfies Record<string, PluginApp>;

/** A reconnecting plugin needs about this long when the app is already open. */
const RECONNECT_MS = 2_500;
/** After the app has loaded, its plugins can take this much longer. */
const PLUGIN_LOAD_MS = 25_000;
const JUST_STARTED_S = 120;

/**
 * Wait until the app has started and its plugin is connected. Returns undefined when there is
 * nothing to wait for (app closed, plugin missing); throws while a startup dialog is open or
 * when the app needs longer than `maxMs`.
 */
export async function waitForPlugin(hub: Pick<Hub, "waitFor">, app: PluginApp, maxMs = START_WAIT_MS): Promise<AppInfo | undefined> {
  const t0 = Date.now();
  let info = await hub.waitFor(app.key, 0);
  if (!info && process.platform === "win32" && !launchedRecently(app) && !(await processIds(`${app.process}.exe`).catch(() => [0])).length) return undefined;
  const s = await waitUntilStarted(app, maxMs);
  const problem = describeStartup(app.label, undefined, s);
  if (problem) throw new BridgeError(problem.message, problem.hint, "not_applied");
  if (info) return info;
  const justStarted = s.state === "ready" && s.age !== undefined && s.age < JUST_STARTED_S;
  info = await hub.waitFor(app.key, justStarted ? Math.max(RECONNECT_MS, Math.min(PLUGIN_LOAD_MS, maxMs - (Date.now() - t0))) : RECONNECT_MS);
  return info;
}

/** The same for status tools: says that the app is starting instead of failing. */
export async function pluginStatus(hub: Pick<Hub, "waitFor">, app: PluginApp, maxMs: number): Promise<{ info?: AppInfo; starting?: Record<string, unknown> }> {
  try {
    return { info: await waitForPlugin(hub, app, maxMs) };
  } catch (e) {
    if (!(e instanceof BridgeError)) throw e;
    return { starting: { connected: false, starting: true, message: e.message, hint: e.hint } };
  }
}
