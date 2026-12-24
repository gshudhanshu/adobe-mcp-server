// Adobe MCP: Premiere Pro UXP plugin.
// Connects to the adobe-mcp-server hub on 127.0.0.1 (UXP plugins can only be WebSocket
// clients) and runs commands with the premierepro API. Every read uses explicit ids where
// possible; anything that falls back to the active sequence says so in its result.

const ppro = require("premierepro");
const uxp = require("uxp");

const PLUGIN_VERSION = "0.6.0";
const DEFAULT_PORT = 47653;
const C = ppro.Constants || {};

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
    setStatus("Not set up: run the installer (adobe-mcp-server install premiere)", false);
    return retry(5000);
  }
  const url = "ws://127.0.0.1:" + (config.port || DEFAULT_PORT) + "/?role=app&token=" + encodeURIComponent(config.token);
  try { socket = new WebSocket(url); } catch (e) { return retry(2000); }
  socket.onopen = async () => {
    setStatus("Connected to the MCP server", true);
    send({ type: "hello", app: "premiere", pluginVersion: PLUGIN_VERSION, appVersion: hostVersion(), commands: Object.keys(COMMANDS) });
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
  // One command at a time: Premiere state (playhead, selection, active sequence) is shared.
  // A command that never finishes (e.g. a render Premiere hangs on) releases the queue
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
    if (!fn) throw fail("Unknown command \"" + msg.cmd + "\".", "Update the Adobe MCP plugin (adobe-mcp-server install premiere).");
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
// The plugin installs its own update from inside Premiere, so it also works when the server
// runs inside a sandboxed AI app that can't write to Premiere's AppData.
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
      $("update").textContent = "Installed v" + r.version + ". Restart Premiere Pro to load it.";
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
  log("installed v" + pkg.version + "; restart Premiere");
  return { version: pkg.version, folder: dest, files: written, registry: registries, via: [...via], applied: ["plugin v" + pkg.version + " installed"], restartNeeded: true, hint: "Restart Premiere Pro to load the new plugin. The old version's folder is removed by the next update or install." };
}

// -------------------------------------------------------------- helpers
function fail(message, hint) { const e = new Error(message); if (hint) e.hint = hint; return e; }
function round(n) { return Math.round(n * 1000) / 1000; }
function secs(t) { try { return t ? round(t.seconds) : null; } catch (e) { return null; } }
// In/out points that are not set come back as a large negative time.
function mark(t) { const v = secs(t); return v === null || v < 0 ? null : v; }
// Premiere returns long-path forms like \\?\C:\...; give the agent the normal path.
function cleanPath(p) { return p ? String(p).replace(/^\\\\\?\\/, "") : p; }
async function safe(fn, fallback) { try { return await fn(); } catch (e) { return fallback; } }
function enumName(group, v) {
  if (!group) return String(v);
  for (const k in group) if (group[k] === v) return k.toLowerCase();
  return String(v);
}

async function project() {
  const p = await ppro.Project.getActiveProject();
  if (!p) throw fail("No project is open in Premiere Pro.", "Open or create a project first.");
  return p;
}

// Explicit sequence by id (guid) or exact name. Without one, the active sequence: the
// result then carries usedActiveSequence so the agent knows which timeline it read.
async function findSequence(p, ref) {
  const all = await p.getSequences();
  if (ref !== undefined && ref !== null && ref !== "") {
    const hits = [];
    for (const s of all) {
      const id = s.guid.toString();
      if (id === ref) return { seq: s, active: false };
      if (s.name === ref) hits.push(s);
    }
    if (hits.length === 1) return { seq: hits[0], active: false };
    if (hits.length > 1) throw fail("More than one sequence is named \"" + ref + "\".", "Pass its id from pr_list_sequences.");
    throw fail("No sequence \"" + ref + "\".", "Use pr_list_sequences to see sequence ids and names.");
  }
  const active = await p.getActiveSequence();
  if (!active) throw fail("No sequence is open.", "Pass `sequence` (id or name from pr_list_sequences).");
  return { seq: active, active: true };
}

async function seqSummary(s, activeId) {
  const id = s.guid.toString();
  const size = await safe(() => s.getFrameSize(), null);
  const timebase = await safe(() => s.getTimebase(), null);
  const fps = timebase ? round(254016000000 / Number(timebase)) : null;
  return {
    id, name: s.name,
    width: size ? size.width : null, height: size ? size.height : null,
    frameRate: fps,
    duration: secs(await safe(() => s.getEndTime(), null)),
    videoTracks: await safe(() => s.getVideoTrackCount(), null),
    audioTracks: await safe(() => s.getAudioTrackCount(), null),
    active: id === activeId,
  };
}

async function activeId(p) {
  const a = await safe(() => p.getActiveSequence(), null);
  return a ? a.guid.toString() : null;
}

// ------------------------------------------------------------- commands
const COMMANDS = {
  async status() {
    const p = await safe(() => ppro.Project.getActiveProject(), null);
    const out = { appVersion: hostVersion(), pluginVersion: PLUGIN_VERSION, project: null };
    if (!p) return out;
    const seqs = await safe(() => p.getSequences(), []);
    const active = await safe(() => p.getActiveSequence(), null);
    out.project = { name: p.name, path: cleanPath(p.path), sequences: seqs.length };
    out.activeSequence = active ? { id: active.guid.toString(), name: active.name } : null;
    return out;
  },

  async listSequences() {
    const p = await project();
    const act = await activeId(p);
    const out = [];
    for (const s of await p.getSequences()) out.push(await seqSummary(s, act));
    return { sequences: out };
  },

  async projectOverview(args) {
    const p = await project();
    const offset = args.offset || 0, limit = args.limit || 200, maxDepth = args.depth || 10;
    const types = C.ProjectItemType || {};
    const items = [];
    let seen = 0, more = false;
    async function walk(folder, binPath, depth) {
      const children = await folder.getItems();
      for (const it of children) {
        const type = enumName(types, it.type);
        const isBin = it.type === types.BIN;
        if (!args.bins || isBin) {
          seen++;
          if (seen > offset && items.length < limit) {
            const o = { id: it.getId ? it.getId() : null, name: it.name, type, bin: binPath || "/" };
            if (!isBin) {
              const clip = await safe(() => ppro.ClipProjectItem.cast(it), null);
              if (clip) {
                if (await safe(() => clip.isSequence(), false)) o.type = "sequence";
                const media = await safe(() => clip.getMediaFilePath(), "");
                if (media) o.path = media;
                if (await safe(() => clip.isOffline(), false)) o.offline = true;
              }
            }
            items.push(o);
          } else if (seen > offset + limit) more = true;
        }
        if (isBin && depth < maxDepth) {
          const sub = await safe(() => ppro.FolderItem.cast(it), null);
          if (sub) await walk(sub, (binPath || "") + "/" + it.name, depth + 1);
        }
      }
    }
    await walk(await p.getRootItem(), "", 0);
    const out = { project: { name: p.name, path: cleanPath(p.path) }, items, counts: { matching: seen, returned: items.length } };
    if (more) out.nextOffset = offset + limit;
    return out;
  },

  async sequenceInfo(args) {
    const p = await project();
    const { seq, active } = await findSequence(p, args.sequence);
    const out = await seqSummary(seq, await activeId(p));
    if (active) out.usedActiveSequence = true;
    out.playhead = secs(await safe(() => seq.getPlayerPosition(), null));
    out.inPoint = mark(await safe(() => seq.getInPoint(), null));
    out.outPoint = mark(await safe(() => seq.getOutPoint(), null));
    const offset = args.offset || 0, limit = args.limit || 200;
    const clipType = C.TrackItemType ? C.TrackItemType.CLIP : 1;
    out.tracks = [];
    out.clips = [];
    let seen = 0, more = false;
    const kinds = [["video", out.videoTracks || 0, (i) => seq.getVideoTrack(i)], ["audio", out.audioTracks || 0, (i) => seq.getAudioTrack(i)]];
    for (const [kind, n, get] of kinds) {
      if (args.kind && args.kind !== kind) continue;
      for (let i = 0; i < n; i++) {
        const t = await get(i);
        const items = (await safe(() => t.getTrackItems(clipType, false), [])) || [];
        out.tracks.push({ kind, index: i, name: t.name, muted: await safe(() => t.isMuted(), null), clips: items.length });
        for (let ci = 0; ci < items.length; ci++) {
          const it = items[ci];
          seen++;
          if (seen <= offset) continue;
          if (out.clips.length >= limit) { more = true; continue; }
          const c = {
            track: (kind === "video" ? "V" : "A") + (i + 1),
            index: ci + 1,
            name: await safe(() => it.getName(), null),
            start: secs(await safe(() => it.getStartTime(), null)),
            end: secs(await safe(() => it.getEndTime(), null)),
            inPoint: secs(await safe(() => it.getInPoint(), null)),
            outPoint: secs(await safe(() => it.getOutPoint(), null)),
          };
          if (await safe(() => it.isDisabled(), false)) c.disabled = true;
          const pi = await safe(() => it.getProjectItem(), null);
          if (pi) c.itemId = pi.getId();
          if (args.effects) {
            const chain = await safe(() => it.getComponentChain(), null);
            if (chain) {
              c.effects = [];
              const nComp = chain.getComponentCount();
              for (let k = 0; k < nComp; k++) {
                const comp = chain.getComponentAtIndex(k);
                c.effects.push({ name: await safe(() => comp.getDisplayName(), null), matchName: await safe(() => comp.getMatchName(), null) });
              }
            }
          }
          out.clips.push(c);
        }
      }
    }
    out.counts = { clips: seen, returned: out.clips.length };
    if (more) out.nextOffset = offset + limit;
    if (args.markers !== false) {
      const m = await safe(async () => (await ppro.Markers.getMarkers(seq)).getMarkers(), []);
      out.markers = m.slice(0, 200).map((mk) => ({
        name: safe0(() => mk.getName()), comment: safe0(() => mk.getComments()),
        start: secs(safe0(() => mk.getStart())), duration: secs(safe0(() => mk.getDuration())), type: safe0(() => mk.getType()),
      }));
      if (m.length > 200) out.markersTruncated = m.length;
    }
    return out;
  },

  async exportFrame(args) {
    const p = await project();
    const { seq, active } = await findSequence(p, args.sequence);
    const size = await seq.getFrameSize();
    const time = args.time !== undefined ? ppro.TickTime.createWithSeconds(args.time) : await seq.getPlayerPosition();
    const end = await seq.getEndTime();
    if (time.seconds > end.seconds) throw fail("Time " + round(time.seconds) + "s is past the end of the sequence (" + round(end.seconds) + "s).");
    const okay = await ppro.Exporter.exportSequenceFrame(seq, time, args.filename, args.folder, size.width, size.height);
    if (!okay) throw fail("Premiere could not export the frame.", "Check that the sequence has video at that time.");
    return { sequence: { id: seq.guid.toString(), name: seq.name }, usedActiveSequence: active || undefined, time: round(time.seconds), width: size.width, height: size.height };
  },
};

