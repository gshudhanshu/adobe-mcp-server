// Offline test of the plugin hub: owner + relay + a fake app plugin, and the security checks.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:net";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
import { build } from "esbuild";
import { WebSocket } from "ws";

const home = mkdtempSync(join(tmpdir(), "adobe-mcp-hub-"));
process.env.ADOBE_MCP_HOME = home;
// A port Windows says is free: Docker and Hyper-V can hold whole ranges.
process.env.ADOBE_MCP_PORT = String(await new Promise((r) => { const s = createServer(); s.listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => r(port)); }); }));
let Hub, owner, relay, plugin;

before(async () => {
  // Bundle inside the project so `ws` resolves from node_modules.
  const out = join("test", ".tmp", `hub-${process.pid}.mjs`);
  await build({ entryPoints: ["src/core/hub.ts"], outfile: out, bundle: true, platform: "node", format: "esm", packages: "external", logLevel: "silent" });
  ({ Hub } = await import(pathToFileURL(resolve(out)).href));
});

after(() => {
  try { plugin?.close(); } catch {}
  relay?.stop();
  owner?.stop();
  rmSync(home, { recursive: true, force: true });
  rmSync(join("test", ".tmp", `hub-${process.pid}.mjs`), { force: true }); // other tests use this folder too
});

function connectPlugin(cfg, extra = "") {
  return new WebSocket(`ws://127.0.0.1:${cfg.port}/?role=app&token=${cfg.token}${extra}`);
}

test("owner, relay and plugin round trip", async () => {
  owner = new Hub();
  await owner.start();
  assert.equal(owner.mode, "owner");
  const cfg = JSON.parse(readFileSync(join(home, "hub.json"), "utf8"));

  plugin = connectPlugin(cfg);
  await new Promise((r) => plugin.once("open", r));
  plugin.on("message", (raw) => {
    const m = JSON.parse(raw.toString());
    if (m.type !== "call") return;
    if (m.cmd === "echo") plugin.send(JSON.stringify({ type: "result", id: m.id, ok: true, result: { got: m.args } }));
    else plugin.send(JSON.stringify({ type: "result", id: m.id, ok: false, error: { message: "nope", hint: "do x" } }));
  });
  plugin.send(JSON.stringify({ type: "hello", app: "premiere", pluginVersion: "t" }));
  assert.ok(await owner.waitFor("premiere", 2000), "plugin registered");

  assert.deepEqual(await owner.call("premiere", "echo", { a: 1 }), { got: { a: 1 } });
  await assert.rejects(owner.call("premiere", "bad", {}), (e) => e.name === "HostError" && e.message === "nope" && e.hint === "do x");

  relay = new Hub();
  await relay.start();
  assert.equal(relay.mode, "relay");
  assert.equal((await relay.connected())[0].app, "premiere");
  assert.deepEqual(await relay.call("premiere", "echo", { b: 2 }), { got: { b: 2 } });
  await assert.rejects(relay.call("premiere", "bad", {}), (e) => e.name === "HostError" && e.hint === "do x");
  await assert.rejects(relay.call("photoshop", "echo", {}), (e) => e.name === "BridgeError" && /not connected/.test(e.message));
});

test("rejects bad tokens and web pages", async () => {
  const cfg = JSON.parse(readFileSync(join(home, "hub.json"), "utf8"));
  const status = (ws) => new Promise((r) => { ws.once("unexpected-response", (_q, res) => r(res.statusCode)); ws.once("open", () => r(200)); ws.once("error", () => r(-1)); });
  assert.equal(await status(new WebSocket(`ws://127.0.0.1:${cfg.port}/?token=wrong`)), 401);
  assert.equal(await status(new WebSocket(`ws://127.0.0.1:${cfg.port}/?token=${cfg.token}`, { headers: { Origin: "https://evil.example" } })), 403);
});

test("relay takes over when the owner exits", async () => {
  owner.stop();
  owner = undefined;
  for (let i = 0; i < 40 && relay.mode !== "owner"; i++) await new Promise((r) => setTimeout(r, 100));
  assert.equal(relay.mode, "owner");
});

test("a program that holds the port and never answers neither crashes nor blocks the server", async () => {
  const sockets = [], silent = createServer((c) => { sockets.push(c); c.on("error", () => {}); });
  await new Promise((r) => silent.listen(0, "127.0.0.1", r));
  const before = process.env.ADOBE_MCP_PORT;
  process.env.ADOBE_MCP_PORT = String(silent.address().port);
  const hub = new Hub();
  if (before === undefined) delete process.env.ADOBE_MCP_PORT; else process.env.ADOBE_MCP_PORT = before;
  try {
    const t0 = Date.now();
    const [apps] = await Promise.all([
      hub.connected(),
      assert.rejects(hub.call("premiere", "echo", {}), (e) => e.name === "BridgeError" && /used by another program/.test(e.message)),
    ]);
    assert.deepEqual(apps, []);
    assert.ok(Date.now() - t0 < 12_000);
  } finally {
    hub.stop();
    for (const c of sockets) c.destroy();
    silent.close();
  }
});
