// Server-side audio analysis shared by the Premiere and After Effects tools: silence and speech
// ranges, beats and tempo, loudness (EBU R128), and the offset between two recordings of the
// same sound. Media is decoded with ffmpeg; the analysis itself is plain TypeScript.
import { spawn, spawnSync } from "node:child_process";
import * as fs from "node:fs";

export type Range = { start: number; end: number };

const r3 = (n: number) => Math.round(n * 1000) / 1000;

/** The ffmpeg executable: ADOBE_MCP_FFMPEG, or ffmpeg on the PATH. */
export function ffmpegPath(): string {
  return process.env.ADOBE_MCP_FFMPEG || "ffmpeg";
}

let checked: boolean | null = null;
export function hasFfmpeg(): boolean {
  if (checked === null) {
    try { checked = spawnSync(ffmpegPath(), ["-version"], { windowsHide: true, timeout: 15_000 }).status === 0; } catch { checked = false; }
  }
  return checked;
}

export function requireFfmpeg() {
  if (!hasFfmpeg()) {
    throw new Error("Audio analysis needs ffmpeg. Install it (Windows: winget install ffmpeg; macOS: brew install ffmpeg) and restart your AI app, or set ADOBE_MCP_FFMPEG to its full path.");
  }
}

/** Decode part of a media file to mono float samples. */
export async function decodePcm(file: string, opts: { start?: number; duration?: number; rate?: number } = {}): Promise<Float32Array> {
  requireFfmpeg();
  if (!fs.existsSync(file)) throw new Error(`No media file at ${file}.`);
  const rate = opts.rate ?? 16000;
  const args = ["-v", "error", "-nostdin"];
  if (opts.start && opts.start > 0) args.push("-ss", String(opts.start));
  args.push("-i", file);
  if (opts.duration !== undefined) args.push("-t", String(Math.max(0, opts.duration)));
  args.push("-vn", "-ac", "1", "-ar", String(rate), "-f", "f32le", "-");
  return await new Promise((resolve, reject) => {
    const p = spawn(ffmpegPath(), args, { windowsHide: true });
    const chunks: Buffer[] = [];
    let err = "";
    p.stdout.on("data", (c: Buffer) => chunks.push(c));
    p.stderr.on("data", (c: Buffer) => { err += c.toString(); });
    p.on("error", reject);
    p.on("close", (code) => {
      if (code !== 0) return reject(new Error(`ffmpeg could not read ${file}: ${err.trim().split("\n").pop() || "exit " + code}`));
      const buf = Buffer.concat(chunks);
      const out = new Float32Array(buf.length >> 2);
      for (let i = 0; i < out.length; i++) out[i] = buf.readFloatLE(i * 4);
      resolve(out);
    });
  });
}

/** RMS level in dBFS per hop. */
export function levels(samples: Float32Array, rate: number, hopSec = 0.02): { hop: number; db: Float32Array } {
  const hop = Math.max(1, Math.round(rate * hopSec));
  const n = Math.floor(samples.length / hop);
  const db = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let s = 0;
    for (let k = i * hop; k < (i + 1) * hop; k++) s += samples[k] * samples[k];
    db[i] = 10 * Math.log10(s / hop + 1e-12);
  }
  return { hop: hop / rate, db };
}

function percentile(a: Float32Array, p: number): number {
  const s = Array.from(a).sort((x, y) => x - y);
  return s.length ? s[Math.min(s.length - 1, Math.floor(p * s.length))] : -120;
}

export type SilenceOpts = {
  /** dBFS, or "auto" to pick it from the recording's noise floor and speech level. */
  thresholdDb?: number | "auto";
  /** Shortest pause that counts, seconds. */
  minSilence?: number;
  /** Seconds of each pause kept next to speech, so words are not clipped. */
  padding?: number;
  /** Speech bursts shorter than this inside a pause are treated as noise. */
  minSpeech?: number;
};

/**
 * Pauses (and the speech between them) in seconds from the start of `samples`.
 * Silences are shrunk by `padding` on each side; silences that touch the start or end
 * keep padding only on their inner side.
 */