// ------------------------------------------------------ project setup
// Every write reads its result back; anything that did not land is listed in `mismatches`.
async function walkItems(folder, visit, depth) {
  const types = C.ProjectItemType || {};
  for (const it of await folder.getItems()) {
    if (visit(it) === false) return false;
    if (it.type === types.BIN && (depth || 0) < 20) {
      const sub = await safe(() => ppro.FolderItem.cast(it), null);
      if (sub && (await walkItems(sub, visit, (depth || 0) + 1)) === false) return false;
    }
  }
}

async function itemsById(p, ids) {
  const want = new Set(ids), found = {};
  await walkItems(await p.getRootItem(), (it) => { const id = it.getId(); if (want.has(id)) found[id] = it; });
  const missing = ids.filter((id) => !found[id]);
  if (missing.length) throw fail("No project item with id " + missing.join(", ") + ".", "Use pr_project_overview to list item ids.");
  return ids.map((id) => found[id]);
}

function baseName(path) { return String(path).split(/[\\/]/).pop(); }
function sameFile(a, b) { return String(a).replace(/\\/g, "/").toLowerCase() === String(b).replace(/\\/g, "/").toLowerCase(); }

Object.assign(COMMANDS, {
  async openProject(args) {
    let opts;
    try { opts = new ppro.OpenProjectOptions().setShowConvertProjectDialog(false).setShowLocateFileDialog(false).setShowWarningDialog(false).setAddToMRUList(true); } catch (e) { opts = undefined; }
    const p = args.create ? await ppro.Project.createProject(args.path) : await ppro.Project.open(args.path, opts);
    if (!p) throw fail("Premiere did not open " + args.path + ".", args.create ? "Check that the folder exists and the file does not." : "Check the path. Projects from a newer Premiere can't be opened.");
    const active = await ppro.Project.getActiveProject();
    const out = { project: { name: p.name, path: cleanPath(p.path) }, created: !!args.create };
    if (!active || !sameFile(active.path, p.path)) out.mismatches = [{ problem: "The project opened but is not the active project." }];
    // Opening a sequence brings the editor forward (otherwise the Home screen can stay on top).
    const seqs = await safe(() => p.getSequences(), []);
    const show = (await safe(() => p.getActiveSequence(), null)) || seqs[0];
    if (show) await safe(() => p.openSequence(show), false);
    out.note = "If Premiere's Home screen is still in front, close it with the x at its top right. Premiere's API can't close it.";
    return out;
  },

  async importFiles(args) {
    const p = await project();
    const root = await p.getRootItem();
    const before = new Set();
    await walkItems(root, (it) => { before.add(it.getId()); });
    const okay = await p.importFiles(args.paths, true, ppro.ProjectItem.cast(root), !!args.asNumberedStills);
    const imported = [], seenPaths = [];
    await walkItems(root, (it) => {
      if (before.has(it.getId())) return;
      imported.push(it);
    });
    const out = { imported: [] };
    for (const it of imported) {
      const clip = await safe(() => ppro.ClipProjectItem.cast(it), null);
      const path = clip ? await safe(() => clip.getMediaFilePath(), "") : "";
      if (path) seenPaths.push(path);
      out.imported.push({ id: it.getId(), name: it.name, path: path || undefined });
    }
    const missing = args.paths.filter((f) => !seenPaths.some((s) => sameFile(s, f)));
    if (missing.length) out.mismatches = missing.map((f) => ({ path: f, problem: "not in the project after import" }));
    if (!okay && !out.imported.length) throw fail("Premiere could not import the files.", "Check the paths and that the formats are supported.");
    // applied = new items, failed = files that are not in the project afterwards.
    return { applied: out.imported, failed: out.mismatches || [] };
  },

  async saveProject(args) {
    const p = await project();
    if (args.path) {
      const okay = await p.saveAs(args.path);
      if (!okay) throw fail("Premiere could not save to " + args.path + ".");
    } else {
      const okay = await p.save();
      if (!okay) throw fail("Premiere could not save the project.");
    }
    const active = await ppro.Project.getActiveProject();
    return { saved: cleanPath(active.path), name: active.name };
  },

  async createSequence(args) {
    const p = await project();
    const items = await itemsById(p, args.itemIds || []);
    const clips = items.map((it) => ppro.ClipProjectItem.cast(it));
    const before = new Set((await p.getSequences()).map((s) => s.guid.toString()));
    const seq = clips.length ? await p.createSequenceFromMedia(args.name, clips) : await p.createSequence(args.name);
    const after = await p.getSequences();
    const made = after.find((s) => !before.has(s.guid.toString()));
    if (!made) throw fail("Premiere did not create the sequence.");
    const out = await seqSummary(made, await activeId(p));
    if (seq && seq.guid && seq.guid.toString() !== out.id) out.mismatches = [{ problem: "Returned sequence differs from the new one." }];
    await safe(() => p.openSequence(made), false);
    if (made.name !== args.name) (out.mismatches = out.mismatches || []).push({ problem: "Named \"" + made.name + "\" instead of \"" + args.name + "\"." });
    return out;
  },
});


// ============================================================== editing
// Every edit runs as one Premiere transaction (one undo step "MCP: ..."), then reads the
// timeline back. Clips are addressed as { track: "V1", start: seconds } or { track, index }.
const TPS = 254016000000;

function transact(p, label, build) {
  let ok = false, err = null;
  p.lockedAccess(() => {
    try { ok = p.executeTransaction((ca) => build(ca), "MCP: " + label); } catch (e) { err = e; }
  });
  if (err) throw err;
  if (!ok) throw fail("Premiere refused the edit \"" + label + "\".", "Nothing was changed. Check the clip, track and time values.");
}

async function grid(seq) {
  const tb = Number(await seq.getTimebase());
  return { tpf: tb, fps: TPS / tb };
}
// Snap seconds to the sequence's frame grid so edits land exactly on frames.
function tick(g, seconds) {
  const frames = Math.round((seconds * TPS) / g.tpf);
  return ppro.TickTime.createWithTicks(String(frames * g.tpf));
}
function framesEqual(g, a, b) { return a !== null && b !== null && Math.abs(a - b) < 0.5 / g.fps; }

function parseTrack(ref) {
  const m = /^([VA])(\d+)$/i.exec(String(ref || ""));
  if (!m) throw fail("Track \"" + ref + "\" is not valid.", "Use V1, V2, ... for video and A1, A2, ... for audio.");
  return { kind: m[1].toUpperCase() === "V" ? "video" : "audio", index: Number(m[2]) - 1, label: m[1].toUpperCase() + m[2] };
}

async function trackOf(seq, t) {
  const n = t.kind === "video" ? await seq.getVideoTrackCount() : await seq.getAudioTrackCount();
  if (t.index < 0 || t.index >= n) throw fail("Track " + t.label + " does not exist (the sequence has " + n + " " + t.kind + " tracks).");
  return t.kind === "video" ? await seq.getVideoTrack(t.index) : await seq.getAudioTrack(t.index);
}

async function clipsOn(seq, t) {
  const tr = await trackOf(seq, t);
  return (await tr.getTrackItems(C.TrackItemType ? C.TrackItemType.CLIP : 1, false)) || [];
}

async function describeClip(it, label) {
  const pi = await safe(() => it.getProjectItem(), null);
  const c = {
    track: label,
    name: await safe(() => it.getName(), null),
    start: secs(await safe(() => it.getStartTime(), null)),
    end: secs(await safe(() => it.getEndTime(), null)),
    inPoint: secs(await safe(() => it.getInPoint(), null)),
    outPoint: secs(await safe(() => it.getOutPoint(), null)),
  };
  if (pi) c.itemId = pi.getId();
  if (await safe(() => it.isDisabled(), false)) c.disabled = true;
  return c;
}

// Resolve { track, start } or { track, index } (1-based) to a track item.
async function findClip(seq, g, ref) {
  if (!ref || !ref.track) throw fail("A clip needs a track, e.g. { track: \"V1\", start: 4 }.");
  const t = parseTrack(ref.track);
  const items = await clipsOn(seq, t);
  let hit = null;
  if (ref.index !== undefined) {
    hit = items[ref.index - 1] || null;
    if (!hit) throw fail("Track " + t.label + " has " + items.length + " clips, no clip number " + ref.index + ".", "Use pr_sequence_info to list clips.");
  } else if (ref.start !== undefined) {
    for (const it of items) if (framesEqual(g, secs(await it.getStartTime()), ref.start)) { hit = it; break; }
    if (!hit) throw fail("No clip starts at " + ref.start + "s on " + t.label + ".", "Use pr_sequence_info to see clip start times.");
  } else throw fail("Give the clip's start (seconds) or index on its track.");
  if (ref.name !== undefined) {
    const nm = await hit.getName();
    if (nm !== ref.name) throw fail("The clip at that position is \"" + nm + "\", not \"" + ref.name + "\".", "Nothing was changed. Re-read the timeline with pr_sequence_info.");
  }
  return { item: hit, track: t };
}

// Clips on the other media type with the same source item and timing: the linked audio of
// a video clip, or the linked video of an audio clip.
async function linkedOf(seq, g, found) {
  const me = await describeClip(found.item, found.track.label);
  const other = found.track.kind === "video" ? "audio" : "video";
  const n = other === "video" ? await seq.getVideoTrackCount() : await seq.getAudioTrackCount();
  const out = [];
  for (let i = 0; i < n; i++) {
    const t = { kind: other, index: i, label: (other === "video" ? "V" : "A") + (i + 1) };
    for (const it of await clipsOn(seq, t)) {
      const c = await describeClip(it, t.label);
      if (c.itemId === me.itemId && framesEqual(g, c.start, me.start) && framesEqual(g, c.end, me.end)) out.push({ item: it, track: t });
    }
  }
  return out;
}

async function withLinked(seq, g, found, linked) {
  const list = [found];
  if (linked !== false) for (const l of await linkedOf(seq, g, found)) list.push(l);
  return list;
}

async function clipAt(seq, g, label, start) {
  const t = parseTrack(label);
  for (const it of await clipsOn(seq, t)) if (framesEqual(g, secs(await it.getStartTime()), start)) return describeClip(it, label);
  return null;
}

async function timelineSnapshot(seq, g) {
  const snap = {};
  for (const kind of ["video", "audio"]) {
    const n = kind === "video" ? await seq.getVideoTrackCount() : await seq.getAudioTrackCount();
    for (let i = 0; i < n; i++) {
      const label = (kind === "video" ? "V" : "A") + (i + 1);
      const list = [];
      for (const it of await clipsOn(seq, { kind, index: i, label })) list.push(await describeClip(it, label));
      snap[label] = list;
    }
  }
  return snap;
}

