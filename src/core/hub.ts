/**
 * Plugin hub: a WebSocket server on 127.0.0.1 that in-app UXP plugins (Premiere Pro, Photoshop)
 * connect to. UXP plugins can only be WebSocket *clients*, so the MCP server hosts the socket.
 *
 * Several copies of the MCP server can run at once (Claude Desktop starts more than one).
 * The first copy owns the port; later copies connect to it as relays and send their calls
 * through it, instead of fighting over the port. If the owner exits, a relay takes over.
 *
 * Security: binds to loopback only, requires a per-install token, and rejects connections
 * from web pages (any http/https Origin header).
 */
import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { WebSocket, WebSocketServer } from "ws";
import { BridgeError, HostError } from "./errors.js";
import { bridgeRoot } from "./paths.js";

export const DEFAULT_HUB_PORT = 47653;
const PROTOCOL = 1;
const MAX_FRAME = 8 * 1024 * 1024;

export interface HubConfig { port: number; token: string }

/** ~/.adobe-mcp/hub.json, created once per install. The plugin installer copies it into the plugin. */
export function hubConfig(): HubConfig {
  const file = path.join(bridgeRoot(), "hub.json");
  const envPort = Number(process.env.ADOBE_MCP_PORT) || undefined;
  try {
    const c = JSON.parse(fs.readFileSync(file, "utf8")) as Partial<HubConfig>;
    if (typeof c.token === "string" && c.token.length >= 32) {
      return { port: envPort ?? c.port ?? DEFAULT_HUB_PORT, token: c.token };
    }
  } catch { /* create below */ }
  const cfg = { port: envPort ?? DEFAULT_HUB_PORT, token: randomBytes(24).toString("hex") };
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(cfg, null, 2), { mode: 0o600 });
  return cfg;
}

export interface AppInfo {
  app: string;
  pluginVersion?: string;
  appVersion?: string;
  connectedAt: number;
  [k: string]: unknown;
}

interface Pending {
  resolve: (v: unknown) => void;
  reject: (e: Error) => void;
  timer: NodeJS.Timeout;
  started?: boolean;
}

type Frame = Record<string, unknown> & { type: string; id?: string };

function tokenOk(given: string | null, want: string): boolean {
  if (!given) return false;
  const a = Buffer.from(given), b = Buffer.from(want);
  return a.length === b.length && timingSafeEqual(a, b);
}

export class Hub {
  /** Extra fields for the welcome frame a plugin gets when it connects (e.g. update info). */
  welcome?: (app: string, hello: Record<string, unknown>) => Record<string, unknown>;
  /** Answers requests a plugin's panel sends (buttons such as "Check for updates"). */
  requests?: (app: string, what: string, msg: Frame) => unknown;
  private cfg = hubConfig();
  private role: "none" | "owner" | "relay" = "none";
  private wss?: WebSocketServer;
  private relay?: WebSocket;
  /** owner: connected app plugins, by app name */
  private apps = new Map<string, { ws: WebSocket; info: AppInfo }>();
  /** owner: one call at a time per app (Premiere state is shared: selection, playhead, ...) */
  private queues = new Map<string, Promise<unknown>>();
  private pending = new Map<string, Pending>();
  private relayApps: AppInfo[] = [];
  private starting?: Promise<void>;
  private stopped = false;

  get port() { return this.cfg.port; }
  get mode() { return this.role; }

  start(): Promise<void> {
    if (!this.starting) this.starting = this.become();
    return this.starting;
  }

  stop() {
    this.stopped = true;
    this.relay?.close();
    // ws does not close open connections on server.close(): end them so relays can take over.
    for (const ws of this.wss?.clients ?? []) ws.terminate();
    this.wss?.close();
    this.apps.clear();
    this.failAll(new BridgeError("The MCP server is shutting down.", "Retry the call."));
  }

  /** Apps connected right now (through this process or through the owner). */
  async connected(): Promise<AppInfo[]> {
    await this.start();
    if (this.role === "owner") return [...this.apps.values()].map((a) => a.info);
    if (this.role === "relay") {
      try {
        const res = (await this.request({ type: "status" }, 3000)) as { apps: AppInfo[] };
        this.relayApps = res.apps;
      } catch { /* keep last known */ }
      return this.relayApps;
    }
    return [];
  }

  /** Wait up to `ms` for an app's plugin to connect. */
  async waitFor(app: string, ms: number): Promise<AppInfo | undefined> {
    const end = Date.now() + ms;
    for (;;) {
      const found = (await this.connected()).find((a) => a.app === app);
      if (found || Date.now() >= end) return found;
      await new Promise((r) => setTimeout(r, 250));
    }
  }

  /** Run a command in an app's plugin. Throws HostError for app-side errors. */
  async call<T = unknown>(app: string, cmd: string, args: unknown, timeoutMs = 30_000): Promise<T> {
    await this.start();
    if (this.role === "relay") {
      return (await this.request({ type: "call", app, cmd, args, timeoutMs }, timeoutMs + 2000)) as T;
    }
    return (await this.ownerCall(app, cmd, args, timeoutMs)) as T;
  }