export function findSilence(samples: Float32Array, rate: number, opts: SilenceOpts = {}) {
  const { hop, db } = levels(samples, rate, 0.02);
  const total = samples.length / rate;
  const floor = percentile(db, 0.1), loud = percentile(db, 0.95);
  let threshold: number;
  if (typeof opts.thresholdDb === "number") threshold = opts.thresholdDb;
  else threshold = Math.min(-20, Math.max(-60, loud - floor < 12 ? floor + 6 : floor + 0.3 * (loud - floor)));
  const minSilence = opts.minSilence ?? 0.5, padding = opts.padding ?? 0.12, minSpeech = opts.minSpeech ?? 0.1;
  // Raw quiet runs, then bridge tiny loud blips (clicks, breaths) inside them.
  const quiet: Range[] = [];
  let runStart = -1;
  for (let i = 0; i <= db.length; i++) {
    const q = i < db.length && db[i] < threshold;
    if (q && runStart < 0) runStart = i;
    if (!q && runStart >= 0) { quiet.push({ start: runStart * hop, end: i * hop }); runStart = -1; }
  }
  const merged: Range[] = [];
  for (const r of quiet) {
    const last = merged[merged.length - 1];
    if (last && r.start - last.end < minSpeech) last.end = r.end; else merged.push({ ...r });
  }
  if (merged.length) {
    const last = merged[merged.length - 1];
    if (total - last.end < hop * 1.5) last.end = total;
  }
  const silences: Range[] = [];
  for (const r of merged) {
    if (r.end - r.start < minSilence) continue;
    const s = r.start <= 0 ? 0 : r.start + padding;
    const e = r.end >= total - 1e-6 ? total : r.end - padding;
    if (e - s > 0.04) silences.push({ start: r3(s), end: r3(e) });
  }
  return { thresholdDb: Math.round(threshold * 10) / 10, noiseFloorDb: Math.round(floor * 10) / 10, duration: r3(total), silences, speech: invert(silences, 0, total) };
}

/** The parts of [from, to] not covered by `ranges` (which must be sorted). */
export function invert(ranges: Range[], from: number, to: number): Range[] {
  const out: Range[] = [];
  let t = from;
  for (const r of ranges) {
    if (r.start > t) out.push({ start: r3(t), end: r3(Math.min(r.start, to)) });
    t = Math.max(t, r.end);
  }
  if (t < to) out.push({ start: r3(t), end: r3(to) });
  return out.filter((r) => r.end - r.start > 1e-6);
}

/** Sort, clamp to [from, to] and merge overlapping or touching ranges. */
export function normalizeRanges(ranges: Range[], from: number, to: number): Range[] {
  const s = ranges
    .map((r) => ({ start: Math.max(from, Math.min(r.start, r.end)), end: Math.min(to, Math.max(r.start, r.end)) }))
    .filter((r) => r.end > r.start)
    .sort((a, b) => a.start - b.start);
  const out: Range[] = [];
  for (const r of s) {
    const last = out[out.length - 1];
    if (last && r.start <= last.end + 1e-6) last.end = Math.max(last.end, r.end); else out.push({ ...r });
  }
  return out;
}

// ------------------------------------------------------------------ FFT
/** In-place radix-2 FFT; re and im have a power-of-two length. */
export function fft(re: Float64Array, im: Float64Array, inverse = false) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (2 * Math.PI) / len * (inverse ? 1 : -1);
    const wr = Math.cos(ang), wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const a = i + k, b = a + len / 2;
        const xr = re[b] * cr - im[b] * ci, xi = re[b] * ci + im[b] * cr;
        re[b] = re[a] - xr; im[b] = im[a] - xi;
        re[a] += xr; im[a] += xi;
        const t = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = t;
      }
    }
  }
  if (inverse) for (let i = 0; i < n; i++) { re[i] /= n; im[i] /= n; }
}

const pow2 = (n: number) => { let p = 1; while (p < n) p <<= 1; return p; };