// Every clip, on any track, that kept its source range but changed position.
// Clips of the same source on one track keep their order, so they are paired by order.
// skipBefore: clips that were removed; skipAfter: clips that the edit created.
function movedClips(g, before, after, skipBefore, skipAfter) {
  const out = [];
  const key = (c) => c.itemId + "|" + Math.round(c.inPoint * g.fps) + "|" + Math.round((c.end - c.start) * g.fps);
  for (const label in before) {
    const b = (before[label] || []).filter((c) => !(skipBefore && skipBefore(label, c)));
    const a = (after[label] || []).filter((c) => !(skipAfter && skipAfter(label, c)));
    const groups = {};
    for (const c of b) (groups[key(c)] ??= { b: [], a: [] }).b.push(c);
    for (const c of a) (groups[key(c)] ??= { b: [], a: [] }).a.push(c);
    for (const k in groups) {
      const gr = groups[k];
      if (gr.b.length !== gr.a.length) continue; // can't pair reliably
      gr.b.sort((x, y) => x.start - y.start);
      gr.a.sort((x, y) => x.start - y.start);
      gr.b.forEach((c, i) => { if (!framesEqual(g, c.start, gr.a[i].start)) out.push({ track: label, name: c.name, from: c.start, to: gr.a[i].start }); });
    }
  }
  return out;
}

function projectItemFor(p, id) { return itemsById(p, [id]).then((a) => a[0]); }

Object.assign(COMMANDS, {
  async placeClip(args) {
    const p = await project();
    const { seq, active } = await findSequence(p, args.sequence);
    const g = await grid(seq);
    const item = await projectItemFor(p, args.itemId);
    const v = args.videoTrack ? parseTrack(args.videoTrack) : { index: 0 };
    const a = args.audioTrack ? parseTrack(args.audioTrack) : { index: 0 };
    const at = tick(g, args.time);
    const before = await timelineSnapshot(seq, g);
    const editor = ppro.SequenceEditor.getEditor(seq);
    const label = (args.mode === "overwrite" ? "Overwrite " : "Insert ") + item.name;
    transact(p, label, (ca) => {
      ca.addAction(args.mode === "overwrite"
        ? editor.createOverwriteItemAction(item, at, v.index, a.index)
        : editor.createInsertProjectItemAction(item, at, v.index, a.index, false));
    });
    const after = await timelineSnapshot(seq, g);
    const placed = [];
    for (const label2 in after) for (const c of after[label2]) {
      if (c.itemId === args.itemId && framesEqual(g, c.start, at.seconds) && !(before[label2] || []).some((b) => b.itemId === c.itemId && framesEqual(g, b.start, c.start))) placed.push(c);
    }
    const out = { sequence: { id: seq.guid.toString(), name: seq.name }, usedActiveSequence: active || undefined, placed };
    if (!placed.length) out.mismatches = [{ problem: "No new clip of this item was found at " + round(at.seconds) + "s after the edit." }];
    const moved = movedClips(g, before, after, null, (label, c) => placed.some((pc) => pc.track === label && framesEqual(g, pc.start, c.start) && pc.itemId === c.itemId));
    if (moved.length) out.moved = moved;
    return out;
  },

  async moveClip(args) {
    const p = await project();
    const { seq } = await findSequence(p, args.sequence);
    const g = await grid(seq);
    const found = await findClip(seq, g, args.clip);
    const start = secs(await found.item.getStartTime());
    const delta = args.to !== undefined ? args.to - start : args.by;
    if (delta === undefined) throw fail("Give `to` (new start in seconds) or `by` (seconds to shift).");
    const list = await withLinked(seq, g, found, args.linked);
    const before = [];
    for (const f of list) before.push({ label: f.track.label, start: secs(await f.item.getStartTime()) });
    const d = tick(g, delta);
    transact(p, "Move clip", (ca) => { for (const f of list) ca.addAction(f.item.createMoveAction(d)); });
    const moved = [], mism = [];
    for (const b of before) {
      const c = await clipAt(seq, g, b.label, b.start + d.seconds);
      if (c) moved.push(c); else mism.push({ track: b.label, problem: "clip not found at " + round(b.start + d.seconds) + "s after the move" });
    }
    const out = { moved };
    if (mism.length) out.mismatches = mism;
    return out;
  },

  async trimClip(args) {
    const p = await project();
    const { seq } = await findSequence(p, args.sequence);
    const g = await grid(seq);
    const found = await findClip(seq, g, args.clip);
    const list = await withLinked(seq, g, found, args.linked);
    const keys = ["inPoint", "outPoint", "start", "end"].filter((k) => args[k] !== undefined);
    if (!keys.length) throw fail("Give at least one of start, end, inPoint, outPoint (seconds).");
    const make = { start: "createSetStartAction", end: "createSetEndAction", inPoint: "createSetInPointAction", outPoint: "createSetOutPointAction" };
    transact(p, "Trim clip", (ca) => {
      for (const f of list) for (const k of keys) ca.addAction(f.item[make[k]](tick(g, args[k])));
    });
    const results = [], mism = [];
    for (const f of list) {
      const c = await describeClip(f.item, f.track.label);
      results.push(c);
      for (const k of keys) if (!framesEqual(g, c[k], tick(g, args[k]).seconds)) mism.push({ track: f.track.label, field: k, requested: args[k], actual: c[k] });
    }
    const out = { clips: results };
    if (mism.length) out.mismatches = mism;
    return out;
  },

  async setClip(args) {
    const p = await project();
    const { seq } = await findSequence(p, args.sequence);
    const g = await grid(seq);
    const found = await findClip(seq, g, args.clip);
    const list = await withLinked(seq, g, found, args.linked);
    transact(p, "Clip settings", (ca) => {
      for (const f of list) {
        if (args.enabled !== undefined) ca.addAction(f.item.createSetDisabledAction(!args.enabled));
        if (args.name !== undefined && f === list[0]) ca.addAction(f.item.createSetNameAction(args.name));
      }
    });
    const clips = [], mism = [];
    for (const f of list) {
      const c = await describeClip(f.item, f.track.label);
      clips.push(c);
      if (args.enabled !== undefined && !!c.disabled === !!args.enabled) mism.push({ track: f.track.label, field: "enabled", requested: args.enabled });
    }
    if (args.name !== undefined && clips[0].name !== args.name) mism.push({ field: "name", requested: args.name, actual: clips[0].name });
    const out = { clips };
    if (mism.length) out.mismatches = mism;
    return out;
  },

  async removeClips(args) {
    const p = await project();
    const { seq } = await findSequence(p, args.sequence);
    const g = await grid(seq);
    const targets = [];
    for (const ref of args.clips) for (const f of await withLinked(seq, g, await findClip(seq, g, ref), args.linked)) {
      if (!targets.some((t) => t.item === f.item)) targets.push(f);
    }
    const gone = [];
    for (const f of targets) gone.push(await describeClip(f.item, f.track.label));
    const before = await timelineSnapshot(seq, g);
    const editor = ppro.SequenceEditor.getEditor(seq);
    const anyType = C.MediaType ? C.MediaType.ANY : 0;
    transact(p, args.ripple ? "Ripple delete" : "Remove clips", (ca) => {
      let made = false;
      ppro.TrackItemSelection.createEmptySelection((sel) => {
        for (const f of targets) sel.addItem(f.item, true);
        ca.addAction(editor.createRemoveItemsAction(sel, !!args.ripple, anyType, false));
        made = true;
      });
      if (!made) throw fail("Premiere could not build the selection.");
    });
    const after = await timelineSnapshot(seq, g);
    const mism = [];
    for (const c of gone) {
      if ((after[c.track] || []).some((a) => a.itemId === c.itemId && framesEqual(g, a.start, c.start) && framesEqual(g, a.end, c.end))) mism.push({ track: c.track, problem: "clip at " + c.start + "s is still there" });
    }
    const out = { removed: gone };
    const moved = movedClips(g, before, after, (label, b) => gone.some((c) => c.track === label && framesEqual(g, c.start, b.start)));
    if (moved.length) out.moved = moved;
    if (args.ripple) {
      // Clips after a rippled gap must have moved left by the removed length on that track.
      for (const label in before) {
        const cut = gone.filter((c) => c.track === label);
        if (!cut.length) continue;
        for (const b of before[label]) {
          if (cut.some((c) => framesEqual(g, c.start, b.start))) continue;
          const removedBefore = cut.filter((c) => c.end <= b.start + 0.5 / g.fps).reduce((s2, c) => s2 + (c.end - c.start), 0);
          if (!removedBefore) continue;
          const now = (after[label] || []).find((a) => a.itemId === b.itemId && framesEqual(g, a.start, b.start - removedBefore));
          if (!now) mism.push({ track: label, name: b.name, problem: "expected to move from " + b.start + "s to " + round(b.start - removedBefore) + "s" });
        }
      }
    }
    if (mism.length) out.mismatches = mism;
    return out;
  },

  async duplicateClip(args) {
    const p = await project();
    const { seq } = await findSequence(p, args.sequence);
    const g = await grid(seq);
    const found = await findClip(seq, g, args.clip);
    const src = await describeClip(found.item, found.track.label);
    const editor = ppro.SequenceEditor.getEditor(seq);
    const offset = tick(g, args.offset !== undefined ? args.offset : (src.end - src.start));
    const vOff = args.trackOffset || 0;
    transact(p, "Duplicate clip", (ca) => {
      ca.addAction(editor.createCloneTrackItemAction(found.item, offset, found.track.kind === "video" ? vOff : 0, found.track.kind === "audio" ? vOff : 0, true, !!args.insert));
    });
    const t = { kind: found.track.kind, index: found.track.index + vOff, label: (found.track.kind === "video" ? "V" : "A") + (found.track.index + vOff + 1) };
    const copy = await clipAt(seq, g, t.label, src.start + offset.seconds);
    const out = { source: src, copy };
    if (!copy || copy.itemId !== src.itemId) out.mismatches = [{ problem: "No copy found on " + t.label + " at " + round(src.start + offset.seconds) + "s." }];
    return out;
  },

  async razor(args) {
    const p = await project();
    const { seq } = await findSequence(p, args.sequence);
    const editor = ppro.SequenceEditor.getEditor(seq);
    if (typeof editor.createRazorTrackAction !== "function") throw fail("Razor needs Premiere Pro 27.1 or newer (this is " + hostVersion() + ").", "Nothing was changed.");
    const g = await grid(seq);
    const at = tick(g, args.time);
    const MT = C.MediaType || {};
    const tracks = args.tracks && args.tracks.length ? args.tracks.map(parseTrack) : null;
    const before = await timelineSnapshot(seq, g);
    transact(p, "Razor", (ca) => {
      if (!tracks) ca.addAction(editor.createRazorAllTracksAction(MT.VIDEO, at, MT.VIDEO));
      else for (const t of tracks) ca.addAction(editor.createRazorTrackAction(t.kind === "video" ? MT.VIDEO : MT.AUDIO, t.index, at, args.linked !== false, MT.VIDEO));
    });
    const after = await timelineSnapshot(seq, g);
    const cut = [];
    for (const label in after) if ((after[label] || []).some((c) => framesEqual(g, c.start, at.seconds)) && !(before[label] || []).some((c) => framesEqual(g, c.start, at.seconds))) cut.push(label);
    const out = { time: round(at.seconds), cutTracks: cut };
    if (!cut.length) out.mismatches = [{ problem: "No clip was cut at " + round(at.seconds) + "s (is there a clip under that time?)." }];
    return out;
  },

  async markers(args) {
    const p = await project();
    const { seq } = await findSequence(p, args.sequence);
    const g = await grid(seq);
    const markers = await ppro.Markers.getMarkers(seq);
    const list = () => markers.getMarkers().map((mk) => ({ name: safe0(() => mk.getName()), comment: safe0(() => mk.getComments()), start: secs(safe0(() => mk.getStart())), duration: secs(safe0(() => mk.getDuration())), type: safe0(() => mk.getType()), color: safe0(() => mk.getColorIndex()) }));
    const types = { comment: ppro.Marker.MARKER_TYPE_COMMENT, chapter: ppro.Marker.MARKER_TYPE_CHAPTER, weblink: ppro.Marker.MARKER_TYPE_WEBLINK, segmentation: ppro.Marker.MARKER_TYPE_SEGMENTATION };
    const out = {}, mism = [];
    if (args.add && args.add.length) {
      transact(p, "Add markers", (ca) => {
        for (const m of args.add) ca.addAction(markers.createAddMarkerAction(m.name || "", types[m.type || "comment"] || types.comment, tick(g, m.time), ppro.TickTime.createWithSeconds(m.duration || 0), m.comment || ""));
      });
      const colored = args.add.filter((m) => m.color !== undefined);
      if (colored.length) {
        const now = markers.getMarkers();
        transact(p, "Marker colors", (ca) => {
          for (const m of colored) {
            const mk = now.find((x) => framesEqual(g, secs(x.getStart()), tick(g, m.time).seconds) && x.getName() === (m.name || ""));
            if (mk) ca.addAction(mk.createSetColorByIndexAction(m.color));
          }
        });
      }
      const after = list();
      for (const m of args.add) {
        const hit = after.find((x) => framesEqual(g, x.start, tick(g, m.time).seconds) && x.name === (m.name || ""));
        if (!hit) mism.push({ time: m.time, problem: "marker not found after adding" });
        else if (m.color !== undefined && hit.color !== m.color) mism.push({ time: m.time, field: "color", requested: m.color, actual: hit.color });
      }
      out.added = args.add.length - mism.length;
    }
    if (args.remove && args.remove.length) {
      const now = markers.getMarkers();
      const doomed = now.filter((mk) => args.remove.some((t) => framesEqual(g, secs(mk.getStart()), t)));
      if (doomed.length) transact(p, "Remove markers", (ca) => { for (const mk of doomed) ca.addAction(markers.createRemoveMarkerAction(mk)); });
      const left = list();
      for (const t of args.remove) {
        if (!doomed.some((mk) => framesEqual(g, secs(mk.getStart()), t))) mism.push({ time: t, problem: "no marker at this time" });
        else if (left.some((x) => framesEqual(g, x.start, t))) mism.push({ time: t, problem: "marker still there" });
      }
      out.removed = doomed.length;
    }
    out.markers = list().slice(0, 200);
    if (mism.length) { out.mismatches = mism; }
    return out;
  },
});

