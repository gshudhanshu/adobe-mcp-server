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

test("plugin version constants match their manifests", () => {
  for (const app of ["premiere", "photoshop"]) {
    const code = readFileSync(new URL(`../plugins/${app}/main.js`, import.meta.url), "utf8");
    const manifest = JSON.parse(readFileSync(new URL(`../plugins/${app}/manifest.json`, import.meta.url), "utf8"));
    const m = /const PLUGIN_VERSION = "([^"]+)"/.exec(code);
    assert.equal(m && m[1], manifest.version, `${app}: PLUGIN_VERSION vs manifest.json`);
  }
});

test("premiere XMP field read and write", () => {
  const code = readFileSync(new URL("../plugins/premiere/main.js", import.meta.url), "utf8");
  const stubs = { premierepro: { Constants: {} }, uxp: { entrypoints: { setup() {} }, storage: { localFileSystem: {} }, host: { version: "27.0.0" } } };
  const req = (name) => { if (name in stubs) return stubs[name]; throw new Error("no module " + name); };
  const document = { getElementById: () => ({ textContent: "", className: "", style: {} }) };
  const { xmpSet, xmpField } = new Function("require", "document", "WebSocket", "setTimeout", code + "\n;return { xmpSet, xmpField };")(req, document, function () {}, () => 0);
  const xmp = '<x:xmpmeta><rdf:RDF><rdf:Description rdf:about="" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:xmpDM="http://ns.adobe.com/xmp/1.0/DynamicMedia/" xmpDM:scene="1">' +
    "<dc:description><rdf:Alt><rdf:li xml:lang=\"x-default\">old</rdf:li></rdf:Alt></dc:description><xmpDM:logComment>note</xmpDM:logComment></rdf:Description></rdf:RDF></x:xmpmeta>";
  assert.equal(xmpField(xmp, "dc:description"), "old");
  assert.equal(xmpField(xmp, "xmpDM:scene"), "1");
  let x = xmpSet(xmp, "dc:description", "New & <better>");
  assert.equal(xmpField(x, "dc:description"), "New & <better>");
  assert.match(x, /<rdf:li xml:lang="x-default">New &amp; &lt;better&gt;<\/rdf:li>/);
  x = xmpSet(x, "xmpDM:logComment", "best take");
  assert.equal(xmpField(x, "xmpDM:logComment"), "best take");
  x = xmpSet(x, "xmpDM:scene", "4");
  assert.equal(xmpField(x, "xmpDM:scene"), "4");
  x = xmpSet(x, "xmpDM:shotName", "A");
  assert.equal(xmpField(x, "xmpDM:shotName"), "A");
  assert.equal(xmpSet(x, "foo:bar", "1"), null, "undeclared namespace is refused");
  // A fresh clip's XMP without the dc namespace: it is declared and the field added as rdf:Alt.
  const bare = '<x:xmpmeta><rdf:RDF><rdf:Description rdf:about="" xmlns:xmpDM="http://ns.adobe.com/xmp/1.0/DynamicMedia/" xmpDM:scene="1"/></rdf:RDF></x:xmpmeta>';
  const y = xmpSet(bare, "dc:description", "Hello");
  assert.match(y, /xmlns:dc="http:\/\/purl.org\/dc\/elements\/1.1\/"/);
  assert.match(y, /<dc:description><rdf:Alt><rdf:li xml:lang="x-default">Hello<\/rdf:li><\/rdf:Alt><\/dc:description><\/rdf:Description>/);
  assert.equal(xmpField(y, "dc:description"), "Hello");
  assert.equal(xmpField(y, "xmpDM:scene"), "1");
  const z = xmpSet(y, "dc:title", "T");
  assert.equal(xmpField(z, "dc:title"), "T");
});
