// Media Encoder's release version: presets, log, projects, the runner's protocol and the script
// commands against a stand-in for its ExtendScript API (as measured in 27.0.1).
import test from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { gzipSync } from "node:zlib";
import vm from "node:vm";

const home = mkdtempSync(join(tmpdir(), "adobe-mcp-me-test-"));
process.env.ADOBE_MCP_HOME = home;
process.env.APPDATA = join(home, "none"); // no real program is looked for
const out = join(home, "me.mjs");
const parts = ["presets", "encoding-log", "script-route", "bridge", "files"].map((f) => `export * from "./src/apps/mediaencoder/${f}.ts";`).join("");
await build({ stdin: { contents: parts, resolveDir: ".", loader: "ts" }, outfile: out, bundle: true, platform: "node", format: "esm", logLevel: "silent", loader: { ".jsx": "text" },
  banner: { js: 'import{createRequire}from"node:module";const require=createRequire(import.meta.url);' } });
const m = await import(pathToFileURL(out).href);
const read = (p) => readFileSync(new URL("../" + p, import.meta.url), "utf8");

const key = (id, name, file, type, cls, extra = "") => `<Key Index="0"><PresetID>${id}</PresetID><PresetName>${name}</PresetName><PresetPath>${file}</PresetPath><PresetFileType>${type}</PresetFileType><PresetClassID>${cls}</PresetClassID><FolderDisplayPath>System Presets/x</FolderDisplayPath>${extra}</Key>`;
const EPR = (over = "") => `<PremiereData Version="3"><StandardFilters/><DoVideo>true</DoVideo><DoAudio>true</DoAudio><PresetID>e1</PresetID><PresetName>Mine &amp; yours</PresetName><ExporterFileType>1</ExporterFileType><ExporterClassID>2</ExporterClassID>${over}
<ExporterParam ObjectID="1"><ParamIdentifier>ADBEVideoWidth</ParamIdentifier><ParamValue>1920</ParamValue><ParamIsDisabled>false</ParamIsDisabled></ExporterParam>
<ExporterParam ObjectID="2"><ParamIdentifier>ADBEVideoHeight</ParamIdentifier><ParamValue>1080</ParamValue><ParamIsDisabled>true</ParamIsDisabled></ExporterParam>
<ExporterParam ObjectID="3"><ParamIdentifier>ADBEVideoFPS</ParamIdentifier><ParamValue>10160640000</ParamValue></ExporterParam>
<ExporterParam ObjectID="4"><ParamIdentifier>ADBEVideoTargetBitrate</ParamIdentifier><ParamValue>10.</ParamValue></ExporterParam></PremiereData>`;

test("presets: index, format names, choosing one, settings", () => {
  const all = m.readPresetIndex(key("A1", "($$$/AME/x/PresetName=High Quality 1080p HD)", "C:\\P\\MediaIO\\systempresets\\1\\a.epr", 1, 2) + key("B2", "Match", "C:\\P\\MediaIO\\systempresets\\1\\b.epr", 1, 2)
    + key("C3", "Match", "C:\\Users\\me\\c.epr", 3, 4) + `<Key Index="9"><PresetID>none</PresetID></Key>`);
  assert.deepEqual(all.map((p) => [p.name, p.type, p.key]), [["High Quality 1080p HD", "system", "1_2"], ["Match", "system", "1_2"], ["Match", "custom", "3_4"]]);
  const names = m.formatNames([{ name: "H.264", presets: [["a1", "x"]] }, { name: "QuickTime", presets: [["c3", "x"]] }], all);
  assert.deepEqual(names, { "1_2": "H.264", "3_4": "QuickTime" });
  for (const p of all) p.format = names[p.key];
  assert.equal(m.choosePreset(all, "high quality 1080P hd").id, "A1");
  assert.equal(m.choosePreset(all, "{b2}").id, "B2");
  assert.equal(m.choosePreset(all, "Match", "quicktime").id, "C3");
  assert.throws(() => m.choosePreset(all, "Match"), /Several presets.*H\.264.*QuickTime/s);
  assert.throws(() => m.choosePreset(all, "Nope"), /no preset named "Nope"/);
  const file = join(home, "own.epr");
  writeFileSync(file, EPR());
  assert.equal(m.choosePreset(all, file).name, "Mine & yours");
  writeFileSync(join(home, "bad.epr"), "hello");
  assert.throws(() => m.choosePreset(all, join(home, "bad.epr")), /not a readable preset/);
  assert.deepEqual(m.presetSettings(EPR()).video, { width: 1920, height: "match source", fps: 25, targetMbps: 10 });
});

