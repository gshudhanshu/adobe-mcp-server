// SVG path data ("M10 10 C 20 0 ...") to Illustrator anchor points.
// Every segment becomes a cubic Bezier: an anchor has a point (a) and two handles,
// l (toward the previous anchor) and r (toward the next). Y grows downward, as in SVG.

export type Pt = [number, number];
export interface Anchor { a: Pt; l: Pt; r: Pt }
export interface Subpath { points: Anchor[]; closed: boolean }

const ARGS: Record<string, number> = { m: 2, l: 2, h: 1, v: 1, c: 6, s: 4, q: 4, t: 2, a: 7, z: 0 };
const EPS = 1e-6;

class Scanner {
  i = 0;
  constructor(private d: string) {}
  private skip() { while (this.i < this.d.length && /[\s,]/.test(this.d[this.i])) this.i++; }
  done() { this.skip(); return this.i >= this.d.length; }
  command(): string | null {
    this.skip();
    const c = this.d[this.i];
    if (c && /[MmLlHhVvCcSsQqTtAaZz]/.test(c)) { this.i++; return c; }
    return null;
  }
  number(cmd: string): number {
    this.skip();
    const m = /^[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/.exec(this.d.slice(this.i));
    if (!m) {
      const c = this.d[this.i];
      if (c && /[a-z]/i.test(c) && !/[MLHVCSQTAZ]/i.test(c)) throw new Error(`"${c}" at position ${this.i} is not an SVG path command.`);
      throw new Error(`Command "${cmd}" is missing a number at position ${this.i}.`);
    }
    this.i += m[0].length;
    return parseFloat(m[0]);
  }
  // Arc flags are a single 0 or 1 and may be written without separators ("a1 1 0 011 1").
  flag(cmd: string): number {
    this.skip();
    const c = this.d[this.i];
    if (c !== "0" && c !== "1") throw new Error(`Arc command "${cmd}" needs a 0 or 1 flag at position ${this.i}.`);
    this.i++;
    return c === "1" ? 1 : 0;
  }
}

function arcToCubics(p0: Pt, rx: number, ry: number, phiDeg: number, large: boolean, sweep: boolean, p: Pt): [Pt, Pt, Pt][] {
  if ((Math.abs(p0[0] - p[0]) < EPS && Math.abs(p0[1] - p[1]) < EPS)) return [];
  rx = Math.abs(rx); ry = Math.abs(ry);
  if (rx < EPS || ry < EPS) return [[p0, p, p]];
  const phi = (phiDeg * Math.PI) / 180, cos = Math.cos(phi), sin = Math.sin(phi);
  const dx = (p0[0] - p[0]) / 2, dy = (p0[1] - p[1]) / 2;
  const x1 = cos * dx + sin * dy, y1 = -sin * dx + cos * dy;
  const lambda = (x1 * x1) / (rx * rx) + (y1 * y1) / (ry * ry);
  if (lambda > 1) { const s = Math.sqrt(lambda); rx *= s; ry *= s; }
  const num = rx * rx * ry * ry - rx * rx * y1 * y1 - ry * ry * x1 * x1;
  const den = rx * rx * y1 * y1 + ry * ry * x1 * x1;
  let k = Math.sqrt(Math.max(0, num / den));
  if (large === sweep) k = -k;
  const cxp = (k * rx * y1) / ry, cyp = (-k * ry * x1) / rx;
  const cx = cos * cxp - sin * cyp + (p0[0] + p[0]) / 2, cy = sin * cxp + cos * cyp + (p0[1] + p[1]) / 2;
  const ang = (ux: number, uy: number, vx: number, vy: number) => {
    const a = Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy);
    return a;
  };
  const t1 = ang(1, 0, (x1 - cxp) / rx, (y1 - cyp) / ry);
  let dt = ang((x1 - cxp) / rx, (y1 - cyp) / ry, (-x1 - cxp) / rx, (-y1 - cyp) / ry);
  if (!sweep && dt > 0) dt -= 2 * Math.PI;
  else if (sweep && dt < 0) dt += 2 * Math.PI;
  const n = Math.max(1, Math.ceil(Math.abs(dt) / (Math.PI / 2) - 1e-9));
  const step = dt / n, alpha = (4 / 3) * Math.tan(step / 4);
  const at = (t: number): Pt => [cx + rx * Math.cos(t) * cos - ry * Math.sin(t) * sin, cy + rx * Math.cos(t) * sin + ry * Math.sin(t) * cos];
  const der = (t: number): Pt => [-rx * Math.sin(t) * cos - ry * Math.cos(t) * sin, -rx * Math.sin(t) * sin + ry * Math.cos(t) * cos];
  const out: [Pt, Pt, Pt][] = [];
  for (let i = 0; i < n; i++) {
    const ta = t1 + i * step, tb = ta + step;
    const a = at(ta), b = i === n - 1 ? p : at(tb), da = der(ta), db = der(tb);
    out.push([[a[0] + alpha * da[0], a[1] + alpha * da[1]], [b[0] - alpha * db[0], b[1] - alpha * db[1]], b]);
  }
  return out;
}

