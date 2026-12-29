// Animate: easing, shapes, exports, the job file and the background runner's protocol.
import test from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import vm from "node:vm";

const home = mkdtempSync(join(tmpdir(), "adobe-mcp-an-test-"));
process.env.ADOBE_MCP_HOME = home;
// No real program is started, and the runner on this computer is not looked for.
process.env.APPDATA = join(home, "none");
const out = join(home, "an.mjs");
await build({ stdin: { contents: 'export * from "./src/apps/animate/ease.ts";export * from "./src/apps/animate/shapes.ts";export * from "./src/apps/animate/output.ts";export * from "./src/apps/animate/bridge.ts";', resolveDir: process.cwd(), loader: "ts" }, bundle: true, platform: "node", format: "esm", outfile: out, loader: { ".jsx": "text" } });
const m = await import(pathToFileURL(out).href);

/** Height of a Bezier chain at time x. */
function at(points, x) {
  for (let i = 0; i + 3 < points.length; i += 3) {
    const [p0, p1, p2, p3] = points.slice(i, i + 4);
    if (x > p3.x && i + 6 < points.length) continue;
    let lo = 0, hi = 1;
    const f = (k, t) => (1 - t) ** 3 * p0[k] + 3 * (1 - t) ** 2 * t * p1[k] + 3 * (1 - t) * t * t * p2[k] + t ** 3 * p3[k];
    for (let n = 0; n < 40; n++) { const t = (lo + hi) / 2; if (f("x", t) < x) lo = t; else hi = t; }
    return f("y", (lo + hi) / 2);
  }
}

test("easing: names, numbers and curves", () => {
  assert.deepEqual(m.easeSpec(150), { amount: 100 });
  assert.deepEqual(m.easeSpec("linear"), { amount: 0 });
  assert.equal(m.easeSpec(undefined), undefined);
  assert.deepEqual(m.easeSpec("easeOutBack"), m.easeSpec("backOut"));
  assert.deepEqual(m.easeSpec("ease-in-out"), m.easeSpec("easeInOut"));
  assert.deepEqual(m.easeSpec([0.1, 0.2, 0.3, 1.4]).points[2], { x: 0.3, y: 1.4 });
  assert.throws(() => m.easeSpec([2, 0, 1, 1]), /between 0 and 1/);
  assert.throws(() => m.easeSpec("wobble"), /no ease/);
  for (const n of m.EASE_NAMES.slice(1)) {
    const p = m.easeSpec(n).points;
    assert.equal(p.length % 3, 1, n);
    assert.deepEqual([p[0], p.at(-1)], [{ x: 0, y: 0 }, { x: 1, y: 1 }], n);
    for (let i = 3; i < p.length; i += 3) assert.ok(p[i].x > p[i - 3].x, `${n} runs backwards`);
  }
  const bounce = m.easeSpec("bounceOut").points, elastic = m.easeSpec("elasticOut").points;
  assert.ok(Math.abs(at(bounce, 0.2) - 7.5625 * 0.04) < 0.01);
  assert.ok(Math.abs(at(bounce, 0.545) - 0.75) < 0.01);
  assert.ok(at(elastic, 0.14) > 1.2, "elastic goes past the end");
});

test("shapes become paths", () => {
  assert.equal(m.color("#0f8"), "#00ff88");
  assert.equal(m.color("NONE"), "none");
  assert.throws(() => m.color("blue"));
  assert.deepEqual(m.prepareShape({ type: "oval", center: [50, 40], radius: 10, fill: "#fff" }, 0), { type: "oval", fill: "#fff", x: 40, y: 30, width: 20, height: 20 });
  const star = m.prepareShape({ type: "star", center: [0, 0], radius: 10 }, 0).subpaths[0];
  assert.equal(star.points.length, 10);
  assert.deepEqual(star.points[0].a, [0, -10]);
  assert.ok(star.closed);
  const line = m.prepareShape({ type: "path", points: [[0, 0], [5, 5]] }, 0).subpaths[0];
  assert.equal(line.closed, false);
  assert.deepEqual(m.prepareShape({ type: "path", d: "M0 0 L10 0", scale: 2, x: 5, y: 1 }, 0).subpaths[0].points[1].a, [25, 1]);
  assert.throws(() => m.prepareShape({ type: "line", from: [0, 0] }, 2), /Shape 3 \(line\) needs from and to/);
  assert.throws(() => m.prepareShape({ type: "polygon" }, 0), /center and radius/);
});

test("video: stage colour, and sounds at their frames", () => {
  const v = { dir: "d", pattern: "f%04d.png", start: 13, count: 24, fps: 24, width: 640, height: 360, background: "#102030", firstFrame: 13 };
  const args = m.videoArgs({ ...v, out: "a.mp4", sounds: [{ item: "a", file: "a.wav", frame: 25, length: 12, sync: "stream" }, { item: "b", file: "b.wav", frame: 1, length: 1, sync: "event", loops: 3 }, { item: "c", file: null, frame: 1, length: 1 }] });
  const f = args[args.indexOf("-filter_complex") + 1];
  assert.match(f, /color=c=0x102030:s=640x360:r=24/);
  assert.match(f, /\[1:a\][^;]*atrim=0:0\.5000[^;]*adelay=500:all=1/);
  assert.match(f, /\[2:a\][^;]*atrim=0\.5000,asetpts=PTS-STARTPTS[^;]*adelay=0/); // started before the first frame shown
  assert.match(f, /amix=inputs=2/);
  assert.equal(args[args.indexOf("-stream_loop") + 1], "2");
  assert.equal(args[args.indexOf("-start_number") + 1], "13");
  assert.ok(m.videoArgs({ ...v, out: "a.gif", loop: false }).join(" ").includes("-loop -1"));
  assert.ok(m.videoArgs({ ...v, out: "a.mov" }).includes("yuva444p10le"));
});