// ---------------------------------------------------------------- beats
/** Onset strength (spectral flux) per hop. */
export function onsetEnvelope(samples: Float32Array, rate: number, hopSec = 0.01): { hop: number; env: Float32Array; lag: number } {
  const hop = Math.max(1, Math.round(rate * hopSec));
  const size = pow2(Math.round(rate * 0.046));
  const frames = Math.max(0, Math.floor((samples.length - size) / hop) + 1);
  const env = new Float32Array(frames);
  const win = new Float64Array(size);
  for (let i = 0; i < size; i++) win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (size - 1));
  let prev = new Float64Array(size / 2);
  const re = new Float64Array(size), im = new Float64Array(size);
  for (let f = 0; f < frames; f++) {
    const o = f * hop;
    for (let i = 0; i < size; i++) { re[i] = samples[o + i] * win[i]; im[i] = 0; }
    fft(re, im);
    const mag = new Float64Array(size / 2);
    let flux = 0;
    for (let k = 1; k < size / 2; k++) {
      mag[k] = Math.log1p(100 * Math.hypot(re[k], im[k]));
      const d = mag[k] - prev[k];
      if (d > 0) flux += d;
    }
    env[f] = f === 0 ? 0 : flux;
    prev = mag;
  }
  // A hit shows up when it reaches the middle of the window: frame f is heard at f * hop + lag.
  return { hop: hop / rate, env, lag: size / 2 / rate };
}

/** Beats and tempo. `beats` follow a steady grid snapped to nearby onsets; `onsets` are all clear hits. */
export function findBeats(samples: Float32Array, rate: number, opts: { minBpm?: number; maxBpm?: number; sensitivity?: number } = {}) {
  const { hop, env, lag: lead } = onsetEnvelope(samples, rate);
  const n = env.length;
  const duration = samples.length / rate;
  if (n < 50) return { bpm: null, confidence: 0, beats: [] as number[], onsets: [] as number[], duration: r3(duration) };
  // Normalize and pick peaks over a moving threshold.
  let mean = 0; for (const v of env) mean += v; mean /= n;
  let sd = 0; for (const v of env) sd += (v - mean) ** 2; sd = Math.sqrt(sd / n) || 1;
  const z = Float32Array.from(env, (v) => (v - mean) / sd);
  const delta = 1.2 - 0.8 * Math.min(1, Math.max(0, opts.sensitivity ?? 0.5));
  const w = Math.round(0.1 / hop), minGap = Math.round(0.09 / hop);
  const onsets: number[] = [];
  let lastPeak = -Infinity;
  for (let i = 1; i < n - 1; i++) {
    let local = 0, cnt = 0, isMax = true;
    for (let k = Math.max(0, i - w); k <= Math.min(n - 1, i + w); k++) { local += z[k]; cnt++; if (z[k] > z[i]) isMax = false; }
    if (isMax && z[i] > local / cnt + delta && z[i] > 0.3 && i - lastPeak >= minGap) { onsets.push(i); lastPeak = i; }
  }
  // Tempo by autocorrelation of the onset envelope, weighted toward ~120 BPM.
  const minBpm = opts.minBpm ?? 60, maxBpm = opts.maxBpm ?? 200;
  const lagMin = Math.max(1, Math.floor(60 / maxBpm / hop)), lagMax = Math.min(n - 1, Math.ceil(60 / minBpm / hop));
  let best = -1, bestLag = 0, total = 0;
  const pos = Float32Array.from(z, (v) => Math.max(0, v));
  for (let lag = lagMin; lag <= lagMax; lag++) {
    let s = 0;
    for (let i = lag; i < n; i++) s += pos[i] * pos[i - lag];
    s /= n - lag;
    const bpm = 60 / (lag * hop);
    const score = s * Math.exp(-0.5 * (Math.log2(bpm / 120) / 1.0) ** 2);
    total += score;
    if (score > best) { best = score; bestLag = lag; }
  }
  if (!bestLag || best <= 0) return { bpm: null, confidence: 0, beats: [], onsets: onsets.map((i) => r3(i * hop + lead)), duration: r3(duration) };
  // Refine the period to a fraction of a hop with a parabola through the neighbours.
  const ac = (lag: number) => { let s = 0; for (let i = lag; i < n; i++) s += pos[i] * pos[i - lag]; return s / (n - lag); };
  const a = ac(bestLag - 1), b = ac(bestLag), c = ac(bestLag + 1);
  const shift = a - 2 * b + c !== 0 ? Math.max(-0.5, Math.min(0.5, (0.5 * (a - c)) / (a - 2 * b + c))) : 0;
  const period = (bestLag + shift) * hop;
  // Phase that lines the grid up with the most onset energy.
  let bestPhase = 0, bestSum = -1;
  for (let ph = 0; ph < bestLag; ph++) {
    let s = 0;
    for (let t = ph * hop; t < duration; t += period) { const i = Math.round(t / hop); if (i < n) s += pos[i]; }
    if (s > bestSum) { bestSum = s; bestPhase = ph * hop; }
  }
  const beats: number[] = [];
  const snap = 0.07;
  for (let t = bestPhase; t < duration; t += period) {
    let at = t, strength = 0;
    for (const o of onsets) { const ot = o * hop; if (Math.abs(ot - t) <= snap && z[o] > strength) { strength = z[o]; at = ot; } }
    if (at + lead < duration) beats.push(r3(at + lead));
  }
  return {
    bpm: Math.round((60 / period) * 10) / 10,
    confidence: Math.round(Math.min(1, (best / (total / (lagMax - lagMin + 1))) / 6) * 100) / 100,
    beats,
    onsets: onsets.map((i) => r3(i * hop + lead)),
    duration: r3(duration),
  };
}

