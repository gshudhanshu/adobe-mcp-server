// Adobe MCP: Media Encoder UXP plugin.
// Connects to the adobe-mcp-server hub on 127.0.0.1 (UXP plugins can only be WebSocket
// clients) and runs commands with the mediaencoder API (Media Encoder 27.0 or newer).
// The API has no "list all jobs" call, so jobs are found through the render progress list,
// plus the ones this plugin added.

const ame = require("mediaencoder");
const uxp = require("uxp");

const PLUGIN_VERSION = "0.7.0";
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
    setStatus("Not set up: run the installer (adobe-mcp-server install mediaencoder)", false);
    return retry(5000);
  }
  const url = "ws://127.0.0.1:" + (config.port || DEFAULT_PORT) + "/?role=app&token=" + encodeURIComponent(config.token);
  try { socket = new WebSocket(url); } catch (e) { return retry(2000); }
  socket.onopen = async () => {
    setStatus("Connected to the MCP server", true);
    send({ type: "hello", app: "mediaencoder", pluginVersion: PLUGIN_VERSION, appVersion: hostVersion(), commands: Object.keys(COMMANDS) });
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
  if (msg.cmd === "status" || msg.cmd === "jobs") { run(msg); return; }
  // One command at a time: the render queue is shared. A command that never finishes releases the queue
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
    if (!fn) throw fail("Unknown command \"" + msg.cmd + "\".", "Update the Adobe MCP plugin (adobe-mcp-server install mediaencoder).");
    const result = await fn(msg.args || {});
    send({ type: "result", id: msg.id, ok: true, result: result === undefined ? null : result });
    logCommand(msg.cmd, true, result, null, Date.now() - t0);
  } catch (e) {
    send({ type: "result", id: msg.id, ok: false, error: { message: String((e && e.message) || e), hint: e && e.hint } });
    logCommand(msg.cmd, false, null, String((e && e.message) || e), Date.now() - t0);
  }
  setWorking(null);
  $("count").textContent = String(++count);
}

// --------------------------------------------------------------- updates
// The panel asks the server (over the same socket) whether a newer server or plugin exists.
// The plugin installs its own update from inside Media Encoder, so it also works when the server
// runs inside a sandboxed AI app that can't write to Media Encoder's AppData.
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
      $("update").textContent = "Installed v" + r.version + ". Restart Media Encoder to load it.";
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
  log("installed v" + pkg.version + "; restart Media Encoder");
  return { version: pkg.version, folder: dest, files: written, registry: registries, via: [...via], applied: ["plugin v" + pkg.version + " installed"], restartNeeded: true, hint: "Restart Media Encoder to load the new plugin. The old version's folder is removed by the next update or install." };
}

// -------------------------------------------------------------- helpers
function fail(message, hint) { const e = new Error(message); if (hint) e.hint = hint; return e; }
function safe(fn, fallback) { try { const v = fn(); return v === undefined ? fallback : v; } catch (e) { return fallback; } }
function round(n) { return Math.round(n * 1000) / 1000; }
function cleanPath(p) { return p ? String(p).replace(/^\\\\\?\\/, "") : p; }
function messageOf(e) { return String((e && (e.message || e.error)) || e); }
const EMPTY_ID = "00000000-0000-0000-0000-000000000000";
// Ids arrive as strings or Guid objects.
function idText(v) { return v === null || v === undefined ? null : typeof v === "string" ? v : String(safe(() => v.toString(), v)); }

const QUEUE_STATES = ["stopped", "paused", "running", "stopping", "invalid"];
function queueState() {
  const v = safe(() => ame.RenderQueue.getInstance().getStatus(), null);
  return v === null ? "unknown" : QUEUE_STATES[v] || String(v);
}
// The STATUS_* numbers are readable from a job (documented) or from the class.
const STATUS_NAMES = ["WAITING", "ENCODING", "DONE", "DONE_WARNING", "FAILED", "PAUSED", "STOPPED", "SKIPPED", "INVALID"];
function statusOf(job) {
  const v = safe(() => job.getStatus(), null);
  if (v === null) return "unknown";
  for (const n of STATUS_NAMES) {
    const c = safe(() => job["STATUS_" + n], undefined) ?? safe(() => ame.RenderJob["STATUS_" + n], undefined);
    if (c === v) return n.toLowerCase();
  }
  return String(v);
}

