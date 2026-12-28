// The status, launch, dialogs and script tools that every app driven through a ScriptBridge has.
import * as fs from "node:fs";
import * as path from "node:path";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { AppHost } from "./app-host.js";
import { describeAppDialogs, dismissAppDialogs, getAppDialogs, type DialogApp } from "./dialogs.js";
import { describeActivity } from "./hub.js";
import { handle, ok } from "./respond.js";
import type { ScriptBridge } from "./script-bridge.js";

export const READ = { readOnlyHint: true, destructiveHint: false, openWorldHint: false } as const;
export const WRITE = { readOnlyHint: false, destructiveHint: false, openWorldHint: false } as const;
export const DESTRUCTIVE = { readOnlyHint: false, destructiveHint: true, openWorldHint: false } as const;
export const absPath = z.string().refine((p) => path.isAbsolute(p), { message: "Use an absolute path." });

export interface AppToolsSpec {
  prefix: string;
  label: string;
  windows: DialogApp;
  env: string;
  host: AppHost;
  bridge: ScriptBridge;
  /** Shown for the script tool. */
  scriptNote: string;
  scriptOffEnv: string;
}

export function registerAppTools(server: McpServer, s: AppToolsSpec) {
  const { prefix: p, label, windows, host, bridge } = s;

  server.registerTool(`${p}_status`, {
    title: `${label} status`,
    description: `Check whether ${label} is running, its version and open documents, what it is busy with and any dialog blocking it. Call this first.`,
    inputSchema: {},
    annotations: READ,
  }, handle(async () => {
    const app = await host.find(true);
    if (!app?.running) {
      return ok({ connected: false, installed: app ? { executable: app.executable, version: app.year } : null,
        hint: app ? `${label} is installed but not running. Call ${p}_launch, wait until it has loaded, then call ${p}_status again.` : `${label} was not found. Install it, or set ${s.env}.` });
    }
    const act = bridge.activity(), busy = describeActivity(act, label);
    if (act.running) {
      const dialog = describeAppDialogs(windows, await getAppDialogs(windows));
      return ok({ connected: true, responding: "busy", busy, ...(dialog ? { dialog, hint: `Call ${p}_dialogs to see or close it.` } : {}) });
    }
    const t0 = Date.now();
    const res = await bridge.call<Record<string, unknown>>("status", {}, { timeoutMs: 30_000 });
    return ok({ connected: true, roundTripMs: Date.now() - t0, version: app.year, ...res, ...(busy ? { busy } : {}) });
  }));

  server.registerTool(`${p}_launch`, {
    title: `Launch ${label}`,
    description: `Start ${label}. Returns at once; it takes 20-60 s to load, so call ${p}_status after that.`,
    inputSchema: {},
    annotations: WRITE,
  }, handle(async () => {
    const app = await host.find(true);
    if (!app) throw new Error(`${label} is not installed (or set ${s.env}).`);
    if (app.running) return ok({ alreadyRunning: true });
    await host.launch(app);
    return ok({ launching: app.executable, version: app.year });
  }));

  server.registerTool(`${p}_dialogs`, {
    title: `${label} dialogs`,
    description: `See the dialog that is blocking ${label} (with a screenshot), or close it the way Esc does. Windows only.`,
    inputSchema: { action: z.enum(["read", "dismiss"]).default("read") },
    annotations: WRITE,
  }, handle(async ({ action }) => {
    if (action === "dismiss") {
      const before = await dismissAppDialogs(windows);
      await new Promise((r) => setTimeout(r, 600));
      const after = await getAppDialogs(windows);
      return ok({ closed: before.dialogs.length, stillBlocked: after.blocked, ...(after.blocked ? { hint: "A dialog is still open: it may need a real choice. Ask the user to click it." } : {}) });
    }
    const state = await getAppDialogs(windows, bridge.previewsDir);
    if (!state.supported) return ok({ supported: false, hint: "Dialog detection works on Windows only." });
    const content: { type: "text" | "image"; text?: string; data?: string; mimeType?: string }[] = [
      { type: "text", text: JSON.stringify({ blocked: state.blocked, description: describeAppDialogs(windows, state), dialogs: state.dialogs.map((d) => ({ title: d.title, text: d.text })) }) },
    ];
    for (const d of state.dialogs) {
      if (!d.screenshot) continue;
      try { content.push({ type: "image", data: fs.readFileSync(d.screenshot).toString("base64"), mimeType: "image/png" }); fs.unlinkSync(d.screenshot); } catch { /* ignore */ }
    }
    return { content } as never;
  }));

  if (process.env[s.scriptOffEnv] === "1") return;
  server.registerTool(`${p}_run_jsx`, {
    title: "Run ExtendScript",
    description: `Escape hatch: run ExtendScript (ES3) in ${label}. The code is a function body; \`return\` a JSON-able value; \`args\` is in scope. ${s.scriptNote} Disable with ${s.scriptOffEnv}=1.`,
    inputSchema: { code: z.string(), args: z.record(z.unknown()).optional(), timeoutSeconds: z.number().int().min(1).max(3600).default(60) },
    annotations: DESTRUCTIVE,
  }, handle(async ({ code, args, timeoutSeconds }) => ok(await bridge.run(code, args ?? {}, { write: true, label: "runJsx", timeoutMs: timeoutSeconds * 1000 }))));
}