// ------------------------------------------------------------ loudness
export type Loudness = { integratedLufs: number | null; rangeLu: number | null; truePeakDbtp: number | null; samplePeakDbfs?: number | null };

/** EBU R128 loudness of a media file (or a part of it) with ffmpeg's ebur128 filter. */
export async function measureLoudness(file: string, opts: { start?: number; duration?: number } = {}): Promise<Loudness> {
  requireFfmpeg();
  if (!fs.existsSync(file)) throw new Error(`No media file at ${file}.`);
  const args = ["-hide_banner", "-nostdin", "-nostats"];
  if (opts.start && opts.start > 0) args.push("-ss", String(opts.start));
  args.push("-i", file);
  if (opts.duration !== undefined) args.push("-t", String(opts.duration));
  args.push("-vn", "-af", "ebur128=peak=true+sample", "-f", "null", "-");
  const text: string = await new Promise((resolve, reject) => {
    const p = spawn(ffmpegPath(), args, { windowsHide: true });
    let err = "";
    p.stderr.on("data", (c: Buffer) => { err += c.toString(); if (err.length > 4_000_000) err = err.slice(-200_000); });
    p.on("error", reject);
    p.on("close", (code) => (code === 0 ? resolve(err) : reject(new Error(`ffmpeg could not measure ${file}: ${err.trim().split("\n").pop()}`))));
  });
  return parseEbur128(text);
}

export function parseEbur128(text: string): Loudness {
  const summary = text.slice(text.lastIndexOf("Summary:"));
  const num = (re: RegExp) => { const m = re.exec(summary); return m ? Number(m[1]) : null; };
  const fin = (v: number | null) => (v === null || !Number.isFinite(v) ? null : v);
  return {
    integratedLufs: fin(num(/I:\s+(-?[\d.]+|-inf)\s+LUFS/)),
    rangeLu: fin(num(/LRA:\s+(-?[\d.]+)\s+LU/)),
    truePeakDbtp: fin(num(/True peak:\s+Peak:\s+(-?[\d.]+|-inf)\s+dBFS/)),
    samplePeakDbfs: fin(num(/Sample peak:\s+Peak:\s+(-?[\d.]+|-inf)\s+dBFS/)),
  };
}

// --------------------------------------------------------------- sync
/** Level envelope in a compact form for cross-correlation: log energy per hop, mean removed. */
function syncEnvelope(samples: Float32Array, rate: number, hopSec: number): Float64Array {
  const hop = Math.max(1, Math.round(rate * hopSec));
  const n = Math.floor(samples.length / hop);
  const out = new Float64Array(n);
  let prev = 0;
  for (let i = 0; i < n; i++) {
    let s = 0;
    for (let k = i * hop; k < (i + 1) * hop; k++) s += samples[k] * samples[k];
    const v = Math.log10(s / hop + 1e-9);
    // Rising energy (onsets) lines up better across different microphones than raw level.
    out[i] = Math.max(0, v - prev);
    prev = v;
  }
  let m = 0; for (const v of out) m += v; m /= n || 1;
  for (let i = 0; i < n; i++) out[i] -= m;
  return out;
}

/**
 * Where `clip` sits inside `reference`: seconds into the reference at which the clip's first
 * sample plays (negative when the clip starts before the reference). Also a 0-1 confidence.
 */
