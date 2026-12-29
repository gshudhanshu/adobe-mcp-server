// Shapes the tools accept, as paths for Animate's drawing API.
import { anchorsFrom, parseSvgPath, transformSubpaths, type Pt, type Subpath } from "../../core/svgpath.js";

export interface ShapeInput {
  type: "rectangle" | "oval" | "polygon" | "star" | "line" | "path";
  x?: number; y?: number; width?: number; height?: number; center?: [number, number]; radius?: number; innerRadius?: number;
  sides?: number; points?: [number, number][]; from?: [number, number]; to?: [number, number]; d?: string; scale?: number; closed?: boolean;
  [key: string]: unknown;
}

const r2 = (n: number) => Math.round(n * 100) / 100;
const line = (points: Pt[], closed: boolean): Subpath => ({ points: anchorsFrom(points), closed });

/** #rgb and #rrggbb(aa) as Animate wants them; "none" stays. */
export function color(c: string): string {
  if (/^none$/i.test(c)) return "none";
  const m = /^#?([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(c.trim());
  if (!m) throw new Error(`"${c}" is not a colour. Use #rrggbb, #rrggbbaa or "none".`);
  return "#" + (m[1].length === 3 ? m[1].replace(/./g, "$&$&") : m[1]).toLowerCase();
}

export function pathOf(d: string, scale = 1, x = 0, y = 0): Subpath[] {
  const f = (n: number) => r2(n);
  return transformSubpaths(parseSvgPath(d), scale, x, y).map((s) => ({ closed: s.closed, points: s.points.map((p) => ({ a: p.a.map(f) as Pt, l: p.l.map(f) as Pt, r: p.r.map(f) as Pt })) }));
}

export function prepareShape(s: ShapeInput, n: number): Record<string, unknown> {
  const { center, radius, innerRadius, sides, points, from, to, d, scale, closed, ...rest } = s, label = `Shape ${n + 1} (${s.type})`;
  if (s.type === "rectangle" || s.type === "oval") {
    let { x, y, width, height } = s;
    if (s.type === "oval" && radius !== undefined && width === undefined) width = height = radius * 2;
    if (width === undefined || height === undefined) throw new Error(`${label} needs width and height${s.type === "oval" ? ", or radius" : ""}.`);
    if (center) { x = center[0] - width / 2; y = center[1] - height / 2; }
    return { ...rest, x: x ?? 0, y: y ?? 0, width, height, ...(s.type === "rectangle" && radius ? { radius } : {}) };
  }
  let subpaths: Subpath[];
  if (s.type === "line") {
    if (!from || !to) throw new Error(`${label} needs from and to.`);
    subpaths = [line([from, to], false)];
  } else if (s.type === "path") {
    if (d) subpaths = pathOf(d, scale ?? 1, s.x ?? 0, s.y ?? 0);
    else if (points && points.length > 1) subpaths = [line(points, closed ?? s.fill !== undefined)];
    else throw new Error(`${label} needs d (SVG path data) or points.`);
  } else {
    if (points) subpaths = [line(points, true)];
    else {
      const count = sides ?? (s.type === "star" ? 5 : 6);
      const c = center ?? (s.x !== undefined && s.width !== undefined ? [s.x + s.width / 2, (s.y ?? 0) + (s.height ?? s.width) / 2] : undefined), R = radius ?? (s.width !== undefined ? Math.min(s.width, s.height ?? s.width) / 2 : undefined);
      if (!c || !R) throw new Error(`${label} needs center and radius, or x, y, width and height.`);
      const inner = innerRadius ?? R * 0.45, steps = s.type === "star" ? count * 2 : count;
      subpaths = [line(Array.from({ length: steps }, (_, i) => {
        const q = s.type === "star" && i % 2 ? inner : R, a = -Math.PI / 2 + (i * 2 * Math.PI) / steps;
        return [r2(c[0] + q * Math.cos(a)), r2(c[1] + q * Math.sin(a))] as Pt;
      }), true)];
    }
  }
  return { ...rest, subpaths };
}
