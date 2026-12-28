// Runs the Media Encoder plugin against a stand-in for Adobe's documented API (27.0).
// It checks our logic; whether Media Encoder behaves as documented needs a live test.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const code = readFileSync(new URL("../plugins/mediaencoder/main.js", import.meta.url), "utf8");
const S = { WAITING: 0, ENCODING: 1, DONE: 2, DONE_WARNING: 3, FAILED: 4, PAUSED: 5, STOPPED: 6, SKIPPED: 7, INVALID: 8 };

function load({ finish = false } = {}) {
  let state = 0, n = 0;
  const groups = new Map(), jobs = new Map(), calls = [];
  const guid = () => `00000000-0000-0000-0000-${String(++n).padStart(12, "0")}`;
  const addJob = (group, presetPath, output) => {
    const id = guid();
    const job = { batchItemID: id, groupID: group.id, encodingTime: 2, status: S.WAITING, getStatus() { return this.status; }, isInFinalState() { return this.status === S.DONE; },
      getEncodeProgress: () => 40, getEncodeProgressMessage: () => "", getErrorText: () => "", getLogOutput: () => '{"error":""}', getOutputFilePath: () => output, getOutputFilesAfterExport: () => [output],
      getPresetName: () => presetPath, getVideoSummary: () => "H.264", getAudioSummary: () => "AAC", getBitrateSummary: () => "10 Mbps", getGroup: () => group, moveToTop() { calls.push("top"); return true; },
      setCustomInAndOutPoints(a, b) { calls.push(["range", a.s, b.s]); }, setRotation(r) { calls.push(["rotate", r]); }, setWorkAreaType(w) { calls.push(["work", w]); }, WORKAREATYPE_ENTIRE_SEQUENCE: 4 };
    for (const k in S) job["STATUS_" + k] = S[k];
    jobs.set(id, job); group.outs.push(job);
    return job;
  };
  const addGroup = (preset, output) => {
    const g = { id: guid(), outs: [], getOutputs() { return this.outs; }, getOutputCount() { return this.outs.length; }, addOutput(p, o) { return addJob(this, p, o); } };
    groups.set(g.id, g);
    const j = addJob(g, preset, output);
    return { jobGroupId: g.id, jobId: j.batchItemID, message: "", outputPath: output, result: 0 };
  };
  const preset = (name, format, path, type = "system") => ({ getDisplayName: () => name, getID: () => "id-" + path, getFormatName: () => format, getPresetType: () => type, getFolderDisplayPath: () => "", getFilePath: () => path, getComments: () => "", isIngestPreset: () => false, getSummaryJSON: () => '{"w":1920}' });
  const presets = [preset("HQ 1080p", "H.264", "/p/a.epr"), preset("Match Source", "H.264", "/p/b.epr"), preset("Match Source", "HEVC", "/p/c.epr"), preset("Mine", "QuickTime", "/p/d.epr", "custom")];
  class RenderOptions { setCustomInAndOutPoints(a, b) { this.range = [a.s, b.s]; } setRotation(r) { this.rotation = r; } setOverwriteOutputFile(v) { this.overwrite = v; } setIncludeSourceXMP() {} setImportSequencesNatively() {} setWorkAreaType(w) { this.work = w; } }
  RenderOptions.WORKAREATYPE_IN_TO_OUT_POINTS = 1;
  const watch = [];
  const ame = {
    RenderOptions,
    TickTime: { createWithSeconds: (s) => ({ s }) },
    PresetManager: { userPresetsLocation: "/u", getFormatNameList: () => ["H.264", "HEVC", "QuickTime"], getPresetsForFormat: (f) => presets.filter((p) => p.getFormatName() === f), findPresetByID: () => null, findPresetsByName: (x) => presets.filter((p) => p.getDisplayName() === x), loadPresetFromFile: (p) => presets.find((x) => x.getFilePath() === p) ?? null },
    ProgressCategoryContainer: { getContainer: () => ({ getOrCreateProgressCategory: () => ({ getProgressItems: () => [...groups.values()].map((g) => ({ referenceId: { toString: () => g.outs[0].batchItemID }, getTitle: () => "title" })) }) }) },
    WatchFolder: { getAllWatchFolders: async () => watch, createWatchFolder: async (filePath, destinationPath, presetPath) => { const w = { id: guid(), filePath, destinationPath, presetPath, getOutputs: async () => [] }; watch.push(w); return w; }, removeAllWatchFolders: async () => { watch.length = 0; return true; } },
    RenderQueue: {
      PROGRESS_CATEGORY_ID: "x",
      getInstance: () => ({ getStatus: () => state }),
      getJob: (id) => jobs.get(id) ?? null,
      getMissingAssets: () => [],
      getProjectItems: async () => [{ id: "s1", name: "Final", type: "sequence" }, { id: "s2", name: "Dup", type: "sequence" }, { id: "s3", name: "Dup", type: "sequence" }],
      enqueueFile: async (f, p, o, opts) => { calls.push(["file", f, p, o, opts]); if (f === "/bad") throw { result: 1, message: "unsupported file" }; return addGroup(p, o); },
      enqueueProjectItem: async (f, i, p, o, opts) => { calls.push(["item", f, i, p, o, opts]); return addGroup(p, o); },
      stitchFiles: async (f, p, o) => { calls.push(["stitch", f]); return addGroup(p, o); },
      enqueueImagesAsSequence: async (d, f, p, o) => { addGroup(p, o); return true; },
      start: async () => { state = 2; for (const j of jobs.values()) j.status = finish ? S.DONE : S.ENCODING; if (finish) state = 0; return true; },
      stop: async () => { state = 0; return true; }, pause: async () => { state = 1; return true; },
      stopCurrent: async () => { for (const j of jobs.values()) j.status = S.STOPPED; return true; },
      removeAllJobs: async () => { jobs.clear(); groups.clear(); return true; },
    },
  };
  let setup = null;
  const stubs = { mediaencoder: ame, uxp: { entrypoints: { setup: (s) => { setup = s; } }, storage: { localFileSystem: {} }, host: { version: "27.0.1" } } };
  const req = (name) => { if (name in stubs) return stubs[name]; throw new Error("no module " + name); };
  const document = { getElementById: () => ({ textContent: "", className: "", style: {} }) };
  // Our own waits run at once; the reconnect timer never fires.
  const timer = (fn, ms) => { if (ms <= 100) queueMicrotask(fn); return 0; };
  const { COMMANDS } = new Function("require", "document", "WebSocket", "setTimeout", code + "\n;return { COMMANDS };")(req, document, function () {}, timer);
  assert.ok(setup?.panels?.adobeMcpPanel);
  return { C: COMMANDS, calls, addGroup, jobs, setState: (s) => { state = s; } };
}

