import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";

const root = new URL("../", import.meta.url);

// The npm page and GitHub show the README: every tool must be in it, and nothing that does not exist.
test("README lists every tool, with the right counts", () => {
  const readme = readFileSync(new URL("README.md", root), "utf8");
  const names = new Set();
  for (const f of readdirSync(new URL("src/apps/", root), { recursive: true })) {
    if (!f.endsWith(".ts")) continue;
    const code = readFileSync(new URL("src/apps/" + f.replace(/\\/g, "/"), root), "utf8");
    for (const m of code.matchAll(/registerTool\(\s*"((?:ae|pr|ps|ai|id|an|au|me)_[a-z_]+)"/g)) names.add(m[1]);
  }
  // Registered by src/core/app-tools.ts for the apps that share it.
  for (const p of ["id", "au", "an", "me"]) for (const t of ["status", "launch", "dialogs", p === "an" ? "run_jsfl" : "run_jsx"]) names.add(`${p}_${t}`);
  const listed = new Set([...readme.matchAll(/`((?:ae|pr|ps|ai|id|an|au|me)_[a-z_]+)`/g)].map((m) => m[1]));
  assert.deepEqual([...names].filter((n) => !listed.has(n)), [], "missing from README");
  assert.deepEqual([...listed].filter((n) => !names.has(n)), [], "in README but not a tool");
  const n = (p) => [...names].filter((x) => x.startsWith(p)).length;
  assert.ok(readme.includes(`${names.size} tools: After Effects ${n("ae")}, Premiere Pro ${n("pr")}, Photoshop ${n("ps")}, Illustrator ${n("ai")}, InDesign ${n("id")}, Animate ${n("an")}, Audition ${n("au")}, Media Encoder ${n("me")}.`), `counts: ${names.size} ${n("ae")} ${n("pr")} ${n("ps")} ${n("ai")} ${n("id")} ${n("an")} ${n("au")} ${n("me")}`);
});
