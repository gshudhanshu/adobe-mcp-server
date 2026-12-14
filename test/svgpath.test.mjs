import { test } from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";

const out = await build({
  stdin: { contents: 'export * from "./src/apps/illustrator/svgpath.ts";', resolveDir: ".", loader: "ts" },
  bundle: true, platform: "node", format: "esm", write: false,
});
const { parseSvgPath, bezierBounds, transformSubpaths, anchorsFrom } = await import("data:text/javascript;base64," + Buffer.from(out.outputFiles[0].text).toString("base64"));

const close = (a, b, eps = 0.01) => assert.ok(Math.abs(a - b) <= eps, `${a} vs ${b}`);

test("lines, relative commands and closing", () => {
  const [s] = parseSvgPath("M10 10 h 20 v 20 H10 Z");
  assert.equal(s.closed, true);
  assert.deepEqual(s.points.map((p) => p.a), [[10, 10], [30, 10], [30, 30], [10, 30]]);
  assert.deepEqual(bezierBounds([s]), { x: 10, y: 10, width: 20, height: 20 });
});

test("a closing segment back to the start merges into the first anchor", () => {
  const [s] = parseSvgPath("M0 0 C 0 -10 20 -10 20 0 C 20 10 0 10 0 0 Z");
  assert.equal(s.points.length, 2);
  assert.deepEqual(s.points[0].l, [0, 10]);
  assert.deepEqual(s.points[0].r, [0, -10]);
});

test("cubic bounds include the curve's extremes, not just its anchors", () => {
  const b = bezierBounds(parseSvgPath("M0 0 C 0 -40 100 -40 100 0"));
  close(b.y, -30); close(b.height, 30); close(b.width, 100);
});

test("smooth curve and quadratic shorthands", () => {
  const [s] = parseSvgPath("M0 0 C 10 -10 20 -10 30 0 S 50 10 60 0");
  assert.deepEqual(s.points[1].r, [40, 10]); // reflection of 20,-10 about 30,0
  const [q] = parseSvgPath("M0 0 Q 50 -50 100 0 T 200 0");
  assert.equal(q.points.length, 3);
  close(bezierBounds([q]).y, -25);
  close(bezierBounds([q]).height, 50);
});

test("arcs, including flags written without spaces", () => {
  const circle = parseSvgPath("M0 50 a50 50 0 1 0 100 0 a50 50 0 1 0 -100 0z");
  const b = bezierBounds(circle);
  close(b.x, 0, 0.05); close(b.y, 0, 0.05); close(b.width, 100, 0.05); close(b.height, 100, 0.05);
  const compact = parseSvgPath("M0 50a50 50 0 10100 0a50 50 0 10-100 0z");
  assert.deepEqual(bezierBounds(compact), b);
});

test("several subpaths, implicit line-tos and transforms", () => {
  const subs = parseSvgPath("M0 0 10 0 10 10z M2 2 l 4 0 0 4 z");
  assert.equal(subs.length, 2);
  assert.equal(subs[0].points.length, 3);
  const t = transformSubpaths(subs, 2, 100, 50);
  assert.deepEqual(t[0].points[1].a, [120, 50]);
  assert.deepEqual(bezierBounds(t), { x: 100, y: 50, width: 20, height: 20 });
});

test("bad path data is refused with a reason", () => {
  assert.throws(() => parseSvgPath("10 10 L 20 20"), /start with a command/);
  assert.throws(() => parseSvgPath("M0 0 L 20"), /missing a number/);
  assert.throws(() => parseSvgPath("M0 0 a 5 5 0 2 0 10 0"), /0 or 1 flag/);
  assert.throws(() => parseSvgPath("M0 0 X 1"), /Unexpected|missing|Unknown/);
  assert.throws(() => parseSvgPath("M0 0"), /no segments/);
});

test("anchors with handles", () => {
  const a = anchorsFrom([[0, 0], { anchor: [50, 0], in: [40, -20], out: [60, 20] }]);
  assert.deepEqual(a[0], { a: [0, 0], l: [0, 0], r: [0, 0] });
  assert.deepEqual(a[1].r, [60, 20]);
});