test("publish settings and compiler messages", () => {
  const xml = '<profile><Quality>80</Quality><Property name="loop">true</Property><Property name="templateTitle">A</Property></profile>';
  const c = m.changeProfile(xml, { loop: false, Quality: 60, templateTitle: "a<b", nope: 1, "x y": 1 });
  assert.deepEqual(c.unknown, ["nope", "x y"]);
  assert.match(c.xml, /<Quality>60<\/Quality><Property name="loop">false<\/Property><Property name="templateTitle">a&lt;b</);
  assert.equal(m.profileSettings(c.xml).loop, "false");
  const r = m.compilerReport("**Error** Scene 1, Layer 'A', Frame 1, Line 1\t1120: Access of undefined property x.\r\nx = 1;\r\nTotal: 1 Error(s), 0 Warning(s)\r\n");
  assert.equal(r.errors, 1);
  assert.equal(r.messages.length, 2);
});

/** Just enough of Animate's scripting for a job: files in memory. */
function fakeAnimate() {
  const files = {};
  const FLfile = {
    platformPathToURI: (p) => "file:" + p, exists: (f) => f in files, write: (f, t) => { files[f] = t; return true; },
    copy: (a, b) => { files[b] = files[a]; return true; }, remove: (f) => delete files[f],
  };
  return { files, FLfile, fl: { suppressAlerts: false, showIdleMessage() {} } };
}
const base = readFileSync(new URL("../src/core/jsx/base.jsx", import.meta.url), "utf8");
const job = (body, args, lib = base) => m.buildJsflJob(lib, "7", body, args, "r", "c", "s");

test("job file: result, errors, cancelled jobs, no alerts", () => {
  const run = (src, cancelled) => { const a = fakeAnimate(); if (cancelled) a.files["file:c"] = "1"; vm.runInNewContext(src, a); return a; };
  const ok = run(job('fl.seen = fl.suppressAlerts; return { t: args.t, n: 1 };', { t: 'é "x"\n' }));
  assert.deepEqual(JSON.parse(ok.files["file:r"]).result, { t: 'é "x"\n', n: 1 });
  assert.equal(ok.fl.seen, true, "questions from Animate are off while a script runs");
  assert.equal(ok.fl.suppressAlerts, false, "and back afterwards");
  assert.ok(!("file:r.tmp" in ok.files));
  const bad = run(job("return nothing.here;", {}));
  assert.equal(JSON.parse(bad.files["file:r"]).ok, false);
  assert.equal(bad.fl.suppressAlerts, false);
  // A syntax error must come back as an error: in the file itself it would open an alert.
  assert.match(JSON.parse(run(job("return (;", {})).files["file:r"]).error.message, /Unexpected|expected/i);
  assert.deepEqual(Object.keys(run(job("return 1;", {}), true).files), ["file:c"]);
  assert.ok(/^[\x00-\x7f]*$/.test(job("return 'ü';", { a: "日本" }, "")), "ASCII only");
});

test("the runner claims jobs, runs them once and shows that it is alive", async () => {
  const root = join(home, "animate"), jobs = join(root, "jobs");
  mkdirSync(jobs, { recursive: true });
  const ran = [];
  const timers = [], win = { __adobe_cep__: { evalScript: (code, done) => { ran.push(code); done(""); } } };
  const src = readFileSync(new URL("../plugins/animate/runner.js", import.meta.url), "utf8");
  const { createRequire } = await import("node:module");
  const req = createRequire(import.meta.url);
  vm.runInNewContext(src, { require: (n) => (n === "fs" ? { ...req("fs"), watch: () => ({}) } : req(n)), process, window: win, setInterval: (f) => timers.push(f), Date, JSON, console });
  assert.equal(m.runnerState(root).alive, true);
  assert.equal(m.runnerState(root, Date.now() + 10_000).alive, false, "an old heartbeat does not count");
  writeFileSync(join(jobs, "100-ab12.jsfl"), "x");
  writeFileSync(join(jobs, "101-ab12.cli.jsfl"), "x"); // for the command line: not the runner's
  writeFileSync(join(jobs, "102-ab12.jsfl.tmp"), "x"); // still being written
  timers.forEach((f) => f());
  assert.equal(ran.length, 1);
  assert.match(ran[0], /fl\.runScript\(FLfile\.platformPathToURI\(".*100-ab12\.run\.jsfl"\)\)/);
  assert.deepEqual(readdirSync(jobs).sort(), ["101-ab12.cli.jsfl", "102-ab12.jsfl.tmp"]);
  // The server leaves a job to a living runner and starts nothing.
  const file = join(jobs, "200-cd.jsfl");
  writeFileSync(file, "x");
  const d = m.deliver({ executable: "does-not-exist", running: true }, file, root);
  timers.forEach((f) => f());
  assert.deepEqual(await d.done, {});
  assert.equal(ran.length, 2);
  assert.ok(!existsSync(file));
});
