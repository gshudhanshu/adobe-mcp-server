import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { build } from "esbuild";

const src = fs.readFileSync(new URL("../src/apps/aftereffects/panel/AdobeMCP.jsx", import.meta.url), "utf8").replace(/\r\n/g, "\n");
const newer = src.slice(src.indexOf("    function newer("), src.indexOf("    // The version of the panel file"));
const body = src.slice(src.indexOf("// update-message:start"), src.indexOf("// update-message:end"));
const message = new Function(`${newer}\n${body}\nreturn updateMessage;`)();

test("AE panel never says up to date when npm has a newer version", () => {
  // The reported case: panel, file and server all 0.5.1, npm has 0.6.2.
  assert.match(message("0.5.1", "0.5.1", "0.5.1", "0.6.2", "ok"), /0\.6\.2 available/);
  assert.match(message("0.6.2", "0.6.2", "0.5.1", "0.6.2", "ok"), /server is still v0\.5\.1/);
  assert.match(message("0.5.1", "0.6.2", "0.6.2", "0.6.2", "ok"), /Click Reload panel/);
  assert.match(message("0.5.1", null, null, null, "failed"), /could not reach npm/);
  assert.match(message("0.6.2", "0.6.2", "0.6.2", "0.6.2", "ok"), /up to date/);
  assert.equal(message("0.6.2", "0.6.2", "0.6.2", "0.6.2", ""), "v0.6.2");
});

test("AE panel's update check asks npm and does not evaluate the reply", () => {
  const ask = src.slice(src.indexOf("function askNpm"), src.indexOf("// update-message:start"));
  assert.match(ask, /registry\.npmjs\.org/);
  assert.doesNotMatch(ask, /eval/);
  assert.match(src.slice(src.indexOf("checkBtn.onClick")), /askNpm\(\)/);
});

test("update instructions match how the server was installed", async () => {
  const o = await build({ entryPoints: ["src/core/update.ts"], bundle: true, platform: "node", format: "esm", write: false, packages: "external" });
  const { howToUpdate } = await import("data:text/javascript;base64," + Buffer.from(o.outputFiles[0].text).toString("base64"));
  const tail = ["node_modules", "adobe-mcp-server", "dist", "index.js"];
  assert.match(howToUpdate(path.join("/x", "_npx", "ab12", ...tail)), /^Restart your AI app/);
  assert.match(howToUpdate(path.join("/x", "lib", ...tail)), /npm install -g adobe-mcp-server@latest/);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "adobe-mcp-up-"));
  try {
    fs.writeFileSync(path.join(dir, "package.json"), "{}");
    const t = howToUpdate(path.join(dir, ...tail));
    assert.ok(t.includes(`npm install --prefix "${dir}" adobe-mcp-server@latest`), t);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  assert.match(howToUpdate("/src/adobe-mcp/dist/index.js"), /source checkout/);
});