test("the encoding log tells what was written, or why not", () => {
  const block = (o, end) => ` - Source File: C:\\s.mp4\r\n - Output File: ${o}\r\n - Preset Used: Custom\r\n - Video: 640x360 (1.0), 25 fps, 00:00:01:00\r\n - Audio: \r\n - Encoding Time: 00:00:02\r\n${end}\r\n\r\n`;
  const ok = "12/29/2026 07:58:14 AM : File Successfully Encoded", bad = "12/29/2026 07:58:14 AM : Encoding Failed\r\n-------------------------------------\r\nThe Operation was interrupted by user\r\n-------------------------------------";
  const text = `12/29/2026 07:58:12 AM : Queue Started\r\n\r\n${block("C:\\1.mp4", bad)}${block("C:\\2.mp4", ok)}12/29/2026 07:58:15 AM : Queue Stopped\r\n`;
  const e = m.parseEncodingLog(text);
  assert.deepEqual(e.map((x) => [x.output, x.ok, x.error]), [["C:\\1.mp4", false, "The Operation was interrupted by user"], ["C:\\2.mp4", true, undefined]]);
  const file = join(home, "log.txt");
  writeFileSync(file, Buffer.from("\ufeff" + text + block("C:\\1.mp4", ok), "utf16le"));
  assert.equal(m.lastLogEntry([join(home, "none.txt"), file], "c:\\1.MP4").ok, true, "the newest entry counts");
  assert.equal(m.lastLogEntry([file], "C:\\3.mp4"), undefined);
});

test("sequences are read from the saved project", () => {
  const file = join(home, "p.prproj");
  writeFileSync(file, gzipSync('<P><Sequence ObjectUID="u-1" ClassID="x"><Node/><Name>Cut &amp; paste</Name></Sequence><Sequence ObjectURef="u-1"/><Sequence ObjectUID="u-2"><Name>B</Name></Sequence></P>'));
  assert.deepEqual(m.projectSequences(file).map((s) => [s.id, s.name]), [["u-1", "Cut & paste"], ["u-2", "B"]]);
});

test("numbered images count as the finished file, older ones do not", () => {
  const dir = join(home, "png");
  mkdirSync(dir);
  for (const n of ["f0.png", "f1.png", "f2.png", "f3.png", "f4.png", "f5.png", "fx.png"]) writeFileSync(join(dir, n), "x");
  const job = { id: "job-1", status: "done", output: join(dir, "f.png"), startedAt: Date.now() - 500 };
  const r = m.checkOutputs(job);
  assert.equal(r.images, 6);
  assert.deepEqual(r.files.map((f) => f.path), [join(dir, "f0.png"), join(dir, "f5.png")]);
  assert.match(m.checkOutputs({ ...job, startedAt: Date.now() + 60_000 }).problem, /not on disk/);
});

test("a runner counts while it is fresh, or when it belongs to the open copy", () => {
  const b = { t: 100_000, session: 50_000, version: "1" };
  assert.equal(m.beatIsCurrent(b, null, 104_000), true);
  assert.equal(m.beatIsCurrent(b, null, 200_000), false);
  assert.equal(m.beatIsCurrent(b, { running: true, startedAt: 40_000 }, 200_000), true, "busy rendering");
  assert.equal(m.beatIsCurrent(b, { running: true, startedAt: 60_000 }, 200_000), false, "from before the restart");
  assert.equal(m.beatIsCurrent(null, { running: true, startedAt: 1 }), false);
});

