import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { absPath, DESTRUCTIVE, READ, registerAppTools, WRITE } from "../../core/app-tools.js";
import { shrinkImage } from "../../core/image.js";
import { handle, ok, receipt } from "../../core/respond.js";
import { appDirs } from "../../core/paths.js";
import { AN_WINDOWS, AnimateBridge, animateHost, runnerState } from "./bridge.js";
import { EASE_NAMES, easeSpec } from "./ease.js";
import { runnerInstalled } from "./install.js";
import { changeProfile, compilerReport, flaComplete, makeVideo, profileSettings, writtenSince, type PlacedSound } from "./output.js";
import { color, pathOf, prepareShape, type ShapeInput } from "./shapes.js";

/** One black pixel: Animate places a bitmap without the clipboard by importing this and swapping it. */
const PIXEL = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGD4DwABBAEAX+XDSwAAAABJRU5ErkJggg==";

const int = () => z.number().int().min(1);
// What doc, scene, symbol, layer and frame mean is said once, in the server instructions and an_timeline.
const doc = z.string().optional();
const at = { doc, scene: z.union([z.string(), int()]).optional(), symbol: z.string().optional() };
const layer = z.union([z.string(), int()]);
const frame = int().optional();
// A list of fixed length says the same as a tuple in fewer words.
const pt = z.array(z.number()).length(2) as unknown as z.ZodType<[number, number]>;
const item = z.union([z.string(), int()]);
const items = z.union([z.array(item).min(1).max(200), z.literal("all")]).describe('Ids or instance names, or "all" on the layer.');
const ease = z.union([z.string(), z.number(), z.array(z.number()).length(4) as unknown as z.ZodType<[number, number, number, number]>]);
const easeHelp = `Name (${EASE_NAMES.filter((n) => /^(ease|back|bounce|elastic|expo)/.test(n)).join(", ")}, sine/quad/cubic/quart/circ + In/Out/InOut), -100 (slow start) to 100 (slow end), or [x1,y1,x2,y2].`;
// The full rules, checked by fixPaint; the tool list carries only a short description of them.
const paint = z.union([z.string(), z.object({ type: z.enum(["linear", "radial"]), colors: z.array(z.string()).min(2).max(15), stops: z.array(z.number()).optional(), angle: z.number().optional() }).strict(), z.object({ bitmap: z.string() }).strict()]);
const stroke = z.union([z.string(), z.object({ color: z.string(), width: z.number().optional(), style: z.enum(["solid", "dashed", "dotted", "hairline"]).optional(), dash: pt.optional(), cap: z.enum(["round", "none", "square"]).optional(), join: z.enum(["round", "miter", "bevel"]).optional() }).strict()]);
const FILL = "#rrggbb, none, {type: linear|radial, colors, stops (0-100), angle} or {bitmap: library name}", STROKE = "#rrggbb or {color, width, style: solid|dashed|dotted|hairline, dash: [on, off], cap, join}";
const loose = z.union([z.string(), z.record(z.unknown())]);
const symbolType = z.enum(["movie clip", "graphic", "button"]);
const registration = z.enum(["top left", "top center", "top right", "center left", "center", "center right", "bottom left", "bottom center", "bottom right"]);
const toSymbol = z.object({ name: z.string(), type: symbolType.optional(), registration: registration.optional(), instanceName: z.string().optional() }).optional().describe("Turn the result into one library symbol (registration: center).");
const size = z.union([z.number(), pt]);
const look = {
  x: z.number().optional(), y: z.number().optional(), scale: size.optional().describe("Percent."), rotation: z.number().optional(), skew: pt.optional(),
  alpha: z.number().min(0).max(100).optional(), brightness: z.number().min(-100).max(100).optional(), tint: z.object({ color: z.string(), amount: z.number().optional() }).nullable().optional(),
  filters: z.array(z.record(z.unknown())).optional(),
};
const text = {
  font: z.string().optional(), size: z.number().positive().optional(), color: z.string().optional(), bold: z.boolean().optional(), italic: z.boolean().optional(), align: z.enum(["left", "center", "right", "justify"]).optional(),
  lineSpacing: z.number().optional(), letterSpacing: z.number().optional(), textWidth: z.number().positive().optional().describe("Wrap at this width."), textType: z.enum(["static", "dynamic", "input"]).optional(), url: z.string().optional(),
};

type Args = Record<string, unknown>;