export function parseSvgPath(d: string): Subpath[] {
  const sc = new Scanner(d);
  const subs: Subpath[] = [];
  let cur: Subpath | null = null;
  let pt: Pt = [0, 0], start: Pt = [0, 0];
  let lastC: Pt | null = null, lastQ: Pt | null = null;
  let cmd = "";

  const begin = (p: Pt) => { const s: Subpath = { points: [{ a: p, l: p, r: p }], closed: false }; cur = s; subs.push(s); start = p; return s; };
  const cubic = (c1: Pt, c2: Pt, p: Pt) => {
    const s = cur ?? begin(pt);
    s.points[s.points.length - 1].r = c1;
    s.points.push({ a: p, l: c2, r: p });
    pt = p;
  };

  while (!sc.done()) {
    const c = sc.command();
    if (c) cmd = c;
    else if (!cmd) throw new Error("Path data must start with a command such as M.");
    else if (cmd === "z" || cmd === "Z") throw new Error("Numbers after Z need a command first.");
    const lc = cmd.toLowerCase(), rel = cmd !== cmd.toUpperCase();
    if (!(lc in ARGS)) throw new Error(`Unknown path command "${cmd}".`);
    if (lc === "z") {
      const s = cur as Subpath | null;
      if (s) {
        s.closed = true;
        const pts = s.points, last = pts[pts.length - 1], first = pts[0];
        if (pts.length > 1 && Math.abs(last.a[0] - first.a[0]) < 1e-4 && Math.abs(last.a[1] - first.a[1]) < 1e-4) {
          first.l = last.l; pts.pop();
        }
      }
      pt = start; cur = null; lastC = lastQ = null;
      continue;
    }
    const args: number[] = [];
    for (let k = 0; k < ARGS[lc]; k++) args.push(lc === "a" && (k === 3 || k === 4) ? sc.flag(cmd) : sc.number(cmd));
    const ox = rel ? pt[0] : 0, oy = rel ? pt[1] : 0;
    const P = (x: number, y: number): Pt => [x + ox, y + oy];
    let nextC: Pt | null = null, nextQ: Pt | null = null;
    switch (lc) {
      case "m": {
        const p = P(args[0], args[1]);
        begin(p); pt = p;
        cmd = rel ? "l" : "L"; // more pairs after a move are line-tos
        break;
      }
      case "l": { const p = P(args[0], args[1]); cubic(pt, p, p); break; }
      case "h": { const p: Pt = [args[0] + ox, pt[1]]; cubic(pt, p, p); break; }
      case "v": { const p: Pt = [pt[0], args[0] + oy]; cubic(pt, p, p); break; }
      case "c": { const c1 = P(args[0], args[1]), c2 = P(args[2], args[3]), p = P(args[4], args[5]); cubic(c1, c2, p); nextC = c2; break; }
      case "s": {
        const c1: Pt = lastC ? [2 * pt[0] - lastC[0], 2 * pt[1] - lastC[1]] : pt;
        const c2 = P(args[0], args[1]), p = P(args[2], args[3]); cubic(c1, c2, p); nextC = c2; break;
      }
      case "q": case "t": {
        const q: Pt = lc === "q" ? P(args[0], args[1]) : lastQ ? [2 * pt[0] - lastQ[0], 2 * pt[1] - lastQ[1]] : pt;
        const p = lc === "q" ? P(args[2], args[3]) : P(args[0], args[1]);
        const p0 = pt;
        cubic([p0[0] + (2 / 3) * (q[0] - p0[0]), p0[1] + (2 / 3) * (q[1] - p0[1])], [p[0] + (2 / 3) * (q[0] - p[0]), p[1] + (2 / 3) * (q[1] - p[1])], p);
        nextQ = q; break;
      }
      case "a": {
        const p = P(args[5], args[6]);
        for (const [c1, c2, e] of arcToCubics(pt, args[0], args[1], args[2], args[3] !== 0, args[4] !== 0, p)) cubic(c1, c2, e);
        pt = p; break;
      }
    }
    lastC = nextC; lastQ = nextQ;
  }
  const out = subs.filter((s) => s.points.length > 1);
  if (!out.length) throw new Error("The path data has no segments.");
  return out;
}