// ============================================================ effects, audio, graphics, export
// Components (effects) are found by matchName or display name, params by display name or index.
// Values: number, boolean, string, [x, y] (point; Motion position is 0-1 of the frame),
// { r, g, b, a } (color). Keyframe times are seconds from the clip's start on the timeline.

function lower(s) { return String(s || "").toLowerCase(); }

async function chainOf(item) {
  const chain = await item.getComponentChain();
  if (!chain) throw fail("This clip has no effect chain.");
  return chain;
}

function readable(v) {
  if (v === null || v === undefined) return null;
  if (typeof v !== "object") return typeof v === "number" ? Math.round(v * 1e6) / 1e6 : v;
  if (typeof v.getText === "function") return safe0(() => v.getText());
  if ("value" in v) return readable(v.value);
  if (Array.isArray(v)) return v.map(readable);
  if ("x" in v && "y" in v) return [round(v.x), round(v.y)];
  if ("red" in v || "r" in v) return { r: round(v.red ?? v.r), g: round(v.green ?? v.g), b: round(v.blue ?? v.b), a: round(v.alpha ?? v.a) };
  return String(v);
}

async function paramValue(param, at, exact) {
  if (exact && at) {
    const kf = safe0(() => param.getKeyframePtr(at));
    if (kf) { const v = readable(safe0(() => kf.value)); if (v !== null) return v; }
  }
  if (at && safe0(() => param.isTimeVarying())) {
    const r = await safe(() => param.getValueAtTime(at), null);
    if (r) return readable(r);
  }
  return readable(await safe(() => param.getStartValue(), null));
}

async function describeComponent(comp, k, item, withParams) {
  const out = { index: k, matchName: await safe(() => comp.getMatchName(), null), name: await safe(() => comp.getDisplayName(), null) };
  if (!withParams) return out;
  const n = safe0(() => comp.getParamCount()) || 0;
  out.params = [];
  const inPt = item ? await safe(() => item.getInPoint(), null) : null;
  for (let i = 0; i < n; i++) {
    const p = safe0(() => comp.getParam(i));
    if (!p) continue;
    const d = { index: i, name: p.displayName || null, value: await paramValue(p, inPt) };
    if (safe0(() => p.isTimeVarying())) {
      d.keyframes = (safe0(() => p.getKeyframeListAsTickTimes()) || []).length;
    }
    out.params.push(d);
  }
  return out;
}

async function findComponent(chain, ref) {
  const n = chain.getComponentCount();
  const want = lower(ref.component);
  const hits = [];
  for (let k = 0; k < n; k++) {
    const c = chain.getComponentAtIndex(k);
    const mn = lower(await safe(() => c.getMatchName(), ""));
    const dn = lower(await safe(() => c.getDisplayName(), ""));
    if (mn === want || dn === want || mn === "ae." + want) hits.push({ comp: c, index: k });
  }
  if (!hits.length) throw fail("The clip has no effect \"" + ref.component + "\".", "Use pr_clip_effects to list the clip's effects and their matchNames.");
  const nth = ref.occurrence ? ref.occurrence - 1 : 0;
  if (!hits[nth]) throw fail("The clip has " + hits.length + " \"" + ref.component + "\" effects, not " + ref.occurrence + ".");
  return hits[nth];
}

function findParam(comp, ref) {
  const n = comp.getParamCount();
  if (typeof ref === "number") {
    const p = ref >= 0 && ref < n ? comp.getParam(ref) : null;
    if (!p) throw fail("This effect has " + n + " params, no param " + ref + ".");
    return p;
  }
  const names = [];
  for (let i = 0; i < n; i++) {
    const p = comp.getParam(i);
    if (lower(p.displayName) === lower(ref)) return p;
    names.push(p.displayName);
  }
  throw fail("No param \"" + ref + "\" on this effect.", "Params: " + names.filter(Boolean).join(", "));
}

function toValue(v) {
  if (Array.isArray(v)) return new ppro.PointF(v[0], v[1]);
  if (v && typeof v === "object" && "r" in v) return new ppro.Color(v.r, v.g, v.b, v.a === undefined ? 1 : v.a);
  return v;
}

function sameValue(want, got) {
  if (Array.isArray(want)) return Array.isArray(got) && want.every((w, i) => sameValue(w, got[i]));
  if (want && typeof want === "object") return got && ["r", "g", "b"].every((k) => sameValue(want[k], got[k]));
  if (typeof want === "number") return typeof got === "number" && Math.abs(want - got) <= Math.max(0.01, Math.abs(want) * 0.0005);
  return want === got;
}

const INTERP = () => ({ linear: C.InterpolationMode ? C.InterpolationMode.LINEAR : 2, hold: C.InterpolationMode ? C.InterpolationMode.HOLD : 1, bezier: C.InterpolationMode ? C.InterpolationMode.BEZIER : 0 });

// Volume: Premiere stores clip Level as linear gain where 0 dB = 0.1778 (10^(-15/20)).
function dbToLevel(db) { return Math.pow(10, (db - 15) / 20); }
function levelToDb(l) { return l > 0 ? round(20 * Math.log10(l) + 15) : -Infinity; }

async function clipCtx(args) {
  const p = await project();
  const { seq } = await findSequence(p, args.sequence);
  const g = await grid(seq);
  const found = await findClip(seq, g, args.clip);
  return { p, seq, g, found };
}