/** Media Encoder as scripts see it: every add returns the same object, which points at the newest job. */
function load() {
  const calls = [], listeners = {}, wrapper = { setWorkArea: (...a) => { calls.push(["area", ...a]); return true; }, setRotation: (r) => { calls.push(["rotate", r]); return true; } };
  let queue = "stopped";
  const on = (name, f) => { (listeners[name] ??= []).push(f); };
  const fire = (name, e = {}) => (listeners[name] ?? []).forEach((f) => f(e));
  const add = (kind) => (...a) => { calls.push([kind, ...a]); if (/bad/.test(a[0])) { fire("onBatchItemCreationFailed", { srcFilePath: a[0], error: "Could not read from source." }); return null; } fire("onItemAddedToBatch"); return kind === "images" ? true : wrapper; };
  const host = { addEventListener: on, getBatchEncoderStatus: () => queue, runBatch: () => { queue = "running"; fire("onBatchEncoderStatusChanged", { batchEncoderStatus: queue }); }, stopBatch: () => { queue = "stopped"; }, pauseBatch: () => { queue = "paused"; } };
  const front = { addEventListener: on, addFileToBatch: add("file"), stitchFiles: add("stitch"), addDLToBatch: add("item"), addFileSequenceToBatch: add("images") };
  const global = {}, app = { getEncoderHost: () => host, getFrontend: () => front, getWatchFolder: () => null };
  const code = `${read("src/core/jsx/base.jsx")}\n${read("src/apps/mediaencoder/jsx/ops.jsx")}\nAIMCP_OPS;`;
  const job = () => vm.runInNewContext(code, { app, $: { global }, Folder: { myDocuments: { fsName: "D" }, startup: { fsName: "S" } } }); // every job file brings the commands again
  const call = (op, args = {}) => JSON.parse(JSON.stringify(job()[op](args)));
  return { call, calls, fire, listeners };
}
const file = (output, more = {}) => ({ source: "C:\\s.mp4", presetPath: "p.epr", presetName: "P", output, ...more });

test("a new job never keeps the last one's range or rotation", () => {
  const { call, calls } = load();
  call("add", file("C:\\1.mp4", { range: [1, 2], rotate: -90 }));
  call("add", file("C:\\2.mp4"));
  assert.deepEqual(calls.filter((c) => c[0] !== "file"), [["area", 3, 1, 2], ["rotate", 270], ["area", 0, 0, 0], ["rotate", 0]]);
  assert.throws(() => call("add", file("c:\\2.MP4")), /already writes to/);
});

test("only the job added last can be changed", () => {
  const { call, calls, fire } = load();
  const a = call("add", file("C:\\1.mp4")).job.id;
  assert.deepEqual(call("setJob", { id: a, rotate: 90 }).accepted, ["rotate"]);
  assert.equal(calls.filter((c) => c[0] === "area").length, 1, "its range stays as it was");
  const b = call("add", file("C:\\2.mp4")).job.id;
  assert.throws(() => call("setJob", { id: a, rotate: 90 }), /added last/);
  fire("onItemAddedToBatch"); // the user adds a file in Media Encoder
  assert.throws(() => call("setJob", { id: b, rotate: 90 }), /added last/);
  const c = call("add", file("C:\\3.mp4")).job.id;
  assert.equal(call("add", file("C:\\4.mp4", { source: "C:\\bad.mp4" })).refused, true);
  assert.throws(() => call("setJob", { id: c, rotate: 90 }), /added last/);
  assert.match(call("failure", { since: 0 }).error, /Could not read/);
});

