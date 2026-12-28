// InDesign and Audition: every operation a tool calls exists in the host script, which must stay ES3.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const read = (p) => readFileSync(new URL("../" + p, import.meta.url), "utf8");

for (const [app, files] of [["indesign", ["tools.ts"]], ["audition", ["tools.ts", "work.ts"]]]) {
  test(`${app}: tools only call operations that exist`, () => {
    const jsx = read("src/core/jsx/base.jsx") + "\n" + read(`src/apps/${app}/jsx/ops.jsx`);
    const ops = vm.runInNewContext(`${jsx}\nvar out = []; for (var k in AIMCP_OPS) out.push(k); out;`, {});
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
