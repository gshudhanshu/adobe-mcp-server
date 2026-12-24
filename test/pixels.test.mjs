import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const code = readFileSync(new URL("../plugins/photoshop/main.js", import.meta.url), "utf8");
const a = code.indexOf("const hex2 ="), b = code.indexOf("Object.assign(COMMANDS", a);
const pixelStats = new Function(code.slice(a, b) + "; return pixelStats;")();

test("photoshop pixel statistics", () => {
  const r = pixelStats([255, 0, 0, 255, 255, 255, 255, 255, 0, 0, 0, 255, 9, 9, 9, 0], 4);
  assert.equal(r.transparentPercent, 25);
  assert.equal(r.blackPercent, 33.3);
  assert.equal(r.whitePercent, 33.3);
  assert.equal(r.mean, "#aa5555");
  // Soft edges do not change the colors.
  assert.deepEqual(pixelStats([0, 170, 85, 255, 0, 40, 20, 60], 4).mainColors, [{ color: "#00aa55", percent: 100 }]);
  assert.match(pixelStats([0, 170, 85, 100], 4).note, /partly transparent/);
  assert.equal(pixelStats([0, 0, 0, 0], 4).transparentPercent, 100);
  assert.equal(pixelStats([128, 128], 1).mean, "#808080");
});
