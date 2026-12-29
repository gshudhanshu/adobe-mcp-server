// Easing for Animate tweens. JSFL takes one number (-100 slow start ... 100 slow end) or a
// curve of Bezier points: { x: time 0..1, y: progress }, 3n + 1 of them.
export interface CurvePoint { x: number; y: number }
export type EaseInput = string | number | [number, number, number, number];
export type EaseSpec = { amount: number } | { points: CurvePoint[] };

const BEZIER: Record<string, [number, number, number, number]> = {
  ease: [0.25, 0.1, 0.25, 1], easeIn: [0.42, 0, 1, 1], easeOut: [0, 0, 0.58, 1], easeInOut: [0.42, 0, 0.58, 1],
  sineIn: [0.12, 0, 0.39, 0], sineOut: [0.61, 1, 0.88, 1], sineInOut: [0.37, 0, 0.63, 1],
  quadIn: [0.11, 0, 0.5, 0], quadOut: [0.5, 1, 0.89, 1], quadInOut: [0.45, 0, 0.55, 1],
  cubicIn: [0.32, 0, 0.67, 0], cubicOut: [0.33, 1, 0.68, 1], cubicInOut: [0.65, 0, 0.35, 1],
  quartIn: [0.5, 0, 0.75, 0], quartOut: [0.25, 1, 0.5, 1], quartInOut: [0.76, 0, 0.24, 1],
  expoIn: [0.7, 0, 0.84, 0], expoOut: [0.16, 1, 0.3, 1], expoInOut: [0.87, 0, 0.13, 1],
  circIn: [0.55, 0, 1, 0.45], circOut: [0, 0.55, 0.45, 1], circInOut: [0.85, 0, 0.15, 1],
  backIn: [0.36, 0, 0.66, -0.56], backOut: [0.34, 1.56, 0.64, 1], backInOut: [0.68, -0.6, 0.32, 1.6],
};
export const EASE_NAMES = ["linear", ...Object.keys(BEZIER), "bounceOut", "bounceIn", "elasticOut", "elasticIn"];

const round = (n: number) => Math.round(n * 1e4) / 1e4;
const bezier = ([a, b, c, d]: readonly number[]): CurvePoint[] => [{ x: 0, y: 0 }, { x: a, y: b }, { x: c, y: d }, { x: 1, y: 1 }];

/** Curve through samples of f, with handles from its slope. */
function sampled(f: (t: number) => number, cuts: number[]): CurvePoint[] {
  const e = 1e-5, slope = (t: number, side: 1 | -1) => (f(t + side * e) - f(t)) / (side * e);
  const out: CurvePoint[] = [{ x: 0, y: f(0) }];
  for (let i = 1; i < cuts.length; i++) {
    const a = cuts[i - 1], b = cuts[i], h = (b - a) / 3;
    out.push({ x: a + h, y: f(a) + slope(a, 1) * h }, { x: b - h, y: f(b) - slope(b, -1) * h }, { x: b, y: f(b) });
  }
  return out.map((p) => ({ x: round(p.x), y: round(p.y) }));
}
const flip = (pts: CurvePoint[]) => pts.map((p) => ({ x: round(1 - p.x), y: round(1 - p.y) })).reverse();

function bounceOut(t: number): number {
  const n = 7.5625, d = 2.75;
  if (t < 1 / d) return n * t * t;
  if (t < 2 / d) return n * (t -= 1.5 / d) * t + 0.75;
  if (t < 2.5 / d) return n * (t -= 2.25 / d) * t + 0.9375;
  return n * (t -= 2.625 / d) * t + 0.984375;
}
const elasticOut = (t: number) => (t <= 0 ? 0 : t >= 1 ? 1 : Math.pow(2, -10 * t) * Math.sin(((t * 10 - 0.75) * 2 * Math.PI) / 3) + 1);

export function easeSpec(e: EaseInput | undefined): EaseSpec | undefined {
  if (e === undefined) return undefined;
  if (typeof e === "number") return { amount: Math.max(-100, Math.min(100, Math.round(e))) };
  if (Array.isArray(e)) {
    if (e[0] < 0 || e[0] > 1 || e[2] < 0 || e[2] > 1) throw new Error("In a curve [x1, y1, x2, y2] both x values are between 0 and 1.");
    return { points: bezier(e) };
  }
  const key = EASE_NAMES.find((n) => n.toLowerCase() === e.toLowerCase().replace(/[^a-z]/g, "").replace(/^ease(in|out|inout)(sine|quad|cubic|quart|expo|circ|back|bounce|elastic)$/, "$2$1"));
  if (!key) throw new Error(`There is no ease "${e}". Use one of ${EASE_NAMES.join(", ")}, a number from -100 (slow start) to 100 (slow end), or [x1, y1, x2, y2].`);
  if (key === "linear") return { amount: 0 };
  if (BEZIER[key]) return { points: bezier(BEZIER[key]) };
  const d = 2.75;
  if (key.startsWith("bounce")) {
    const pts = sampled(bounceOut, [0, 1 / d, 2 / d, 2.5 / d, 1]);
    return { points: key === "bounceOut" ? pts : flip(pts) };
  }
  const pts = sampled(elasticOut, Array.from({ length: 15 }, (_, i) => i / 14));
  return { points: key === "elasticOut" ? pts : flip(pts) };
}
