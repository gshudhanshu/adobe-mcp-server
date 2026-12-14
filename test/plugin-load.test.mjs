// Loads the Premiere UXP plugin with stubbed host APIs, so load-time errors
// (syntax, use-before-define) fail here instead of silently in Premiere.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

test("premiere plugin loads and registers its commands", () => {
  const code = readFileSync(new URL("../plugins/premiere/main.js", import.meta.url), "utf8");
  let setup = null;
  const stubs = {
    premierepro: { Constants: {} },
    uxp: { entrypoints: { setup: (s) => { setup = s; } }, storage: { localFileSystem: { getPluginFolder: async () => { throw new Error("no fs"); } } }, host: { version: "27.0.0" } },
  };
  const req = (name) => { if (name in stubs) return stubs[name]; throw new Error("no module " + name); };
  const document = { getElementById: () => ({ textContent: "", className: "", style: {} }) };
  // setTimeout is stubbed so the reconnect loop does not keep the test alive.
  new Function("require", "document", "WebSocket", "setTimeout", code + "\n;globalThis.__cmds = Object.keys(COMMANDS);")(req, document, function () {}, () => 0);
  assert.ok(setup && setup.panels, "entrypoints.setup was called with panels");
  for (const c of ["status", "placeClip", "setParams", "exportSequence", "installUpdate"]) assert.ok(globalThis.__cmds.includes(c), `command ${c} registered`);
});

test("photoshop plugin loads and registers its commands", () => {
  const code = readFileSync(new URL("../plugins/photoshop/main.js", import.meta.url), "utf8");
  let setup = null;
  const stubs = {
    photoshop: { app: {}, core: {}, action: {}, imaging: {}, constants: {} },
    uxp: { entrypoints: { setup: (s) => { setup = s; } }, storage: { localFileSystem: {} }, host: { version: "26.5.0" } },
  };
  const req = (name) => { if (name in stubs) return stubs[name]; throw new Error("no module " + name); };
  const document = { getElementById: () => ({ textContent: "", className: "", style: {} }) };
  new Function("require", "document", "WebSocket", "setTimeout", code + "\n;globalThis.__pscmds = Object.keys(COMMANDS);")(req, document, function () {}, () => 0);
  assert.ok(setup && setup.panels, "entrypoints.setup was called with panels");
  for (const c of ["status", "documentInfo", "addLayer", "setLayer", "preview", "installUpdate"]) assert.ok(globalThis.__pscmds.includes(c), `command ${c} registered`);
});
