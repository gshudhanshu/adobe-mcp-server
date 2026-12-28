// Adobe MCP: Photoshop UXP plugin.
// Connects to the adobe-mcp-server hub on 127.0.0.1 (UXP plugins can only be WebSocket clients)
// and runs commands with Photoshop's UXP API. Loads when Photoshop starts (loadEvent: startup),
// so the panel doesn't need to be open. Every change is one history step and is read back.

const ps = require("photoshop");
const uxp = require("uxp");
const { app, core, action, imaging } = ps;
const PC = ps.constants || {};

const PLUGIN_VERSION = "0.6.1";
const DEFAULT_PORT = 47653;

let socket = null;
let retryTimer = null;
let count = 0;
let config = null;

// ------------------------------------------------------------------- UI
function $(id) { return document.getElementById(id); }
function setStatus(text, on) {
  $("status").textContent = text;
  $("dot").className = on ? "on" : "";
}
function log(text) {
  const el = $("log");
  el.textContent = (new Date().toLocaleTimeString() + "  " + text + "\n" + el.textContent).slice(0, 1500);
}
// One line per command with the result the server will report: verified, partly applied or failed.
const MARKS = { verified: "\u2713", ok: "\u2713", partial: "!", failed: "\u2715" };
function resultOf(ok, value) {
  if (!ok) return "failed";
  if (!value || typeof value !== "object" || Array.isArray(value)) return "ok";
  const has = (k) => Array.isArray(value[k]);
  if (!has("applied") && !has("failed") && !has("mismatches")) return "ok";
  const failed = has("failed") ? value.failed.length : 0, applied = has("applied") ? value.applied.length : 0;
  const mismatched = has("mismatches") ? value.mismatches.length : 0;
  return failed && !applied ? "failed" : failed || mismatched ? "partial" : "verified";
}
function logCommand(cmd, ok, value, error, ms) {
  if (cmd === "status") return; // the server's connection checks
  const r = resultOf(ok, value);
  const what = r === "partial" ? "partly applied" : r === "ok" ? "done" : r;
  log(MARKS[r] + " " + cmd + "  " + what + ", " + ms + " ms" + (error ? "\n    " + error : ""));
}
function setWorking(cmd) {
  const el = $("working");
  if (el) el.textContent = cmd && cmd !== "status" ? "Working: " + cmd : "";
}

// --------------------------------------------------------------- config
// The installer writes hub.json (port + token) into this plugin's folder.
async function loadConfig() {
  try {
    const folder = await uxp.storage.localFileSystem.getPluginFolder();
    const entry = await folder.getEntry("hub.json");
    const c = JSON.parse(await entry.read());
    if (c && c.token) return c;
  } catch (e) { /* try the shared copy */ }
  try {
    const fs = require("fs");
    const os = require("os");
    const sep = os.platform() === "win32" ? "\\" : "/";
    const home = os.homedir();
    const file = os.platform() === "darwin"
      ? home + "/Library/Application Support/adobe-mcp/hub.json"
      : home + sep + ".adobe-mcp" + sep + "hub.json";
    const c = JSON.parse(fs.readFileSync(file, { encoding: "utf-8" }));
    if (c && c.token) return c;
  } catch (e) { /* none */ }
  return null;
}

// ----------------------------------------------------------- connection
async function connect() {
  if (retryTimer) { clearTimeout(retryTimer); retryTimer = null; }
  if (!config) config = await loadConfig();
  if (!config) {
    setStatus("Not set up: run the installer (adobe-mcp-server install photoshop)", false);
    return retry(5000);
  }
  const url = "ws://127.0.0.1:" + (config.port || DEFAULT_PORT) + "/?role=app&token=" + encodeURIComponent(config.token);
  try { socket = new WebSocket(url); } catch (e) { return retry(2000); }
  socket.onopen = async () => {
    setStatus("Connected to the MCP server", true);
    send({ type: "hello", app: "photoshop", pluginVersion: PLUGIN_VERSION, appVersion: hostVersion(), commands: Object.keys(COMMANDS) });
  };
  socket.onmessage = (ev) => onMessage(ev.data);
  socket.onerror = () => {};
  socket.onclose = () => {
    setStatus("Waiting for the MCP server (start your AI app)", false);
    // Re-read the config: the token or port may have changed since.
    config = null;
    retry(2000);
  };
}
function retry(ms) { if (!retryTimer) retryTimer = setTimeout(connect, ms); }
function send(obj) { if (socket && socket.readyState === 1) socket.send(JSON.stringify(obj)); }
function hostVersion() { try { return uxp.host.version; } catch (e) { return null; } }

let queue = Promise.resolve();
function onMessage(raw) {
  let msg;
  try { msg = JSON.parse(raw); } catch (e) { return; }
  if (msg.type === "welcome") { if (msg.update) showUpdate(msg.update, false); return; }
  if (msg.type === "reply") { const r = replies.get(msg.rid); if (r) { replies.delete(msg.rid); r(msg); } return; }
  if (msg.type !== "call") return;
  // Status never waits behind other work, so "is it alive?" always gets an answer.
  if (msg.cmd === "status") { run(msg); return; }
  // One command at a time: Photoshop runs one modal operation at a time anyway.
  // A command that never finishes (e.g. a stuck modal operation) releases the queue
  // when the server has given up on it, so later commands still run.
  const limit = Math.max(5000, Number(msg.timeoutMs) || 120000);
  queue = queue.then(() => Promise.race([run(msg), new Promise((r) => setTimeout(r, limit))])).catch(() => {});
}

async function run(msg) {
  const fn = COMMANDS[msg.cmd];
  const t0 = Date.now();
  send({ type: "started", id: msg.id });
  setWorking(msg.cmd);
  try {
    if (!fn) throw fail("Unknown command \"" + msg.cmd + "\".", "Update the Adobe MCP plugin (adobe-mcp-server install photoshop).");
    const result = await fn(msg.args || {});
    send({ type: "result", id: msg.id, ok: true, result: result === undefined ? null : result });
    logCommand(msg.cmd, true, result, null, Date.now() - t0);
  } catch (e) {
    send({ type: "result", id: msg.id, ok: false, error: { message: String((e && e.message) || e).replace(/^(Error:\s*)+/, ""), hint: e && e.hint } });
    logCommand(msg.cmd, false, null, String((e && e.message) || e), Date.now() - t0);
  }
  setWorking(null);
  $("count").textContent = String(++count);
}

// --------------------------------------------------------------- updates
// The panel asks the server (over the same socket) whether a newer server or plugin exists.
// The plugin installs its own update from inside Photoshop, so it also works when the server
// runs inside a sandboxed AI app that can't write to Photoshop's AppData.
const replies = new Map();
let rid = 0;
function ask(what) {
  return new Promise((resolve, reject) => {
    if (!socket || socket.readyState !== 1) return reject(new Error("Not connected to the MCP server. Start your AI app."));
    const id = "r" + (++rid);
    const timer = setTimeout(() => { replies.delete(id); reject(new Error("The server did not answer.")); }, 60000);
    replies.set(id, (m) => { clearTimeout(timer); m.ok ? resolve(m.result) : reject(new Error((m.error && m.error.message) || "Failed")); });
    send({ type: "request", rid: id, what });
  });
}
function showUpdate(u, verbose) {
  const el = $("update"), btn = $("install");
  const lines = [];
  if (u.pluginUpdate) lines.push("Plugin v" + u.pluginUpdate + " is ready to install (you have v" + PLUGIN_VERSION + ").");
  if (u.serverUpdate) lines.push("Adobe MCP v" + u.latest + " is out (server is v" + u.server + "): restart your AI app to get it.");
  if (!lines.length && verbose) lines.push("Up to date (plugin v" + PLUGIN_VERSION + ", server v" + u.server + ").");
  el.textContent = lines.join(" ");
  el.className = lines.length && (u.pluginUpdate || u.serverUpdate) ? "ready" : "";
  btn.style.display = u.pluginUpdate ? "" : "none";
}
function wireButtons() {
  $("check").onclick = async () => {
    $("update").textContent = "Checking…";
    try { showUpdate(await ask("checkUpdate"), true); } catch (e) { $("update").textContent = e.message; }
  };
  $("install").onclick = async () => {
    $("update").textContent = "Updating…";
    try {
      const r = await ask("updatePlugin");
      $("update").textContent = "Installed v" + r.version + ". Restart Photoshop to load it.";
      $("install").style.display = "none";
    } catch (e) { $("update").textContent = "Update failed: " + e.message; }
  };
}