export function findOffset(reference: Float32Array, clip: Float32Array, rate: number, opts: { maxOffset?: number } = {}) {
  const hopSec = 0.005;
  const a = syncEnvelope(reference, rate, hopSec), b = syncEnvelope(clip, rate, hopSec);
  const size = pow2(a.length + b.length);
  const ar = new Float64Array(size), ai = new Float64Array(size), br = new Float64Array(size), bi = new Float64Array(size);
  ar.set(a); br.set(b);
  fft(ar, ai); fft(br, bi);
  for (let i = 0; i < size; i++) {
    const r = ar[i] * br[i] + ai[i] * bi[i];
    const im = ai[i] * br[i] - ar[i] * bi[i];
    ar[i] = r; ai[i] = im;
  }
  fft(ar, ai, true);
  // ar[k] = sum a[i + k] * b[i]; negative lags wrap to the end.
  const maxLag = opts.maxOffset !== undefined ? Math.round(opts.maxOffset / hopSec) : Infinity;
  let best = -Infinity, bestLag = 0;
  const lagAt = (k: number) => (k < size / 2 ? k : k - size);
  for (let k = 0; k < size; k++) {
    const lag = lagAt(k);
    if (lag > a.length || -lag > b.length || Math.abs(lag) > maxLag) continue;
    if (ar[k] > best) { best = ar[k]; bestLag = lag; }
  }
  // Confidence: the peak against the next best peak at least 0.25 s away.
  let second = -Infinity;
  const guard = Math.round(0.25 / hopSec);
  for (let k = 0; k < size; k++) {
    const lag = lagAt(k);
    if (lag > a.length || -lag > b.length || Math.abs(lag) > maxLag || Math.abs(lag - bestLag) < guard) continue;
    if (ar[k] > second) second = ar[k];
  }
  let na = 0, nb = 0; for (const v of a) na += v * v; for (const v of b) nb += v * v;
  const corr = best / (Math.sqrt(na * nb) || 1);
  const ratio = second > 0 ? best / second : 10;
  const confidence = Math.max(0, Math.min(1, Math.min(1, corr * 3) * Math.min(1, (ratio - 1) / 0.5)));
  return { offset: r3(bestLag * hopSec), confidence: Math.round(confidence * 100) / 100, correlation: Math.round(corr * 1000) / 1000, peakRatio: Math.round(Math.min(ratio, 99) * 100) / 100 };
}

// ------------------------------------------------------------- ducking
/**
 * Volume keyframes for a music clip so it dips under speech. `speech` and the result are in
 * timeline seconds; keyframes are limited to [clipStart, clipEnd].
 */
export function duckKeyframes(speech: Range[], clipStart: number, clipEnd: number, opts: { duckDb: number; baseDb?: number; attack?: number; release?: number; minGap?: number }) {
  const base = opts.baseDb ?? 0, attack = opts.attack ?? 0.25, release = opts.release ?? 0.6, minGap = opts.minGap ?? 1.0;
  // Merge speech separated by less than minGap: the music should not pump between words.
  const merged: Range[] = [];
  for (const r of normalizeRanges(speech, -Infinity, Infinity)) {
    const last = merged[merged.length - 1];
    if (last && r.start - last.end < minGap + attack + release) last.end = Math.max(last.end, r.end); else merged.push({ ...r });
  }
  const kf: { time: number; db: number }[] = [];
  const push = (t: number, db: number) => {
    if (t < clipStart - 1e-6 || t > clipEnd + 1e-6) return;
    const last = kf[kf.length - 1];
    if (last && Math.abs(last.time - t) < 0.02) { last.db = db; return; }
    kf.push({ time: r3(t), db });
  };
  for (const r of merged) {
    if (r.end < clipStart || r.start > clipEnd) continue;
    const downAt = r.start - attack, upAt = r.end + release;
    if (downAt <= clipStart) push(clipStart, opts.duckDb); else { push(downAt, base); push(r.start, opts.duckDb); }
    if (upAt >= clipEnd) push(clipEnd, opts.duckDb); else { push(r.end, opts.duckDb); push(upAt, base); }
  }
  return { ranges: merged.map((r) => ({ start: r3(r.start), end: r3(r.end) })), keyframes: kf };
}

/** Remove `cuts` (sorted, merged) from [0, total]: kept ranges and where each lands afterwards. */
export function keptAfterCuts(cuts: Range[], total: number) {
  const kept = invert(cuts, 0, total);
  let t = 0;
  return kept.map((k) => { const at = t; t += k.end - k.start; return { ...k, at: r3(at) }; });
}