Object.assign(COMMANDS, {
  async listEffects(args) {
    const kind = args.kind || "video";
    const filter = lower(args.filter);
    let list = [];
    if (kind === "video") {
      const mn = await ppro.VideoFilterFactory.getMatchNames();
      const dn = await safe(() => ppro.VideoFilterFactory.getDisplayNames(), []);
      list = mn.map((m, i) => ({ matchName: m, name: dn[i] || null }));
    } else if (kind === "audio") {
      list = (await ppro.AudioFilterFactory.getDisplayNames()).map((n) => ({ name: n }));
    } else {
      list = (await ppro.TransitionFactory.getVideoTransitionMatchNames()).map((m) => ({ matchName: m }));
    }
    if (filter) list = list.filter((e) => lower(e.matchName).includes(filter) || lower(e.name).includes(filter));
    const offset = args.offset || 0, limit = args.limit || 100;
    const page = list.slice(offset, offset + limit);
    return { kind, total: list.length, returned: page.length, nextOffset: offset + limit < list.length ? offset + limit : undefined, effects: page };
  },

  async clipEffects(args) {
    const { found } = await clipCtx(args);
    const chain = await chainOf(found.item);
    const out = [];
    for (let k = 0; k < chain.getComponentCount(); k++) out.push(await describeComponent(chain.getComponentAtIndex(k), k, found.item, true));
    return { clip: await describeClip(found.item, found.track.label), effects: out };
  },

  async effect(args) {
    const { p, found } = await clipCtx(args);
    const chain = await chainOf(found.item);
    const before = chain.getComponentCount();
    if (args.action === "remove") {
      const hit = await findComponent(chain, args);
      const desc = await describeComponent(hit.comp, hit.index, null, false);
      transact(p, "Remove effect", (ca) => ca.addAction(chain.createRemoveComponentAction(hit.comp)));
      const after = (await chainOf(found.item)).getComponentCount();
      const out = { removed: desc };
      if (after !== before - 1) out.mismatches = [{ problem: "the effect is still on the clip (Premiere may not allow removing built-in effects)" }];
      return out;
    }
    let comp;
    if (found.track.kind === "video") {
      comp = await ppro.VideoFilterFactory.createComponent(args.component).catch(() => null);
      if (!comp) throw fail("Premiere has no video effect with matchName \"" + args.component + "\".", "Use pr_list_effects to find matchNames (e.g. AE.ADBE Gaussian Blur 2).");
    } else {
      comp = await ppro.AudioFilterFactory.createComponentByDisplayName(args.component, found.item).catch(() => null);
      if (!comp) throw fail("Premiere has no audio effect named \"" + args.component + "\".", "Use pr_list_effects with kind audio.");
    }
    transact(p, "Add effect", (ca) => ca.addAction(args.index !== undefined ? chain.createInsertComponentAction(comp, args.index) : chain.createAppendComponentAction(comp)));
    const chain2 = await chainOf(found.item);
    const n = chain2.getComponentCount();
    const out = {};
    if (n !== before + 1) { out.mismatches = [{ problem: "the effect count did not grow" }]; return out; }
    const k = args.index !== undefined ? args.index : n - 1;
    out.added = await describeComponent(chain2.getComponentAtIndex(k), k, found.item, true);
    return out;
  },

  async setParams(args) {
    const { p, g, found } = await clipCtx(args);
    const chain = await chainOf(found.item);
    const { comp } = await findComponent(chain, args);
    const inPt = await found.item.getInPoint();
    const start = await found.item.getStartTime();
    // Keyframe times are given from the clip's start; Premiere keys them in media time.
    const kfTime = (s) => tick(g, s + inPt.seconds);
    const interp = INTERP();
    const jobs = args.params.map((pr) => ({ pr, param: findParam(comp, pr.param) }));
    transact(p, "Set effect params", (ca) => {
      for (const { pr, param } of jobs) {
        if (pr.keyframes && pr.keyframes.length) {
          if (!param.isTimeVarying()) ca.addAction(param.createSetTimeVaryingAction(true));
          for (const k of pr.keyframes) {
            const kf = param.createKeyframe(toValue(k.value));
            kf.position = kfTime(k.time);
            ca.addAction(param.createAddKeyframeAction(kf));
          }
        } else if (pr.value !== undefined) {
          if (param.isTimeVarying()) ca.addAction(param.createSetTimeVaryingAction(false));
          ca.addAction(param.createSetValueAction(param.createKeyframe(toValue(pr.value)), true));
        }
      }
    });
    const withInterp = jobs.filter((j) => j.pr.keyframes && j.pr.keyframes.length && j.pr.interpolation);
    if (withInterp.length) {
      transact(p, "Keyframe interpolation", (ca) => {
        for (const { pr, param } of withInterp) for (const k of pr.keyframes) ca.addAction(param.createSetInterpolationAtKeyframeAction(kfTime(k.time), interp[pr.interpolation], true));
      });
    }
    const results = [], mism = [];
    for (const { pr, param } of jobs) {
      const r = { param: param.displayName };
      if (pr.keyframes && pr.keyframes.length) {
        const times = (param.getKeyframeListAsTickTimes() || []).map((t) => round(t.seconds - inPt.seconds));
        r.keyframes = [];
        for (const k of pr.keyframes) {
          const got = await paramValue(param, kfTime(k.time), true);
          r.keyframes.push({ time: k.time, value: got });
          if (!times.some((t) => framesEqual(g, t, k.time))) mism.push({ param: param.displayName, time: k.time, problem: "no keyframe at this time" });
          else if (!sameValue(k.value, got)) mism.push({ param: param.displayName, time: k.time, requested: k.value, actual: got });
        }
        r.keyframeTimes = times;
      } else if (pr.value !== undefined) {
        r.value = await paramValue(param, null);
        if (!sameValue(pr.value, r.value)) mism.push({ param: param.displayName, requested: pr.value, actual: r.value });
      }
      results.push(r);
    }
    const out = { clip: await describeClip(found.item, found.track.label), params: results };
    void start;
    if (mism.length) out.mismatches = mism;
    return out;
  },

  async volume(args) {
    const { p, g, found } = await clipCtx(args);
    if (found.track.kind !== "audio") throw fail("Volume is set on audio clips (A1, A2, ...).", "Address the clip's audio part, e.g. { track: \"A1\", start: 0 }.");
    const chain = await chainOf(found.item);
    let level = null;
    for (let k = 0; k < chain.getComponentCount() && !level; k++) {
      const c = chain.getComponentAtIndex(k);
      const names = lower(await safe(() => c.getMatchName(), "")) + " " + lower(await safe(() => c.getDisplayName(), ""));
      if (!names.includes("volume")) continue;
      for (let i = 0; i < c.getParamCount(); i++) if (lower(c.getParam(i).displayName) === "level") level = c.getParam(i);
    }
    if (!level) throw fail("Could not find the clip's Volume > Level control.");
    const inPt = await found.item.getInPoint();
    const kfTime = (s) => tick(g, s + inPt.seconds);
    transact(p, "Set volume", (ca) => {
      if (args.keyframes && args.keyframes.length) {
        // replace: turning keyframing off and on again drops the old keyframes.
        if (args.replace && level.isTimeVarying()) ca.addAction(level.createSetTimeVaryingAction(false));
        if (args.replace || !level.isTimeVarying()) ca.addAction(level.createSetTimeVaryingAction(true));
        for (const k of args.keyframes) {
          const kf = level.createKeyframe(dbToLevel(k.db));
          kf.position = kfTime(k.time);
          ca.addAction(level.createAddKeyframeAction(kf));
        }
      } else {
        if (level.isTimeVarying()) ca.addAction(level.createSetTimeVaryingAction(false));
        ca.addAction(level.createSetValueAction(level.createKeyframe(dbToLevel(args.db)), true));
      }
    });
    const mism = [], out = { clip: await describeClip(found.item, found.track.label) };
    if (args.keyframes && args.keyframes.length) {
      out.keyframes = [];
      for (const k of args.keyframes) {
        const db = levelToDb(await paramValue(level, kfTime(k.time), true));
        out.keyframes.push({ time: k.time, db });
        if (Math.abs(db - k.db) > 0.05) mism.push({ time: k.time, requested: k.db, actual: db });
      }
    } else {
      out.db = levelToDb(await paramValue(level, null));
      if (Math.abs(out.db - args.db) > 0.05) mism.push({ requested: args.db, actual: out.db });
    }
    if (mism.length) out.mismatches = mism;
    return out;
  },

  async transition(args) {
    const { p, seq, g, found } = await clipCtx(args);
    if (found.track.kind !== "video") throw fail("Premiere's API only adds video transitions.", "Audio transitions are not available to plugins yet.");
    const tr = await trackOf(seq, found.track);
    const TT = C.TrackItemType ? C.TrackItemType.TRANSITION : 2;
    // Premiere 27.0 returns empty placeholders for transition items, so only their number is readable.
    const count = async () => ((await safe(() => tr.getTrackItems(TT, false), [])) || []).length;
    const before = await count();
    const atStart = args.at === "start";
    if (args.action === "remove") {
      const pos = C.TransitionPosition ? (atStart ? C.TransitionPosition.START : C.TransitionPosition.END) : (atStart ? 0 : 1);
      transact(p, "Remove transition", (ca) => ca.addAction(found.item.createRemoveVideoTransitionAction(pos)));
      const after = await count();
      const out = { track: found.track.label, transitionsOnTrack: after };
      if (after >= before) out.mismatches = [{ problem: "no transition was removed (is there one at the clip's " + args.at + "?)" }];
      return out;
    }
    let t;
    try { t = ppro.TransitionFactory.createVideoTransition(args.name || "AE.ADBE Cross Dissolve New"); } catch (e) { t = null; }
    if (!t) throw fail("Premiere has no video transition \"" + args.name + "\".", "Use pr_list_effects with kind transition.");
    const align = { center: 0, start: 1, end: 2 };
    const opts = new ppro.AddTransitionOptions().setApplyToStart(atStart).setDuration(tick(g, args.duration || 1));
    if (args.alignment) opts.setTransitionAlignment(align[args.alignment]);
    if (args.singleSided) opts.setForceSingleSided(true);
    transact(p, "Add transition", (ca) => ca.addAction(found.item.createAddVideoTransitionAction(t, opts)));
    const after = await count();
    const out = { track: found.track.label, transitionsOnTrack: after, note: "Premiere's API can't read a transition's exact timing back; check it with pr_preview_frame if it matters." };
    if (after <= before) out.mismatches = [{ problem: "no new transition appeared on " + found.track.label + " (an existing one may have been replaced)" }];
    return out;
  },

  async insertMogrt(args) {
    const p = await project();
    const { seq } = await findSequence(p, args.sequence);
    const g = await grid(seq);
    const v = parseTrack(args.videoTrack || "V2"), a = parseTrack(args.audioTrack || "A1");
    const editor = ppro.SequenceEditor.getEditor(seq);
    let items = null, err = null;
    p.lockedAccess(() => { try { items = editor.insertMogrtFromPath(args.path, tick(g, args.time), v.index, a.index); } catch (e) { err = e; } });
    if (err) throw err;
    if (!items || !items.length) throw fail("Premiere did not insert the template.", "Check that the .mogrt file exists and is a Premiere-compatible template.");
    const video = items[0];
    const out = { clip: await describeClip(video, v.label) };
    // Text and other template controls live on the "Graphic Parameters" component.
    const chain = await chainOf(video);
    const controls = [];
    for (let k = 0; k < chain.getComponentCount(); k++) {
      const c = chain.getComponentAtIndex(k);
      for (let i = 0; i < c.getParamCount(); i++) {
        const prm = c.getParam(i);
        const val = await safe(() => prm.getStartValue(), null);
        controls.push({ comp: c, k, param: prm, raw: val, name: prm.displayName, value: readable(val) });
      }
    }
    const mism = [];
    if (args.text && Object.keys(args.text).length) {
      const jobs = [];
      for (const key of Object.keys(args.text)) {
        const hit = controls.find((c) => lower(c.name) === lower(key)) || (/^\d+$/.test(key) ? controls.filter((c) => c.raw && typeof c.raw.getText === "function")[Number(key)] : null);
        if (!hit) { mism.push({ control: key, problem: "no such control" }); continue; }
        if (hit.raw && typeof hit.raw.setText === "function") { hit.raw.setText(args.text[key]); jobs.push({ hit, value: hit.raw }); }
        else jobs.push({ hit, value: args.text[key] });
      }
      if (jobs.length) transact(p, "Template text", (ca) => { for (const j of jobs) ca.addAction(j.hit.param.createSetValueAction(j.hit.param.createKeyframe(j.value), true)); });
      for (const j of jobs) {
        const now = readable(await safe(() => j.hit.param.getStartValue(), null));
        const want = args.text[Object.keys(args.text).find((k) => lower(k) === lower(j.hit.name)) || ""] ?? (typeof j.value === "string" ? j.value : j.value.getText());
        if (now !== want) mism.push({ control: j.hit.name, requested: want, actual: now });
      }
    }
    out.controls = controls.filter((c) => c.name).map((c) => ({ effect: c.k, name: c.name, value: c.value })).slice(0, 60);
    if (mism.length) out.mismatches = mism;
    return out;
  },

  async exportSequence(args) {
    const p = await project();
    const { seq, active } = await findSequence(p, args.sequence);
    const mgr = ppro.EncoderManager.getManager();
    const type = args.queue ? (C.ExportType ? C.ExportType.QUEUE_TO_AME : 0) : (C.ExportType ? C.ExportType.IMMEDIATELY : 2);
    const ext = await safe(() => ppro.EncoderManager.getExportFileExtension(seq, args.preset), null);
    // exportSequence only resolves when the render ends, which can take minutes (or never, if a
    // template made in After Effects stalls). Give it a few seconds to fail fast, then let the
    // server watch the output file.
    const started = mgr.exportSequence(seq, type, args.output, args.preset, args.full !== false);
    const ok = await Promise.race([started, new Promise((r) => setTimeout(() => r("running"), 4000))]);
    if (ok === false) throw fail("Premiere did not start the export.", "Check the preset file and that the output folder exists.");
    return { sequence: { id: seq.guid.toString(), name: seq.name }, usedActiveSequence: active || undefined, output: args.output, extension: ext, queued: !!args.queue, duration: secs(await safe(() => seq.getEndTime(), null)) };
  },

  async transcript(args) {
    const p = await project();
    const item = await projectItemFor(p, args.itemId);
    const clip = ppro.ClipProjectItem.cast(item);
    if (!clip) throw fail("That project item is not a clip.");
    let has = await safe(() => ppro.Transcript.hasTranscript(clip), false);
    if (args.importJson) {
      if (has && !args.overwrite) throw fail("This clip already has a transcript.", "Pass overwrite: true to replace it.");
      transact(p, "Import transcript", (ca) => {
        const text = ppro.Transcript.importFromJSON(args.importJson);
        if (!text) throw fail("Premiere could not read the transcript JSON.");
        ca.addAction(ppro.Transcript.createImportTextSegmentsAction(text, clip));
      });
      // Premiere attaches it a moment after the transaction.
      let why = "";
      for (let i = 0; i < 25; i++) {
        try { has = !!(await ppro.Transcript.hasTranscript(clip)); } catch (e) { why = "hasTranscript: " + ((e && e.message) || e); }
        if (!has) try { has = !!(await ppro.Transcript.exportToJSON(clip)); } catch (e) { why += " export: " + ((e && e.message) || e); }
        if (has) break;
        await new Promise((r) => setTimeout(r, 200));
        if (i < 24) why = "";
      }
      if (!has) throw fail("Premiere did not take the transcript." + (why ? " (" + why + ")" : ""));
    }
    if (!has && args.transcribe) {
      // Check the language first: without its pack Premiere waits forever instead of failing.
      let language = args.language;
      const langs = await safe(() => ppro.Transcript.querySupportedLanguages(), null);
      if (language && langs && langs.length) {
        const hit = langs.find((l) => lower(l.languageCode) === lower(language) || lower(l.locale) === lower(language));
        if (!hit) throw fail("Premiere does not support language \"" + language + "\".", "Supported: " + langs.map((l) => l.languageCode).join(", "));
        language = hit.languageCode;
      }
      if (!language && langs && langs.length && typeof ppro.Transcript.isLanguagePackAvailable === "function") {
        const ready = await safe(() => langs.some((l) => ppro.Transcript.isLanguagePackAvailable(l.languageCode)), true);
        if (!ready) throw fail("No speech-to-text language pack is installed.", "Install one in Premiere (Window > Text, Transcript tab), or import a Whisper transcript with importPath.");
      }
      if (language && typeof ppro.Transcript.isLanguagePackAvailable === "function" && !(await safe(() => ppro.Transcript.isLanguagePackAvailable(language), true))) {
        throw fail("The speech-to-text language pack for " + language + " is not installed.", "Install it in Premiere: Window > Text, Transcript tab, then pick the language and download it. Or import a Whisper transcript with importPath.");
      }
      const limit = (args.timeoutSec || 900) * 1000;
      let timer = null;
      const ok = await Promise.race([
        ppro.Transcript.transcribeClipProjectItem(clip, language ? { language } : undefined),
        new Promise((resolve) => { timer = setTimeout(() => resolve("timeout"), limit); }),
      ]);
      if (timer) clearTimeout(timer);
      if (ok === "timeout") throw fail("Transcription did not finish in " + Math.round(limit / 1000) + "s.", "It may still finish in Premiere: read it later with pr_transcript. If it never does, check Window > Text > Transcript for a missing language pack.");
      if (!ok) throw fail("Premiere could not transcribe this clip.", "The speech-to-text language pack may need to be installed (Window > Text > Transcript).");
      has = await safe(() => ppro.Transcript.hasTranscript(clip), false);
    }
    if (!has) return { itemId: args.itemId, hasTranscript: false, hint: "Set transcribe: true to create one." };
    const raw = await ppro.Transcript.exportToJSON(clip);
    let data = null;
    try { data = JSON.parse(raw); } catch (e) { return { itemId: args.itemId, hasTranscript: true, raw: String(raw).slice(0, 20000) }; }
    const segs = (data.segments || data.Segments || []).map((s) => {
      const words = s.words || s.Words || [];
      const text = s.text || words.map((w) => w.text || w.Text || "").join(" ").replace(/\s+([,.!?])/g, "$1");
      const start = s.start ?? s.Start ?? (words[0] && (words[0].start ?? words[0].Start));
      const dur = s.duration ?? s.Duration;
      const seg = { start: start !== undefined ? round(Number(start)) : null, end: dur !== undefined && start !== undefined ? round(Number(start) + Number(dur)) : undefined, speaker: s.speaker ?? s.Speaker, text };
      if (args.words) seg.words = words.map((w) => {
        const ws = Number(w.start ?? w.Start), wd = Number(w.duration ?? w.Duration);
        return { text: w.text ?? w.Text ?? "", start: Number.isFinite(ws) ? round(ws) : null, end: Number.isFinite(ws) && Number.isFinite(wd) ? round(ws + wd) : null };
      });
      return seg;
    });
    const offset = args.offset || 0, limit = args.limit || 200;
    return { itemId: args.itemId, hasTranscript: true, language: data.language, total: segs.length, nextOffset: offset + limit < segs.length ? offset + limit : undefined, segments: segs.slice(offset, offset + limit), keys: segs.length ? undefined : Object.keys(data).slice(0, 20) };
  },
});

