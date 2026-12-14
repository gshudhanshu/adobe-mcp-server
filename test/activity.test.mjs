// The status file the server writes for in-app panels, and the Illustrator panel's reading of it.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { build } from "esbuild";

const out = await build({
  stdin: { contents: 'export { ActivityLog, outcomeOf, resultOf } from "./src/core/activity-log.ts";', resolveDir: ".", loader: "ts" },
  bundle: true, platform: "node", format: "esm", write: false, packages: "external",
});
const { ActivityLog, outcomeOf, resultOf } = await import("data:text/javascript;base64," + Buffer.from(out.outputFiles[0].text).toString("base64"));
// panel.js is a plain CEP script (CommonJS-style export), but this package is ESM: load it by hand.
const panelModule = { exports: {} };
new Function("module", fs.readFileSync(new URL("../plugins/illustrator/panel.js", import.meta.url), "utf8"))(panelModule);
const panel = panelModule.exports;

test("outcome of a write receipt", () => {
  assert.equal(outcomeOf({ applied: ["x"], failed: [], mismatches: [] }), "verified");
  assert.equal(outcomeOf({ applied: ["x"], failed: ["y"] }), "partial");
  assert.equal(outcomeOf({ applied: ["x"], mismatches: [{}] }), "partial");
  assert.equal(outcomeOf({ applied: [], failed: ["y"] }), "not_applied");
  assert.equal(outcomeOf({ name: "doc" }), undefined);
  assert.equal(resultOf(true, { name: "doc" }), "ok");
  assert.equal(resultOf(true, { failed: ["y"] }), "failed");
  assert.equal(resultOf(false), "failed");
});