function checkPaint(k: "fill" | "stroke", p: unknown): unknown {
  const r = (k === "fill" ? paint : stroke).safeParse(p);
  if (!r.success) throw new Error(`This ${k} is not understood. Use ${k === "fill" ? FILL : STROKE}.`);
  return fixPaint(r.data);
}
function fixPaint(p: unknown): unknown {
  if (typeof p === "string") return color(p);
  if (p && typeof p === "object" && "colors" in p) { const g = p as { colors: string[]; stops?: number[] }; if (g.stops && g.stops.length !== g.colors.length) throw new Error("Pass one stop for each colour."); return { ...g, colors: g.colors.map(color) }; }
  if (p && typeof p === "object" && "color" in p) return { ...p, color: color((p as { color: string }).color) };
  return p;
}
/** Colours, easing and filters in the form the JSFL side wants. */
function fix<T extends Args>(o: T): T {
  const out: Args = { ...o };
  for (const k of ["fill", "stroke"] as const) if (out[k] !== undefined) out[k] = checkPaint(k, out[k]);
  for (const k of ["color", "tint"]) if (out[k] !== undefined && out[k] !== null) out[k] = fixPaint(out[k]);
  if (out.ease !== undefined) out.ease = easeSpec(out.ease as never);
  if (Array.isArray(out.filters)) out.filters = out.filters.map((f: Args) => { if (typeof f.type !== "string") throw new Error("A filter needs a type: blur, dropShadow, glow, bevel or adjustColor."); return fixPaint(f); });
  return out as T;
}
function sorted<T extends { frame: number }>(keys: T[]): T[] {
  const l = keys.map((k) => fix(k as unknown as Args) as unknown as T).sort((a, b) => a.frame - b.frame);
  l.forEach((k, i) => { if (i && k.frame === l[i - 1].frame) throw new Error(`Two keyframes are at frame ${k.frame}.`); });
  return l;
}

