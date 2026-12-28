// Real units for the effect settings that were measured in Audition 27.0.1.
// Every other setting is 0-1, as Audition stores it.
type Range = [min: number, max: number, unit: string];
const EQ_GAIN: Range = [-48, 48, "dB"], HZ: Range = [20, 24000, "Hz"] /* the top is half the sample rate */, NOTCH: Range = [-96, 96, "dB"];
const many = (n: number, name: (i: number) => string, r: Range) => Object.fromEntries(Array.from({ length: n }, (_, i) => [name(i + 1), r]));
const graphic = (n: number) => ({ Gain: [-64, 64, "dB"] as Range, ...many(n, (i) => `EQ Band ${i}`, [-70, 70, "dB"]) });
const limiter: Record<string, Range> = { "Maximum Amplitude": [-100, 0, "dB"], "Input Boost": [-100, 50, "dB"] };

const RANGES: Record<string, Record<string, Range>> = {
  Amplify: { Left: [-96, 48, "dB"], Right: [-96, 48, "dB"] },
  "Hard Limiter": limiter,
  "Fast Hard Limiter": limiter,
  "Parametric Equalizer": {
    Gain: [-96, 48, "dB"], "Low Shelf Gain": EQ_GAIN, "High Shelf Gain": EQ_GAIN, "Low Shelf Frequency": HZ, "High Shelf Frequency": HZ,
    "High-Pass Cutoff Frequency": HZ, "Low-Pass Cutoff Frequency": HZ,
    ...many(5, (i) => `EQ Band ${i} Center Frequency`, HZ), ...many(5, (i) => `EQ Band ${i} Gain`, EQ_GAIN),
  },
  "Graphic Equalizer (10 Bands)": graphic(10),
  "Graphic Equalizer (20 Bands)": graphic(20),
  "Graphic Equalizer (30 Bands)": graphic(30),
  "Dynamics Processing": { "Input Gain": [-96, 96, "dB"], "Output Gain": [-48, 48, "dB"] },
  "Notch Filter": { ...many(6, (i) => `Frequency ${i}`, HZ), ...many(6, (i) => `Gain ${i}`, NOTCH) },
  "Studio Reverb": { "Dry Output Level": [0, 100, "%"], "Wet Output Level": [0, 100, "%"] },
  "Pitch Shifter": { "Transpose Ratio": [0.5, 2, "x"] },
};

/** Volume keyframes use the fader's position, not gain. dB at 0.025, 0.05 ... 0.65; the curve mirrors around 0.65. */
const FADER = [-63.208, -49.76, -41.894, -36.313, -31.984, -28.447, -25.457, -22.866, -20.581, -18.537, -16.688, -15, -13.447, -12.009, -10.671, -9.419, -8.243, -7.134, -6.085, -5.09, -4.143, -3.241, -2.379, -1.553, -0.761, 0];
export function dbToFader(db: number): number {
  if (db > 0) return 1.3 - dbToFader(-Math.min(15, db));
  if (db <= -90) return 0;
  if (db <= FADER[0]) return 0.025 * (1 - (FADER[0] - db) / (90 + FADER[0]));
  const i = FADER.findIndex((x) => x >= db);
  if (i === 0) return 0.025;
  return (i + (db - FADER[i - 1]) / (FADER[i] - FADER[i - 1])) / 40;
}
export function faderToDb(p: number): number {
  if (p > 0.65) return -faderToDb(1.3 - Math.min(1, p));
  if (p <= 0) return -Infinity;
  const x = p * 40, i = Math.floor(x + 1e-9);
  if (i < 1) return FADER[0] - (1 - x) * (90 + FADER[0]);
  return i >= 26 ? 0 : FADER[i - 1] + (x - i) * (FADER[i] - FADER[i - 1]);
}

export function rangeOf(effect: string, param: string, sampleRate = 48000): Range | undefined {
  const r = RANGES[effect]?.[param];
  return r === HZ ? [20, sampleRate / 2, "Hz"] : r;
}

export function fromUnit(effect: string, param: string, v: number | string | boolean, sampleRate?: number): number {
  if (typeof v === "boolean") return v ? 1 : 0;
  if (typeof v === "number") return check(v, param);
  const m = /^\s*([+-]?[\d.]+)\s*(.*?)\s*$/.exec(v), r = rangeOf(effect, param, sampleRate);
  if (!m) throw new Error(`"${v}" is not a value for ${param}.`);
  if (!m[2]) return check(Number(m[1]), param);
  if (!r) throw new Error(`${effect} "${param}" has no known unit; use 0 to 1.`);
  let n = Number(m[1]);
  const unit = m[2].toLowerCase();
  if (unit === "khz" && r[2] === "Hz") n *= 1000;
  else if (unit === "s" && r[2] === "ms") n *= 1000;
  else if (unit !== r[2].toLowerCase()) throw new Error(`${effect} "${param}" is in ${r[2]}, not ${m[2]}.`);
  if (n < r[0] || n > r[1]) throw new Error(`${effect} "${param}" goes from ${r[0]} to ${r[1]} ${r[2]}.`);
  return (n - r[0]) / (r[1] - r[0]);
}
export function toUnit(effect: string, param: string, v: number, sampleRate?: number): string | number {
  const r = rangeOf(effect, param, sampleRate);
  return r ? `${Math.round((r[0] + v * (r[1] - r[0])) * 100) / 100} ${r[2]}` : Math.round(v * 1e4) / 1e4;
}
function check(v: number, param: string) {
  if (!(v >= 0 && v <= 1)) throw new Error(`${param}: a plain number is 0 to 1; add the unit for real values, e.g. "-3 dB".`);
  return v;
}
