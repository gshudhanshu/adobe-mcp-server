// InDesign, Animate, Audition and Media Encoder: every operation a tool calls exists in the host script, which must stay ES3.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import vm from "node:vm";

const read = (p) => readFileSync(new URL("../" + p, import.meta.url), "utf8");

// Media Encoder's commands register their listeners as they load.
const FAKE_ME = "var $ = { global: {} }, app = (function () { var o = { addEventListener: function () {} }; return { getEncoderHost: function () { return o; }, getFrontend: function () { return o; } }; })();\n";

for (const [app, files] of [["indesign", ["tools.ts"]], ["audition", ["tools.ts", "work.ts"]], ["animate", ["tools.ts"]], ["mediaencoder", ["script-route.ts"]]]) {
  test(`${app}: tools only call operations that exist`, () => {
    const jsx = read("src/core/jsx/base.jsx") + "\n" + read(`src/apps/${app}/jsx/ops.jsx`);
    const ops = vm.runInNewContext(`${app === "mediaencoder" ? FAKE_ME : ""}${jsx}\nvar out = []; for (var k in AIMCP_OPS) out.push(k); out;`, {});
    const code = files.map((f) => read(`src/apps/${app}/${f}`)).join("\n");
    const called = [...code.matchAll(/(?:\.call(?:<[^(]*>)?|\bread|\bwrite)\("(\w+)"/g)].map((m) => m[1]);
    assert.ok(called.length >= 10);
    for (const op of called) assert.ok(ops.includes(op), `${op} is not in ops.jsx`);
    assert.ok(ops.includes("status"));
    for (const re of [/\blet\s/, /\bconst\s/, /=>/, /\.(map|filter|forEach|trim|includes)\(/, /\bJSON\./]) {
      assert.ok(!re.test(jsx.replace(/\/\/.*|\/\*[\s\S]*?\*\/|"(?:[^"\\]|\\.)*"/g, "")), `not ES3: ${re}`);
    }
  });
}

test("host scripts use no name that does not exist", async () => {
  // These files are plain text to the build, so a typing mistake would only show inside the Adobe app.
  const { default: ts } = await import("typescript");
  const files = readdirSync("src", { recursive: true }).map((f) => "src/" + String(f).replace(/\\/g, "/")).filter((f) => f.endsWith(".jsx"));
  assert.ok(files.length >= 5);
  const host = new Set(["app", "alert", "system", "fl"]);
  for (const f of files) {
    const text = readFileSync(f, "utf8"), name = `/${f}.js`;
    const src = ts.createSourceFile(name, text, ts.ScriptTarget.ES5, true, ts.ScriptKind.JS);
    const options = { allowJs: true, checkJs: true, noEmit: true, lib: ["lib.es5.d.ts"], types: [], target: ts.ScriptTarget.ES5 };
    const h = ts.createCompilerHost(options), get = h.getSourceFile.bind(h);
    h.getSourceFile = (n, t) => (n === name ? src : get(n, t));
    const names = ts.createProgram([name], options, h).getSemanticDiagnostics(src).filter((d) => d.code === 2304 || d.code === 2552).map((d) => text.substr(d.start, d.length));
    // Classes and constants of the Adobe apps start with a capital; what we write ourselves does not.
    assert.deepEqual([...new Set(names)].filter((n) => !host.has(n) && /^[a-z_]/.test(n)), [], f);
  }
});