  // ---------------------------------------------------------------- roles
  private async become(): Promise<void> {
    while (!this.stopped) {
      if (await this.tryOwn()) { this.role = "owner"; return; }
      if (await this.tryRelay()) { this.role = "relay"; return; }
      await new Promise((r) => setTimeout(r, 500));
    }
  }

  private tryOwn(): Promise<boolean> {
    return new Promise((resolve) => {
      const wss = new WebSocketServer({
        host: "127.0.0.1",
        port: this.cfg.port,
        maxPayload: MAX_FRAME,
        verifyClient: (info, cb) => {
          const origin = info.origin ?? info.req.headers.origin;
          // Web pages always send an http(s) Origin; plugins and our relays don't.
          if (origin && /^https?:/i.test(String(origin))) return cb(false, 403, "Forbidden");
          const url = new URL(info.req.url ?? "/", "http://127.0.0.1");
          if (!tokenOk(url.searchParams.get("token"), this.cfg.token)) return cb(false, 401, "Bad token");
          cb(true);
        },
      });
      wss.once("listening", () => { this.wss = wss; wss.on("connection", (ws, req) => this.onConnection(ws, req.url ?? "/")); resolve(true); });
      wss.once("error", () => { try { wss.close(); } catch { /* ignore */ } resolve(false); });
    });
  }

  private tryRelay(): Promise<boolean> {
    return new Promise((resolve) => {
      const ws = new WebSocket(`ws://127.0.0.1:${this.cfg.port}/?token=${this.cfg.token}&role=relay`, { maxPayload: MAX_FRAME });
      const fail = () => { ws.removeAllListeners(); try { ws.terminate(); } catch { /* ignore */ } resolve(false); };
      const t = setTimeout(fail, 3000);
      ws.once("error", () => { clearTimeout(t); fail(); });
      ws.once("open", () => {
        clearTimeout(t);
        this.relay = ws;
        ws.on("message", (d) => this.onRelayMessage(d.toString()));
        ws.on("close", () => {
          // Owner went away: fail in-flight calls, then try to take over.
          this.relay = undefined;
          this.failAll(new BridgeError("The MCP server that owned the plugin connection exited.", "Retry the call."));
          if (!this.stopped) { this.role = "none"; this.starting = this.become(); }
        });
        resolve(true);
      });
    });
  }

  // ---------------------------------------------------------------- owner
  private onConnection(ws: WebSocket, url: string) {
    const role = new URL(url, "http://127.0.0.1").searchParams.get("role");
    let alive = true;
    ws.on("pong", () => { alive = true; });
    const ping = setInterval(() => {
      if (!alive) { ws.terminate(); return; }
      alive = false;
      try { ws.ping(); } catch { /* closed */ }
    }, 10_000);
    let appName: string | undefined;

    ws.on("message", (data) => {
      let msg: Frame;
      try { msg = JSON.parse(data.toString()) as Frame; } catch { return; }
      if (role === "relay") return void this.onRelayRequest(ws, msg);
      if (msg.type === "hello" && typeof msg.app === "string") {
        appName = msg.app;
        const old = this.apps.get(appName);
        if (old && old.ws !== ws) old.ws.close(4000, "replaced");
        const { type: _t, ...rest } = msg;
        this.apps.set(appName, { ws, info: { ...rest, app: appName, connectedAt: Date.now() } as AppInfo });
        const extra = this.welcome ? safeObj(() => this.welcome!(appName!, rest as Record<string, unknown>)) : {};
        ws.send(JSON.stringify({ ...extra, type: "welcome", protocol: PROTOCOL }));
      } else if (msg.type === "result" && msg.id) {
        this.settle(String(msg.id), msg);
      } else if (msg.type === "started" && msg.id) {
        const p = this.pending.get(String(msg.id));
        if (p) p.started = true;
      } else if (msg.type === "request" && msg.rid && appName && this.requests) {
        // The panel asks the server for something (e.g. "checkUpdate", "updatePlugin").
        const rid = msg.rid, app = appName;
        Promise.resolve()
          .then(() => this.requests!(app, String(msg.what), msg))
          .then((result) => ws.send(JSON.stringify({ type: "reply", rid, ok: true, result })))
          .catch((e: Error) => ws.send(JSON.stringify({ type: "reply", rid, ok: false, error: { message: e.message, hint: (e as { hint?: string }).hint } })));
      }
    });
    ws.on("close", () => {
      clearInterval(ping);
      if (appName && this.apps.get(appName)?.ws === ws) {
        this.apps.delete(appName);
        this.failAll(new BridgeError(`The ${appName} plugin disconnected while a command was running.`, "Check the app, then retry."), appName);
      }
    });
  }

