import test from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const out = join(mkdtempSync(join(tmpdir(), "au-")), "au.mjs");
await build({ stdin: { contents: 'export * from "./src/apps/audition/sesx.ts";export * from "./src/apps/audition/units.ts";export * from "./src/apps/audition/effects.ts";export * from "./src/core/xml.ts";', resolveDir: process.cwd(), loader: "ts" }, bundle: true, platform: "node", format: "esm", outfile: out });
const m = await import(pathToFileURL(out).href);
const src = { path: "C:/a/voice.wav", seconds: 10, channels: 2 };
const make = (rate = 48000) => m.newSession({ sampleRate: rate, bitDepth: 32, channels: "stereo" }, () => []);

test("units: dB, Hz and the fader curve", () => {
  assert.ok(Math.abs(m.fromUnit("Hard Limiter", "Maximum Amplitude", "-3 dB") - 0.97) < 1e-6);
  assert.equal(m.fromUnit("Amplify", "Left", 0.5), 0.5);
  assert.throws(() => m.fromUnit("Hard Limiter", "Maximum Amplitude", "20 dB"));
  assert.throws(() => m.fromUnit("Hard Limiter", "Maximum Amplitude", "100 Hz"));
  assert.ok(Math.abs(m.dbToFader(0) - 0.65) < 1e-6);
  for (const db of [-30, -12, -6, 0, 6, 12]) assert.ok(Math.abs(m.faderToDb(m.dbToFader(db)) - db) < 0.05, String(db));
  const p = "High-Pass Cutoff Frequency";
  assert.ok(m.fromUnit("Parametric Equalizer", p, "1000 Hz", 44100) > m.fromUnit("Parametric Equalizer", p, "1000 Hz", 48000));
});

test("a session survives writing, reading and describing", () => {
  const s = make(44100), t = s.addTrack({ name: "Voice" });
  s.addTrack({ type: "bus", name: "Verb" });
  s.addClip(t, { file: src.path, start: 1, in: 2, out: 5, fadeIn: 0.5 }, src);
  s.set(t, { volume: -6, pan: 25, eq: { highPass: 80 }, sends: [{ bus: "Verb", volume: -12 }], effects: [{ effect: "Hard Limiter", params: { "Maximum Amplitude": "-1 dB" } }] });
  const xml = s.toString(), again = new m.Session(xml, () => []);
  assert.equal(again.toString(), xml, "lossless");
  const v = again.describe().tracks[0];
  assert.equal(v.name, "Voice");
  assert.ok(Math.abs(v.volume + 6) < 0.01);
  assert.equal(v.clips[0].start, 1);
  assert.equal(v.clips[0].duration, 3);
  assert.equal(v.effects[0].effect, "Hard Limiter");
  assert.equal(v.effects[0].changed["Maximum Amplitude"], "-1 dB");
});

test("mistakes are refused, not guessed", () => {
  const s = make(), t = s.addTrack({ name: "A" });
  assert.throws(() => s.addClip(t, { file: src.path, out: 20 }, src), /10 s long/);
  assert.throws(() => s.set(t, { effects: [{ effect: "No such effect" }] }));
  assert.throws(() => s.set(t, { effects: [{ effect: "Amplify", params: { Nope: 1 } }] }));
  assert.throws(() => s.set(t, { sends: [{ bus: "Missing" }] }));
  assert.throws(() => s.track("B"));
});

test("a clip's source is the part it plays, wherever the session moved", () => {
  const s = make(), t = s.addTrack({ name: "Voice" });
  s.addClip(t, { file: src.path, start: 2, in: 1, out: 4 }, src);
  const [c, ...more] = s.sources(t, "C:/elsewhere");
  assert.equal(more.length, 0);
  assert.equal(c.file.replace(/\\/g, "/"), src.path);
  assert.deepEqual([c.start, c.from, c.seconds], [2, 1, 3]);
});

test("effects that crash Audition are not offered", () => {
  const names = m.EFFECTS.map((e) => e.name);
  for (const n of ["Dry/Wet Mixer", "Enhance Audio"]) assert.ok(!names.includes(n), n);
  assert.equal(new Set(names).size, names.length);
});

test("xml: text, entities and comments are kept", () => {
  const x = '<?xml version="1.0"?>\n<a b="1 &amp; 2"><!-- c --><d>x &lt; y</d><e/><![CDATA[raw <>]]></a>';
  assert.equal(m.writeXml(m.parseXml(x)).trim(), x);
});