test("activity file: written at start, running, then recent results", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aimcp-act-"));
  try {
    const log = new ActivityLog("illustrator", "9.9.9", dir);
    const read = () => JSON.parse(fs.readFileSync(log.file, "utf8"));
    assert.deepEqual([read().pid, read().running, read().recent.length], [process.pid, null, 0]);
    log.setQueued(2);
    log.begin("addShape");
    assert.equal(read().running.cmd, "addShape");
    assert.equal(read().queued, 2);
    log.end("addShape", true, { applied: ["fill"], failed: ["stroke"] });
    log.begin("export");
    log.end("export", false, undefined, "Folder not found");
    const f = read();
    assert.equal(f.running, null);
    assert.deepEqual(f.recent.map((r) => [r.cmd, r.result, r.error]), [["export", "failed", "Folder not found"], ["addShape", "partial", undefined]]);
    for (let i = 0; i < 40; i++) { log.begin("c" + i); log.end("c" + i, true); }
    assert.equal(read().recent.length, 25);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("Illustrator panel merges live servers and ignores dead ones", () => {
  const now = 1_000_000;
  const files = [
    { alive: true, pid: 1, version: "1.0.0", updated: now - 1000, queued: 1, running: { cmd: "pathfinder", since: now - 3000 }, recent: [{ cmd: "addText", at: now - 5000, ms: 300, result: "verified" }] },
    { alive: true, pid: 2, version: "1.0.0", updated: now - 60_000, queued: 0, running: { cmd: "stale", since: now - 70_000 }, recent: [{ cmd: "status", at: now - 4000, ms: 50, result: "ok" }] },
    { alive: false, pid: 3, updated: now, running: { cmd: "dead", since: now }, recent: [{ cmd: "ghost", at: now, ms: 1, result: "ok" }] },
    null,
  ];
  const s = panel.summarize(files, now);
  assert.equal(s.servers, 2);
  assert.equal(s.running.cmd, "pathfinder");
  assert.equal(s.queued, 1);
  assert.deepEqual(s.recent.map((r) => r.cmd), ["status", "addText"]);
  const st = panel.statusText(s, now);
  assert.equal(st.cls, "busy");
  assert.match(st.text, /^Working: pathfinder \(3 s\)$/);
  assert.match(st.detail, /2 AI apps connected, 1 waiting/);
  assert.equal(panel.statusText(panel.summarize([], now), now).cls, "off");
  assert.equal(panel.statusText(panel.summarize([files[1]], now), now).text, "Ready");
});

test("Illustrator panel manifest targets Illustrator and enables Node", () => {
  const xml = fs.readFileSync(new URL("../plugins/illustrator/CSXS/manifest.xml", import.meta.url), "utf8");
  assert.match(xml, /<Host Name="ILST"/);
  assert.match(xml, /--enable-nodejs/);
  assert.match(xml, /<MainPath>\.\/index\.html<\/MainPath>/);
  assert.ok(fs.existsSync(new URL("../plugins/illustrator/index.html", import.meta.url)));
});

test("After Effects panel still parses", () => {
  const src = fs.readFileSync(new URL("../src/apps/aftereffects/panel/AdobeMCP.jsx", import.meta.url), "utf8");
  assert.doesNotThrow(() => new Function(src));
});

test("After Effects background runner: claims jobs, runs them once, honours pause", () => {
  const src = fs.readFileSync(new URL("../src/apps/aftereffects/panel/AdobeMCP-background.jsx", import.meta.url), "utf8");
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "ae-bg-"));
  const root = path.join(home, "aftereffects"), jobs = path.join(root, "jobs");
  class File {
    constructor(p) { this.fsName = p; this.name = path.basename(p); }
    get exists() { return fs.existsSync(this.fsName); }
    rename(n) { try { fs.renameSync(this.fsName, path.join(path.dirname(this.fsName), n)); return true; } catch { return false; } }
    open() { this.buf = ""; return true; } write(s) { this.buf += s; } close() { fs.writeFileSync(this.fsName, this.buf); }
    remove() { fs.rmSync(this.fsName, { force: true }); }
  }
  class Folder {
    constructor(p) { this.fsName = p; }
    get exists() { return fs.existsSync(this.fsName); }
    create() { fs.mkdirSync(this.fsName, { recursive: true }); return true; }
    getFiles(mask) { const re = new RegExp("^" + mask.replace(".", "\\.").replace("*", ".*") + "$"); return fs.readdirSync(this.fsName).filter((n) => re.test(n)).map((n) => new File(path.join(this.fsName, n))); }
  }
  Folder.userData = { fsName: home };
  const ran = [], tasks = [];
  const g = {};
  const $ = { os: "Windows", global: g, getenv: (k) => (k === "ADOBE_MCP_HOME" ? home : ""), evalFile: (f) => ran.push(f.name) };
  const app = { version: "27.0", scheduleTask: (code, ms, rep) => { tasks.push({ code, ms, rep }); return tasks.length; }, cancelTask() {} };
  new Function("$", "app", "File", "Folder", src)($, app, File, Folder);
  assert.equal(tasks.length, 1);
  assert.equal(tasks[0].rep, true);
  const beat = JSON.parse(fs.readFileSync(path.join(root, "panel.json"), "utf8"));
  assert.equal(beat.runner, "background");

  fs.writeFileSync(path.join(jobs, "2-b.jsx"), "");
  fs.writeFileSync(path.join(jobs, "1-a.jsx"), "");
  fs.writeFileSync(path.join(jobs, "0-c.jsx.cli"), ""); // claimed by the server's command line
  g.__adobeMcpBgTick();
  assert.deepEqual(ran, ["1-a.jsx.panel", "2-b.jsx.panel"], "in order, each once, skipping claimed jobs");
  g.__adobeMcpBgTick();
  assert.equal(ran.length, 2, "nothing runs twice");

  fs.writeFileSync(path.join(root, "paused"), "x");
  fs.writeFileSync(path.join(jobs, "3-d.jsx"), "");
  g.__adobeMcpBgTick();
  assert.equal(ran.length, 2, "paused from the panel");
  fs.rmSync(path.join(root, "paused"));
  g.__adobeMcpBgTick();
  assert.deepEqual(ran.slice(2), ["3-d.jsx.panel"]);
  fs.rmSync(home, { recursive: true, force: true });
});