export function registerAnimateTools(server: McpServer, bridge = new AnimateBridge()) {
  const dirs = appDirs("animate");
  const go = async (a: Args) => {
    if (a.doc === undefined) return;
    // Animate changes the document in front only after a script has ended.
    const r = await bridge.call<{ changed: boolean }>("activate", { doc: a.doc });
    if (r.changed) await bridge.call("activate", { doc: a.doc });
  };
  const read = async (op: string, a: Args) => { await go(a); return ok(await bridge.call(op, a)); };
  const write = async (op: string, a: Args, timeoutMs = 60_000) => { await go(a); return receipt(await bridge.call(op, a, { write: true, timeoutMs })); };
  const blank = () => {
    const f = path.join(dirs.root, "adobe-mcp-pixel.png");
    if (!fs.existsSync(f)) fs.writeFileSync(f, Buffer.from(PIXEL, "base64"));
    return f;
  };

  registerAppTools(server, {
    prefix: "an", label: "Animate", windows: AN_WINDOWS, env: "AN_MCP_EXECUTABLE", host: animateHost, bridge, scriptOffEnv: "AN_MCP_DISABLE_SCRIPT",
    script: { language: "JSFL", tool: "run_jsfl" },
    scriptNote: "Frames and layers count from 0 in JSFL; there is no JSON object. For ActionScript components, 3D, motion object XML, swatches and metadata.",
    statusExtra: () => {
      const r = runnerState(dirs.root);
      if (r.alive) return { runner: { active: true, version: r.version } };
      return { runner: { active: false }, note: runnerInstalled() ? "The background runner is installed but not answering: restart Animate. Until then each command brings Animate to the front." : "Each command brings Animate to the front. To run them in the background: npx -y adobe-mcp-server@latest install animate, then restart Animate." };
    },
  });

  server.registerTool("an_document_info", {
    title: "Document info", description: "Size, frame rate, background, scenes with their length, library counts, publish profile and script language.",
    inputSchema: { doc }, annotations: READ,
  }, handle(async (a) => read("documentInfo", a)));

  server.registerTool("an_new_document", {
    title: "New document", description: "Create a document. canvas (HTML5, JavaScript) is the default; as3 (ActionScript) publishes SWF. Animate makes no AIR documents from scripts.",
    inputSchema: { type: z.enum(["canvas", "as3", "webgl", "webglStandard", "vr", "vr360"]).default("canvas"), width: int().optional(), height: int().optional(), fps: z.number().positive().max(120).optional(), background: z.string().optional() },
    annotations: WRITE,
  }, handle(async (a) => write("newDocument", { ...a, ...(a.background ? { background: color(a.background) } : {}) })));

  server.registerTool("an_open", { title: "Open a file", description: "Open a .fla or .xfl file.", inputSchema: { path: absPath }, annotations: WRITE }, handle(async (a) => write("open", a, 180_000)));

  server.registerTool("an_save", {
    title: "Save", description: "Save in place or to a .fla path; copy: true writes a copy and keeps working on the original. Checked on disk.",
    inputSchema: { doc, path: absPath.optional(), copy: z.boolean().default(false) }, annotations: DESTRUCTIVE,
  }, handle(async (a) => {
    if (a.path && !/\.fla$/i.test(a.path)) throw new Error("Use a path that ends in .fla.");
    if (a.path && !fs.existsSync(path.dirname(a.path))) throw new Error(`The folder ${path.dirname(a.path)} does not exist.`);
    if (a.copy && !a.path) throw new Error("copy needs a path.");
    await go(a);
    const r = await bridge.call<{ saved?: string; copy?: string; bytes: number; document?: string }>("save", a, { write: true, timeoutMs: 180_000 });
    const file = (r.copy ?? r.saved)!;
    for (let i = 0; i < 50 && !flaComplete(file); i++) await new Promise((d) => setTimeout(d, 100));
    if (!flaComplete(file)) throw new Error(`Animate did not finish writing ${file}.`);
    return receipt({ ...r, bytes: fs.statSync(file).size });
  }));

  server.registerTool("an_close", {
    title: "Close", description: "Close a document. Refuses when it may have unsaved changes unless discard is true.",
    inputSchema: { doc, discard: z.boolean().default(false) }, annotations: DESTRUCTIVE,
  }, handle(async (a) => write("close", a)));

  server.registerTool("an_set_document", {
    title: "Document settings", description: "Change stage size, frame rate, background or the ActionScript document class.",
    inputSchema: { doc, width: int().optional(), height: int().optional(), fps: z.number().positive().max(120).optional(), background: z.string().optional(), documentClass: z.string().optional() }, annotations: WRITE,
  }, handle(async (a) => write("setDocument", { ...a, ...(a.background ? { background: color(a.background) } : {}) })));

  server.registerTool("an_scenes", {
    title: "Scenes", description: "List, add, rename, duplicate, delete, move or show scenes. Canvas documents have one scene only.",
    inputSchema: { doc, op: z.enum(["list", "add", "rename", "duplicate", "delete", "move", "show"]), scene: at.scene, name: z.string().optional(), to: int().optional() }, annotations: DESTRUCTIVE,
  }, handle(async (a) => (a.op === "list" ? read("scenes", a) : write("scenes", a))));

  server.registerTool("an_timeline", {
    title: "Read a timeline", description: "Layers with their keyframes: length, item count, tween, ease, label, sound and code. In every tool, scene (name or number) or symbol (library name) picks another timeline than the one on screen; layer is a name or a number from the top.",
    inputSchema: { ...at, layers: z.array(layer).optional(), from: int().optional(), to: int().optional(), offset: z.number().int().min(0).optional(), limit: int().max(200).optional() }, annotations: READ,
  }, handle(async (a) => read("timeline", a)));

  server.registerTool("an_layers", {
    title: "Layers",
    description: "add, set, remove, duplicate or move layers. parent puts a layer in a folder or under a mask or guide layer (null takes it out); rigParent makes it follow another layer from a frame on; depth is its z depth.",
    inputSchema: {
      ...at, op: z.enum(["add", "set", "remove", "duplicate", "move"]), layer: z.union([layer, z.array(layer)]).optional(), name: z.string().optional(), rename: z.string().optional(),
      type: z.enum(["normal", "folder", "mask", "guide"]).optional(), above: layer.optional(), below: layer.optional(), parent: layer.nullable().optional(), rigParent: layer.nullable().optional(), depth: z.number().optional(), frame: int().optional(),
      visible: z.boolean().optional(), locked: z.boolean().optional(), outline: z.boolean().optional(), color: z.string().optional(), withContents: z.boolean().optional().describe("Remove a folder with its layers."),
    },
    annotations: DESTRUCTIVE,
  }, handle(async (a) => write("layers", fix(a))));

  server.registerTool("an_frames", {
    title: "Frames",
    description: "length sets how many frames all layers (or one) have. keyframe, blankKeyframe, clearKeyframe at frames; insert (count), remove, reverse, copy and move (toFrame, toLayer) frames frame..to; label names a keyframe.",
    inputSchema: {
      ...at, op: z.enum(["length", "keyframe", "blankKeyframe", "clearKeyframe", "insert", "remove", "copy", "move", "reverse", "label"]), layer: layer.optional(), frame, to: int().optional(), at: z.array(int()).max(500).optional(), count: int().max(16000).optional(),
      toLayer: layer.optional(), toFrame: int().optional(), label: z.string().optional(), labelType: z.enum(["name", "comment", "anchor"]).optional(), trim: z.boolean().optional().describe("length: false never shortens."), extendOthers: z.boolean().optional(),
    },
    annotations: DESTRUCTIVE,
  }, handle(async (a) => {
    if ((a.op === "length" || a.op === "insert") && a.count === undefined) throw new Error("Pass count.");
    if ((a.op === "copy" || a.op === "move") && a.toFrame === undefined) throw new Error("Pass toFrame.");
    return write("frames", a);
  }));

  server.registerTool("an_items", {
    title: "List items", description: "What is on the stage at a frame: id, kind, position, box [left, top, width, height], text, colours, effects. x, y is the registration point.",
    inputSchema: { ...at, layer: layer.optional(), frame, full: z.boolean().optional(), offset: z.number().int().min(0).optional(), limit: int().max(500).optional() }, annotations: READ,
  }, handle(async (a) => read("items", a)));

  server.registerTool("an_draw", {
    title: "Draw shapes",
    description: "Draw rectangles, ovals, polygons, stars, lines and SVG paths, many in one call, later ones in front. They stay separate objects unless merge is true.",
    inputSchema: {
      ...at, layer: layer.optional(), newLayer: z.string().optional(), frame,
      shapes: z.array(z.object({
        type: z.enum(["rectangle", "oval", "polygon", "star", "line", "path"]), x: z.number().optional(), y: z.number().optional(), width: z.number().positive().optional(), height: z.number().positive().optional(), center: pt.optional(),
        radius: z.number().min(0).optional().describe("Corner radius of a rectangle, else the size."), innerRadius: z.number().positive().optional(), sides: int().min(3).max(100).optional(), points: z.array(pt).optional(), closed: z.boolean().optional(), from: pt.optional(), to: pt.optional(),
        d: z.string().optional().describe("SVG path data, moved by x, y and scaled by scale."), scale: z.number().positive().optional(), fill: loose.optional().describe(FILL), stroke: loose.optional().describe(STROKE), strokeWidth: z.number().positive().optional(), rotation: z.number().optional(), merge: z.boolean().optional(), primitive: z.boolean().optional().describe("Rectangle or oval that keeps editable corners."),
      })).min(1).max(300),
      toSymbol, group: z.boolean().optional(),
    },
    annotations: WRITE,
  }, handle(async (a) => write("draw", { ...a, shapes: a.shapes.map((s, i) => fix(prepareShape(s as ShapeInput, i))) }, 120_000)));

  server.registerTool("an_add_text", {
    title: "Add text", description: "Add text. x, y is its top left, or the top centre or right with anchor. Give it a name to change it from code.",
    inputSchema: { ...at, layer: layer.optional(), newLayer: z.string().optional(), frame, text: z.string().min(1), x: z.number(), y: z.number(), anchor: z.enum(["left", "center", "right"]).optional(), ...text, name: z.string().optional(), toSymbol }, annotations: WRITE,
  }, handle(async (a) => write("addText", fix(a))));

  server.registerTool("an_set_item", {
    title: "Change items",
    description: "Move, resize, recolour or retouch items on a keyframe; every value is read back. Alpha, tint, brightness and blend need symbols; filters need text or a symbol whose symbolType is movie clip or button.",
    inputSchema: {
      ...at, layer: layer.optional(), frame, items,
      set: z.object({
        ...look, left: z.number().optional(), top: z.number().optional(), width: z.number().positive().optional(), height: z.number().positive().optional(), pivot: pt.optional().describe("Transformation point, from the registration point."),
        name: z.string().optional(), blend: z.string().optional().describe("multiply, screen, add, overlay, ..."), visible: z.boolean().optional(), locked: z.boolean().optional(), cacheAsBitmap: z.boolean().optional(),
        filters: look.filters.describe("[{type: blur|dropShadow|glow|bevel|adjustColor, blur, color, strength, distance, angle, ...}]; [] removes all."),
        swap: z.string().optional().describe("Another library item."), symbolType: symbolType.optional(), play: z.enum(["loop", "once", "still", "onceReverse", "loopReverse"]).optional().describe("Graphic symbols."), firstFrame: int().optional(), lastFrame: int().optional(),
        text: z.string().optional(), ...text, characters: pt.optional().describe("Style only characters [start, end), from 0."),
        fill: loose.optional(), stroke: loose.optional().describe("As in an_draw."), strokeWidth: z.number().positive().optional(), primitive: z.record(z.unknown()).optional().describe("topLeftRadius, startAngle, innerRadius, ..."),
      }),
    },
    annotations: WRITE,
  }, handle(async (a) => {
    if (!Object.keys(a.set).length) throw new Error("Pass what to change in set.");
    return write("setItem", { ...a, set: fix(a.set) }, 120_000);
  }));

  server.registerTool("an_item_op", {
    title: "Item commands",
    description: "delete, duplicate (dx, dy), group, ungroup, breakApart, toSymbol (name), toLayers (each item on its own layer), order, align / distribute (to: left, center, right, top, middle, bottom), space, match (to: width, height), flip, boolean operations on drawings, curves, trace a bitmap.",
    inputSchema: {
      ...at, layer: layer.optional(), frame, items, op: z.enum(["delete", "duplicate", "group", "ungroup", "breakApart", "toSymbol", "toLayers", "front", "back", "forward", "backward", "align", "distribute", "space", "match", "flip", "union", "intersect", "punch", "crop", "linesToFills", "smooth", "straighten", "optimize", "trace", "toBitmap", "resetTransform"]),
      to: z.enum(["left", "center", "right", "top", "middle", "bottom", "horizontal", "vertical", "width", "height"]).optional(), toStage: z.boolean().optional().describe("Relative to the stage (align: default true)."), dx: z.number().optional(), dy: z.number().optional(),
      name: z.string().optional(), type: symbolType.optional(), registration: registration.optional(), instanceName: z.string().optional(), amount: z.number().min(0).max(100).optional(), minArea: int().optional(),
    },
    annotations: DESTRUCTIVE,
  }, handle(async (a) => write("itemOp", a, 120_000)));

  server.registerTool("an_place", {
    title: "Place a library item", description: "Put a symbol or bitmap from the library on the stage. x, y is its registration point; default: the middle.",
    inputSchema: { ...at, item: z.string(), layer: layer.optional(), newLayer: z.string().optional(), frame, name: z.string().optional().describe("Instance name."), ...look }, annotations: WRITE,
  }, handle(async ({ doc: d, scene, symbol, item: it, layer: l, newLayer, frame: f, name, x, y, ...set }) => write("place", { doc: d, scene, symbol, item: it, layer: l, newLayer, frame: f, name, x, y, set: fix(set), blank: blank() })));

  server.registerTool("an_animate", {
    title: "Animate an item",
    description: "Set keyframes for one item with classic tweens between them. A value holds until a later key changes it; rotation can pass 360 for full turns. The item needs a layer of its own (or pass from: a library symbol to place on a new layer); drawings and text become symbols. Other layers that ran to the end are extended.",
    inputSchema: {
      ...at, layer: layer.optional(), item: item.optional(), frame, from: z.string().optional(), name: z.string().optional().describe("Instance name, with from."), symbolName: z.string().optional(),
      keys: z.array(z.object({ frame: int(), ...look, ease: ease.optional(), hold: z.boolean().optional().describe("No tween until the next key.") })).min(1).max(500),
      ease: ease.optional().describe(`For every tween; a key's own ease is for the tween after it. ${easeHelp}`), tween: z.boolean().optional().describe("false: jump from key to key."),
      path: z.string().optional().describe("SVG path data to move along, from the first key to the last."), orient: z.boolean().optional().describe("Turn along the path; rotation is then added to its direction."), extendOthers: z.boolean().optional(),
    },
    annotations: WRITE,
  }, handle(async (a) => {
    if (a.layer === undefined && a.item === undefined && !a.from) throw new Error("Pass layer, item or from.");
    const p = a.path ? pathOf(a.path) : undefined;
    if (p && p.length !== 1) throw new Error("A motion path is one line: use a single M.");
    return write("animate", { ...a, keys: sorted(a.keys), ease: easeSpec(a.ease as never), path: p, blank: blank() }, 180_000);
  }));

  server.registerTool("an_tween", {
    title: "Tweens",
    description: "Set or remove tweens between existing keyframes: classic (symbols), shape (drawings), motion (Animate's motion object, one keyframe), none. Also ease, turns, orient to path. toFrames turns the tween into keyframes.",
    inputSchema: { ...at, layer, frame, to: int().optional().describe("Every keyframe up to here."), type: z.enum(["classic", "shape", "motion", "none"]).optional(), ease: ease.optional(), turns: z.number().int().optional().describe("Extra full turns; negative: counter-clockwise."), orient: z.boolean().optional(), snap: z.boolean().optional(), blend: z.enum(["distributive", "angular"]).optional(), toFrames: z.boolean().optional() },
    annotations: DESTRUCTIVE,
  }, handle(async (a) => write("tween", fix(a))));

  server.registerTool("an_library", {
    title: "Library",
    description: "list (names, types, sizes; pass items for detail), unused, newSymbol, newFolder, rename, duplicate, delete (refuses items in use), move, update from the source file, exportFile (bitmap or sound), set (linkage, symbolType, compression, quality, smoothing, nineSlice {left,top,right,bottom}, or any item property).",
    inputSchema: {
      doc, op: z.enum(["list", "unused", "newSymbol", "newFolder", "rename", "duplicate", "delete", "move", "update", "exportFile", "set"]), items: z.array(z.string()).max(500).optional(), type: z.string().optional().describe('Filter: "movie clip", "graphic", "button", "bitmap", "sound", "folder", ...'), find: z.string().optional(),
      name: z.string().optional(), folder: z.string().optional(), symbolType: symbolType.optional(), set: z.record(z.unknown()).optional(), path: absPath.optional(), evenIfUsed: z.boolean().optional(), offset: z.number().int().min(0).optional(), limit: int().max(500).optional(),
    },
    annotations: DESTRUCTIVE,
  }, handle(async (a) => {
    if (a.op === "rename" && !a.name) throw new Error("Pass name.");
    if (a.op === "newFolder" && !a.folder) throw new Error("Pass folder.");
    if (a.op === "exportFile" && !a.path) throw new Error("Pass path.");
    return a.op === "list" || a.op === "unused" ? read("library", a) : write("library", a, 120_000);
  }));

  server.registerTool("an_import", {
    title: "Import files",
    description: "Import images (png, jpg, gif, svg, ai, psd), sounds (wav, mp3) or swf into the library, and onto the stage with toStage (x, y: top left; default: centred). frames: n puts each image on its own keyframe n frames long, for an image sequence.",
    inputSchema: { ...at, files: z.array(absPath).min(1).max(500), toStage: z.boolean().optional(), frames: int().optional(), layer: layer.optional(), newLayer: z.string().optional(), frame, x: z.number().optional(), y: z.number().optional(), folder: z.string().optional().describe("Library folder."), reuse: z.boolean().optional().describe("Use the library item with the same name instead of importing again.") }, annotations: WRITE,
  }, handle(async (a) => write("importFiles", { ...a, blank: blank() }, 300_000)));

  server.registerTool("an_script", {
    title: "Frame code",
    description: 'list all frame scripts, or set the code of a frame (default layer: Actions, made if missing). Canvas documents use JavaScript with this as the timeline: this.stop(); this.btn.on("click", ...). as3 documents use ActionScript 3. An empty code removes it.',
    inputSchema: { ...at, op: z.enum(["list", "set"]), layer: layer.optional(), frame, code: z.string().optional(), append: z.boolean().optional(), full: z.boolean().optional() }, annotations: DESTRUCTIVE,
  }, handle(async (a) => {
    if (a.op === "set" && a.code === undefined) throw new Error("Pass code.");
    return a.op === "list" ? read("script", a) : write("script", a);
  }));

  server.registerTool("an_sound", {
    title: "Sounds", description: "Put a library sound on a frame (own new layer unless layer is given), or change or remove it. stream follows the timeline and stops with its frames; event plays to its end.",
    inputSchema: { ...at, op: z.enum(["set", "remove"]).default("set"), item: z.string().optional(), layer: layer.optional(), frame, sync: z.enum(["event", "start", "stop", "stream"]).optional(), loops: z.number().int().min(0).optional().describe("0: forever."), effect: z.string().optional().describe("as3 only: fade in, fade out, left channel, ..."), length: int().optional().describe("Frames a stream sound gets.") }, annotations: WRITE,
  }, handle(async (a) => write("sound", a)));

  server.registerTool("an_camera", {
    title: "Camera", description: "Pan, zoom and turn the camera with keyframes. center is the stage point in the middle of the picture; zoom in percent. get reads it, off removes it.",
    inputSchema: { ...at, op: z.enum(["set", "get", "off"]).default("set"), keys: z.array(z.object({ frame: int(), zoom: z.number().positive().optional(), center: pt.optional(), rotation: z.number().optional(), tint: z.object({ color: z.string(), amount: z.number().optional() }).optional(), adjust: z.record(z.number()).optional().describe("{brightness, contrast, saturation, hue}"), ease: ease.optional(), hold: z.boolean().optional() })).max(200).optional(), ease: ease.optional() }, annotations: WRITE,
  }, handle(async (a) => {
    if (a.op === "get") return read("camera", a);
    if (a.op === "off") return write("camera", a);
    if (!a.keys?.length) throw new Error("Pass keys.");
    const keys = a.keys.map((k) => ({ ...k, ease: easeSpec(k.ease as never), tint: k.tint ? { ...k.tint, color: color(k.tint.color) } : undefined })).sort((x, y) => x.frame - y.frame);
    return write("camera", { ...a, keys, ease: easeSpec(a.ease as never) });
  }));

  /** A place for the copy Animate draws from when filters, blending or a symbol are asked for. */
  const copyFile = () => path.join(bridge.previewsDir, `copy-${Date.now()}-${Math.round(Math.random() * 1e6)}.fla`);
  async function draw(a: Args, timeoutMs: number): Promise<Shot> {
    const copy = copyFile();
    try { return await bridge.call<Shot>("frameImages", { ...a, copy }, { timeoutMs }); }
    finally { for (const f of [copy, path.join(path.dirname(copy), `RECOVER_${path.basename(copy)}`)]) try { fs.unlinkSync(f); } catch { /* not made */ } }
  }

  type Shot = { timeline: string; frames: number; fps: number; background: string; width: number; height: number; scenes: number };

  /** Render frames as numbered PNGs in a new folder. */
  async function renderFrames(a: Args, from: number, to: number, total: number, stem: string): Promise<{ dir: string; files: string[]; info: Shot }> {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "adobe-mcp-an-"));
    const n = to - from + 1, base = { scene: a.scene };
    let info: Shot;
    if (n * 4 > total) {
      // The whole timeline in one go is about four times as fast per frame as frame by frame.
      info = await draw({ ...base, all: path.join(dir, `${stem}.png`) }, 3600_000);
    } else {
      info = await draw({ ...base, frames: Array.from({ length: n }, (_, i) => from + i), files: Array.from({ length: n }, (_, i) => path.join(dir, `${stem}${String(from + i).padStart(4, "0")}.png`)) }, 600_000);
    }
    const files = fs.readdirSync(dir).filter((f) => f.endsWith(".png")).sort().filter((f) => { const k = Number(/(\d+)\.png$/.exec(f)?.[1]); const keep = k >= from && k <= to; if (!keep) fs.unlinkSync(path.join(dir, f)); return keep; });
    if (files.length !== n) throw new Error(`Animate wrote ${files.length} of ${n} frames.`);
    return { dir, files, info };
  }

  server.registerTool("an_export", {
    title: "Export",
    description: "Export png (one frame), pngs (a folder of frames), mp4 with the timeline's sounds, mov or webm with transparency, gif, svg (one frame), swf, spritesheet or atlas (symbols), checked on disk. Movie clips inside do not play in frame exports: use graphic symbols. mp4, mov, webm and gif need ffmpeg.",
    inputSchema: {
      doc, scene: at.scene, path: absPath.describe("File, or folder for pngs and atlas."), format: z.enum(["png", "pngs", "mp4", "mov", "webm", "gif", "svg", "swf", "spritesheet", "atlas"]).optional().describe("Default: from the extension."),
      frame, from: int().optional(), to: int().optional(), symbols: z.array(z.string()).max(200).optional().describe("spritesheet, atlas; pngs: the frames of one symbol."), scale: z.number().min(0.05).max(4).optional().describe("mp4, mov, webm, gif."), sound: z.boolean().optional(), layout: z.string().optional().describe("Sprite sheet data: JSON, JSON-Array, EaselJS, Starling, cocos2D v3, ..."), padding: z.number().int().min(0).max(50).optional(), maxSize: int().optional(), loop: z.boolean().optional().describe("gif."),
    },
    annotations: WRITE,
  }, handle(async (a) => {
    const ext = path.extname(a.path).slice(1).toLowerCase(), format = a.format ?? (["png", "mp4", "mov", "webm", "gif", "svg", "swf"].includes(ext) ? ext : undefined);
    if (!format) throw new Error("Pass a format, or a path ending in .png, .mp4, .mov, .webm, .gif, .svg or .swf.");
    const folder = format === "pngs" || format === "atlas";
    if (!fs.existsSync(path.dirname(a.path))) throw new Error(`The folder ${path.dirname(a.path)} does not exist.`);
    if (folder) fs.mkdirSync(a.path, { recursive: true });
    await go(a);
    const since = Date.now() - 1000, check = (f: string) => { if (!fs.existsSync(f) || fs.statSync(f).mtimeMs < since || !fs.statSync(f).size) throw new Error(`Animate reported no error, but ${f} was not written.`); return { path: f, bytes: fs.statSync(f).size }; };
    if (format === "png") {
      const info = await draw({ scene: a.scene, frames: [a.frame ?? 1], files: [a.path] }, 120_000);
      return receipt({ files: [check(a.path)], frame: a.frame ?? 1, width: info.width, height: info.height });
    }
    if (["svg", "swf", "spritesheet", "atlas"].includes(format) || (format === "pngs" && a.symbols)) {
      if ((format === "spritesheet" || format === "atlas" || a.symbols) && !a.symbols?.length) throw new Error("Pass symbols: library names.");
      if ((format === "atlas" || format === "pngs") && a.symbols!.length > 1) throw new Error(`${format} takes one symbol at a time. Put several in one symbol first, or use spritesheet.`);
      const target = format === "pngs" ? path.join(a.path, `${a.symbols![0].split("/").pop()}.png`) : a.path;
      const r = await bridge.call<object>("exportFile", { ...a, path: target, format: format === "pngs" ? "symbolFrames" : format }, { timeoutMs: 600_000 });
      const files = format === "svg" || format === "swf" ? [check(a.path)] : writtenSince(folder ? a.path : path.dirname(a.path), since).filter((f) => folder || path.basename(f.path).startsWith(path.basename(a.path, path.extname(a.path))));
      if (!files.length) throw new Error("Animate reported no error, but wrote no files.");
      return receipt({ ...r, format, files: files.slice(0, 40), count: files.length });
    }
    const tl = await bridge.call<{ frames: number }>("timeline", { scene: a.scene, limit: 1 });
    const from = a.from ?? 1, to = Math.min(a.to ?? tl.frames, tl.frames);
    if (from > to) throw new Error(`The timeline has ${tl.frames} frames.`);
    const stem = format === "pngs" ? "frame" : "f";
    const { dir, files, info } = await renderFrames(a, from, to, tl.frames, stem);
    try {
      if (format === "pngs") {
        const out = files.map((f) => { const t = path.join(a.path, f); fs.copyFileSync(path.join(dir, f), t); return t; });
        return receipt({ folder: a.path, first: check(out[0]), last: check(out[out.length - 1]), count: out.length, fps: info.fps });
      }
      const sounds = format === "mp4" && a.sound !== false ? await bridge.call<PlacedSound[]>("soundFiles", { scene: a.scene, dir }, { timeoutMs: 120_000 }) : [];
      const target = ext === format ? a.path : `${a.path}.${format}`;
      await makeVideo({ dir, pattern: `${stem}%04d.png`, start: from, count: files.length, fps: info.fps, width: info.width, height: info.height, background: info.background ?? "#ffffff", out: target, scale: a.scale, sounds, firstFrame: from, loop: a.loop });
      const lost = sounds.filter((s) => !s.file).map((s) => s.item);
      return receipt({ files: [check(target)], frames: files.length, seconds: Math.round((files.length / info.fps) * 100) / 100, fps: info.fps, ...(sounds.length ? { sounds: sounds.length - lost.length } : {}), ...(lost.length ? { soundsMissing: lost } : {}) });
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  }));

  server.registerTool("an_publish", {
    title: "Publish",
    description: "Publish the saved document with its publish settings (canvas: html, js and images; as3: swf) next to the .fla. Returns the files written, compiler errors and warnings. settings changes the publish profile first; showSettings lists its values.",
    inputSchema: { doc, settings: z.record(z.union([z.string(), z.number(), z.boolean()])).optional().describe("e.g. {makeResponsive: true, loop: false, includePreloader: true}"), showSettings: z.boolean().optional(), profile: z.string().optional() }, annotations: DESTRUCTIVE,
  }, handle(async (a) => {
    await go(a);
    const p = a.settings || a.showSettings ? await bridge.call<{ profile: string; xml: string }>("profile", {}) : null;
    if (a.showSettings) return ok({ profile: p!.profile, settings: profileSettings(p!.xml) });
    if (a.settings) {
      const c = changeProfile(p!.xml, a.settings);
      if (c.unknown.length) throw new Error(`The publish profile has no setting ${c.unknown.join(", ")}. Look with showSettings: true.`);
      const back = await bridge.call<{ xml: string }>("profile", { xml: c.xml }, { write: true });
      const now = profileSettings(back.xml), want = profileSettings(c.xml), bad = Object.keys(a.settings).filter((k) => now[k] !== want[k]);
      if (bad.length) throw new Error(`Animate did not take ${bad.join(", ")}. Nothing was published.`);
    }
    const since = Date.now() - 1000;
    const r = await bridge.call<{ document: string; compiler?: string | null; output: string; type: string; profile: string }>("publish", { profile: a.profile, log: path.join(dirs.results, "publish.log") }, { write: true, timeoutMs: 900_000 });
    const files = writtenSince(path.dirname(r.document), since), rep = compilerReport(r.compiler);
    const notes = r.output.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !/^WARNINGS:$/.test(l)).slice(0, 40);
    const out = { profile: r.profile, files: files.slice(0, 60), ...(r.compiler !== undefined ? { errors: rep.errors, warnings: rep.warnings, messages: rep.messages } : {}), notes };
    if (rep.errors) { const e = receipt({ applied: [], failed: [{ what: "publish", error: `${rep.errors} compiler error(s)` }], ...out }); return e; }
    if (!files.length) throw new Error(`Animate wrote no files.${notes.length ? " It said: " + notes.join(" ") : ""}`);
    return receipt(out);
  }));

  server.registerTool("an_preview", {
    title: "See frames", description: "Render one or more frames (up to 8) and return them as images, to check your work or how an animation moves.",
    inputSchema: { doc, scene: at.scene, symbol: at.symbol, frames: z.array(int()).min(1).max(8).default([1]), maxSize: int().min(128).max(2048).default(960) }, annotations: READ,
  }, handle(async (a) => {
    await go(a);
    const stamp = Date.now(), files = a.frames.map((f, i) => path.join(bridge.previewsDir, `preview-${stamp}-${i}-${f}.png`));
    try {
      const info = await draw({ scene: a.scene, symbol: a.symbol, frames: a.frames, files }, 120_000);
      const b = info.background ?? "#ffffff", bg = [1, 3, 5].map((i) => parseInt(b.slice(i, i + 2), 16) / 255);
      const images = await Promise.all(files.map((f) => shrinkImage(f, a.frames.length > 2 ? Math.min(a.maxSize, 640) : a.maxSize, 85, bg)));
      return { content: [...images.map((m) => ({ type: "image" as const, data: m.data.toString("base64"), mimeType: m.mimeType })), { type: "text" as const, text: JSON.stringify({ timeline: info.timeline, shown: a.frames, frames: info.frames, fps: info.fps }) }] };
    } finally { for (const f of files) try { fs.unlinkSync(f); } catch { /* ignore */ } }
  }));
}