// Jobs this plugin added, by id: { groupId, source }.
const added = new Map();
function progressCategory() {
  const c = ame.ProgressCategoryContainer.getContainer();
  return c.getOrCreateProgressCategory(ame.RenderQueue.PROGRESS_CATEGORY_ID);
}
function getJob(id) {
  const job = safe(() => ame.RenderQueue.getJob(id), null);
  return job && statusOf(job) !== "invalid" ? job : null;
}
// Every job we can reach: progress items carry the job id as their reference id, a job leads to
// its group, and a group to its other outputs.
function allJobs() {
  const found = new Map(), titles = new Map();
  const take = (job) => { const id = idText(safe(() => job.batchItemID, null)); if (id && id !== EMPTY_ID && !found.has(id)) found.set(id, job); return id; };
  let unmatched = 0;
  for (const item of safe(() => Array.from(progressCategory().getProgressItems()), [])) {
    const ref = idText(safe(() => item.referenceId, null));
    const job = ref && ref !== EMPTY_ID ? getJob(ref) : null;
    if (job) { take(job); titles.set(ref, safe(() => item.getTitle(), null)); } else unmatched++;
  }
  for (const id of Array.from(added.keys())) { const job = getJob(id); if (job) take(job); else added.delete(id); }
  for (const job of Array.from(found.values())) {
    const g = safe(() => job.getGroup(), null);
    if (g) for (const o of safe(() => Array.from(g.getOutputs()), [])) take(o);
  }
  return { jobs: Array.from(found.entries()), titles, unmatched };
}
function jobInfo(id, job, detail, title) {
  const status = statusOf(job);
  const out = {
    id, groupId: idText(safe(() => job.groupID, null)), status,
    progress: status === "encoding" || status === "paused" ? round(safe(() => job.getEncodeProgress(), 0)) : undefined,
    message: safe(() => job.getEncodeProgressMessage(), "") || undefined,
    source: (added.get(id) || {}).source || title || undefined,
    output: cleanPath(safe(() => job.getOutputFilePath(), null)),
    preset: safe(() => job.getPresetName(), null),
    error: safe(() => job.getErrorText(), "") || undefined,
    addedByMcp: added.has(id) || undefined,
  };
  if (safe(() => job.isInFinalState(), false)) {
    out.finished = true;
    out.files = safe(() => Array.from(job.getOutputFilesAfterExport()).map(cleanPath), undefined);
    out.encodingSeconds = safe(() => round(job.encodingTime), undefined);
  }
  if (detail) {
    out.video = safe(() => job.getVideoSummary(), undefined);
    out.audio = safe(() => job.getAudioSummary(), undefined);
    out.bitrate = safe(() => job.getBitrateSummary(), undefined);
    const log = safe(() => job.getLogOutput(), "");
    if (log) { try { out.log = JSON.parse(log); } catch (e) { out.log = String(log).slice(0, 4000); } }
    if (out.groupId) out.missingAssets = safe(() => Array.from(ame.RenderQueue.getMissingAssets(out.groupId, id, true, true)), undefined);
  }
  return out;
}
function needJob(id) {
  const job = getJob(id);
  if (!job) throw fail("There is no job " + id + " in the queue.", "Use me_jobs to see the jobs.");
  return job;
}
function countWaiting(except) {
  return allJobs().jobs.filter(([id, j]) => id !== except && statusOf(j) === "waiting").length;
}