  private async onRelayRequest(ws: WebSocket, msg: Frame) {
    const reply = (body: Record<string, unknown>) => { try { ws.send(JSON.stringify({ ...body, id: msg.id })); } catch { /* relay gone */ } };
    if (msg.type === "status") return reply({ type: "result", ok: true, result: { apps: [...this.apps.values()].map((a) => a.info) } });
    if (msg.type === "call") {
      try {
        const result = await this.ownerCall(String(msg.app), String(msg.cmd), msg.args, Number(msg.timeoutMs) || 30_000);
        reply({ type: "result", ok: true, result });
      } catch (e) {
        const err = e as Error & { hint?: string; outcome?: string };
        reply({ type: "result", ok: false, error: { message: err.message, hint: err.hint, outcome: err.outcome, bridge: e instanceof BridgeError } });
      }
    }
  }

  private ownerCall(app: string, cmd: string, args: unknown, timeoutMs: number): Promise<unknown> {
    const prev = this.queues.get(app) ?? Promise.resolve();
    const run = prev.catch(() => undefined).then(() => this.send(app, cmd, args, timeoutMs));
    this.queues.set(app, run.catch(() => undefined));
    return run;
  }

  private send(app: string, cmd: string, args: unknown, timeoutMs: number): Promise<unknown> {
    const conn = this.apps.get(app);
    if (!conn) return Promise.reject(notConnected(app));
    const id = randomUUID();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const p = this.pending.get(id);
        this.pending.delete(id);
        const name = APP_NAMES[app] ?? app;
        reject(p?.started
          ? new BridgeError(`${name} started "${cmd}" but did not finish within ${Math.round(timeoutMs / 1000)}s.`, "It may still finish. Check the state before retrying.", "unknown")
          : new BridgeError(`${name} did not answer "${cmd}" within ${Math.round(timeoutMs / 1000)}s.`, "A dialog may be open in the app, or it is busy. Check the app, then retry."));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer, app } as Pending & { app: string });
      conn.ws.send(JSON.stringify({ type: "call", id, cmd, args, timeoutMs }), (err) => {
        if (err) this.settle(id, { type: "result", ok: false, error: { message: `Could not reach the ${app} plugin: ${err.message}` } });
      });
    });
  }

  // ------------------------------------------------------------ relay side
  private request(frame: Frame, timeoutMs: number): Promise<unknown> {
    const ws = this.relay;
    if (!ws || ws.readyState !== WebSocket.OPEN) return Promise.reject(new BridgeError("Not connected to the plugin hub.", "Retry in a moment."));
    const id = randomUUID();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new BridgeError("The plugin hub did not answer.", "Retry the call.")); }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      ws.send(JSON.stringify({ ...frame, id }));
    });
  }

  private onRelayMessage(raw: string) {
    let msg: Frame;
    try { msg = JSON.parse(raw) as Frame; } catch { return; }
    if (msg.type === "result" && msg.id) this.settle(String(msg.id), msg);
  }

  // --------------------------------------------------------------- shared
  private settle(id: string, msg: Frame) {
    const p = this.pending.get(id);
    if (!p) return;
    this.pending.delete(id);
    clearTimeout(p.timer);
    if (msg.ok) return p.resolve(msg.result);
    const e = (msg.error ?? {}) as { message?: string; hint?: string; line?: number; outcome?: string; bridge?: boolean };
    const err = e.bridge
      ? new BridgeError(e.message ?? "Unknown error", e.hint, e.outcome as never)
      : new HostError(e.message ?? "Unknown error", e.hint, e.line);
    if (!e.bridge && e.outcome) (err as HostError).outcome = e.outcome as never;
    p.reject(err);
  }

  private failAll(err: Error, app?: string) {
    for (const [id, p] of this.pending) {
      if (app && (p as Pending & { app?: string }).app !== app) continue;
      clearTimeout(p.timer);
      this.pending.delete(id);
      p.reject(err);
    }
  }
}

const APP_NAMES: Record<string, string> = { premiere: "Premiere Pro", photoshop: "Photoshop" };

function notConnected(app: string): BridgeError {
  if (app === "photoshop") {
    return new BridgeError(
      "The Adobe MCP plugin in Photoshop is not connected.",
      "Open Photoshop (the plugin loads on its own when Photoshop starts). Not installed yet? Run: npx -y github:gshudhanshu/adobe-mcp-server install photoshop, then restart Photoshop.",
    );
  }
  const pretty = app === "premiere" ? "Premiere Pro" : app;
  return new BridgeError(
    `The Adobe MCP plugin in ${pretty} is not connected.`,
    `Open ${pretty}, then Window > UXP Plugins > Adobe MCP (once; it reconnects on its own after that). Not installed yet? Run: npx -y github:gshudhanshu/adobe-mcp-server install ${app}`,
  );
}

function safeObj(fn: () => Record<string, unknown>): Record<string, unknown> {
  try { return fn() ?? {}; } catch { return {}; }
}