test("plugin version matches its manifest", () => {
  const m = JSON.parse(readFileSync(new URL("../plugins/mediaencoder/manifest.json", import.meta.url), "utf8"));
  assert.equal(/const PLUGIN_VERSION = "([^"]+)"/.exec(code)[1], m.version);
  assert.equal(m.host.app, "ame");
});

test("adds a file with options and does not start the queue", async () => {
  const { C, calls } = load();
  const r = await C.add({ source: "/a.mov", preset: "HQ 1080p", output: "/o.mp4", range: [1, 3], overwrite: true });
  assert.equal(r.job.status, "waiting");
  assert.equal(r.queue, "stopped");
  assert.deepEqual(r.applied, ["added to the queue"]);
  assert.deepEqual(r.notReadBack.options, ["range", "overwrite"]);
  const [, , p, , o] = calls.find((c) => c[0] === "file");
  assert.equal(p, "/p/a.epr");
  assert.deepEqual([o.range, o.overwrite], [[1, 3], true]);
});

test("start says how many other jobs render too", async () => {
  const { C, addGroup } = load();
  addGroup("/p/a.epr", "/users-own.mp4");
  const r = await C.add({ source: "/a.mov", preset: "HQ 1080p", output: "/o.mp4", start: true });
  assert.equal(r.queue, "running");
  assert.match(r.alsoRendering, /^1 other/);
});

test("lists jobs other apps added", async () => {
  const { C, addGroup } = load();
  addGroup("/p/a.epr", "/users-own.mp4");
  const r = await C.jobs({});
  assert.equal(r.total, 1);
  assert.equal(r.jobs[0].output, "/users-own.mp4");
  assert.equal(r.jobs[0].addedByMcp, undefined);
  assert.equal((await C.jobs({ id: r.jobs[0].id })).job.video, "H.264");
});