function presetInfo(p, detail) {
  const o = {
    name: safe(() => p.getDisplayName(), null), id: safe(() => p.getID(), null), format: safe(() => p.getFormatName(), null),
    type: safe(() => p.getPresetType(), null), folder: safe(() => p.getFolderDisplayPath(), "") || undefined, path: cleanPath(safe(() => p.getFilePath(), null)),
  };
  if (detail) {
    o.comments = safe(() => p.getComments(), "") || undefined;
    o.ingest = safe(() => p.isIngestPreset(), undefined);
    const s = safe(() => p.getSummaryJSON(), "");
    if (s) { try { o.settings = JSON.parse(s); } catch (e) { o.settings = s; } }
  }
  return o;
}
// A preset can be given as an .epr path, an id, or a name (exact first, then ignoring case).
function resolvePreset(ref, format) {
  const PM = ame.PresetManager;
  if (/\.epr$/i.test(ref)) {
    const p = safe(() => PM.loadPresetFromFile(ref), null);
    if (!p) throw fail("Media Encoder can't read the preset " + ref + ".", "Check the path, or use me_presets to find one by name.");
    return { path: ref, name: safe(() => p.getDisplayName(), null), format: safe(() => p.getFormatName(), null) };
  }
  let hits = [];
  if (/^\{?[0-9a-f]{8}-[0-9a-f-]{27}\}?$/i.test(ref)) { const p = safe(() => PM.findPresetByID(ref), null); if (p) hits = [p]; }
  if (!hits.length) hits = safe(() => Array.from(PM.findPresetsByName(ref)), []);
  if (!hits.length) {
    const want = ref.trim().toLowerCase();
    for (const f of safe(() => Array.from(PM.getFormatNameList()), [])) {
      if (format && f.toLowerCase() !== format.toLowerCase()) continue;
      hits.push(...safe(() => Array.from(PM.getPresetsForFormat(f)), []).filter((p) => String(safe(() => p.getDisplayName(), "")).toLowerCase() === want));
    }
  }
  if (format) hits = hits.filter((p) => String(safe(() => p.getFormatName(), "")).toLowerCase() === format.toLowerCase());
  if (!hits.length) throw fail("There is no preset named \"" + ref + "\"" + (format ? " for " + format : "") + ".", "Use me_presets with a search word to see the names.");
  const paths = new Set(hits.map((p) => safe(() => p.getFilePath(), null)));
  if (paths.size > 1) throw fail("Several presets are named \"" + ref + "\": " + hits.slice(0, 6).map((p) => safe(() => p.getFormatName(), "?") + " (" + safe(() => p.getID(), "?") + ")").join(", ") + ".", "Pass the format, or the preset's id.");
  const path = hits[0].getFilePath();
  if (!path) throw fail("The preset \"" + ref + "\" has no file on disk, so it can't be used.", "Save it as a custom preset in Media Encoder first.");
  return { path, name: safe(() => hits[0].getDisplayName(), ref), format: safe(() => hits[0].getFormatName(), null) };
}

const WORK_AREAS = { sequence: "ENTIRE_SEQUENCE", inOut: "IN_TO_OUT_POINTS", workArea: "WORKAREA", default: "DEFAULT" };
// Applies range, work area and rotation to a RenderOptions or a RenderJob (same method names).
function applyOptions(target, args, holder, done) {
  if (args.range) {
    target.setCustomInAndOutPoints(ame.TickTime.createWithSeconds(args.range[0]), ame.TickTime.createWithSeconds(args.range[1]));
    done.push("range");
  } else if (args.workArea) {
    const v = holder["WORKAREATYPE_" + WORK_AREAS[args.workArea]];
    if (v === undefined) throw fail("Unknown work area \"" + args.workArea + "\".");
    target.setWorkAreaType(v);
    done.push("workArea");
  }
  if (args.rotate !== undefined) { target.setRotation(((args.rotate % 360) + 360) % 360); done.push("rotate"); }
}
// Rejections come as { result, message } objects.
async function ameCall(what, promise) {
  let r;
  try { r = await promise; } catch (e) { throw fail("Media Encoder could not " + what + ": " + messageOf(e), "Nothing was added. Check the file, preset and output folder."); }
  if (r === false || (r && typeof r === "object" && r.result === 1)) throw fail("Media Encoder could not " + what + (r && r.message ? ": " + r.message : "."), "Nothing was added. Check the file, preset and output folder.");
  return r;
}
async function startQueue() {
  const before = queueState();
  if (before === "running") return { state: before, already: true };
  const okay = await ame.RenderQueue.start();
  let state = queueState();
  for (let i = 0; i < 20 && state !== "running"; i++) { await sleep(100); state = queueState(); }
  return { state, returned: okay };
}
function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