// UXP's fs takes native paths with fullAccess; some builds want a file: URL instead.
const ufs = (() => { try { return require("fs"); } catch (e) { return null; } })();
// Calls ufs[method](path, ...) with a native path, then with a file: URL (builds differ).
function fsTry(method, p, ...rest) {
  const forms = [p, "file:" + (p.startsWith("/") ? "" : "/") + p.replace(/\\/g, "/"), "file:" + p];
  let last;
  for (const f of forms) {
    try { return ufs[method](f, ...rest); } catch (e) { last = e; }
  }
  throw last;
}
function mkdirp(p) {
  try { fsTry("mkdirSync", p, { recursive: true }); return; } catch (e) { /* try plain */ }
  try { fsTry("mkdirSync", p); } catch (e) { /* exists */ }
}
// Read/write a text file by native path: UXP fs first, then the storage API.
async function entryFolder(dir, create) {
  const lfs = uxp.storage.localFileSystem;
  const urls = ["file:" + dir.replace(/\\/g, "/"), "file:/" + dir.replace(/\\/g, "/").replace(/^\//, ""), "file:" + dir];
  for (const u of urls) { try { const e = await lfs.getEntryWithUrl(u); if (e && e.isFolder) return e; } catch (e) { /* next */ } }
  if (!create) throw fail("Can't open folder " + dir);
  const parent = await entryFolder(parentOf(dir), true);
  return parent.createFolder(dir.split(sepOf(dir)).pop());
}
async function writeText(file, text) {
  try { if (ufs) { fsTry("writeFileSync", file, text, { encoding: "utf-8" }); return "fs"; } } catch (e) { /* fall back */ }
  const folder = await entryFolder(parentOf(file), true);
  const f = await folder.createFile(file.split(sepOf(file)).pop(), { overwrite: true });
  await f.write(text);
  return "storage";
}
async function readText(file) {
  try { if (ufs) return String(fsTry("readFileSync", file, { encoding: "utf-8" })); } catch (e) { /* fall back */ }
  const folder = await entryFolder(parentOf(file), false);
  const f = await folder.getEntry(file.split(sepOf(file)).pop());
  return String(await f.read());
}
function sepOf(p) { return p.includes("\\") ? "\\" : "/"; }
function parentOf(p) { const s = sepOf(p); return p.replace(/[\\/]+$/, "").split(s).slice(0, -1).join(s); }

async function installUpdate(pkg) {
  const here = (await uxp.storage.localFileSystem.getPluginFolder()).nativePath;
  const sep = sepOf(here);
  const external = parentOf(here);                 // .../UXP/Plugins/External
  const uxpRoot = parentOf(parentOf(external));    // .../UXP
  const folderName = pkg.id + "_" + pkg.version;
  const dest = external + sep + folderName;
  if (ufs) mkdirp(dest);
  const written = [], via = new Set();
  for (const name of Object.keys(pkg.files)) {
    via.add(await writeText(dest + sep + name, pkg.files[name]));
    if ((await readText(dest + sep + name)) !== pkg.files[name]) throw fail("Could not write " + name + " into " + dest + ".");
    written.push(name);
  }
  const registries = [];
  for (const key of pkg.hostKeys) {
    const file = uxpRoot + sep + "PluginsInfo" + sep + "v1" + sep + key + ".json";
    let data = { plugins: [] };
    try { data = JSON.parse(await readText(file)); if (!Array.isArray(data.plugins)) data.plugins = []; } catch (e) { /* new */ }
    data.plugins = data.plugins.filter((p) => p.pluginId !== pkg.id);
    data.plugins.push({ hostMinVersion: pkg.hostMinVersion, name: pkg.name, path: "$localPlugins" + sep + "External" + sep + folderName, pluginId: pkg.id, status: "enabled", type: "uxp", versionString: pkg.version });
    await writeText(file, JSON.stringify(data));
    const check = JSON.parse(await readText(file));
    if (!check.plugins.some((p) => p.pluginId === pkg.id && p.versionString === pkg.version)) throw fail("Could not register the plugin in " + file + ".");
    registries.push(file);
  }
  log("installed v" + pkg.version + "; restart Photoshop");
  return { version: pkg.version, folder: dest, files: written, registry: registries, via: [...via], applied: ["plugin v" + pkg.version + " installed"], restartNeeded: true, hint: "Restart Photoshop to load the new plugin. The old version's folder is removed by the next update or install." };
}

function fail(message, hint) { const e = new Error(message); if (hint) e.hint = hint; return e; }
function round(n) { return typeof n === "number" ? Math.round(n * 1000) / 1000 : n; }
function safe0(fn) { try { return fn(); } catch (e) { return null; } }
function norm(s) { return String(s == null ? "" : s).toLowerCase().replace(/[^a-z0-9]/g, ""); }

// Run fn as one Photoshop history step ("MCP: name"). If fn throws, the step is rolled back,
// so a failed command leaves the document as it was.
async function modal(name, d, fn) {
  // executeAsModal re-wraps errors as "Error: ..." and drops the hint: rethrow the original.
  let thrown = null;
  return core.executeAsModal(async (ctx) => {
    let hid = null;
    if (d) { try { hid = await ctx.hostControl.suspendHistory({ documentID: d.id, name: "MCP: " + name }); } catch (e) { hid = null; } }
    try {
      const r = await fn(ctx);
      if (hid !== null) await ctx.hostControl.resumeHistory(hid, true);
      return r;
    } catch (e) {
      if (hid !== null) { try { await ctx.hostControl.resumeHistory(hid, false); } catch (e2) { /* ignore */ } }
      thrown = e;
      throw e;
    }
  }, { commandName: "MCP: " + name }).catch((e) => { throw thrown || e; });
}
async function play(descs) {
  const r = await action.batchPlay(Array.isArray(descs) ? descs : [descs], {});
  for (const x of r) if (x && x._obj === "error") throw fail("Photoshop refused: " + (x.message || JSON.stringify(x)));
  return r;
}

// ------------------------------------------------------------ resolving
function docSummary(d) {
  return {
    id: d.id, title: d.title, width: round(d.width), height: round(d.height), resolution: round(d.resolution),
    mode: String(d.mode), bitsPerChannel: safe0(() => String(d.bitsPerChannel)), colorProfile: safe0(() => d.colorProfileName),
    path: safe0(() => d.path) || null, saved: safe0(() => d.saved), layers: safe0(() => d.layers.length),
  };
}
function findDoc(ref) {
  const docs = Array.from(app.documents || []);
  if (ref === undefined || ref === null || ref === "") {
    if (!app.activeDocument) throw fail("No document is open.", "Open one with ps_open or make one with ps_new_document.");
    return app.activeDocument;
  }
  const hit = docs.filter((d) => d.id === ref || d.title === ref || String(d.id) === String(ref));
  if (hit.length === 1) return hit[0];
  if (hit.length > 1) throw fail("More than one document is named \"" + ref + "\".", "Pass the numeric document id.");
  throw fail("No open document \"" + ref + "\".", "Open: " + docs.map((d) => d.title + " (id " + d.id + ")").join(", "));
}
function walk(layers, parentPath, out) {
  for (const l of Array.from(layers || [])) {
    const p = parentPath ? parentPath + "/" + l.name : l.name;
    out.push({ layer: l, path: p });
    if (l.layers) walk(l.layers, p, out);
  }
  return out;
}
function findLayer(d, ref) {
  if (ref === undefined || ref === null) {
    const a = Array.from(d.activeLayers || []);
    if (a.length === 1) return a[0];
    throw fail(a.length ? "Several layers are selected." : "No layer is selected.", "Pass `layer` (id, name or \"Group/Layer\" path).");
  }
  const all = walk(d.layers, "", []);
  const id = typeof ref === "object" ? ref.id : (typeof ref === "number" ? ref : null);
  if (id !== null && id !== undefined) {
    const h = all.find((x) => x.layer.id === id);
    if (h) return h.layer;
    throw fail("No layer with id " + id + ".");
  }
  const byPath = all.filter((x) => x.path === ref);
  if (byPath.length === 1) return byPath[0].layer;
  const byName = all.filter((x) => x.layer.name === ref);
  if (byName.length === 1) return byName[0].layer;
  if (byName.length > 1) throw fail("More than one layer is named \"" + ref + "\" (ids " + byName.map((x) => x.layer.id).join(", ") + ").", "Pass the layer id or its \"Group/Layer\" path.");
  throw fail("No layer \"" + ref + "\".", "Use ps_document_info to list layers.");
}
function colorOf(c) {
  if (typeof c === "string") {
    let h = c.replace("#", "");
    if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
    return [parseInt(h.substr(0, 2), 16), parseInt(h.substr(2, 2), 16), parseInt(h.substr(4, 2), 16)];
  }
  if (Array.isArray(c)) { const small = c.every((v) => v <= 1); return c.slice(0, 3).map((v) => Math.round(small ? v * 255 : v)); }
  throw fail("Invalid color: use \"#rrggbb\" or [r,g,b].");
}
function rgbDesc(c) { const [r, g, b] = colorOf(c); return { _obj: "RGBColor", red: r, grain: g, blue: b }; }
function solid(c) { const [r, g, b] = colorOf(c); const s = new app.SolidColor(); s.rgb.red = r; s.rgb.green = g; s.rgb.blue = b; return s; }
function hexOf(sc) { try { return "#" + [sc.rgb.red, sc.rgb.green, sc.rgb.blue].map((v) => Math.round(v).toString(16).padStart(2, "0")).join(""); } catch (e) { return null; } }
function enumKey(group, want) {
  const keys = Object.keys(group || {});
  const k = keys.find((x) => norm(x) === norm(want) || norm(group[x]) === norm(want));
  if (!k) throw fail("Unknown value \"" + want + "\".", "Use one of: " + keys.map((x) => x.toLowerCase()).join(", "));
  return group[k];
}
function boundsOf(l) { const b = safe0(() => l.boundsNoEffects) || safe0(() => l.bounds); return b ? { left: round(b.left), top: round(b.top), right: round(b.right), bottom: round(b.bottom), width: round(b.right - b.left), height: round(b.bottom - b.top) } : null; }
function layerInfo(l, depth, path) {
  const o = { id: l.id, name: l.name, path: path || l.name, kind: String(l.kind), visible: l.visible, opacity: round(l.opacity), blendMode: String(l.blendMode), bounds: boundsOf(l) };
  if (safe0(() => l.allLocked)) o.locked = true;
  if (safe0(() => l.isClippingMask)) o.clipped = true;
  if (norm(l.kind) === "text") {
    const t = safe0(() => l.textItem);
    if (t) o.text = { contents: safe0(() => t.contents), size: round(safe0(() => t.characterStyle.size)), font: safe0(() => t.characterStyle.font), color: safe0(() => hexOf(t.characterStyle.color)) };
  }
  if (l.layers) {
    o.children = l.layers.length;
    if (depth > 0) o.layers = Array.from(l.layers).map((c) => layerInfo(c, depth - 1, o.path + "/" + c.name));
  }
  return o;
}
function pathOf(d, l) { const h = walk(d.layers, "", []).find((x) => x.layer.id === l.id); return h ? h.path : l.name; }
function info(d, l) { return layerInfo(l, 0, pathOf(d, l)); }

// Files: UXP needs entries, made from file: URLs.
function fileUrl(p) { return "file:" + (p.startsWith("/") ? "" : "/") + p.replace(/\\/g, "/"); }
async function entryFor(p) {
  const lfs = uxp.storage.localFileSystem;
  for (const u of [fileUrl(p), "file:" + p]) { try { return await lfs.getEntryWithUrl(u); } catch (e) { /* next */ } }
  throw fail("File not found: " + p);
}
async function newFileEntry(p) {
  const lfs = uxp.storage.localFileSystem;
  if (lfs.createEntryWithUrl) {
    for (const u of [fileUrl(p), "file:" + p]) { try { return await lfs.createEntryWithUrl(u, { overwrite: true }); } catch (e) { /* next */ } }
  }
  const folder = await entryFolder(parentOf(p), true);
  return folder.createFile(p.split(sepOf(p)).pop(), { overwrite: true });
}
function fileSize(p) { try { return ufs.lstatSync(p).size; } catch (e) { try { return ufs.lstatSync(fileUrl(p)).size; } catch (e2) { return null; } } }

// Pixel fingerprint of a layer (or the document), to prove a filter changed something.
async function fingerprint(d, l) {
  try {
    const opts = { documentID: d.id, targetSize: { width: 64 }, componentSize: 8 };
    if (l) opts.layerID = l.id;
    const r = await imaging.getPixels(opts);
    const data = await r.imageData.getData();
    let h = 0;
    for (let i = 0; i < data.length; i += 7) h = (h * 31 + data[i]) >>> 0;
    r.imageData.dispose();
    return h;
  } catch (e) { return null; }
}

const ADJUSTMENTS = {
  brightnessContrast: (p) => ({ _obj: "brightnessEvent", brightness: p.brightness || 0, center: p.contrast || 0, useLegacy: false }),
  hueSaturation: (p) => ({ _obj: "hueSaturation", presetKind: { _enum: "presetKindType", _value: "presetKindCustom" }, colorize: !!p.colorize, adjustment: [{ _obj: "hueSatAdjustmentV2", hue: p.hue || 0, saturation: p.saturation || 0, lightness: p.lightness || 0 }] }),
  vibrance: (p) => ({ _obj: "vibrance", vibrance: p.vibrance || 0, saturation: p.saturation || 0 }),
  exposure: (p) => ({ _obj: "exposure", presetKind: { _enum: "presetKindType", _value: "presetKindCustom" }, exposure: p.exposure || 0, offset: p.offset || 0, gammaCorrection: p.gamma || 1 }),
  blackAndWhite: (p) => {
    const o = { _obj: "blackAndWhite", presetKind: { _enum: "presetKindType", _value: "presetKindDefault" }, red: 40, yellow: 60, grain: 40, cyan: 60, blue: 20, magenta: 80, useTint: !!p.tint };
    if (p.tint) o.tintColor = rgbDesc(p.tint);
    return o;
  },
  invert: () => ({ _obj: "invert" }),
  photoFilter: (p) => ({ _obj: "photoFilter", color: rgbDesc(p.color || "#ec8a00"), density: p.density || 25, preserveLuminosity: p.preserveLuminosity !== false }),
  levels: (p) => ({ _obj: "levels", presetKind: { _enum: "presetKindType", _value: "presetKindCustom" }, adjustment: [{ _obj: "levelsAdjustment", channel: { _ref: "channel", _enum: "channel", _value: "composite" }, input: [p.inBlack || 0, p.inWhite == null ? 255 : p.inWhite], gamma: p.gamma || 1, output: [p.outBlack || 0, p.outWhite == null ? 255 : p.outWhite] }] }),
};
const FILTERS = {
  gaussianBlur: (l, p) => l.applyGaussianBlur(p.radius == null ? 5 : p.radius),
  motionBlur: (l, p) => l.applyMotionBlur(p.angle || 0, p.distance == null ? 20 : p.distance),
  addNoise: (l, p) => l.applyAddNoise(p.amount == null ? 10 : p.amount, enumKey(PC.NoiseDistribution, p.distribution || "gaussian"), !!p.monochromatic),
  unsharpMask: (l, p) => l.applyUnSharpMask(p.amount == null ? 100 : p.amount, p.radius == null ? 1 : p.radius, p.threshold || 0),
  sharpen: (l) => l.applySharpen(),
  highPass: (l, p) => l.applyHighPass(p.radius == null ? 10 : p.radius),
  median: (l, p) => l.applyMedianNoise(p.radius == null ? 2 : p.radius),
  dustAndScratches: (l, p) => l.applyDustAndScratches(p.radius == null ? 2 : p.radius, p.threshold || 0),
  despeckle: (l) => l.applyDespeckle(),
};

function placementOf(where) {
  return { above: PC.ElementPlacement.PLACEBEFORE, below: PC.ElementPlacement.PLACEAFTER, inside: PC.ElementPlacement.PLACEINSIDE }[where || "above"];
}

const COMMANDS = {
  async status() {
    const docs = Array.from(app.documents || []);
    const a = app.activeDocument;
    return { pluginVersion: PLUGIN_VERSION, appVersion: hostVersion(), documents: docs.map((d) => ({ id: d.id, title: d.title, width: round(d.width), height: round(d.height) })), activeDocument: a ? docSummary(a) : null };
  },

  async documentInfo(args) {
    const d = findDoc(args.doc);
    const depth = args.depth == null ? 3 : args.depth;
    const all = Array.from(d.layers).map((l) => layerInfo(l, depth, l.name));
    const offset = args.offset || 0, limit = args.limit || 200;
    const hs = safe0(() => Array.from(d.historyStates)) || [];
    return {
      ...docSummary(d),
      activeLayers: safe0(() => Array.from(d.activeLayers).map((l) => ({ id: l.id, name: l.name }))),
      selection: safe0(() => { const b = d.selection.bounds; return b ? { left: b.left, top: b.top, right: b.right, bottom: b.bottom } : null; }),
      history: { states: hs.length, current: safe0(() => d.activeHistoryState.name) },
      totalTopLayers: all.length, nextOffset: offset + limit < all.length ? offset + limit : undefined,
      layers: all.slice(offset, offset + limit),
    };
  },

  async newDocument(args) {
    const fill = args.fill === "transparent" ? PC.DocumentFill.TRANSPARENT : (args.fill === "black" ? PC.DocumentFill.BLACK : PC.DocumentFill.WHITE);
    const opts = { name: args.name || "Untitled", width: args.width, height: args.height, resolution: args.resolution || 72, mode: args.mode ? enumKey(PC.NewDocumentMode, args.mode) : PC.NewDocumentMode.RGB, fill };
    const d = await modal("New document", null, () => app.createDocument(opts));
    if (!d) throw fail("Photoshop didn't create the document.");
    const s = docSummary(d), mism = [];
    if (Math.abs(s.width - args.width) > 0.5) mism.push({ field: "width", requested: args.width, actual: s.width });
    if (Math.abs(s.height - args.height) > 0.5) mism.push({ field: "height", requested: args.height, actual: s.height });
    return { document: s, applied: ["created " + s.title], mismatches: mism.length ? mism : undefined };
  },

  async openDocument(args) {
    const e = await entryFor(args.path);
    const d = await modal("Open", null, () => app.open(e));
    return { document: docSummary(d || app.activeDocument), applied: ["opened " + args.path] };
  },

  async saveDocument(args) {
    const d = findDoc(args.doc);
    const existed = args.path ? fileSize(args.path) !== null : false;
    await modal("Save", null, async () => {
      if (!args.path) { await d.save(); return; }
      const e = await newFileEntry(args.path);
      const fmt = (args.format || (args.path.match(/\.([a-z0-9]+)$/i) || [])[1] || "psd").toLowerCase();
      const copy = fmt === "psd" ? args.asCopy === true : args.asCopy !== false;
      if (fmt === "psd") await d.saveAs.psd(e, { embedColorProfile: true }, copy);
      else if (fmt === "png") await d.saveAs.png(e, { compression: 6 }, copy);
      else if (fmt === "jpg" || fmt === "jpeg") await d.saveAs.jpg(e, { quality: args.quality == null ? 10 : args.quality, embedColorProfile: true }, copy);
      else if (fmt === "gif") await d.saveAs.gif(e, {}, copy);
      else if (fmt === "bmp") await d.saveAs.bmp(e, {}, copy);
      else throw fail("Unsupported format \"" + fmt + "\".", "Use psd, png, jpg, gif or bmp.");
    });
    const p = args.path || safe0(() => d.path);
    const size = p ? fileSize(p) : null;
    if (args.path && !size) throw fail("Photoshop reported no error, but " + args.path + " is not on disk.");
    return { path: p, bytes: size, replaced: existed || undefined, document: docSummary(d), applied: ["saved " + p] };
  },

  async closeDocument(args) {
    const d = findDoc(args.doc), title = d.title, id = d.id;
    await modal("Close", null, () => d.close(args.save ? PC.SaveOptions.SAVECHANGES : PC.SaveOptions.DONOTSAVECHANGES));
    const still = Array.from(app.documents).some((x) => x.id === id);
    return still ? { mismatches: [{ problem: title + " is still open" }] } : { closed: title, applied: ["closed " + title] };
  },

  async addLayer(args) {
    const d = findDoc(args.doc);
    const l = await modal("Add " + args.type + " layer", d, async () => {
      let n;
      if (args.type === "pixel") n = d.createPixelLayer ? await d.createPixelLayer({ name: args.name }) : await d.createLayer({ name: args.name });
      else if (args.type === "group") {
        const from = (args.layers || []).map((r) => findLayer(d, r));
        n = await d.createLayerGroup(from.length ? { name: args.name, fromLayers: from } : { name: args.name });
      } else if (args.type === "text") {
        const o = { name: args.name, contents: args.text || "Text", fontSize: args.fontSize || 48 };
        if (args.font) o.fontName = args.font;
        if (args.color) o.textColor = solid(args.color);
        if (args.position) o.position = { x: args.position[0], y: args.position[1] };
        n = await d.createTextLayer(o);
      } else if (args.type === "solid") {
        await play({ _obj: "make", _target: [{ _ref: "contentLayer" }], using: { _obj: "contentLayer", name: args.name || "Color Fill", type: { _obj: "solidColorLayer", color: rgbDesc(args.color || "#808080") } } });
        n = d.activeLayers[0];
      } else if (args.type === "adjustment") {
        const mk = ADJUSTMENTS[args.adjustment];
        if (!mk) throw fail("Unknown adjustment \"" + args.adjustment + "\".", "Use one of: " + Object.keys(ADJUSTMENTS).join(", "));
        const using = { _obj: "adjustmentLayer", type: mk(args.params || {}) };
        if (args.name) using.name = args.name;
        await play({ _obj: "make", _target: [{ _ref: "adjustmentLayer" }], using });
        n = d.activeLayers[0];
      } else throw fail("Unknown layer type \"" + args.type + "\".");
      if (!n) throw fail("Photoshop didn't create the layer.");
      if (args.name && n.name !== args.name) n.name = args.name;
      if (args.opacity != null) n.opacity = args.opacity;
      if (args.blendMode) n.blendMode = enumKey(PC.BlendMode, args.blendMode);
      return n;
    });
    const out = info(d, l), mism = [];
    if (args.name && out.name !== args.name) mism.push({ field: "name", requested: args.name, actual: out.name });
    if (args.opacity != null && Math.abs(out.opacity - args.opacity) > 0.5) mism.push({ field: "opacity", requested: args.opacity, actual: out.opacity });
    if (args.type === "text" && args.text && out.text && out.text.contents !== args.text) mism.push({ field: "text", requested: args.text, actual: out.text.contents });
    return { layer: out, applied: ["added " + args.type + " layer " + out.name], mismatches: mism.length ? mism : undefined };
  },

  async setLayer(args) {
    const d = findDoc(args.doc), l = findLayer(d, args.layer);
    const applied = [], failed = [];
    const b0 = boundsOf(l);
    let moveFrom = b0;
    await modal("Set layer", d, async () => {
      const step = async (field, fn) => { try { await fn(); applied.push(field); } catch (e) { failed.push({ field, error: String(e.message || e) }); } };
      if (args.name !== undefined) await step("name", () => { l.name = args.name; });
      if (args.visible !== undefined) await step("visible", () => { l.visible = args.visible; });
      if (args.opacity !== undefined) await step("opacity", () => { l.opacity = args.opacity; });
      if (args.fillOpacity !== undefined) await step("fillOpacity", () => { l.fillOpacity = args.fillOpacity; });
      if (args.blendMode !== undefined) await step("blendMode", () => { l.blendMode = enumKey(PC.BlendMode, args.blendMode); });
      if (args.locked !== undefined) await step("locked", () => { l.allLocked = args.locked; });
      if (args.scale) await step("scale", () => transform(d, l, () => l.scale(args.scale[0], args.scale[1] == null ? args.scale[0] : args.scale[1])));
      if (args.rotate) await step("rotate", () => transform(d, l, () => l.rotate(args.rotate)));
      const bt = boundsOf(l); // position and offset are measured after scale and rotate
      if (args.position) await step("position", () => { const b = boundsOf(l); return transform(d, l, () => l.translate(args.position[0] - b.left, args.position[1] - b.top)); });
      if (args.offset) await step("offset", () => transform(d, l, () => l.translate(args.offset[0], args.offset[1])));
      moveFrom = args.position ? { left: args.position[0], top: args.position[1] } : bt;
      if (args.text) {
        const t = safe0(() => l.textItem);
        if (!t) failed.push({ field: "text", error: "Not a text layer." });
        else {
          if (args.text.contents !== undefined) await step("text.contents", () => { t.contents = args.text.contents; });
          if (args.text.size !== undefined) await step("text.size", () => { t.characterStyle.size = args.text.size; });
          if (args.text.font !== undefined) await step("text.font", () => { t.characterStyle.font = args.text.font; });
          if (args.text.color !== undefined) await step("text.color", () => { t.characterStyle.color = solid(args.text.color); });
          if (args.text.justification !== undefined) await step("text.justification", () => { t.paragraphStyle.justification = enumKey(PC.Justification, args.text.justification); });
        }
      }
    });
    const out = info(d, l), mism = [];
    const chk = (field, want, got, tol) => { if (applied.includes(field) && (tol != null ? Math.abs(want - got) > tol : norm(want) !== norm(got))) mism.push({ field, requested: want, actual: got }); };
    chk("name", args.name, out.name);
    if (args.visible !== undefined && applied.includes("visible") && out.visible !== args.visible) mism.push({ field: "visible", requested: args.visible, actual: out.visible });
    if (args.opacity !== undefined) chk("opacity", args.opacity, out.opacity, 0.5);
    if (args.blendMode !== undefined) chk("blendMode", args.blendMode, out.blendMode);
    const wantPos = args.position && [args.position[0] + (args.offset ? args.offset[0] : 0), args.position[1] + (args.offset ? args.offset[1] : 0)];
    if (wantPos && out.bounds && (Math.abs(out.bounds.left - wantPos[0]) > 1 || Math.abs(out.bounds.top - wantPos[1]) > 1)) mism.push({ field: "position", requested: args.position, actual: [out.bounds.left, out.bounds.top] });
    if (args.offset && !args.position && out.bounds && moveFrom && (Math.abs(out.bounds.left - moveFrom.left - args.offset[0]) > 1 || Math.abs(out.bounds.top - moveFrom.top - args.offset[1]) > 1)) mism.push({ field: "offset", requested: args.offset, actual: [round(out.bounds.left - moveFrom.left), round(out.bounds.top - moveFrom.top)] });
    // Scale and rotate must change the layer's box (a half turn or a uniform fill may not, so those are not judged).
    const same = b0 && out.bounds && Math.abs(out.bounds.width - b0.width) < 1 && Math.abs(out.bounds.height - b0.height) < 1;
    const pixels = !/fill|adjust/i.test(out.kind || "");
    if (same && pixels && args.scale && applied.includes("scale") && args.scale.some((v) => Math.abs(v - 100) > 1)) mism.push({ field: "scale", requested: args.scale, actual: "the layer's size did not change" });
    if (same && pixels && !args.scale && args.rotate && applied.includes("rotate") && Math.abs(args.rotate % 90) > 1) mism.push({ field: "rotate", requested: args.rotate, actual: "the layer did not turn" });
    if (args.text && out.text) {
      if (args.text.contents !== undefined) chk("text.contents", args.text.contents, out.text.contents);
      if (args.text.color !== undefined && applied.includes("text.color")) { const want = "#" + colorOf(args.text.color).map((v) => v.toString(16).padStart(2, "0")).join(""); if (out.text.color && out.text.color !== want) mism.push({ field: "text.color", requested: want, actual: out.text.color }); }
      if (args.text.font !== undefined) chk("text.font", args.text.font, out.text.font);
    }
    return { layer: out, applied, failed: failed.length ? failed : undefined, mismatches: mism.length ? mism : undefined };
  },

  async layerOp(args) {
    const d = findDoc(args.doc);
    const op = args.op;
    const res = await modal(op, d, async () => {
      if (op === "merge") {
        const ls = (args.layers || []).map((r) => findLayer(d, r));
        if (ls.length < 2) throw fail("merge needs two or more layers.");
        const g = await d.createLayerGroup({ name: "merge", fromLayers: ls });
        const m = await g.merge();
        const out = m || d.activeLayers[0];
        if (args.name && out) out.name = args.name;
        return { layer: info(d, out), merged: ls.length };
      }
      const l = findLayer(d, args.layer);
      if (op === "duplicate") { const n = await l.duplicate(); if (args.name) n.name = args.name; return { layer: info(d, n) }; }
      if (op === "delete") {
        const name = l.name, id = l.id;
        await l.delete();
        if (walk(d.layers, "", []).some((x) => x.layer.id === id)) throw fail("The layer is still there.");
        return { deleted: name };
      }
      if (op === "select") {
        l.selected = true;
        Array.from(d.activeLayers).forEach((x) => { if (x.id !== l.id) x.selected = false; });
        return { layer: info(d, l), activeLayers: Array.from(d.activeLayers).map((x) => x.id) };
      }
      if (op === "removeBackground") {
        selectOnly(d, l);
        await play({ _obj: "removeBackground" });
        // A Background layer becomes a normal layer with a new id: read the active layer.
        const n = d.activeLayers[0] || l;
        return { layer: info(d, n), ...(await maskState(n)), convertedFromBackground: n.id !== l.id || undefined };
      }
      if (op === "rasterize") { await l.rasterize(PC.RasterizeType.ENTIRELAYER); return { layer: info(d, l) }; }
      if (op === "clip" || op === "unclip") { l.isClippingMask = op === "clip"; return { layer: info(d, l) }; }
      if (op === "moveTo") { await l.move(findLayer(d, args.target), placementOf(args.placement)); return { layer: info(d, l) }; }
      if (op === "bringToFront") { await l.move(d.layers[0], PC.ElementPlacement.PLACEBEFORE); return { layer: info(d, l) }; }
      if (op === "sendToBack") { await l.move(d.layers[d.layers.length - 1], PC.ElementPlacement.PLACEAFTER); return { layer: info(d, l) }; }
      throw fail("Unknown op \"" + op + "\".");
    });
    const mism = [];
    if (op === "moveTo") {
      const flat = walk(d.layers, "", []).map((x) => x.layer.id);
      const t = findLayer(d, args.target), li = flat.indexOf(res.layer.id), ti = flat.indexOf(t.id);
      const okPos = args.placement === "below" ? li > ti : (args.placement === "inside" ? res.layer.path.startsWith(pathOf(d, t) + "/") : li < ti);
      if (!okPos) mism.push({ problem: "layer is not " + (args.placement || "above") + " " + t.name });
    }
    if (op === "removeBackground" && !res.hasMask) mism.push({ problem: "no mask was added (Photoshop found no subject?)" });
    if ((op === "clip" || op === "unclip") && !!res.layer.clipped !== (op === "clip")) mism.push({ field: "clipped", requested: op === "clip", actual: !!res.layer.clipped });
    res.applied = mism.length ? [] : [op];
    if (mism.length) res.mismatches = mism;
    return res;
  },

  async filter(args) {
    const d = findDoc(args.doc), l = findLayer(d, args.layer);
    const fn = FILTERS[args.filter];
    if (!fn) throw fail("Unknown filter \"" + args.filter + "\".", "Use one of: " + Object.keys(FILTERS).join(", "));
    const before = await core.executeAsModal(() => fingerprint(d, l), { commandName: "MCP: read" });
    await modal(args.filter, d, () => fn(l, args.params || {}));
    const after = await core.executeAsModal(() => fingerprint(d, l), { commandName: "MCP: read" });
    const res = { layer: info(d, l), filter: args.filter };
    if (before !== null && after !== null && before === after) res.mismatches = [{ problem: "the layer's pixels did not change (empty layer, or a selection excluded it?)" }];
    else res.applied = [args.filter];
    return res;
  },

  async selection(args) {
    const d = findDoc(args.doc);
    await modal("Selection " + args.op, d, async () => {
      const s = d.selection;
      const b = args.bounds;
      const mode = args.mode ? enumKey(PC.SelectionType, args.mode) : undefined;
      if (args.op === "all") await s.selectAll();
      else if (args.op === "none") await s.deselect();
      else if (args.op === "invert") await s.inverse();
      else if (args.op === "rect") await s.selectRectangle({ left: b[0], top: b[1], right: b[2], bottom: b[3] }, mode, args.feather || 0);
      else if (args.op === "ellipse") await s.selectEllipse({ left: b[0], top: b[1], right: b[2], bottom: b[3] }, mode, args.feather || 0);
      else if (args.op === "layer") await s.load(findLayer(d, args.layer));
      else if (args.op === "subject" || args.op === "sky") {
        if (args.layer !== undefined) selectOnly(d, findLayer(d, args.layer));
        await play({ _obj: args.op === "subject" ? "autoCutout" : "selectSky", sampleAllLayers: !!args.sampleAllLayers });
      }
      else if (args.op !== "keep") throw fail("Unknown op \"" + args.op + "\".");
      if (args.fill || args.clear) {
        if (args.layer !== undefined && args.op !== "layer") selectOnly(d, findLayer(d, args.layer));
        if (args.fill) await play({ _obj: "fill", using: { _enum: "fillContents", _value: "color" }, color: rgbDesc(args.fill), opacity: { _unit: "percentUnit", _value: args.fillOpacity == null ? 100 : args.fillOpacity }, mode: { _enum: "blendMode", _value: "normal" } });
        if (args.clear) await play({ _obj: "delete" });
      }
    });
    const bb = safe0(() => d.selection.bounds);
    const sel = bb ? { left: round(bb.left), top: round(bb.top), right: round(bb.right), bottom: round(bb.bottom) } : null;
    const res = { selection: sel, applied: ["selection " + args.op + (args.fill ? " + fill" : "") + (args.clear ? " + clear" : "")] };
    if ((args.op === "rect" || args.op === "ellipse") && !args.mode && !args.feather) {
      const b = args.bounds;
      if (!sel || Math.abs(sel.left - b[0]) > 1 || Math.abs(sel.top - b[1]) > 1 || Math.abs(sel.right - b[2]) > 1 || Math.abs(sel.bottom - b[3]) > 1) res.mismatches = [{ field: "selection", requested: b, actual: sel && [sel.left, sel.top, sel.right, sel.bottom] }];
    }
    if (args.op === "none" && sel) res.mismatches = [{ problem: "a selection is still active" }];
    if ((args.op === "subject" || args.op === "sky") && !sel) { res.applied = []; res.mismatches = [{ problem: "Photoshop found no " + args.op + " in this image (nothing is selected)" }]; }
    return res;
  },

  async canvas(args) {
    const d = findDoc(args.doc);
    const op = args.op;
    await modal(op, d, async () => {
      if (op === "resizeImage") await d.resizeImage(args.width, args.height, args.resolution, args.resample ? enumKey(PC.ResampleMethod, args.resample) : PC.ResampleMethod.BICUBIC);
      else if (op === "resizeCanvas") await d.resizeCanvas(args.width, args.height, args.anchor ? enumKey(PC.AnchorPosition, args.anchor) : PC.AnchorPosition.MIDDLECENTER);
      else if (op === "crop") { const b = args.bounds; await d.crop({ left: b[0], top: b[1], right: b[2], bottom: b[3] }); }
      else if (op === "trim") await d.trim(PC.TrimType.TRANSPARENT, true, true, true, true);
      else if (op === "flatten") await d.flatten();
      else if (op === "mergeVisible") await d.mergeVisibleLayers();
      else if (op === "rotate") await d.rotate(args.angle || 90);
      else if (op === "flip") await play({ _obj: "flip", _target: [{ _ref: "document", _enum: "ordinal", _value: "first" }], axis: { _enum: "orientation", _value: args.axis === "vertical" ? "vertical" : "horizontal" } });
      else if (op === "convert") {
        if (args.profile) await d.convertProfile(args.profile, PC.Intent ? PC.Intent.RELATIVECOLORIMETRIC : undefined, true, true);
        // Grayscale and bitmap-like modes need the depth changed in the right order: go to 8 bits first, up last.
        const bits = args.bits ? PC.BitsPerChannelType[{ 8: "EIGHT", 16: "SIXTEEN", 32: "THIRTYTWO" }[args.bits]] : null;
        if (bits && args.bits === 8) d.bitsPerChannel = bits;
        if (args.mode) await d.changeMode(PC.ChangeMode[{ rgb: "RGB", cmyk: "CMYK", grayscale: "GRAYSCALE", lab: "LAB" }[args.mode]]);
        if (bits && args.bits !== 8) d.bitsPerChannel = bits;
      }
      else throw fail("Unknown op \"" + op + "\".");
    });
    const s = docSummary(d), mism = [];
    if (op === "convert") {
      const wantMode = { rgb: "rgb", cmyk: "cmyk", grayscale: "gray", lab: "lab" }[args.mode];
      if (args.mode && !norm(s.mode).includes(wantMode)) mism.push({ field: "mode", requested: args.mode, actual: s.mode });
      if (args.bits && !norm(s.bitsPerChannel).includes(String(args.bits))) mism.push({ field: "bits", requested: args.bits, actual: s.bitsPerChannel });
      if (args.profile && s.colorProfile !== args.profile) mism.push({ field: "profile", requested: args.profile, actual: s.colorProfile });
    }
    if (op === "resizeImage" || op === "resizeCanvas") {
      if (args.width && Math.abs(s.width - args.width) > 0.5) mism.push({ field: "width", requested: args.width, actual: s.width });
      if (args.height && Math.abs(s.height - args.height) > 0.5) mism.push({ field: "height", requested: args.height, actual: s.height });
    }
    if (op === "crop") { const b = args.bounds; if (Math.abs(s.width - (b[2] - b[0])) > 0.5 || Math.abs(s.height - (b[3] - b[1])) > 0.5) mism.push({ field: "size", requested: [b[2] - b[0], b[3] - b[1]], actual: [s.width, s.height] }); }
    if (op === "flatten" && s.layers !== 1) mism.push({ field: "layers", requested: 1, actual: s.layers });
    return { document: s, applied: [op], mismatches: mism.length ? mism : undefined };
  },

  async placeImage(args) {
    const d = findDoc(args.doc);
    const e = await entryFor(args.path);
    const l = await modal("Place", d, async () => {
      const token = await uxp.storage.localFileSystem.createSessionToken(e);
      await play({ _obj: "placeEvent", null: { _path: token, _kind: "local" }, freeTransformCenterState: { _enum: "quadCenterState", _value: "QCSAverage" }, offset: { _obj: "offset", horizontal: { _unit: "pixelsUnit", _value: 0 }, vertical: { _unit: "pixelsUnit", _value: 0 } }, linked: !!args.linked });
      const n = d.activeLayers[0];
      if (args.name) n.name = args.name;
      if (args.width || args.height) {
        const b = boundsOf(n);
        const sx = args.width ? args.width / b.width * 100 : null, sy = args.height ? args.height / b.height * 100 : null;
        await transform(d, n, () => n.scale(sx || sy, sy || sx));
      }
      if (args.position) { const b = boundsOf(n); await transform(d, n, () => n.translate(args.position[0] - b.left, args.position[1] - b.top)); }
      return n;
    });
    const out = info(d, l), mism = [];
    if (args.position && out.bounds && (Math.abs(out.bounds.left - args.position[0]) > 1 || Math.abs(out.bounds.top - args.position[1]) > 1)) mism.push({ field: "position", requested: args.position, actual: [out.bounds.left, out.bounds.top] });
    if (args.width && out.bounds && Math.abs(out.bounds.width - args.width) > 1) mism.push({ field: "width", requested: args.width, actual: out.bounds.width });
    return { layer: out, applied: ["placed " + args.path], mismatches: mism.length ? mism : undefined };
  },

  async preview(args) {
    const d = findDoc(args.doc);
    const max = args.maxSize || 1024;
    return await core.executeAsModal(async () => {
      const big = Math.max(d.width, d.height);
      const opts = { documentID: d.id, componentSize: 8, applyAlpha: true, colorSpace: "RGB" };
      if (big > max) opts.targetSize = d.width >= d.height ? { width: max } : { height: max };
      if (args.layer !== undefined) opts.layerID = findLayer(d, args.layer).id;
      const r = await imaging.getPixels(opts);
      try {
        const jpeg = await imaging.encodeImageData({ imageData: r.imageData, base64: true });
        return { mimeType: "image/jpeg", data: jpeg, width: r.imageData.width, height: r.imageData.height, document: { id: d.id, title: d.title, width: d.width, height: d.height } };
      } finally { r.imageData.dispose(); }
    }, { commandName: "MCP: preview" });
  },

  async history(args) {
    const d = findDoc(args.doc);
    const curIndex = () => Array.from(d.historyStates).findIndex((h) => h.id === d.activeHistoryState.id);
    if (!args.op || args.op === "list") {
      const cur = curIndex();
      const all = Array.from(d.historyStates).map((h, i) => ({ index: i, name: h.name, current: i === cur || undefined }));
      return { states: all.slice(-(args.limit || 30)), total: all.length, current: cur };
    }
    const states = Array.from(d.historyStates);
    const cur = curIndex();
    const target = args.op === "undo" ? cur - (args.steps || 1) : args.op === "redo" ? cur + (args.steps || 1) : args.index;
    if (target < 0 || target >= states.length) throw fail("No history state " + target + " (there are " + states.length + ", current " + cur + ").");
    await core.executeAsModal(() => { d.activeHistoryState = states[target]; }, { commandName: "MCP: history" });
    const now = curIndex();
    return { current: { index: now, name: d.activeHistoryState.name }, applied: now === target ? [args.op] : [], mismatches: now === target ? undefined : [{ requested: target, actual: now }] };
  },

  async runJs(args) {
    const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
    const fn = new AsyncFunction("ps", "app", "core", "action", "imaging", "args", "helpers", args.code);
    const helpers = { findDoc, findLayer, layerInfo: (doc, l) => info(doc, l), play, solid, rgbDesc };
    const run = () => fn(ps, app, core, action, imaging, args.args || {}, helpers);
    const r = args.modal === false ? await run() : await modal(args.undoName || "Script", app.activeDocument, run);
    return r === undefined ? null : JSON.parse(JSON.stringify(r));
  },
};

// ------------------------------------------------- masks, styles, AI selections
function selectOnly(d, l) {
  l.selected = true;
  Array.from(d.activeLayers).forEach((x) => { if (x.id !== l.id) x.selected = false; });
}
// Photoshop applies translate/scale/rotate to the SELECTED layers, whatever layer object they are
// called on. Select the wanted layer first, then put the user's selection back.
async function transform(d, l, fn) {
  const before = Array.from(d.activeLayers).map((x) => x.id);
  if (before.length === 1 && before[0] === l.id) return fn();
  selectOnly(d, l);
  const now = Array.from(d.activeLayers).map((x) => x.id);
  if (now.length !== 1 || now[0] !== l.id) throw fail("Could not select the layer, so nothing was moved.");
  try { return await fn(); }
  finally {
    if (before.length) await play(before.map((id, i) => ({ _obj: "select", _target: [{ _ref: "layer", _id: id }], makeVisible: false, ...(i ? { selectionModifier: { _enum: "selectionModifierType", _value: "addToSelection" } } : {}) })));
    else l.selected = false;
  }
}
async function getProp(l, prop) {
  const r = await action.batchPlay([{ _obj: "get", _target: [{ _property: prop }, { _ref: "layer", _id: l.id }] }], {});
  return r && r[0] ? r[0][prop] : undefined;
}
async function maskState(l) {
  const has = !!(await getProp(l, "hasUserMask"));
  let enabled = null;
  if (has) { const e = await getProp(l, "userMaskEnabled"); enabled = e === undefined ? null : !!e; }
  return { hasMask: has, maskEnabled: enabled };
}
function selBounds(d) {
  const b = safe0(() => d.selection.bounds);
  return b ? { left: round(b.left), top: round(b.top), right: round(b.right), bottom: round(b.bottom) } : null;
}
const px = (v) => ({ _unit: "pixelsUnit", _value: v });
const pct = (v) => ({ _unit: "percentUnit", _value: v });
const blend = (m, dflt) => ({ _enum: "blendMode", _value: m ? String(enumKey(PC.BlendMode, m)).replace(/^./, (c) => c.toLowerCase()) : dflt });
const LINEAR = { _obj: "shapeCurveType", name: "Linear" };

// Our style names -> Photoshop's layerEffects keys and descriptors.
const STYLES = {
  dropShadow: { key: "dropShadow", make: (p) => ({ _obj: "dropShadow", enabled: true, present: true, showInDialog: true, mode: blend(p.blendMode, "multiply"), color: rgbDesc(p.color || "#000000"), opacity: pct(p.opacity == null ? 75 : p.opacity), useGlobalAngle: false, localLightingAngle: { _unit: "angleUnit", _value: p.angle == null ? 120 : p.angle }, distance: px(p.distance == null ? 5 : p.distance), chokeMatte: px(p.spread || 0), blur: px(p.size == null ? 5 : p.size), noise: pct(0), antiAlias: false, transferSpec: LINEAR, layerConceals: true }) },
  innerShadow: { key: "innerShadow", make: (p) => ({ _obj: "innerShadow", enabled: true, present: true, showInDialog: true, mode: blend(p.blendMode, "multiply"), color: rgbDesc(p.color || "#000000"), opacity: pct(p.opacity == null ? 75 : p.opacity), useGlobalAngle: false, localLightingAngle: { _unit: "angleUnit", _value: p.angle == null ? 120 : p.angle }, distance: px(p.distance == null ? 5 : p.distance), chokeMatte: px(p.spread || 0), blur: px(p.size == null ? 5 : p.size), noise: pct(0), antiAlias: false, transferSpec: LINEAR }) },
  outerGlow: { key: "outerGlow", make: (p) => ({ _obj: "outerGlow", enabled: true, present: true, showInDialog: true, mode: blend(p.blendMode, "screen"), color: rgbDesc(p.color || "#ffffbe"), opacity: pct(p.opacity == null ? 75 : p.opacity), glowTechnique: { _enum: "matteTechnique", _value: "softMatte" }, chokeMatte: px(p.spread || 0), blur: px(p.size == null ? 10 : p.size), noise: pct(0), shadingNoise: pct(0), antiAlias: false, transferSpec: LINEAR, inputRange: pct(50) }) },
  stroke: { key: "frameFX", make: (p) => ({ _obj: "frameFX", enabled: true, present: true, showInDialog: true, style: { _enum: "frameStyle", _value: { outside: "outsetFrame", inside: "insetFrame", center: "centeredFrame" }[p.position || "outside"] }, paintType: { _enum: "frameFill", _value: "solidColor" }, mode: blend(p.blendMode, "normal"), opacity: pct(p.opacity == null ? 100 : p.opacity), size: px(p.size == null ? 3 : p.size), color: rgbDesc(p.color || "#000000"), overprint: false }) },
  colorOverlay: { key: "solidFill", make: (p) => ({ _obj: "solidFill", enabled: true, present: true, showInDialog: true, mode: blend(p.blendMode, "normal"), opacity: pct(p.opacity == null ? 100 : p.opacity), color: rgbDesc(p.color || "#ff0000") }) },
};
// Photoshop keeps every style it has ever shown, switched off: list the ones that are on,
// plus `keep` (the style just changed) even when off.
function styleSummary(fx, keep) {
  const out = {};
  if (!fx) return out;
  for (const name of Object.keys(STYLES)) {
    const k = STYLES[name].key;
    const one = fx[k] || (Array.isArray(fx[k + "Multi"]) ? fx[k + "Multi"][0] : null);
    if (!one) continue;
    const o = { enabled: one.enabled !== false };
    if (!o.enabled && name !== keep) continue;
    if (one.size) o.size = round(one.size._value);
    if (one.blur) o.size = round(one.blur._value);
    if (one.distance) o.distance = round(one.distance._value);
    if (one.opacity) o.opacity = round(one.opacity._value);
    if (one.color && one.color.red !== undefined) o.color = "#" + [one.color.red, one.color.grain, one.color.blue].map((v) => Math.round(v).toString(16).padStart(2, "0")).join("");
    out[name] = o;
  }
  return out;
}

Object.assign(COMMANDS, {
  async mask(args) {
    const d = findDoc(args.doc), l = findLayer(d, args.layer);
    const op = args.op;
    const before = await core.executeAsModal(() => maskState(l), { commandName: "MCP: read" });
    if (op === "status") return { layer: info(d, l), ...before };
    await modal("Mask " + op, d, async () => {
      selectOnly(d, l);
      const target = [{ _ref: "channel", _enum: "channel", _value: "mask" }];
      if (op === "add") {
        if (before.hasMask) throw fail("The layer already has a mask.", "Delete it first (op delete) or apply it.");
        const from = args.from || (selBounds(d) ? "selection" : "revealAll");
        if (from === "selection" && !selBounds(d)) throw fail("No active selection.", "Make one with ps_selection, or use from: revealAll / hideAll.");
        const using = { selection: "revealSelection", hideSelection: "hideSelection", revealAll: "revealAll", hideAll: "hideAll" }[from];
        if (!using) throw fail("Unknown `from` \"" + from + "\".");
        await play({ _obj: "make", new: { _class: "channel" }, at: { _ref: "channel", _enum: "channel", _value: "mask" }, using: { _enum: "userMaskEnabled", _value: using } });
      } else if (op === "delete" || op === "apply") {
        if (!before.hasMask) throw fail("The layer has no mask.");
        await play(op === "apply" ? { _obj: "delete", _target: target, apply: true } : { _obj: "delete", _target: target });
      } else if (op === "enable" || op === "disable") {
        if (!before.hasMask) throw fail("The layer has no mask.");
        await play({ _obj: "set", _target: [{ _ref: "layer", _id: l.id }], to: { _obj: "layer", userMaskEnabled: op === "enable" } });
      } else if (op === "invert") {
        if (!before.hasMask) throw fail("The layer has no mask.");
        await play([{ _obj: "select", _target: target, makeVisible: false }, { _obj: "invert" }, { _obj: "select", _target: [{ _ref: "channel", _enum: "channel", _value: "RGB" }], makeVisible: false }]);
      } else throw fail("Unknown op \"" + op + "\".");
    });
    const after = await core.executeAsModal(() => maskState(l), { commandName: "MCP: read" });
    const want = { add: { hasMask: true }, delete: { hasMask: false }, apply: { hasMask: false }, enable: { maskEnabled: true }, disable: { maskEnabled: false }, invert: { hasMask: true } }[op];
    const mism = Object.keys(want).filter((k) => after[k] !== want[k]).map((k) => ({ field: k, requested: want[k], actual: after[k] }));
    return { layer: info(d, l), ...after, applied: mism.length ? [] : ["mask " + op], mismatches: mism.length ? mism : undefined };
  },

  async layerStyle(args) {
    const d = findDoc(args.doc), l = findLayer(d, args.layer);
    if (args.style === "clear") {
      await modal("Clear layer style", d, async () => { selectOnly(d, l); await play({ _obj: "disableLayerStyle", _target: [{ _ref: "layer", _id: l.id }] }); });
      const fx = await core.executeAsModal(() => getProp(l, "layerEffects"), { commandName: "MCP: read" });
      const left = Object.keys(styleSummary(fx));
      return { layer: info(d, l), styles: styleSummary(fx), applied: left.length ? [] : ["cleared"], mismatches: left.length ? [{ problem: "styles still present: " + left.join(", ") }] : undefined };
    }
    const spec = STYLES[args.style];
    if (!spec) throw fail("Unknown style \"" + args.style + "\".", "Use one of: " + Object.keys(STYLES).join(", ") + ", clear.");
    const on = args.enabled !== false;
    await modal((on ? "Add " : "Hide ") + args.style, d, async () => {
      selectOnly(d, l);
      const cur = (await getProp(l, "layerEffects")) || { _obj: "layerEffects", scale: pct(100) };
      const fx = JSON.parse(JSON.stringify(cur));
      delete fx[spec.key + "Multi"];
      if (on) fx[spec.key] = spec.make(args.params || {});
      else if (fx[spec.key]) fx[spec.key].enabled = false;
      else throw fail("The layer has no " + args.style + ".");
      if (!fx.scale) fx.scale = pct(100);
      await play({ _obj: "set", _target: [{ _ref: "property", _property: "layerEffects" }, { _ref: "layer", _id: l.id }], to: fx });
    });
    const fx = await core.executeAsModal(() => getProp(l, "layerEffects"), { commandName: "MCP: read" });
    const styles = styleSummary(fx, args.style), got = styles[args.style], mism = [];
    if (!got) mism.push({ style: args.style, problem: "not on the layer after setting it" });
    else {
      if (got.enabled !== on) mism.push({ field: "enabled", requested: on, actual: got.enabled });
      const p = args.params || {};
      if (on && p.size != null && got.size != null && Math.abs(got.size - p.size) > 0.5) mism.push({ field: "size", requested: p.size, actual: got.size });
      if (on && p.opacity != null && got.opacity != null && Math.abs(got.opacity - p.opacity) > 0.5) mism.push({ field: "opacity", requested: p.opacity, actual: got.opacity });
      if (on && p.color && got.color) { const want = "#" + colorOf(p.color).map((v) => v.toString(16).padStart(2, "0")).join(""); if (want !== got.color) mism.push({ field: "color", requested: want, actual: got.color }); }
    }
    return { layer: info(d, l), styles, applied: mism.length ? [] : [(on ? "on: " : "off: ") + args.style], mismatches: mism.length ? mism : undefined };
  },
});

// ------------------------------------------------------- pixels and Actions
const hex2 = (v) => Math.round(v).toString(16).padStart(2, "0");

/** Numbers about an area's pixels (8-bit values, interleaved): averages, clipping, main colors. */
function pixelStats(data, components, solid = 250) {
  const n = Math.floor(data.length / components), alpha = components === 4 || components === 2, colors = alpha ? components - 1 : components;
  const min = [255, 255, 255], max = [0, 0, 0], sum = [0, 0, 0], buckets = new Map();
  let seen = 0, clear = 0, soft = 0, black = 0, white = 0, lum = 0, lum2 = 0;
  for (let i = 0; i < n; i++) {
    const o = i * components;
    if (alpha && data[o + colors] < 8) { clear++; continue; }
    // Half-transparent edge pixels carry colors mixed with the background: leave them out.
    if (alpha && data[o + colors] < solid) { soft++; continue; }
    const px = colors === 1 ? [data[o], data[o], data[o]] : [data[o], data[o + 1], data[o + 2]];
    seen++;
    for (let c = 0; c < 3; c++) { const v = px[c]; if (v < min[c]) min[c] = v; if (v > max[c]) max[c] = v; sum[c] += v; }
    if (px[0] <= 2 && px[1] <= 2 && px[2] <= 2) black++;
    if (px[0] >= 253 && px[1] >= 253 && px[2] >= 253) white++;
    const l = 0.2126 * px[0] + 0.7152 * px[1] + 0.0722 * px[2];
    lum += l; lum2 += l * l;
    const k = ((px[0] >> 4) << 8) | ((px[1] >> 4) << 4) | (px[2] >> 4);
    const b = buckets.get(k) || [0, 0, 0, 0];
    b[0]++; b[1] += px[0]; b[2] += px[1]; b[3] += px[2];
    buckets.set(k, b);
  }
  if (!seen && soft) return { ...pixelStats(data, components, 8), note: "Everything here is partly transparent; colors are approximate." };
  const pctOf = (x, of) => (of ? Math.round((x / of) * 1000) / 10 : 0);
  const out = { transparentPercent: pctOf(clear, n) };
  if (!seen) return out;
  const mean = sum.map((v) => v / seen), lm = lum / seen;
  out.mean = "#" + mean.map(hex2).join("");
  out.min = min; out.max = max;
  out.brightness = Math.round((lm / 255) * 1000) / 10;
  out.contrast = Math.round((Math.sqrt(Math.max(0, lum2 / seen - lm * lm)) / 255) * 1000) / 10;
  out.blackPercent = pctOf(black, seen); out.whitePercent = pctOf(white, seen);
  out.mainColors = [...buckets.values()].sort((a, b) => b[0] - a[0]).slice(0, 6).map((b) => ({ color: "#" + [b[1], b[2], b[3]].map((v) => hex2(v / b[0])).join(""), percent: pctOf(b[0], seen) }));
  return out;
}

Object.assign(COMMANDS, {
  async pixels(args) {
    const d = findDoc(args.doc), l = args.layer !== undefined ? findLayer(d, args.layer) : null;
    const W = Math.round(d.width), H = Math.round(d.height);
    const read = async (b, max) => {
      const opts = { documentID: d.id, componentSize: 8, colorSpace: "RGB", sourceBounds: { left: b[0], top: b[1], right: b[2], bottom: b[3] } };
      if (l) opts.layerID = l.id;
      const w = b[2] - b[0], h = b[3] - b[1];
      if (max && Math.max(w, h) > max) opts.targetSize = w >= h ? { width: max } : { height: max };
      const r = await imaging.getPixels(opts);
      try { return { data: await r.imageData.getData({ chunky: true }), components: r.imageData.components, source: r.sourceBounds }; } finally { r.imageData.dispose(); }
    };
    return core.executeAsModal(async () => {
      const out = { document: { id: d.id, title: d.title, width: W, height: H } };
      if (l) out.layer = { id: l.id, name: l.name };
      if (args.points) {
        out.points = [];
        for (const p of args.points) {
          const x = Math.floor(p[0]), y = Math.floor(p[1]);
          if (x < 0 || y < 0 || x >= W || y >= H) { out.points.push({ at: p, problem: "outside the document" }); continue; }
          let r = null;
          try { r = await read([x, y, x + 1, y + 1]); } catch (e) { if (!l) throw e; }
          const c = r ? r.components : 0, a = c === 4 ? r.data[3] : (c === 2 ? r.data[1] : 255);
          if (!r || !r.data.length || a === 0) out.points.push({ at: p, color: null, note: "transparent" });
          else out.points.push({ at: p, color: "#" + (c < 3 ? [r.data[0], r.data[0], r.data[0]] : [r.data[0], r.data[1], r.data[2]]).map(hex2).join(""), opacity: a < 255 ? Math.round((a / 255) * 100) : undefined });
        }
      }
      if (args.bounds || !args.points) {
        let b = args.bounds ? args.bounds.map(Math.round) : [0, 0, W, H];
        b = [Math.max(0, b[0]), Math.max(0, b[1]), Math.min(W, b[2]), Math.min(H, b[3])];
        if (b[2] <= b[0] || b[3] <= b[1]) throw fail("bounds is empty or outside the document (" + W + " x " + H + ").");
        if (l) {
          // Measure the layer where it has pixels, not the empty document around it.
          const lb = boundsOf(l);
          if (lb) b = [Math.max(b[0], Math.floor(lb.left)), Math.max(b[1], Math.floor(lb.top)), Math.min(b[2], Math.ceil(lb.right)), Math.min(b[3], Math.ceil(lb.bottom))];
          if (!lb || b[2] <= b[0] || b[3] <= b[1]) { out.area = { bounds: null, transparentPercent: 100, note: "The layer has no pixels here." }; return out; }
        }
        const r = await read(b, 1024), big = Math.max(b[2] - b[0], b[3] - b[1]) > 1024;
        out.area = { bounds: b, scaledTo: big ? 1024 : undefined, ...pixelStats(r.data, r.components) };
      }
      return out;
    }, { commandName: "MCP: read pixels" });
  },

  async actions(args) {
    const sets = Array.from(app.actionTree || []);
    if (args.op !== "play") return { sets: sets.map((s) => ({ set: s.name, actions: Array.from(s.actions).map((a) => a.name) })) };
    const hits = [];
    for (const s of sets) if (args.set === undefined || s.name === args.set) for (const a of Array.from(s.actions)) if (a.name === args.action) hits.push({ s, a });
    if (!hits.length) throw fail("No Action \"" + args.action + "\"" + (args.set ? " in \"" + args.set + "\"" : "") + ".", "List them with op list; names must match exactly.");
    if (hits.length > 1) throw fail("Several sets have an Action \"" + args.action + "\".", "Pass set: " + hits.map((h) => h.s.name).join(", "));
    const { s, a } = hits[0];
    const d = args.doc !== undefined || app.activeDocument ? findDoc(args.doc) : null;
    if (d && app.activeDocument && app.activeDocument.id !== d.id) app.activeDocument = d;
    const ids = () => Array.from(app.documents).map((x) => x.id);
    const docsBefore = ids(), layersBefore = d ? walk(d.layers, "", []).length : 0;
    const look = () => (d && ids().includes(d.id) ? core.executeAsModal(() => fingerprint(d), { commandName: "MCP: read" }) : null);
    const before = await look();
    await modal("Action " + a.name, d, () => a.play());
    const after = await look(), docsAfter = ids();
    const out = { applied: ["played " + s.name + " / " + a.name] };
    if (d && docsAfter.includes(d.id)) {
      out.document = docSummary(d);
      out.changed = { picture: before !== after, layers: walk(d.layers, "", []).length - layersBefore };
    } else if (d) out.closedDocument = d.id;
    const fresh = docsAfter.filter((i) => !docsBefore.includes(i));
    if (fresh.length) out.newDocuments = fresh;
    out.note = "Photoshop reports only that the Action ran. Look at the result with ps_preview.";
    return out;
  },
});

COMMANDS.installUpdate = installUpdate;

// --------------------------------------------------------------- start
const { entrypoints } = uxp;
entrypoints.setup({
  panels: {
    adobeMcpPanel: {
      show() { $("ver").textContent = "Plugin " + PLUGIN_VERSION + " · Photoshop " + (hostVersion() || "?"); wireButtons(); },
    },
  },
});
setStatus("Connecting…", false);
connect();