// ============================================================ organizing, interchange, media
// Bins, track mute, marker edits, sub-sequences, XMP metadata, FCP XML / OTIO / AAF export,
// relink and proxies. All through the official UXP API; each write is read back.

async function binByRef(p, ref) {
  const root = await p.getRootItem();
  if (ref === undefined || ref === null || ref === "" || ref === "/") return root;
  const types = C.ProjectItemType || {};
  // By id
  let hit = null;
  await walkItems(root, (it) => { if (it.getId() === ref && it.type === types.BIN) { hit = it; return false; } });
  if (hit) return ppro.FolderItem.cast(hit);
  // By path "/A/B" or a plain name at the top level
  let folder = root;
  for (const part of String(ref).split("/").filter(Boolean)) {
    const kids = await folder.getItems();
    const matches = kids.filter((k) => k.type === types.BIN && k.name === part);
    if (!matches.length) throw fail("No bin \"" + ref + "\".", "Give a bin id from pr_project_overview, or a path like /Footage/Day 1.");
    if (matches.length > 1) throw fail("More than one bin is named \"" + part + "\" there.", "Pass the bin's id from pr_project_overview instead of its path.");
    const next = matches[0];
    folder = ppro.FolderItem.cast(next);
  }
  return folder;
}

// The bin (FolderItem) that holds an item; move/remove actions are created on it.
async function parentFolderOf(p, id) {
  const types = C.ProjectItemType || {};
  async function walk(folder) {
    for (const it of await folder.getItems()) {
      if (it.getId() === id) return folder;
      if (it.type === types.BIN) { const r = await walk(ppro.FolderItem.cast(it)); if (r) return r; }
    }
    return null;
  }
  return walk(await p.getRootItem());
}

async function parentPathOf(p, id) {
  const types = C.ProjectItemType || {};
  let found = null;
  async function walk(folder, path) {
    for (const it of await folder.getItems()) {
      if (it.getId() === id) { found = path || "/"; return true; }
      if (it.type === types.BIN) { const sub = ppro.FolderItem.cast(it); if (await walk(sub, (path || "") + "/" + it.name)) return true; }
    }
    return false;
  }
  await walk(await p.getRootItem(), "");
  return found;
}

