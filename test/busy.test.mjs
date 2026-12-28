// A plugin that hangs: the hub must say what is running, queued and timed out,
// and status must still answer while a command is stuck.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:net";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";
import { WebSocket } from "ws";

const home = mkdtempSync(join(tmpdir(), "adobe-mcp-busy-"));
process.env.ADOBE_MCP_HOME = home;
// A port Windows says is free: Docker and Hyper-V can hold whole ranges.
process.env.ADOBE_MCP_PORT = String(await new Promise((r) => { const s = createServer(); s.listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => r(port)); }); }));
let Hub, describeActivity, owner, relay, plugin;
const out = join("test", ".tmp", `busy-${process.pid}.mjs`);

before(async () => {
  await build({ entryPoints: ["src/core/hub.ts"], outfile: out, bundle: true, platform: "node", format: "esm", packages: "external", logLevel: "silent" });
  ({ Hub, describeActivity } = await import(pathToFileURL(resolve(out)).href));
});

after(() => {
  try { plugin?.close(); } catch {}
  relay?.stop();
  owner?.stop();
  rmSync(home, { recursive: true, force: true });
  rmSync(out, { force: true });
});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test("stuck commands are reported, status still answers", async () => {
  owner = new Hub();
  await owner.start();
  const cfg = JSON.parse(readFileSync(join(home, "hub.json"), "utf8"));
  plugin = new WebSocket(`ws://127.0.0.1:${cfg.port}/?role=app&token=${cfg.token}`);
  await new Promise((r) => plugin.once("open", r));
  const held = new Map(); // cmd -> id, for commands the fake app is "stuck" on
  plugin.on("message", (raw) => {
    const m = JSON.parse(raw.toString());
    if (m.type !== "call") return;
    if (m.cmd === "status") return plugin.send(JSON.stringify({ type: "result", id: m.id, ok: true, result: { alive: true } }));
    if (m.cmd === "never") return; // never picked up: like a modal dialog in the app
    plugin.send(JSON.stringify({ type: "started", id: m.id }));
    held.set(m.cmd, m.id);
  });
  plugin.send(JSON.stringify({ type: "hello", app: "photoshop", pluginVersion: "t" }));
  assert.ok(await owner.waitFor("photoshop", 2000));

  assert.deepEqual(await owner.activity("photoshop"), { queued: 0, timedOut: [] });
  assert.equal(describeActivity(await owner.activity("photoshop"), "Photoshop"), undefined, "idle app reports nothing");

  // 1. A command that starts and never finishes times out with outcome "unknown".
  await assert.rejects(owner.call("photoshop", "slowFilter", {}, 300), (e) =>
    e.outcome === "unknown" && /Photoshop started "slowFilter"/.test(e.message) && /Call ps_status/.test(e.hint));

  // 2. Next command runs (and is stuck too); a third waits in the queue.
  const second = owner.call("photoshop", "layerStyle", {}, 5000).catch((e) => e);
  const third = owner.call("photoshop", "save", {}, 5000).catch((e) => e);
  await sleep(150);
  const a = await owner.activity("photoshop");
  assert.equal(a.running.cmd, "layerStyle");
  assert.equal(a.running.started, true);
  assert.equal(a.queued, 1);
  assert.equal(a.timedOut.length, 1);
  assert.equal(a.timedOut[0].cmd, "slowFilter");

  // 3. Status skips the queue: it answers while layerStyle is stuck.
  const t0 = Date.now();
  assert.deepEqual(await owner.call("photoshop", "status", {}, 2000), { alive: true });
  assert.ok(Date.now() - t0 < 1000, "status did not wait behind the stuck command");

  // 4. The relay sees the same picture.
  relay = new Hub();
  await relay.start();
  assert.equal(relay.mode, "relay");
  const ra = await relay.activity("photoshop");
  assert.equal(ra.running.cmd, "layerStyle");
  assert.equal(ra.queued, 1);

  const d = describeActivity(a, "Photoshop");
  assert.match(d.summary, /has been running "layerStyle"/);
  assert.match(d.summary, /1 more command is waiting/);
  assert.match(d.summary, /"slowFilter" timed out .* may still be running/);

  // 5. The timed-out command finishes late: reported as such, no longer "may still be running".
  plugin.send(JSON.stringify({ type: "result", id: held.get("slowFilter"), ok: true, result: {} }));
  await sleep(100);
  const b = await owner.activity("photoshop");
  assert.equal(b.timedOut.length, 0);
  assert.equal(b.finishedLate.cmd, "slowFilter");
  assert.equal(b.finishedLate.ok, true);
  assert.match(describeActivity(b, "Photoshop").summary, /finished .* after it timed out \(it succeeded/);

  // Let the rest finish.
  plugin.send(JSON.stringify({ type: "result", id: held.get("layerStyle"), ok: true, result: { done: 1 } }));
  assert.deepEqual(await second, { done: 1 });
  await sleep(100);
  plugin.send(JSON.stringify({ type: "result", id: held.get("save"), ok: true, result: { saved: 1 } }));
  assert.deepEqual(await third, { saved: 1 });

  // 6. Never picked up: a different message, and the earlier timeout is mentioned.
  await assert.rejects(owner.call("photoshop", "never", {}, 300), (e) =>
    /did not answer "never"/.test(e.message) && /dialog may be open/.test(e.hint));
  const c = await owner.activity("photoshop");
  assert.equal(c.timedOut[0].cmd, "never");
  assert.equal(c.timedOut[0].started, false);
  assert.match(describeActivity(c, "Photoshop").summary, /before Photoshop picked it up/);
});