test("progress and results come from the encoder's events", () => {
  const { call, fire, listeners } = load();
  const id = call("add", file("C:\\1.mp4")).job.id, get = (x = id) => call("jobs", { id: x }).job;
  call("queue", { op: "start" });
  fire("onItemEncodingStarted", { sourceFilePath: "C:\\s.mp4", outputFilePath: "C:/1_1.mp4" });
  for (const progress of [0.4, 0, "", 0.2]) fire("onEncodingItemProgressUpdate", { progress });
  assert.deepEqual([get().status, get().progress, get().output, get().askedOutput], ["encoding", 0.4, "C:/1_1.mp4", "C:\\1.mp4"]);
  fire("onItemEncodeComplete", { outputFilePath: "C:\\1_1.mp4", result: "True" });
  assert.equal(get().status, "done");
  // A job of the user's appears once it renders. A stopped job is reported twice.
  fire("onItemEncodingStarted", { sourceFilePath: "C:\\u.mov", outputFilePath: "C:\\u.mp4" });
  call("queue", { op: "stop" });
  for (let i = 0; i < 2; i++) fire("onItemEncodeComplete", { outputFilePath: "C:\\u.mp4", result: "False" });
  const all = call("jobs");
  assert.deepEqual(all.jobs.map((j) => [j.source, j.status, j.addedByMcp]), [["C:\\s.mp4", "done", true], ["C:\\u.mov", "stopped", undefined]]);
  assert.ok(Object.values(listeners).every((l) => l.length === 1), "listeners are added once per session");
  assert.throws(() => call("queue", { op: "pause" }), /nothing to pause/);
  assert.throws(() => get("job-99"), /no job job-99/);
});

test("the runner claims jobs, runs each once, and comes back when its timer is dropped", () => {
  const files = new Map(), ran = [], tasks = new Map();
  let now = 1_000_000, next = 1;
  const norm = (p) => String(p).replace(/\\/g, "/");
  class File { constructor(p) { this.fsName = norm(p); this.name = this.fsName.split("/").pop(); } get modified() { return new Date(files.get(this.fsName)?.t ?? 0); } open() { return true; } write(t) { files.set(this.fsName, { t: now, text: t }); } close() {} remove() { return files.delete(this.fsName); }
    rename(n) { const f = files.get(this.fsName); if (!f) return false; files.delete(this.fsName); files.set(this.fsName.replace(/[^/]*$/, n), f); return true; } }
  class Folder { constructor(p) { this.fsName = norm(p); this.exists = true; } create() { return true; }
    getFiles(mask) { const re = new RegExp("/jobs/[^/]*" + mask.replace(/\./g, "\\.").replace(/\*/g, "[^/]*").replace(/^\[\^\/\]\*/, "") + "$"); return [...files.keys()].filter((f) => re.test(f)).map((f) => new File(f)); } }
  class Clock extends Date { constructor(...a) { super(...(a.length ? a : [now])); } }
  const global = {}, box = { File, Folder, Date: Clock, isFinite, app: { scheduleTask: (code) => { tasks.set(next, code); return next++; }, cancelTask: (id) => tasks.delete(id) },
    $: { global, os: "Windows", getenv: (n) => (n === "ADOBE_MCP_HOME" ? "/h" : ""), evalFile: (f) => ran.push(f.name) } };
  files.set("/h/mediaencoder/jobs/1-old.jsx", { t: now - 60_000 });
  const src = read("plugins/mediaencoder-runner/runner.jsx");
  vm.runInNewContext(src, box);
  const R = global.__adobeMcpMeRunner, tick = () => { now += 200; R.tick(); };
  assert.equal(files.has("/h/mediaencoder/jobs/1-old.jsx"), false, "jobs from before the start are not run");
  assert.equal(JSON.parse(files.get("/h/mediaencoder/runner.json").text).session, 1_000_000);
  files.set("/h/mediaencoder/jobs/3.jsx", { t: now });
  files.set("/h/mediaencoder/jobs/2.jsx", { t: now });
  tick(); tick();
  assert.deepEqual(ran, ["2.jsx.run", "3.jsx.run"]);
  assert.deepEqual([...files.keys()], ["/h/mediaencoder/runner.json"]);
  assert.equal(R.watch("p"), "ok");
  assert.equal(tasks.size, 2);
  now += 10_000; // Media Encoder dropped both timers
  assert.equal(R.watch("p"), "guard main");
  assert.equal(R.revived, 1);
  assert.equal(tasks.size, 2, "the old timers are cancelled, not doubled");
  const version = /VERSION = "([\d.]+)"/.exec(src)[1];
  assert.ok(read("plugins/mediaencoder-runner/CSXS/manifest.xml").includes(`"${version}"`), "manifest has the same version");
  assert.ok(existsSync(new URL("../plugins/mediaencoder-runner/index.html", import.meta.url)));
});