function xmpField(xmp, key) {
  const esc = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  let m = new RegExp("<" + esc + "(?:\\s[^>]*)?>([\\s\\S]*?)</" + esc + ">").exec(xmp);
  if (m) {
    const li = /<rdf:li[^>]*>([\s\S]*?)<\/rdf:li>/.exec(m[1]);
    return xmlDecode((li ? li[1] : m[1]).trim());
  }
  m = new RegExp("\\s" + esc + "=\"([^\"]*)\"").exec(xmp);
  return m ? xmlDecode(m[1]) : null;
}
function xmlEncode(v) { return String(v).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;"); }
function xmlDecode(v) { return String(v).replace(/&quot;/g, "\"").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&"); }

// Standard XMP namespaces, so a field can be added to items whose XMP does not declare them yet.
const XMP_NS = {
  dc: "http://purl.org/dc/elements/1.1/",
  xmp: "http://ns.adobe.com/xap/1.0/",
  xmpDM: "http://ns.adobe.com/xmp/1.0/DynamicMedia/",
  xmpRights: "http://ns.adobe.com/xap/1.0/rights/",
  photoshop: "http://ns.adobe.com/photoshop/1.0/",
  Iptc4xmpCore: "http://iptc.org/std/Iptc4xmpCore/1.0/xmlns/",
};
// Fields XMP stores as language alternatives (rdf:Alt with an x-default entry).
const XMP_LANG_ALT = ["dc:title", "dc:description", "dc:rights", "xmpRights:UsageTerms"];

// Set one prefixed field ("dc:description", "xmpDM:logComment") in an XMP packet.
// Returns the new packet, or null when the prefix is unknown and not declared in it.
function xmpSet(xmp, key, value) {
  const esc = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const v = xmlEncode(value);
  const el = new RegExp("(<" + esc + "(?:\\s[^>]*)?>)([\\s\\S]*?)(</" + esc + ">)");
  const m = el.exec(xmp);
  if (m) {
    const inner = /<rdf:li([^>]*)>[\s\S]*?<\/rdf:li>/.test(m[2]) ? m[2].replace(/(<rdf:li[^>]*>)[\s\S]*?(<\/rdf:li>)/, "$1" + v + "$2") : v;
    return xmp.replace(el, "$1" + inner + "$3");
  }
  const attr = new RegExp("(\\s" + esc + "=\")[^\"]*(\")");
  if (attr.test(xmp)) return xmp.replace(attr, "$1" + v + "$2");
  const prefix = key.split(":")[0];
  const declared = new RegExp("xmlns:" + prefix + "=\"").test(xmp);
  if (!declared && !XMP_NS[prefix]) return null;
  // Use the rdf:Description that declares the prefix, else the first one.
  const descRe = declared ? new RegExp("<rdf:Description\\b[^>]*xmlns:" + prefix + "=\"[^\"]*\"[^>]*?/?>") : /<rdf:Description\b[^>]*?\/?>/;
  const dm = descRe.exec(xmp);
  if (!dm) return null;
  let tag = dm[0];
  const selfClosing = /\/>$/.test(tag);
  if (!declared) tag = tag.replace(/^<rdf:Description\b/, "<rdf:Description xmlns:" + prefix + "=\"" + XMP_NS[prefix] + "\"");
  if (XMP_LANG_ALT.includes(key)) {
    const child = "<" + key + "><rdf:Alt><rdf:li xml:lang=\"x-default\">" + v + "</rdf:li></rdf:Alt></" + key + ">";
    const open = selfClosing ? tag.replace(/\s*\/>$/, ">") : tag;
    return xmp.slice(0, dm.index) + open + child + (selfClosing ? "</rdf:Description>" : "") + xmp.slice(dm.index + dm[0].length);
  }
  tag = tag.replace(/(\s*\/?>)$/, " " + key + "=\"" + v + "\"$1");
  return xmp.slice(0, dm.index) + tag + xmp.slice(dm.index + dm[0].length);
}

Object.assign(COMMANDS, {
  async bins(args) {
    const p = await project();
    const out = { applied: [], failed: [] };
    if (args.op === "create") {
      const parent = await binByRef(p, args.parent);
      const before = new Set((await parent.getItems()).map((i) => i.getId()));
      transact(p, "Create bin", (ca) => ca.addAction(parent.createBinAction(args.name, !!args.makeUnique)));
      const created = (await parent.getItems()).filter((i) => !before.has(i.getId()));
      if (!created.length) throw fail("Premiere did not create the bin.", "A bin with that name may already exist there; pass makeUnique: true.");
      out.applied.push({ op: "create", id: created[0].getId(), name: created[0].name, parent: await parentPathOf(p, created[0].getId()) });
      return out;
    }
    if (args.op === "rename") {
      const [item] = await itemsById(p, [args.itemId]);
      transact(p, "Rename item", (ca) => ca.addAction(item.createSetNameAction(args.name)));
      const [after] = await itemsById(p, [args.itemId]);
      (after.name === args.name ? out.applied : out.failed).push({ op: "rename", id: args.itemId, name: after.name, requested: args.name });
      return out;
    }
    if (args.op === "move") {
      const target = await binByRef(p, args.bin);
      const items = await itemsById(p, args.itemIds || []);
      const parents = [];
      for (const it of items) parents.push(await parentFolderOf(p, it.getId()));
      transact(p, "Move items", (ca) => { items.forEach((it, i) => ca.addAction((parents[i] || target).createMoveItemAction(it, target))); });
      const targetIds = new Set((await target.getItems()).map((i) => i.getId()));
      for (const it of items) (targetIds.has(it.getId()) ? out.applied : out.failed).push({ op: "move", id: it.getId(), name: it.name, bin: await parentPathOf(p, it.getId()) });
      return out;
    }
    if (args.op === "delete") {
      const items = await itemsById(p, args.itemIds || []);
      const root = await p.getRootItem();
      // createRemoveItemAction lives on the item's parent bin.
      const parents = [];
      for (const it of items) parents.push(await parentFolderOf(p, it.getId()));
      transact(p, "Remove items", (ca) => { items.forEach((it, i) => ca.addAction((parents[i] || root).createRemoveItemAction(it))); });
      const still = new Set();
      await walkItems(root, (it) => { still.add(it.getId()); });
      for (const it of items) (still.has(it.getId()) ? out.failed : out.applied).push({ op: "delete", id: it.getId(), name: it.name });
      return out;
    }
    throw fail("Unknown op \"" + args.op + "\".");
  },

  async tracks(args) {
    const p = await project();
    const { seq } = await findSequence(p, args.sequence);
    const out = { applied: [], failed: [] };
    for (const ref of args.tracks || []) {
      const t = parseTrack(ref);
      const tr = await trackOf(seq, t);
      if (args.mute !== undefined) {
        await tr.setMute(!!args.mute);
        const now = await safe(() => tr.isMuted(), null);
        (now === !!args.mute ? out.applied : out.failed).push({ track: t.label, muted: now });
      }
      if (args.name !== undefined) {
        transact(p, "Rename track", (ca) => ca.addAction(tr.createSetNameAction(args.name)));
        const again = await trackOf(seq, t);
        (again.name === args.name ? out.applied : out.failed).push({ track: t.label, name: again.name, requested: args.name });
      }
    }
    return out;
  },

  async editMarkers(args) {
    const p = await project();
    const { seq } = await findSequence(p, args.sequence);
    const g = await grid(seq);
    const markers = await ppro.Markers.getMarkers(seq);
    const types = { comment: ppro.Marker.MARKER_TYPE_COMMENT, chapter: ppro.Marker.MARKER_TYPE_CHAPTER, weblink: ppro.Marker.MARKER_TYPE_WEBLINK, segmentation: ppro.Marker.MARKER_TYPE_SEGMENTATION };
    const out = { applied: [], failed: [] };
    for (const e of args.edits || []) {
      const at = (t) => markers.getMarkers().find((mk) => framesEqual(g, secs(mk.getStart()), tick(g, t).seconds));
      const mk = at(e.time);
      if (!mk) { out.failed.push({ time: e.time, problem: "no marker at this time" }); continue; }
      transact(p, "Edit marker", (ca) => {
        if (e.name !== undefined) ca.addAction(mk.createSetNameAction(e.name));
        if (e.comment !== undefined) ca.addAction(mk.createSetCommentsAction(e.comment));
        if (e.color !== undefined) ca.addAction(mk.createSetColorByIndexAction(e.color));
        if (e.duration !== undefined) ca.addAction(mk.createSetDurationAction(ppro.TickTime.createWithSeconds(e.duration)));
        if (e.type !== undefined) ca.addAction(mk.createSetTypeAction(types[e.type]));
        if (e.moveTo !== undefined) ca.addAction(markers.createMoveMarkerAction(mk, tick(g, e.moveTo)));
      });
      const now = at(e.moveTo !== undefined ? e.moveTo : e.time);
      if (!now) { out.failed.push({ time: e.time, problem: "marker not found after the edit" }); continue; }
      const got = { name: safe0(() => now.getName()), comment: safe0(() => now.getComments()), color: safe0(() => now.getColorIndex()), duration: secs(safe0(() => now.getDuration())), type: safe0(() => now.getType()) };
      const bad = [];
      if (e.name !== undefined && got.name !== e.name) bad.push("name");
      if (e.comment !== undefined && got.comment !== e.comment) bad.push("comment");
      if (e.color !== undefined && got.color !== e.color) bad.push("color");
      if (e.duration !== undefined && !framesEqual(g, got.duration, e.duration)) bad.push("duration");
      if (e.type !== undefined && got.type !== types[e.type]) bad.push("type");
      (bad.length ? out.failed : out.applied).push({ time: e.moveTo !== undefined ? e.moveTo : e.time, ...got, ...(bad.length ? { mismatched: bad } : {}) });
    }
    return out;
  },

  async subsequence(args) {
    const p = await project();
    const { seq, active } = await findSequence(p, args.sequence);
    if (args.inPoint !== undefined && args.outPoint !== undefined) {
      if (args.outPoint <= args.inPoint) throw fail("outPoint must be after inPoint.");
      const g = await grid(seq);
      transact(p, "Set in/out", (ca) => { ca.addAction(seq.createSetInPointAction(tick(g, args.inPoint))); ca.addAction(seq.createSetOutPointAction(tick(g, args.outPoint))); });
    }
    const inPt = mark(await safe(() => seq.getInPoint(), null)), outPt = mark(await safe(() => seq.getOutPoint(), null));
    if (inPt === null || outPt === null) throw fail("The sequence has no in and out points.", "Pass inPoint and outPoint (seconds).");
    const before = new Set((await p.getSequences()).map((s) => s.guid.toString()));
    const sub = await seq.createSubsequence(args.ignoreTrackTargeting !== false);
    const created = sub || (await p.getSequences()).find((s) => !before.has(s.guid.toString()));
    if (!created) throw fail("Premiere did not create a sub-sequence.");
    const failed = [];
    if (args.name) {
      // A sequence is renamed through its project item.
      try {
        const item = await created.getProjectItem();
        transact(p, "Rename sequence", (ca) => ca.addAction(item.createSetNameAction(args.name)));
      } catch (e) { failed.push({ field: "name", requested: args.name, problem: String((e && e.message) || e) }); }
    }
    const now = (await p.getSequences()).find((s) => s.guid.toString() === created.guid.toString()) || created;
    if (args.name && !failed.length && now.name !== args.name) failed.push({ field: "name", requested: args.name, actual: now.name });
    return { applied: [{ id: now.guid.toString(), name: now.name, duration: secs(await safe(() => now.getEndTime(), null)), from: { id: seq.guid.toString(), name: seq.name, inPoint: inPt, outPoint: outPt }, usedActiveSequence: active || undefined }], failed };
  },

  async metadata(args) {
    const p = await project();
    const [item] = await itemsById(p, [args.itemId]);
    const read = () => ppro.Metadata.getXMPMetadata(item);
    let xmp = String(await read());
    if (!args.set) {
      const out = { itemId: args.itemId, name: item.name };
      if (args.fields) { out.fields = {}; for (const f of args.fields) out.fields[f] = xmpField(xmp, f); }
      else out.xmp = xmp.length > 20000 ? xmp.slice(0, 20000) + "…" : xmp;
      return out;
    }
    const out = { applied: [], failed: [] };
    let next = xmp;
    for (const key of Object.keys(args.set)) {
      const r = xmpSet(next, key, args.set[key]);
      if (r === null) out.failed.push({ field: key, problem: "its namespace (" + key.split(":")[0] + ") is not declared in this item's XMP" });
      else next = r;
    }
    if (next !== xmp) transact(p, "Set metadata", (ca) => ca.addAction(ppro.Metadata.createSetXMPMetadataAction(item, next)));
    xmp = String(await read());
    for (const key of Object.keys(args.set)) {
      if (out.failed.some((f) => f.field === key)) continue;
      const got = xmpField(xmp, key);
      (got === String(args.set[key]) ? out.applied : out.failed).push({ field: key, value: got, ...(got === String(args.set[key]) ? {} : { requested: args.set[key] }) });
    }
    return out;
  },

  async exportInterchange(args) {
    const p = await project();
    const { seq, active } = await findSequence(p, args.sequence);
    const PC = ppro.ProjectConverter;
    if (!PC) throw fail("This Premiere version has no interchange export in its plugin API.", "Update Premiere Pro (FCP XML and OTIO need 25.x or newer, AAF 26.3).");
    let okay;
    if (args.format === "fcpxml") okay = await PC.exportAsFinalCutProXML(seq, args.path, true);
    else if (args.format === "otio") okay = await PC.exportAsOpenTimelineIO(seq, args.path, true);
    else {
      if (typeof PC.exportAAF !== "function") throw fail("AAF export needs Premiere Pro 26.3 or newer.");
      let opts;
      try { opts = new ppro.AAFExportOptions(); if (args.handleFrames !== undefined) opts = opts.setHandleFrames(args.handleFrames); if (args.embedAudio !== undefined) opts = opts.setEmbedAudio(args.embedAudio); } catch (e) { opts = undefined; }
      okay = await PC.exportAAF(seq, args.path, opts);
    }
    if (!okay) throw fail("Premiere could not export " + args.format + ".", "Check that the folder exists and the file is not open elsewhere.");
    return { sequence: { id: seq.guid.toString(), name: seq.name }, usedActiveSequence: active || undefined, format: args.format, path: args.path };
  },

  async media(args) {
    const p = await project();
    const [item] = await itemsById(p, [args.itemId]);
    const clip = ppro.ClipProjectItem.cast(item);
    if (!clip) throw fail("That project item is not a clip.");
    const state = async () => ({
      itemId: args.itemId, name: item.name,
      path: cleanPath(await safe(() => clip.getMediaFilePath(), null)),
      offline: await safe(() => clip.isOffline(), null),
      proxy: (await safe(() => clip.hasProxy(), false)) ? cleanPath(await safe(() => clip.getProxyPath(), null)) : null,
    });
    const before = await state();
    if (args.op === "info") return before;
    const out = { before, applied: [], failed: [] };
    if (args.op === "relink") {
      if (!(await safe(() => clip.canChangeMediaPath(), true))) throw fail("Premiere can't change the media path of this item.", "Sequences, graphics and synthetic media can't be relinked.");
      const okay = await clip.changeMediaFilePath(args.path, !!args.force);
      const after = await state();
      (okay && sameFile(after.path || "", args.path) ? out.applied : out.failed).push({ op: "relink", path: after.path, offline: after.offline, ...(okay ? {} : { problem: "Premiere refused it; pass force: true to skip its compatibility check" }) });
    } else if (args.op === "proxy") {
      if (!(await safe(() => clip.canProxy(), true))) throw fail("This item can't have a proxy.");
      const okay = await clip.attachProxy(args.path, !!args.hiRes);
      const after = await state();
      (okay && (args.hiRes || (after.proxy && sameFile(after.proxy, args.path))) ? out.applied : out.failed).push({ op: args.hiRes ? "attachHiRes" : "attachProxy", proxy: after.proxy, path: after.path });
    } else if (args.op === "refresh") {
      const okay = await clip.refreshMedia();
      const after = await state();
      (okay ? out.applied : out.failed).push({ op: "refresh", offline: after.offline });
    } else throw fail("Unknown op \"" + args.op + "\".");
    out.note = "Relinking and proxies are not undoable in Premiere. The previous path is in `before`.";
    return out;
  },
});

// ============================================================ audio-driven edits
// The server finds the ranges (silence, transcript words, ...); these commands build the result
// in a NEW sequence, so the original edit is never touched.

async function newSequenceId(p, before) {
  return (await p.getSequences()).find((s) => !before.has(s.guid.toString())) || null;
}

async function renameSequence(p, seq, name) {
  const item = await seq.getProjectItem();
  transact(p, "Rename sequence", (ca) => ca.addAction(item.createSetNameAction(name)));
}

async function allClipItems(seq) {
  const out = [];
  for (const kind of ["video", "audio"]) {
    const n = kind === "video" ? await seq.getVideoTrackCount() : await seq.getAudioTrackCount();
    for (let i = 0; i < n; i++) for (const it of await clipsOn(seq, { kind, index: i, label: (kind === "video" ? "V" : "A") + (i + 1) })) out.push(it);
  }
  return out;
}

Object.assign(COMMANDS, {
  // Copy the kept ranges of a clip (source seconds) or of a sequence (timeline seconds, placed as
  // nested pieces) one after another into a new sequence with matching settings.
  async assembleRanges(args) {
    const p = await project();
    let item, from;
    if (args.itemId) {
      item = await projectItemFor(p, args.itemId);
      from = { itemId: args.itemId, name: item.name };
    } else {
      const { seq, active } = await findSequence(p, args.sequence);
      item = await seq.getProjectItem();
      from = { sequence: { id: seq.guid.toString(), name: seq.name }, usedActiveSequence: active || undefined };
    }
    const clip = ppro.ClipProjectItem.cast(item);
    if (!clip) throw fail("That project item is not a clip or sequence.");
    if (!args.ranges || !args.ranges.length) throw fail("Nothing to keep.");
    const MT = C.MediaType || {};
    const oldIn = await safe(() => clip.getInPoint(MT.VIDEO), null), oldOut = await safe(() => clip.getOutPoint(MT.VIDEO), null);
    const before = new Set((await p.getSequences()).map((s) => s.guid.toString()));
    await p.createSequenceFromMedia(args.name, [clip]);
    const made = await newSequenceId(p, before);
    if (!made) throw fail("Premiere did not create the sequence.");
    if (made.name !== args.name) await safe(() => renameSequence(p, made, args.name), null);
    const g = await grid(made);
    const editor = ppro.SequenceEditor.getEditor(made);
    // createSequenceFromMedia places the whole clip: take it out again.
    const placed0 = await allClipItems(made);
    if (placed0.length) {
      transact(p, "Clear new sequence", (ca) => {
        ppro.TrackItemSelection.createEmptySelection((sel) => {
          for (const it of placed0) sel.addItem(it, true);
          ca.addAction(editor.createRemoveItemsAction(sel, false, C.MediaType ? C.MediaType.ANY : 0, false));
        });
      });
    }
    const failed = [];
    let at = 0;
    const expected = [];
    try {
      for (const r of args.ranges) {
        // Snap both ends first: the piece is then a whole number of frames, so pieces meet exactly.
        const from = tick(g, r.start), to = tick(g, r.end);
        const len = to.seconds - from.seconds;
        if (len < 0.5 / g.fps) continue;
        const t = tick(g, at);
        try {
          // The source in/out must be set before the overwrite action is made.
          transact(p, "Set source range", (ca) => ca.addAction(clip.createSetInOutPointsAction(from, to)));
          transact(p, "Place range", (ca) => ca.addAction(editor.createOverwriteItemAction(item, t, 0, 0)));
          expected.push({ start: round(t.seconds), source: r });
          at = t.seconds + len;
        } catch (e) { failed.push({ range: r, problem: String((e && e.message) || e) }); }
      }
    } finally {
      // Put the source's own in/out back.
      await safe(async () => transact(p, "Restore source in/out", (ca) => ca.addAction(oldIn && oldOut ? clip.createSetInOutPointsAction(oldIn, oldOut) : clip.createClearInOutPointsAction())), null);
    }
    // Read back the main track the pieces went to.
    const hasVideo = (await made.getVideoTrackCount()) > 0 && (await clipsOn(made, { kind: "video", index: 0, label: "V1" })).length > 0;
    const label = hasVideo ? "V1" : "A1";
    const got = [];
    for (const it of await clipsOn(made, parseTrack(label))) got.push(await describeClip(it, label));
    const mism = [];
    expected.forEach((e, i) => {
      const c = got.find((x) => framesEqual(g, x.start, e.start));
      if (!c) { mism.push({ range: e.source, problem: "no clip at " + e.start + "s" }); return; }
      if (!framesEqual(g, c.inPoint, e.source.start) || Math.abs((c.end - c.start) - (e.source.end - e.source.start)) > 1.5 / g.fps) {
        mism.push({ range: e.source, actual: { start: c.start, end: c.end, inPoint: c.inPoint, outPoint: c.outPoint } });
      }
      const next = expected[i + 1];
      if (next && !framesEqual(g, c.end, next.start)) mism.push({ range: e.source, problem: "gap or overlap: ends at " + c.end + "s, the next piece starts at " + next.start + "s" });
    });
    await safe(() => p.openSequence(made), false);
    return {
      sequence: { id: made.guid.toString(), name: made.name },
      from,
      pieces: expected.length,
      duration: round(at),
      applied: expected.length ? [{ placed: expected.length, track: label }] : [],
      failed,
      mismatches: mism,
      clips: got.slice(0, 50),
    };
  },

  // Duplicate a sequence, optionally with a new frame size (for vertical or square versions).
  async cloneSequence(args) {
    const p = await project();
    const { seq, active } = await findSequence(p, args.sequence);
    const before = new Set((await p.getSequences()).map((s) => s.guid.toString()));
    transact(p, "Duplicate sequence", (ca) => ca.addAction(seq.createCloneAction()));
    const made = await newSequenceId(p, before);
    if (!made) throw fail("Premiere did not duplicate the sequence.");
    const failed = [];
    if (args.name) { try { await renameSequence(p, made, args.name); } catch (e) { failed.push({ field: "name", problem: String((e && e.message) || e) }); } }
    const sizeOf = async (s) => {
      const fs0 = await safe(() => s.getFrameSize(), null);
      if (fs0) return { width: fs0.width, height: fs0.height };
      const r = await (await s.getSettings()).getVideoFrameRect();
      return { width: r.width, height: r.height };
    };
    const from = await sizeOf(seq);
    if (args.width && args.height) {
      try {
        const st = await made.getSettings();
        const rect = await st.getVideoFrameRect();
        rect.width = args.width; rect.height = args.height;
        await st.setVideoFrameRect(rect);
        transact(p, "Frame size", (ca) => ca.addAction(made.createSetSettingsAction(st)));
      } catch (e) { failed.push({ field: "frameSize", problem: String((e && e.message) || e) }); }
    }
    const now = (await p.getSequences()).find((s) => s.guid.toString() === made.guid.toString()) || made;
    const size = await sizeOf(now);
    if (args.width && args.height && (size.width !== args.width || size.height !== args.height) && !failed.some((f) => f.field === "frameSize")) failed.push({ field: "frameSize", requested: { width: args.width, height: args.height }, actual: size });
    await safe(() => p.openSequence(now), false);
    return { sequence: { id: now.guid.toString(), name: now.name, ...size }, from: { id: seq.guid.toString(), name: seq.name, ...from, usedActiveSequence: active || undefined }, applied: [{ duplicated: true }], failed };
  },
});

COMMANDS.installUpdate = installUpdate;

function safe0(fn) { try { return fn(); } catch (e) { return null; } }

// --------------------------------------------------------------- start
const { entrypoints } = uxp;
entrypoints.setup({
  panels: {
    adobeMcpPanel: {
      show() { $("ver").textContent = "Plugin " + PLUGIN_VERSION + " · Premiere " + (hostVersion() || "?"); wireButtons(); },
    },
  },
});
setStatus("Connecting…", false);
connect();
