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
