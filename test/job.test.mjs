import { test } from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";

// Bundle buildJob with the .jsx text loader so we test what ships.
const out = await build({
  stdin: { contents: 'export { buildJob } from "./src/apps/aftereffects/bridge.ts"; export { jsxLiteral } from "./src/core/paths.ts";', resolveDir: ".", loader: "ts" },
  bundle: true, platform: "node", format: "esm", write: false, packages: "external", loader: { ".jsx": "text" },
});
const mod = await import("data:text/javascript;base64," + Buffer.from(out.outputFiles[0].text).toString("base64"));

test("jsxLiteral escapes line separators that break ExtendScript", () => {
  assert.equal(mod.jsxLiteral("a\u2028b"), '"a\\u2028b"');
  assert.equal(mod.jsxLiteral(undefined), "null");
});

test("job wraps undo group only for writes", () => {
  const w = mod.buildJob("id1", "return 1;", {}, "C:\\x\\id1.json", "MCP: Test");
  assert.match(w, /app\.beginUndoGroup\("MCP: Test"\)/);
  assert.match(w, /app\.endUndoGroup/);
  const r = mod.buildJob("id2", "return 1;", {}, "/tmp/id2.json");
  assert.doesNotMatch(r, /beginUndoGroup/);
});

test("job writes result atomically via tmp + rename with forward slashes", () => {
  const j = mod.buildJob("id3", "return 1;", { a: 1 }, "C:\\r\\id3.json");
  assert.match(j, /"C:\/r\/id3\.json\.tmp"/);
  assert.match(j, /__f\.rename\("id3\.json"\)/);
});

test("generated job is valid JavaScript (ES3 subset parses in V8)", () => {
  const j = mod.buildJob("id4", "return AEMCP.stringify({x:[1,2]});", { s: "quote\" and \\ backslash" }, "/tmp/id4.json", "u");
  assert.doesNotThrow(() => new Function(j));
});

test("job skips itself when the MCP side cancelled it", () => {
  const j = mod.buildJob("id5", "return 1;", {}, "/r/id5.json", "u", "C:\\j\\id5.cancel");
  assert.match(j, /if \(new File\("C:\/j\/id5\.cancel"\)\.exists\) return;/);
  assert.ok(j.indexOf(".cancel") < j.indexOf("beginUndoGroup"), "cancel check must run before any change");
});

test("job marks itself started right after the cancel check", () => {
  const j = mod.buildJob("id6", "return 1;", {}, "/r/id6.json", "u", "/j/id6.cancel");
  assert.match(j, /"\/j\/id6\.started"/);
  assert.ok(j.indexOf("id6.cancel") < j.indexOf("id6.started"));
});

test("version comparison", async () => {
  const o = await build({ entryPoints: ["src/core/update.ts"], bundle: true, platform: "node", format: "esm", write: false, packages: "external" });
  const u = await import("data:text/javascript;base64," + Buffer.from(o.outputFiles[0].text).toString("base64"));
  assert.equal(u.isNewer("0.10.0", "0.9.3"), true);
  assert.equal(u.isNewer("0.1.0", "0.1.0"), false);
  assert.equal(u.isNewer("1.0.0", "1.0.1"), false);
});