// ------------------------------------------------------------- commands
const COMMANDS = {
  async status() {
    const { jobs, unmatched } = allJobs();
    const counts = {};
    let current;
    for (const [id, j] of jobs) { const s = statusOf(j); counts[s] = (counts[s] || 0) + 1; if (s === "encoding" && !current) current = jobInfo(id, j, false); }
    return { appVersion: hostVersion(), pluginVersion: PLUGIN_VERSION, queue: queueState(), jobs: counts, current, otherProgressItems: unmatched || undefined };
  },

  async jobs(args) {
    if (args.id) return { queue: queueState(), job: jobInfo(args.id, needJob(args.id), true) };
    const { jobs, titles, unmatched } = allJobs();
    const list = jobs.map(([id, j]) => jobInfo(id, j, false, titles.get(id))).filter((j) => !args.status || j.status === args.status);
    return { queue: queueState(), total: list.length, jobs: list.slice(0, args.limit || 100), otherProgressItems: unmatched || undefined };
  },

  async presets(args) {
    const PM = ame.PresetManager;
    const formats = Array.from(PM.getFormatNameList());
    if (args.preset) {
      const r = resolvePreset(args.preset, args.format);
      const p = PM.loadPresetFromFile(r.path);
      return { preset: { ...presetInfo(p, true), name: r.name, path: cleanPath(r.path) } };
    }
    if (!args.search && !args.format && !args.type) return { formats, userPresetsFolder: cleanPath(safe(() => PM.userPresetsLocation, null)), hint: "Pass a format or a search word to list presets." };
    if (args.format && !formats.some((f) => f.toLowerCase() === args.format.toLowerCase())) throw fail("There is no export format named \"" + args.format + "\".", "Formats: " + formats.join(", "));
    const words = String(args.search || "").toLowerCase().split(/\s+/).filter(Boolean);
    const out = [];
    for (const f of formats) {
      if (args.format && f.toLowerCase() !== args.format.toLowerCase()) continue;
      for (const p of safe(() => Array.from(PM.getPresetsForFormat(f)), [])) {
        const i = presetInfo(p, false);
        const text = (i.name + " " + i.format + " " + (i.folder || "")).toLowerCase();
        if ((!args.type || i.type === args.type) && words.every((w) => text.includes(w))) out.push(i);
      }
    }
    const offset = args.offset || 0, limit = args.limit || 50;
    return { total: out.length, presets: out.slice(offset, offset + limit), nextOffset: offset + limit < out.length ? offset + limit : undefined };
  },

  async projectItems(args) {
    let items;
    try { items = Array.from(await ame.RenderQueue.getProjectItems(args.project)); }
    catch (e) { throw fail("Media Encoder could not read " + args.project + ": " + messageOf(e), "It must be a Premiere Pro (.prproj) or After Effects (.aep) project."); }
    return { project: args.project, items: items.map((x) => ({ id: idText(x.id), name: x.name, type: x.type })), note: "Only items at the top level of the project are listed." };
  },

  async add(args) {
    const RQ = ame.RenderQueue;
    const preset = resolvePreset(args.preset, args.format);
    const applied = [], accepted = [];
    let r, source;
    const hasOptions = args.range || args.workArea || args.rotate !== undefined || args.overwrite || args.includeXmp || args.nativeSequences !== undefined;
    const options = () => {
      const o = new ame.RenderOptions();
      applyOptions(o, args, ame.RenderOptions, accepted);
      if (args.overwrite) { o.setOverwriteOutputFile(true); accepted.push("overwrite"); }
      if (args.includeXmp) { o.setIncludeSourceXMP(true); accepted.push("includeXmp"); }
      if (args.nativeSequences !== undefined) { o.setImportSequencesNatively(args.nativeSequences); accepted.push("nativeSequences"); }
      return o;
    };
    const before = new Set(allJobs().jobs.map(([id]) => id));
    if (args.stitch) {
      source = args.stitch.length + " files joined";
      r = await ameCall("join the files", RQ.stitchFiles(args.stitch, preset.path, args.output));
    } else if (args.imageFolder) {
      source = args.imageFolder;
      r = await ameCall("add the image sequence", RQ.enqueueImagesAsSequence(args.imageFolder, args.firstImage, preset.path, args.output));
    } else if (args.item) {
      source = args.source;
      const items = Array.from(await ameCall("read the project", RQ.getProjectItems(args.source)));
      const hits = items.filter((x) => idText(x.id) === args.item);
      const byName = hits.length ? hits : items.filter((x) => x.name === args.item);
      if (!byName.length) throw fail("The project has no sequence or composition \"" + args.item + "\" at its top level.", "Found: " + (items.slice(0, 20).map((x) => x.name).join(", ") || "none") + ".");
      if (byName.length > 1) throw fail(byName.length + " items are named \"" + args.item + "\".", "Pass the id: " + byName.map((x) => idText(x.id)).join(", "));
      source += " > " + byName[0].name;
      const a = [args.source, idText(byName[0].id), preset.path, args.output];
      r = await ameCall("add the project item", hasOptions ? RQ.enqueueProjectItem(...a, options()) : RQ.enqueueProjectItem(...a));
    } else {
      source = args.source;
      const a = [args.source, preset.path, args.output];
      r = await ameCall("add the file", hasOptions ? RQ.enqueueFile(...a, options()) : RQ.enqueueFile(...a));
    }
    // Image sequences only return true: the new job is the one that was not there before.
    let id = r && typeof r === "object" ? idText(r.jobId) : null;
    if (!id) {
      for (let i = 0; i < 20 && !id; i++) { const n = allJobs().jobs.find(([x]) => !before.has(x)); if (n) id = n[0]; else await sleep(100); }
    }
    if (id) added.set(id, { groupId: r && r.jobGroupId, source });
    const job = id ? getJob(id) : null;
    if (job && (args.stitch || args.imageFolder)) applyOptions(job, args, job, accepted);
    if (!job) return { outcome: "unknown", queue: queueState(), preset, note: "Media Encoder accepted the job but it can't be read back. Look at the queue in Media Encoder before adding it again." };
    applied.push("added to the queue");
    const out = { job: jobInfo(id, job, true), preset, applied };
    if (accepted.length) out.notReadBack = { options: accepted, note: "Media Encoder took these options but can't report them back. Check the finished file." };
    if (args.start) {
      const others = countWaiting(id);
      const s = await startQueue();
      if (s.state === "running" || safe(() => job.isInFinalState(), false)) applied.push("queue started"); else out.failed = [{ field: "start", error: "the queue is " + s.state }];
      if (others) out.alsoRendering = others + " other waiting job(s) in the queue render too.";
    }
    out.queue = queueState();
    return out;
  },

  async setJob(args) {
    const job = needJob(args.id), applied = [], accepted = [], failed = [];
    const status = statusOf(job);
    const step = (field, fn) => { try { fn(); } catch (e) { failed.push({ field, error: messageOf(e) }); } };
    const edits = args.range || args.workArea || args.rotate !== undefined;
    if (edits && status !== "waiting") throw fail("The job is " + status + ", so its settings can't change.", "Only waiting jobs can be changed. Add it again with the new settings.");
    if (edits) step("options", () => applyOptions(job, args, job, accepted));
    if (args.moveToTop) step("moveToTop", () => { if (!job.moveToTop()) throw fail("Media Encoder did not move the job."); applied.push("moveToTop"); });
    let newJob;
    if (args.addOutput) step("addOutput", () => {
      const preset = resolvePreset(args.addOutput.preset, args.addOutput.format);
      const g = job.getGroup();
      if (!g) throw fail("The job has no source group.");
      const n = g.getOutputCount();
      const made = g.addOutput(preset.path, args.addOutput.output);
      if (!made || g.getOutputCount() !== n + 1) throw fail("Media Encoder did not add the output.");
      const id = idText(made.batchItemID);
      added.set(id, { groupId: idText(made.groupID), source: (added.get(args.id) || {}).source });
      newJob = jobInfo(id, made, true); applied.push("addOutput");
    });
    const out = { job: jobInfo(args.id, job, true), newJob, applied: applied.concat(accepted), failed: failed.length ? failed : undefined };
    if (accepted.length) { out.notReadBack = { options: accepted, note: "Media Encoder took these but can't report them back. Check the finished file." }; if (!applied.length && !failed.length) out.outcome = "unknown"; }
    return out;
  },

  async queue(args) {
    const RQ = ame.RenderQueue, was = queueState();
    const settle = async (want) => { let s = queueState(); for (let i = 0; i < 50 && !want.includes(s); i++) { await sleep(100); s = queueState(); } return s; };
    const done = (state, want, extra) => ({ was, queue: state, ...extra, applied: want.includes(state) ? [args.op] : [], failed: want.includes(state) ? undefined : [{ field: args.op, error: "the queue is " + state }] });
    if (args.op === "start") {
      const waiting = countWaiting(null);
      const s = await startQueue();
      // A very short job can finish before the state is read.
      const finished = s.state === "stopped" && waiting > 0 && countWaiting(null) === 0;
      return finished ? { was, queue: s.state, jobs: waiting, applied: ["start"], note: "The jobs already finished." } : done(s.state, ["running"], { waitingJobs: waiting });
    }
    if (args.op === "pause") { if (was !== "running") throw fail("The queue is " + was + ", so there is nothing to pause."); await RQ.pause(); return done(await settle(["paused"]), ["paused"]); }
    if (args.op === "stop") { if (was === "stopped") return { was, queue: was, applied: [], note: "The queue was already stopped." }; await RQ.stop(); return done(await settle(["stopped"]), ["stopped"]); }
    if (args.op === "skipCurrent") {
      const cur = allJobs().jobs.find(([, j]) => ["encoding", "paused"].includes(statusOf(j)));
      if (!cur) throw fail("Nothing is encoding right now.");
      await RQ.stopCurrent();
      let s = statusOf(cur[1]);
      for (let i = 0; i < 50 && s === "encoding"; i++) { await sleep(100); s = statusOf(cur[1]); }
      return { was, queue: queueState(), job: jobInfo(cur[0], cur[1], false), applied: s !== "encoding" ? ["skipCurrent"] : [], failed: s === "encoding" ? [{ field: "skipCurrent", error: "the job is still encoding" }] : undefined };
    }
    // clear
    if (was !== "stopped") throw fail("The queue is " + was + ". Media Encoder only clears a stopped queue.", "Stop it first (this ends the current render).");
    const n = allJobs().jobs.length;
    if (args.expectedJobs !== undefined && args.expectedJobs !== n) throw fail("The queue has " + n + " job(s), not " + args.expectedJobs + ". Nothing was removed.", "Check them with me_jobs first.");
    const okay = await RQ.removeAllJobs();
    const left = allJobs().jobs.filter(([, j]) => statusOf(j) !== "invalid").length;
    if (okay) added.clear();
    return { was, queue: queueState(), removed: n - left, left, applied: okay && !left ? ["clear"] : [], failed: okay && !left ? undefined : [{ field: "clear", error: left + " job(s) are still in the queue" }] };
  },

  async watchFolders(args) {
    const WF = ame.WatchFolder;
    const list = async () => Array.from(await WF.getAllWatchFolders());
    const info = async (w) => {
      let outputs;
      try { outputs = Array.from(await w.getOutputs()).map((o) => ({ id: idText(o.id), preset: cleanPath(o.presetPath), destination: cleanPath(o.destinationPath) })); } catch (e) { outputs = undefined; }
      return { id: idText(w.id), folder: cleanPath(w.filePath), preset: cleanPath(w.presetPath), destination: cleanPath(w.destinationPath), outputs };
    };
    const find = async () => { const w = (await list()).find((x) => idText(x.id) === args.id); if (!w) throw fail("There is no watch folder " + args.id + ".", "Use me_watch_folders with op list."); return w; };
    const wrap = async (what, fn) => { try { return await fn(); } catch (e) { throw e && e.hint ? e : fail("Media Encoder could not " + what + ": " + messageOf(e), "Check the folders and the preset."); } };
    if (args.op === "create") {
      const preset = resolvePreset(args.preset, args.format);
      const w = await wrap("create the watch folder", () => WF.createWatchFolder(args.folder, args.destination, preset.path));
      const there = (await list()).some((x) => idText(x.id) === idText(w.id));
      return { watchFolder: await info(w), applied: there ? ["create"] : [], failed: there ? undefined : [{ field: "create", error: "the new watch folder is not in the list" }] };
    }
    if (args.op === "addOutput") {
      const w = await find(), preset = resolvePreset(args.preset, args.format);
      const o = await wrap("add the output", () => w.addOutput(preset.path, args.destination));
      const i = await info(w), there = (i.outputs || []).some((x) => x.id === idText(o.id));
      return { watchFolder: i, applied: there ? ["addOutput"] : [], failed: there ? undefined : [{ field: "addOutput", error: "the output is not in the list" }] };
    }
    if (args.op === "removeOutput") {
      const w = await find();
      await wrap("remove the output", () => w.removeOutput(args.outputId));
      const i = await info(w), gone = !(i.outputs || []).some((x) => x.id === args.outputId);
      return { watchFolder: i, applied: gone ? ["removeOutput"] : [], failed: gone ? undefined : [{ field: "removeOutput", error: "the output is still there" }] };
    }
    if (args.op === "removeAll") {
      const n = (await list()).length;
      if (args.expectedFolders !== n) throw fail("There are " + n + " watch folder(s). Nothing was removed.", "Media Encoder can only remove all of them at once. Check op list, then pass expectedFolders: " + n + ".");
      await wrap("remove the watch folders", () => WF.removeAllWatchFolders());
      const left = (await list()).length;
      return { removed: n - left, left, applied: left ? [] : ["removeAll"], failed: left ? [{ field: "removeAll", error: left + " are still there" }] : undefined };
    }
    return { watchFolders: await Promise.all((await list()).map(info)) };
  },
};

COMMANDS.installUpdate = installUpdate;

// --------------------------------------------------------------- start
const { entrypoints } = uxp;
entrypoints.setup({
  panels: {
    adobeMcpPanel: {
      show() { $("ver").textContent = "Plugin " + PLUGIN_VERSION + " · Media Encoder " + (hostVersion() || "?"); wireButtons(); },
    },
  },
});
setStatus("Connecting…", false);
connect();
