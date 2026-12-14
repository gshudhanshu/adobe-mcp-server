// Adobe MCP: Premiere Pro UXP plugin.
// Connects to the adobe-mcp-server hub on 127.0.0.1 (UXP plugins can only be WebSocket
// clients) and runs commands with the premierepro API. Every read uses explicit ids where
// possible; anything that falls back to the active sequence says so in its result.

const ppro = require("premierepro");
const uxp = require("uxp");

const PLUGIN_VERSION = "0.2.0";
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
  if (msg.type !== "call") return;
  // One command at a time: Premiere state (playhead, selection, active sequence) is shared.
  queue = queue.then(() => run(msg)).catch(() => {});
}

async function run(msg) {
  const fn = COMMANDS[msg.cmd];
  const t0 = Date.now();
  send({ type: "started", id: msg.id });
  try {
    if (!fn) throw fail("Unknown command \"" + msg.cmd + "\".", "Update the Adobe MCP plugin (adobe-mcp-server install premiere).");
    const result = await fn(msg.args || {});
    send({ type: "result", id: msg.id, ok: true, result: result === undefined ? null : result });
    log(msg.cmd + " ok (" + (Date.now() - t0) + " ms)");
  } catch (e) {
    send({ type: "result", id: msg.id, ok: false, error: { message: String((e && e.message) || e), hint: e && e.hint } });
    log(msg.cmd + " failed: " + String((e && e.message) || e));
  }
  $("count").textContent = String(++count);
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
        for (const it of items) {
          seen++;
          if (seen <= offset) continue;
          if (out.clips.length >= limit) { more = true; continue; }
          const c = {
            track: (kind === "video" ? "V" : "A") + (i + 1),
            name: await safe(() => it.getName(), null),
            start: secs(await safe(() => it.getStartTime(), null)),
            end: secs(await safe(() => it.getEndTime(), null)),
            inPoint: secs(await safe(() => it.getInPoint(), null)),
            outPoint: secs(await safe(() => it.getOutPoint(), null)),
          };
          if (await safe(() => it.isDisabled(), false)) c.disabled = true;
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
    const p = args.create ? await ppro.Project.createProject(args.path) : await ppro.Project.open(args.path);
    if (!p) throw fail("Premiere did not open " + args.path + ".", args.create ? "Check that the folder exists and the file does not." : "Check the path. Projects from a newer Premiere can't be opened.");
    const active = await ppro.Project.getActiveProject();
    const out = { project: { name: p.name, path: cleanPath(p.path) }, created: !!args.create };
    if (!active || !sameFile(active.path, p.path)) out.mismatches = [{ problem: "The project opened but is not the active project." }];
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
    if (made.name !== args.name) (out.mismatches = out.mismatches || []).push({ problem: "Named \"" + made.name + "\" instead of \"" + args.name + "\"." });
    return out;
  },
});

function safe0(fn) { try { return fn(); } catch (e) { return null; } }

// --------------------------------------------------------------- start
const { entrypoints } = uxp;
entrypoints.setup({
  panels: {
    adobeMcpPanel: {
      show() { $("ver").textContent = "Plugin " + PLUGIN_VERSION + " · Premiere " + (hostVersion() || "?"); },
    },
  },
});
setStatus("Connecting…", false);
connect();
