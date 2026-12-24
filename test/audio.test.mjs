import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { build } from "esbuild";

const out = await build({
  stdin: { contents: 'export * from "./src/core/audio.ts";', resolveDir: ".", loader: "ts" },
  bundle: true, platform: "node", format: "esm", write: false,
});
const A = await import("data:text/javascript;base64," + Buffer.from(out.outputFiles[0].text).toString("base64"));

const RATE = 16000;
// Deterministic noise so the tests never flake.
let seed = 1;
const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647 - 0.5; };

/** Speech-like tone bursts at the given [start, end] seconds over a quiet noise floor. */
function speech(total, bursts) {
  const s = new Float32Array(Math.round(total * RATE));
  for (let i = 0; i < s.length; i++) s[i] = rnd() * 0.002;
  for (const [a, b] of bursts) for (let i = Math.round(a * RATE); i < Math.round(b * RATE); i++) s[i] += 0.3 * Math.sin(i * 0.15) * (0.6 + 0.4 * Math.sin(i * 0.002));
  return s;
}

const near = (a, b, eps, msg) => assert.ok(Math.abs(a - b) <= eps, `${msg ?? ""} ${a} vs ${b}`);

test("silence: finds the pauses between speech, padded", () => {
  const s = speech(10, [[1, 3], [4.5, 7], [7.3, 9]]);
  const r = A.findSilence(s, RATE, { minSilence: 0.5, padding: 0.1 });
  assert.equal(r.silences.length, 3, JSON.stringify(r.silences));
  near(r.silences[0].start, 0, 0.001, "lead-in starts at 0");
  near(r.silences[0].end, 0.9, 0.05);
  near(r.silences[1].start, 3.1, 0.05);
  near(r.silences[1].end, 4.4, 0.05);
  near(r.silences[2].start, 9.1, 0.05);
  near(r.silences[2].end, 10, 0.001, "tail runs to the end");
  // The 0.3 s gap is shorter than minSilence, so it stays.
  assert.ok(!r.silences.some((x) => x.start > 7 && x.end < 7.4));
  assert.equal(r.speech.length, 2);
  assert.ok(r.thresholdDb < -20 && r.thresholdDb > -60);
});

test("ranges: normalize, invert and the timeline after cuts", () => {
  assert.deepEqual(A.normalizeRanges([{ start: 5, end: 6 }, { start: 1, end: 2 }, { start: 1.5, end: 3 }, { start: 9, end: 20 }], 0, 10),
    [{ start: 1, end: 3 }, { start: 5, end: 6 }, { start: 9, end: 10 }]);
  assert.deepEqual(A.invert([{ start: 1, end: 3 }, { start: 5, end: 6 }], 0, 8), [{ start: 0, end: 1 }, { start: 3, end: 5 }, { start: 6, end: 8 }]);
  assert.deepEqual(A.keptAfterCuts([{ start: 1, end: 3 }], 5), [{ start: 0, end: 1, at: 0 }, { start: 3, end: 5, at: 1 }]);
});

test("beats: a 120 BPM click track", () => {
  const total = 12, s = new Float32Array(total * RATE);
  for (let i = 0; i < s.length; i++) s[i] = rnd() * 0.001;
  for (let t = 0.25; t < total; t += 0.5) for (let k = 0; k < 400; k++) s[Math.round(t * RATE) + k] += Math.exp(-k / 80) * Math.sin(k * 0.9) * 0.8;
  const r = A.findBeats(s, RATE);
  near(r.bpm, 120, 1.5, "bpm");
  assert.ok(r.beats.length >= 20 && r.beats.length <= 25, `beats ${r.beats.length}`);
  for (const b of r.beats.slice(1, -1)) near(((b - 0.25) / 0.5) % 1 < 0.5 ? ((b - 0.25) / 0.5) % 1 : ((b - 0.25) / 0.5) % 1 - 1, 0, 0.08, "on the grid");
  assert.ok(r.onsets.length >= 20);
});

