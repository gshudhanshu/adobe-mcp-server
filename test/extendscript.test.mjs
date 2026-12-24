import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";

// ExtendScript evaluates `a ? b : c ? d : e` as `(a ? b : c) ? d : e`, unlike JavaScript.
function chained(name, text) {
  const src = ts.createSourceFile(name, text, ts.ScriptTarget.ES5, true, ts.ScriptKind.JS);
  const hits = [];
  const visit = (n) => {
    if (ts.isConditionalExpression(n) && ts.isConditionalExpression(n.whenFalse)) hits.push(`${name}:${src.getLineAndCharacterOfPosition(n.getStart()).line + 1}`);
    ts.forEachChild(n, visit);
  };
  visit(src);
  return hits;
}

test("Adobe scripts have no chained conditionals without brackets", () => {
  assert.equal(chained("x", "var a = b ? 1 : c ? 2 : 3;").length, 1);
  assert.equal(chained("x", "var a = b ? 1 : (c ? 2 : 3);").length, 0);
  const files = readdirSync("src", { recursive: true }).filter((f) => String(f).endsWith(".jsx"));
  assert.ok(files.length >= 5);
  assert.deepEqual(files.flatMap((f) => chained(String(f), readFileSync(join("src", String(f)), "utf8"))), []);
});