test("ambiguous and unknown names are refused, not guessed", async () => {
  const { C } = load();
  await assert.rejects(C.add({ source: "/a", preset: "Match Source", output: "/o" }), /Several presets/);
  await assert.rejects(C.add({ source: "/a", preset: "Nope", output: "/o" }), /no preset named/);
  await assert.rejects(C.add({ source: "/a.prproj", item: "Dup", preset: "Mine", output: "/o" }), /2 items are named/);
  await assert.rejects(C.add({ source: "/a.prproj", item: "Gone", preset: "Mine", output: "/o" }), /no sequence or composition/);
  const ok = await C.add({ source: "/a", preset: "match source", format: "hevc", output: "/o" });
  assert.equal(ok.preset.path, "/p/c.epr");
});

test("a rejected file keeps Media Encoder's reason", async () => {
  const { C } = load();
  await assert.rejects(C.add({ source: "/bad", preset: "Mine", output: "/o" }), /unsupported file/);
});

test("image sequences are matched to the new job", async () => {
  const { C, addGroup, calls } = load();
  addGroup("/p/a.epr", "/users-own.mp4");
  const r = await C.add({ imageFolder: "/i", firstImage: "/i/1.png", preset: "Mine", output: "/seq.mov", range: [0, 1] });
  assert.equal(r.job.output, "/seq.mov");
  assert.deepEqual(calls.at(-1), ["range", 0, 1]);
});

test("changes a waiting job, refuses a running one", async () => {
  const { C, jobs } = load();
  const { job } = await C.add({ source: "/a", preset: "Mine", output: "/o" });
  const r = await C.setJob({ id: job.id, rotate: -90, addOutput: { preset: "HQ 1080p", output: "/o2.mp4" } });
  assert.equal(r.newJob.output, "/o2.mp4");
  assert.equal(r.failed, undefined);
  assert.equal((await C.jobs({})).total, 2);
  jobs.get(job.id).status = S.ENCODING;
  await assert.rejects(C.setJob({ id: job.id, rotate: 90 }), /is encoding/);
});

test("queue: pause, stop, skip, and clear only what was listed", async () => {
  const { C } = load();
  await C.add({ source: "/a", preset: "Mine", output: "/o", start: true });
  await assert.rejects(C.queue({ op: "clear", expectedJobs: 1 }), /only clears a stopped queue/);
  assert.deepEqual((await C.queue({ op: "pause" })).applied, ["pause"]);
  assert.deepEqual((await C.queue({ op: "start" })).applied, ["start"]);
  assert.equal((await C.queue({ op: "skipCurrent" })).job.status, "stopped");
  assert.deepEqual((await C.queue({ op: "stop" })).applied, ["stop"]);
  await assert.rejects(C.queue({ op: "clear", expectedJobs: 5 }), /1 job\(s\), not 5/);
  const r = await C.queue({ op: "clear", expectedJobs: 1 });
  assert.deepEqual([r.removed, r.left], [1, 0]);
});

test("a job that ends at once still counts as started", async () => {
  const { C } = load({ finish: true });
  await C.add({ source: "/a", preset: "Mine", output: "/o" });
  const r = await C.queue({ op: "start" });
  assert.deepEqual(r.applied, ["start"]);
});

test("presets: formats, search, settings", async () => {
  const { C } = load();
  assert.equal((await C.presets({})).formats.length, 3);
  assert.deepEqual((await C.presets({ search: "match hevc" })).presets.map((p) => p.path), ["/p/c.epr"]);
  assert.equal((await C.presets({ type: "custom" })).total, 1);
  assert.equal((await C.presets({ preset: "HQ 1080p" })).preset.settings.w, 1920);
});

test("watch folders: create, list, remove all with the right number", async () => {
  const { C } = load();
  assert.deepEqual((await C.watchFolders({ op: "create", folder: "/w", destination: "/d", preset: "Mine" })).applied, ["create"]);
  assert.equal((await C.watchFolders({ op: "list" })).watchFolders.length, 1);
  await assert.rejects(C.watchFolders({ op: "removeAll", expectedFolders: 3 }), /1 watch folder/);
  assert.deepEqual((await C.watchFolders({ op: "removeAll", expectedFolders: 1 })).applied, ["removeAll"]);
});