// Anchors given directly: [x,y] (corner) or {anchor:[x,y], in?:[x,y], out?:[x,y]}.
export type AnchorInput = Pt | { anchor: Pt; in?: Pt; out?: Pt };
export function anchorsFrom(list: AnchorInput[]): Anchor[] {
  return list.map((p) => {
    if (Array.isArray(p)) return { a: p, l: p, r: p };
    return { a: p.anchor, l: p.in ?? p.anchor, r: p.out ?? p.anchor };
  });
}

export function transformSubpaths(subs: Subpath[], scale = 1, x = 0, y = 0): Subpath[] {
  const f = (p: Pt): Pt => [p[0] * scale + x, p[1] * scale + y];
  return subs.map((s) => ({ closed: s.closed, points: s.points.map((p) => ({ a: f(p.a), l: f(p.l), r: f(p.r) })) }));
}

// Exact bounds of the curves (what Illustrator reports as geometric bounds).
export function bezierBounds(subs: Subpath[]): { x: number; y: number; width: number; height: number } {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  const add = (x: number, y: number) => { minX = Math.min(minX, x); maxX = Math.max(maxX, x); minY = Math.min(minY, y); maxY = Math.max(maxY, y); };
  const seg = (p0: Pt, c1: Pt, c2: Pt, p3: Pt) => {
    add(p0[0], p0[1]); add(p3[0], p3[1]);
    for (const k of [0, 1]) {
      const a = -p0[k] + 3 * c1[k] - 3 * c2[k] + p3[k], b = 2 * (p0[k] - 2 * c1[k] + c2[k]), c = c1[k] - p0[k];
      const roots: number[] = [];
      if (Math.abs(a) < 1e-12) { if (Math.abs(b) > 1e-12) roots.push(-c / b); }
      else { const disc = b * b - 4 * a * c; if (disc >= 0) { const s = Math.sqrt(disc); roots.push((-b + s) / (2 * a), (-b - s) / (2 * a)); } }
      for (const t of roots) if (t > 0 && t < 1) {
        const u = 1 - t, at = (j: number) => u * u * u * p0[j] + 3 * u * u * t * c1[j] + 3 * u * t * t * c2[j] + t * t * t * p3[j];
        add(at(0), at(1));
      }
    }
  };
  for (const s of subs) {
    const p = s.points;
    if (p.length === 1) add(p[0].a[0], p[0].a[1]);
    for (let i = 1; i < p.length; i++) seg(p[i - 1].a, p[i - 1].r, p[i].l, p[i].a);
    if (s.closed && p.length > 1) seg(p[p.length - 1].a, p[p.length - 1].r, p[0].l, p[0].a);
  }
  const r = (v: number) => Math.round(v * 100) / 100;
  return { x: r(minX), y: r(minY), width: r(maxX - minX), height: r(maxY - minY) };
}
