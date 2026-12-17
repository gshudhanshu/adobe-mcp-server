import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { toolClaim } from "../scripts/competitors.mjs";

test("tool counts claimed in READMEs", () => {
  assert.equal(toolClaim("MCP for Adobe Photoshop. 118 tools."), 118);
  assert.equal(toolClaim("Control Premiere with 170+ editing tools"), null); // "editing" sits between
  assert.equal(toolClaim("170+ tools via CEP; 12 tools for audio"), 170);
  assert.equal(toolClaim("~135 MCP tools"), 135);
  assert.equal(toolClaim("No numbers here"), null);
  assert.equal(toolClaim(null), null);
});

test("competitor list is valid", () => {
  const c = JSON.parse(readFileSync(new URL("../docs/competitors.json", import.meta.url), "utf8"));
  const seen = new Set();
  for (const r of c.repos) {
    assert.match(r.repo, /^[\w.-]+\/[\w.-]+$/);
    assert.ok(!seen.has(r.repo.toLowerCase()), `listed twice: ${r.repo}`);
    seen.add(r.repo.toLowerCase());
    assert.ok(r.apps.length && r.apps.every((a) => ["ae", "pr", "ps", "ai"].includes(a)), r.repo);
  }
  for (const r of c.ignore) assert.ok(!seen.has(r.toLowerCase()), `both tracked and ignored: ${r}`);
});
