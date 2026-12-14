import { test } from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";

// Bundle the Illustrator job builder with the .jsx text loader so we test what ships.
const out = await build({
  stdin: { contents: 'export { buildAiJob } from "./src/apps/illustrator/bridge.ts";', resolveDir: ".", loader: "ts" },
  bundle: true, platform: "node", format: "esm", write: false, packages: "external", loader: { ".jsx": "text" },
});
const { buildAiJob } = await import("data:text/javascript;base64," + Buffer.from(out.outputFiles[0].text).toString("base64"));

/** Runs a job against a tiny fake of Illustrator's File and app objects. */
function runFake(job, { exists = [] } = {}) {
  const files = {};
  const renamed = {};
  class File {
    constructor(p) { this.p = p; this.buf = ""; }
    get exists() { return exists.includes(this.p) || this.p in files; }
    open() { return true; }
    write(s) { this.buf += s; }
    close() { files[this.p] = this.buf; }
    rename(n) { renamed[n] = files[this.p]; delete files[this.p]; return true; }
  }
  const UserInteractionLevel = { DISPLAYALERTS: "alerts", DONTDISPLAYALERTS: "quiet" };
  const CoordinateSystem = { DOCUMENTCOORDINATESYSTEM: "doc", ARTBOARDCOORDINATESYSTEM: "artboard" };
  const seen = {};
  const app = {
    userInteractionLevel: UserInteractionLevel.DISPLAYALERTS,
    coordinateSystem: CoordinateSystem.DOCUMENTCOORDINATESYSTEM,
    peek() { seen.ui = this.userInteractionLevel; seen.cs = this.coordinateSystem; return 1; },
  };
  new Function("File", "app", "UserInteractionLevel", "CoordinateSystem", job)(File, app, UserInteractionLevel, CoordinateSystem);
  return { files, renamed, app, seen };
}

test("illustrator job is valid JavaScript with the library and ops included", () => {
  const j = buildAiJob("a1", "return AIMCP_OPS.status ? 1 : 0;", { s: "quote\" \\ \u2028" }, "C:\\r\\a1.json", "C:\\j\\a1.cancel", "C:\\j\\a1.started");
  assert.doesNotThrow(() => new Function(j));
  assert.match(j, /var AIMCP = /);
  assert.match(j, /var AIMCP_OPS = /);
});

test("illustrator job silences alerts and uses artboard coordinates, then restores both", () => {
  const j = buildAiJob("a2", "return app.peek();", {}, "/r/a2.json", "/j/a2.cancel", "/j/a2.started");
  const { renamed, app, seen } = runFake(j);
  assert.deepEqual(seen, { ui: "quiet", cs: "artboard" });
  assert.equal(app.userInteractionLevel, "alerts");
  assert.equal(app.coordinateSystem, "doc");
  const res = JSON.parse(renamed["a2.json"]);
  assert.equal(res.ok, true);
  assert.equal(res.result, 1);
  assert.equal(res.id, "a2");
});

test("illustrator job reports errors with their hint and still restores alerts", () => {
  const j = buildAiJob("a3", 'AIMCP.fail("No item with uuid 9.", "Use ai_list_items.");', {}, "/r/a3.json", "/j/a3.cancel", "/j/a3.started");
  const { renamed, app } = runFake(j);
  const res = JSON.parse(renamed["a3.json"]);
  assert.equal(res.ok, false);
  assert.equal(res.error.message, "No item with uuid 9.");
  assert.equal(res.error.hint, "Use ai_list_items.");
  assert.equal(app.userInteractionLevel, "alerts");
});

test("illustrator job marks itself started, and does nothing once cancelled", () => {
  const j = buildAiJob("a4", "return 1;", {}, "/r/a4.json", "/j/a4.cancel", "/j/a4.started");
  const ran = runFake(j);
  assert.ok("/j/a4.started" in ran.files);
  const cancelled = runFake(j, { exists: ["/j/a4.cancel"] });
  assert.deepEqual(cancelled.files, {});
  assert.deepEqual(cancelled.renamed, {});
});

test("illustrator library converts y-down rects and colors", () => {
  const j = buildAiJob("a5", "return { r: AIMCP.rectOut([10, -20, 110, -70]), i: AIMCP.rectIn(10, 20, 100, 50), same: AIMCP.sameColor('#ff0000', '#fe0000'), diff: AIMCP.sameColor('#ff0000', '#00ff00') };", {}, "/r/a5.json", "/j/a5.cancel", "/j/a5.started");
  const res = JSON.parse(runFake(j).renamed["a5.json"]);
  assert.deepEqual(res.result.r, { x: 10, y: 20, width: 100, height: 50 });
  assert.deepEqual(res.result.i, [10, -20, 110, -70]);
  assert.equal(res.result.same, true);
  assert.equal(res.result.diff, false);
});