test("sync: finds where a clip sits inside a longer recording", () => {
  const ref = speech(30, [[1, 2.2], [3, 3.4], [5.1, 7], [8, 8.3], [10, 12.5], [14, 14.2], [16, 19], [21, 21.7], [24, 27]]);
  const start = 9.37, len = 12;
  const clip = new Float32Array(Math.round(len * RATE));
  for (let i = 0; i < clip.length; i++) clip[i] = ref[Math.round(start * RATE) + i] * 0.4 + rnd() * 0.004; // another mic: quieter, own noise
  const r = A.findOffset(ref, clip, RATE);
  near(r.offset, start, 0.011, "offset");
  assert.ok(r.confidence > 0.5, `confidence ${r.confidence}`);
  // A clip that starts before the reference gives a negative offset.
  const early = new Float32Array(Math.round(8 * RATE));
  for (let i = 0; i < early.length; i++) { const j = i - Math.round(2 * RATE); early[i] = j >= 0 ? ref[j] * 0.5 : rnd() * 0.002; }
  near(A.findOffset(ref, early, RATE).offset, -2, 0.011, "negative offset");
});

test("ducking: keyframes dip under speech and merge short gaps", () => {
  const r = A.duckKeyframes([{ start: 2, end: 4 }, { start: 4.5, end: 6 }, { start: 12, end: 13 }], 0, 20, { duckDb: -12, attack: 0.25, release: 0.5, minGap: 1 });
  assert.equal(r.ranges.length, 2);
  assert.deepEqual(r.keyframes, [
    { time: 1.75, db: 0 }, { time: 2, db: -12 }, { time: 6, db: -12 }, { time: 6.5, db: 0 },
    { time: 11.75, db: 0 }, { time: 12, db: -12 }, { time: 13, db: -12 }, { time: 13.5, db: 0 },
  ]);
  // Speech at the clip's start: start ducked.
  const s = A.duckKeyframes([{ start: 0, end: 1 }], 0.1, 10, { duckDb: -10 });
  assert.equal(s.keyframes[0].time, 0.1);
  assert.equal(s.keyframes[0].db, -10);
});

test("loudness: parses ffmpeg's ebur128 summary", () => {
  const text = "[Parsed_ebur128_0 @ 0x1]  t: 1  M: -20\n[Parsed_ebur128_0 @ 0x1] Summary:\n\n  Integrated loudness:\n    I:         -16.4 LUFS\n    Threshold: -26.6 LUFS\n\n  Loudness range:\n    LRA:         5.2 LU\n\n  Sample peak:\n    Peak:       -1.9 dBFS\n\n  True peak:\n    Peak:       -1.5 dBFS\n";
  assert.deepEqual(A.parseEbur128(text), { integratedLufs: -16.4, rangeLu: 5.2, truePeakDbtp: -1.5, samplePeakDbfs: -1.9 });
});

const ffmpeg = spawnSync("ffmpeg", ["-version"], { windowsHide: true }).status === 0;
test("ffmpeg: decode and loudness of a real file", { skip: !ffmpeg && "ffmpeg not installed" }, async () => {
  const dir = path.join("test", ".tmp");
  fs.mkdirSync(dir, { recursive: true });
  const f = path.join(dir, "tone.wav");
  spawnSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "sine=frequency=440:duration=3", "-af", "volume=0.5", f], { windowsHide: true });
  const s = await A.decodePcm(f, { start: 1, duration: 1 });
  near(s.length, RATE, 2, "one second decoded");
  const L = await A.measureLoudness(f);
  // lavfi's sine is at 1/8 full scale; halved that is a -24 dBFS peak.
  near(L.truePeakDbtp, -24.1, 0.5, "true peak");
  near(L.integratedLufs, -27.8, 1.5, "integrated");
  fs.rmSync(f, { force: true });
});
