import * as fs from "node:fs";
import * as path from "node:path";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { describeAppDialogs, dismissAppDialogs, getAppDialogs } from "../../core/dialogs.js";
import { describeActivity } from "../../core/hub.js";
import { shrinkImage } from "../../core/image.js";
import { handle, ok, receipt } from "../../core/respond.js";
import { AI_WINDOWS, IllustratorBridge } from "./bridge.js";
import { launchResult } from "../../core/app-tools.js";
import { describeStartup, launchedRecently, STATUS_WAIT_MS } from "../../core/startup.js";
import { illustratorHost } from "./host.js";
import { anchorsFrom, bezierBounds, parseSvgPath, transformSubpaths, type AnchorInput, type Subpath } from "../../core/svgpath.js";

// ------------------------------------------------------------ shared schemas
const doc = z.union([z.string(), z.number().int().min(0)]).optional()
  .describe("Document name or 0-based index; omit for the active one.");

const itemRef = z.union([z.string(), z.number().int()]);
const items = z.union([itemRef, z.array(itemRef).min(1)])
  .describe('Item uuid(s) from ai_list_items, name(s), or "selection".');

const color = z.union([z.string(), z.null(), z.record(z.union([z.string(), z.number()]))])
  .describe('"#rrggbb", "none", {c,m,y,k}, {gray}, {swatch} or {spot,tint}.');

const absPath = z.string().refine((p) => path.isAbsolute(p), { message: "Use an absolute path." });
const artboard = z.number().int().min(0).optional().describe("0-based artboard (made active); coordinates are relative to it.");
const xy = "Points, from the top-left of the active artboard; y grows downward.";

const READ = { readOnlyHint: true, destructiveHint: false, openWorldHint: false } as const;
const WRITE = { readOnlyHint: false, destructiveHint: false, openWorldHint: false } as const;
const DESTRUCTIVE = { readOnlyHint: false, destructiveHint: true, openWorldHint: false } as const;

export function registerIllustratorTools(server: McpServer, bridge = new IllustratorBridge()) {
  const call = async (op: string, args: Record<string, unknown>, timeoutMs?: number) => ok(await bridge.call(op, args, { timeoutMs }));
  const write = async (op: string, args: Record<string, unknown>, timeoutMs?: number) => receipt(await bridge.call(op, args, { write: true, timeoutMs }));

  server.registerTool(
    "ai_status",
    {
      title: "Illustrator status",
      description: "Check whether Illustrator is running and get its version and open documents. Says what Illustrator is busy with if a command is running or timed out, and names any open dialog. Call this first.",
      inputSchema: {},
      annotations: READ,
    },
    handle(async () => {
      const ai = await illustratorHost.find(true);
      if (!ai?.running && !launchedRecently(AI_WINDOWS)) {
        return ok({
          connected: false,
          installed: ai ? { executable: ai.executable, version: ai.year } : null,
          hint: ai ? "Illustrator is installed but not running. Call ai_launch." : "Illustrator was not found. Install it, or set AI_MCP_EXECUTABLE.",
        });
      }
      const act = bridge.activity();
      const busy = describeActivity(act, "Illustrator");
      if (act.running) {
        const dialog = describeAppDialogs(AI_WINDOWS, await getAppDialogs(AI_WINDOWS));
        return ok({ connected: true, responding: "busy", busy, ...(dialog ? { dialog, hint: "Call ai_dialogs to see or close it." } : {}) });
      }
      const starting = describeStartup("Illustrator", "ai", await bridge.waitUntilStarted(STATUS_WAIT_MS));
      if (starting) return ok({ connected: false, starting: true, message: starting.message, hint: starting.hint });
      const t0 = Date.now();
      const res = await bridge.call<Record<string, unknown>>("status", {}, { timeoutMs: 20_000 });
      return ok({ connected: true, roundTripMs: Date.now() - t0, version: (ai ?? (await illustratorHost.find()))?.year, ...res, ...(busy ? { busy } : {}) });
    }),
  );

  server.registerTool(
    "ai_launch",
    {
      title: "Launch Illustrator",
      description: "Start Illustrator (optionally opening a file) and wait until it has loaded (up to 45 s; if it needs longer, the next command waits for the rest).",
      inputSchema: { file: absPath.optional().describe("An .ai, .pdf, .svg or .eps file to open.") },
      annotations: WRITE,
    },
    handle(async ({ file }) => {
      const ai = await illustratorHost.find(true);
      if (!ai) throw new Error("Illustrator is not installed (or set AI_MCP_EXECUTABLE).");
      if (!ai.running) await illustratorHost.launch(ai, file);
      return ok({
        ...(ai.running ? { alreadyRunning: true, ...(file ? { note: "Use ai_open to open the file." } : {}) } : { launched: ai.executable, version: ai.year }),
        ...(await launchResult("Illustrator", "ai", () => bridge.waitUntilStarted(STATUS_WAIT_MS))),
      });
    }),
  );

  server.registerTool(
    "ai_dialogs",
    {
      title: "Illustrator dialogs",
      description: "See whether a dialog in Illustrator is blocking scripts (with a screenshot, since Illustrator draws its dialog text itself), or close it the way Esc does (OK for messages, Cancel for questions). Windows only.",
      inputSchema: { action: z.enum(["read", "dismiss"]).default("read") },
      annotations: WRITE,
    },
    handle(async ({ action }) => {
      if (action === "dismiss") {
        const before = await dismissAppDialogs(AI_WINDOWS);
        await new Promise((r) => setTimeout(r, 600));
        const after = await getAppDialogs(AI_WINDOWS);
        return ok({ closed: before.dialogs.length, stillBlocked: after.blocked, ...(after.blocked ? { hint: "A dialog is still open: it may need a real choice. Ask the user to click it." } : {}) });
      }
      const state = await getAppDialogs(AI_WINDOWS, bridge.previewsDir);
      if (!state.supported) return ok({ supported: false, hint: "Dialog detection works on Windows only." });
      const content: { type: "text" | "image"; text?: string; data?: string; mimeType?: string }[] = [
        { type: "text", text: JSON.stringify({ blocked: state.blocked, description: describeAppDialogs(AI_WINDOWS, state), dialogs: state.dialogs.map((d) => ({ title: d.title, text: d.text })) }) },
      ];
      for (const d of state.dialogs) {
        if (!d.screenshot) continue;
        try { content.push({ type: "image", data: fs.readFileSync(d.screenshot).toString("base64"), mimeType: "image/png" }); fs.unlinkSync(d.screenshot); } catch { /* ignore */ }
      }
      return { content } as never;
    }),
  );

  server.registerTool(
    "ai_document_info",
    {
      title: "Document info",
      description: "Get a document's size, color mode, artboards (with rects), layers, item counts and selection count. fonts:true also lists the fonts its text uses.",
      inputSchema: { doc, fonts: z.boolean().default(false) },
      annotations: READ,
    },
    handle(async (a) => call("documentInfo", a)),
  );

  server.registerTool(
    "ai_list_items",
    {
      title: "List items",
      description: "List page items with uuid, type, name, bounds {x,y,width,height}, fill, stroke, text and layer. Without filters you get each layer's top-level items (groups show children to `depth`); with type or name filters, matching items at any depth. Use the uuids in other ai_* tools.",
      inputSchema: {
        doc,
        layer: z.union([z.string(), z.number().int()]).optional().describe("Layer name or 0-based index."),
        type: z.enum(["path", "compoundPath", "group", "clipGroup", "text", "placed", "raster", "symbol", "mesh", "plugin"]).optional(),
        name: z.string().optional().describe("Part of the item name (case-insensitive)."),
        selection: z.boolean().default(false).describe("Only the items selected in Illustrator."),
        depth: z.number().int().min(0).max(5).default(1),
        limit: z.number().int().min(1).max(1000).default(200),
      },
      annotations: READ,
    },
    handle(async (a) => call("listItems", a)),
  );

  server.registerTool(
    "ai_new_document",
    {
      title: "New document",
      description: "Create a document (points; 72 pt = 1 inch). It becomes the active document.",
      inputSchema: {
        width: z.number().positive().max(16383).default(1920),
        height: z.number().positive().max(16383).default(1080),
        colorSpace: z.enum(["RGB", "CMYK"]).default("RGB"),
        artboards: z.number().int().min(1).max(100).default(1),
      },
      annotations: WRITE,
    },
    handle(async (a) => write("newDocument", a)),
  );

  server.registerTool(
    "ai_open",
    {
      title: "Open a file",
      description: "Open an .ai, .pdf, .eps or .svg file in Illustrator.",
      inputSchema: { path: absPath },
      annotations: WRITE,
    },
    handle(async (a) => write("open", a, 180_000)),
  );

  server.registerTool(
    "ai_save",
    {
      title: "Save",
      description: "Save the document. Without path, saves in place. With a path ending in .ai, .pdf, .eps or .svg it works like File > Save As: the open document becomes that file (PDF keeps editing data unless editable is false). The file is checked on disk. For PNG/JPG/SVG copies use ai_export.",
      inputSchema: { doc, path: absPath.optional(), editable: z.boolean().default(true).describe("PDF: keep Illustrator editing data.") },
      annotations: WRITE,
    },
    handle(async (a) => write("save", a, 180_000)),
  );

  server.registerTool(
    "ai_close",
    {
      title: "Close",
      description: "Close a document. Refuses when it has unsaved changes unless discard is true.",
      inputSchema: { doc, discard: z.boolean().default(false).describe("Close without saving unsaved changes.") },
      annotations: DESTRUCTIVE,
    },
    handle(async (a) => write("close", a)),
  );

  server.registerTool(
    "ai_export",
    {
      title: "Export",
      description: "Export PNG, JPG or SVG clipped to an artboard, without changing the open document. artboard \"all\" writes one file per artboard (name-1.png, ...). Each file is checked on disk. For PDF use ai_save with a .pdf path.",
      inputSchema: {
        doc,
        format: z.enum(["png", "jpg", "svg"]),
        path: absPath.describe("Output file; the extension is added if missing."),
        artboard: z.union([z.number().int().min(0), z.literal("all")]).optional().describe("0-based artboard, or \"all\". Default: the active one."),
        scale: z.number().positive().max(10).default(1).describe("PNG/JPG: 2 = twice the size."),
        transparent: z.boolean().default(true).describe("PNG: transparent background."),
        quality: z.number().int().min(0).max(100).default(90).describe("JPG quality."),
      },
      annotations: WRITE,
    },
    handle(async (a) => write("export", a, 180_000)),
  );

  server.registerTool(
    "ai_preview",
    {
      title: "See the artboard",
      description: "Render an artboard and return it as an image so you can check your work. Does not change the document.",
      inputSchema: { doc, artboard: z.number().int().min(0).optional(), maxSize: z.number().int().min(128).max(2048).default(1024) },
      annotations: READ,
    },
    handle(async ({ doc: d, artboard: ab, maxSize }) => {
      const out = path.join(bridge.previewsDir, `preview-${Date.now()}.png`);
      const res = await bridge.call<Record<string, unknown>>("preview", { doc: d, artboard: ab, maxSize, out }, { timeoutMs: 120_000 });
      try {
        const img = await shrinkImage(out, maxSize, 85, [1, 1, 1]);
        return { content: [{ type: "image", data: img.data.toString("base64"), mimeType: img.mimeType }, { type: "text", text: JSON.stringify(res) }] };
      } finally {
        try { fs.unlinkSync(out); } catch { /* ignore */ }
      }
    }),
  );

  server.registerTool(
    "ai_artboards",
    {
      title: "Artboards",
      description: "Add, remove, resize/move, rename or activate an artboard, or fit one to its artwork (or to given items). Returns every artboard's rect.",
      inputSchema: {
        doc,
        op: z.enum(["add", "remove", "resize", "rename", "setActive", "fitToArt"]),
        index: z.number().int().min(0).optional().describe("0-based artboard. Default: the active one."),
        name: z.string().optional(),
        x: z.number().optional(), y: z.number().optional(),
        width: z.number().positive().optional(), height: z.number().positive().optional(),
        items: items.optional().describe("fitToArt: fit to these items instead of everything on the artboard."),
      },
      annotations: WRITE,
    },
    handle(async (a) => write("artboards", a)),
  );

  server.registerTool(
    "ai_layers",
    {
      title: "Layers",
      description: "Add (optionally inside a parent layer), rename, delete, lock, unlock, hide, show, activate or reorder a layer, or move items onto it.",
      inputSchema: {
        doc,
        op: z.enum(["add", "rename", "delete", "lock", "unlock", "hide", "show", "activate", "reorder", "moveItems"]),
        layer: z.union([z.string(), z.number().int()]).optional().describe("Layer name or 0-based index (not for add)."),
        name: z.string().optional().describe("add/rename: the new name."),
        parent: z.union([z.string(), z.number().int()]).optional().describe("add: create it as a sublayer of this layer."),
        to: z.enum(["front", "back", "forward", "backward"]).optional().describe("reorder."),
        items: items.optional().describe("moveItems: items to move onto the layer."),
      },
      annotations: WRITE,
    },
    handle(async (a) => write("layers", a)),
  );

  const style = {
    fill: color.optional(),
    stroke: color.optional(),
    strokeWidth: z.number().min(0).optional(),
    strokeStyle: z.object({
      dashes: z.array(z.number().min(0)).max(6).nullable().optional(),
      dashOffset: z.number().optional(),
      cap: z.enum(["butt", "round", "projecting"]).optional(),
      join: z.enum(["miter", "round", "bevel"]).optional(),
      miterLimit: z.number().min(1).max(500).optional(),
    }).optional().describe("dashes in pt, e.g. [6,3]; [] = solid."),
    opacity: z.number().min(0).max(100).optional(),
    name: z.string().optional(),
  };
  const pt = z.tuple([z.number(), z.number()]);
  // The JSX reads dashes, cap, join... at the top level.
  const flatStroke = <T extends { strokeStyle?: object }>(a: T) => { const { strokeStyle, ...rest } = a; return { ...rest, ...(strokeStyle ?? {}) }; };

  server.registerTool(
    "ai_add_shape",
    {
      title: "Add a shape",
      description: `Draw a rectangle (rounded with radius), ellipse, polygon, star, line or path. ${xy} Rectangles and ellipses use x, y, width, height; polygons and stars sit in that box or around center:[x,y] with radius; lines use from/to; paths use points [[x,y],...].`,
      inputSchema: {
        doc, artboard,
        shape: z.enum(["rectangle", "ellipse", "polygon", "star", "line", "path"]),
        x: z.number().optional(), y: z.number().optional(),
        width: z.number().positive().optional(), height: z.number().positive().optional(),
        radius: z.number().positive().optional().describe("Rectangle corner radius, or polygon/star outer radius."),
        center: z.tuple([z.number(), z.number()]).optional(),
        sides: z.number().int().min(3).max(1000).optional(),
        points: z.union([z.number().int().min(3).max(1000), z.array(z.tuple([z.number(), z.number()])).min(2)]).optional().describe("Star: number of points. Path: [[x,y], ...]."),
        innerRadius: z.number().positive().optional(),
        from: z.tuple([z.number(), z.number()]).optional(), to: z.tuple([z.number(), z.number()]).optional(),
        closed: z.boolean().optional().describe("Path: close it."),
        layer: z.union([z.string(), z.number().int()]).optional(),
        group: itemRef.optional().describe("Put it inside this group."),
        ...style,
      },
      annotations: WRITE,
    },
    handle(async (a) => {
      const args: Record<string, unknown> = { ...a };
      if (a.shape === "star" && typeof a.points === "number") { args.points = a.points; }
      if (a.shape === "path" && typeof a.points === "number") throw new Error("For a path, points is a list of [x, y] pairs.");
      return write("addShape", flatStroke(args));
    }),
  );

  server.registerTool(
    "ai_draw_path",
    {
      title: "Draw a Bezier path",
      description: `Draw curves from SVG path data (all commands; several subpaths make a compound path) or anchor points with handles. ${xy} Coordinates are multiplied by scale, then offset by x, y. Anchors and bounds are read back.`,
      inputSchema: {
        doc, artboard,
        d: z.string().min(1).optional().describe('SVG path data, e.g. "M0 0 C 30 -40 70 -40 100 0 Z".'),
        points: z.array(z.union([pt, z.object({ anchor: pt, in: pt.optional(), out: pt.optional() })])).min(2).optional()
          .describe("Instead of d: [x,y] corners or {anchor, in, out} with absolute handle positions."),
        closed: z.boolean().default(false).describe("With points: close the path."),
        scale: z.number().positive().default(1), x: z.number().default(0), y: z.number().default(0),
        evenOdd: z.boolean().default(false).describe("Even-odd fill (SVG fill-rule=evenodd)."),
        layer: z.union([z.string(), z.number().int()]).optional(),
        group: itemRef.optional(),
        ...style,
      },
      annotations: WRITE,
    },
    handle(async (a) => {
      if (!a.d === !a.points) throw new Error("Pass either d (SVG path data) or points.");
      let subs: Subpath[] = a.d ? parseSvgPath(a.d) : [{ points: anchorsFrom(a.points as AnchorInput[]), closed: a.closed }];
      subs = transformSubpaths(subs, a.scale, a.x, a.y);
      const total = subs.reduce((n, s) => n + s.points.length, 0);
      if (total > 20_000) throw new Error(`That is ${total} anchor points; split it into several paths (20,000 at most).`);
      const { d: _d, points: _p, closed: _c, scale: _s, x: _x, y: _y, ...rest } = a;
      const res = await bridge.call<Record<string, any>>("drawPath", { ...flatStroke(rest), subpaths: subs }, { write: true });
      // Bounds of the curves as given, against what Illustrator reports.
      const want = bezierBounds(subs), got = res?.item?.bounds;
      if (got && ["x", "y", "width", "height"].some((k) => Math.abs((got as any)[k] - (want as any)[k]) > 0.5)) {
        (res.mismatches ??= []).push({ what: "bounds", want, got });
      }
      return receipt(res);
    }),
  );

  server.registerTool(
    "ai_add_text",
    {
      title: "Add text",
      description: `Add point text at x, y (top-left), area text in a width x height box or inside a path (inShape), text along a path (onPath), or a frame taking another's overflow (threadFrom). ${xy} That path becomes the text's path. Fonts use PostScript names ("MyriadPro-Bold"); unknown ones are refused with close matches.`,
      inputSchema: {
        doc, artboard,
        text: z.string().optional().describe("Required, except for a threaded frame."),
        onPath: itemRef.optional().describe("Path item: the text runs along it."),
        start: z.number().min(0).optional().describe("onPath: start, in segments from the first anchor (1.5 = mid second segment)."),
        inShape: itemRef.optional().describe("Closed path item: the text fills it."),
        threadFrom: itemRef.optional().describe("Area text whose overflow flows into this frame."),
        x: z.number().optional(), y: z.number().optional(),
        width: z.number().positive().optional(), height: z.number().positive().optional(),
        font: z.string().optional(), size: z.number().positive().optional(),
        color: color.optional(),
        align: z.enum(["left", "center", "right", "justify", "justifyAll"]).optional(),
        leading: z.number().positive().optional(), tracking: z.number().optional(),
        layer: z.union([z.string(), z.number().int()]).optional(),
        group: itemRef.optional(),
        name: z.string().optional(),
      },
      annotations: WRITE,
    },
    handle(async (a) => {
      if (a.onPath !== undefined && a.inShape !== undefined) throw new Error("Use onPath or inShape, not both.");
      if (a.text === undefined && a.threadFrom === undefined) throw new Error("Pass text.");
      if (a.onPath !== undefined && a.threadFrom !== undefined) throw new Error("Only area text can be threaded.");
      return write("addText", a);
    }),
  );

  server.registerTool(
    "ai_set_item",
    {
      title: "Change items",
      description: `Change position (x, y or dx, dy), size (width/height/scale %), rotation (degrees, clockwise), opacity, blend mode, fill, stroke (width, dashes, cap, join, miter limit), name, hidden, locked, stacking, and for text its contents, font, size and alignment. ${xy} A group's fill reaches every path in it. Every change is read back.`,
      inputSchema: {
        doc, items,
        x: z.number().optional(), y: z.number().optional(), dx: z.number().optional(), dy: z.number().optional(),
        width: z.number().positive().optional(), height: z.number().positive().optional(),
        scale: z.number().positive().optional().describe("Percent, 100 = unchanged."),
        keepRatio: z.boolean().default(true).describe("When only width or height is given."),
        scaleStrokes: z.boolean().default(false),
        rotate: z.number().optional().describe("Rotate by this many degrees, clockwise, around the center."),
        blendMode: z.string().optional().describe("normal, multiply, screen, overlay, softLight, hardLight, colorDodge, colorBurn, darken, lighten, difference, exclusion, hue, saturation, color, luminosity."),
        hidden: z.boolean().optional(), locked: z.boolean().optional(),
        zOrder: z.enum(["front", "back", "forward", "backward"]).optional(),
        text: z.string().optional(), font: z.string().optional(), size: z.number().positive().optional(),
        align: z.enum(["left", "center", "right", "justify", "justifyAll"]).optional(),
        ...style,
      },
      annotations: WRITE,
    },
    handle(async (a) => write("setItem", flatStroke(a))),
  );

  server.registerTool(
    "ai_item_op",
    {
      title: "Item operations",
      description: "group, ungroup, duplicate (offset by dx, dy), delete, select, clippingMask (topmost item becomes the mask), releaseMask, compoundPath, releaseCompound, outlineText, expand (appearance), align (how: left/hcenter/right/top/vcenter/bottom; to: selection or artboard) and distribute (how: horizontal/vertical). The result is checked.",
      inputSchema: {
        doc, items,
        op: z.enum(["group", "ungroup", "duplicate", "delete", "select", "clippingMask", "releaseMask", "compoundPath", "releaseCompound", "outlineText", "expand", "align", "distribute"]),
        dx: z.number().optional(), dy: z.number().optional(),
        how: z.enum(["left", "hcenter", "right", "top", "vcenter", "bottom", "horizontal", "vertical"]).optional(),
        to: z.enum(["selection", "artboard"]).default("selection"),
      },
      annotations: DESTRUCTIVE,
    },
    handle(async (a) => write("itemOp", a)),
  );

  server.registerTool(
    "ai_pathfinder",
    {
      title: "Pathfinder",
      description: "Combine shapes like the Pathfinder panel: unite, minusFront, intersect, exclude, divide, minusBack, trim, merge, crop or outline. The items are replaced by the result (expanded paths); returns it and how many pieces it has.",
      inputSchema: {
        doc, items,
        op: z.enum(["unite", "minusFront", "intersect", "exclude", "divide", "minusBack", "trim", "merge", "crop", "outline"]),
        name: z.string().optional().describe("Name for the result."),
      },
      annotations: DESTRUCTIVE,
    },
    handle(async (a) => write("pathfinder", a)),
  );

  server.registerTool(
    "ai_color",
    {
      title: "Swatches, gradients, recolor",
      description: "listSwatches; addSwatch (name, color); deleteSwatch (name); gradient (stops [{color, at 0-100}], radial, name; fills `items` if given); replace (one RGB color with another on every unlocked fill, stroke and text).",
      inputSchema: {
        doc,
        op: z.enum(["listSwatches", "addSwatch", "deleteSwatch", "gradient", "replace"]),
        name: z.string().optional(),
        color: color.optional(),
        stops: z.array(z.object({ color, at: z.number().min(0).max(100).optional() })).optional(),
        radial: z.boolean().optional(),
        angle: z.number().optional().describe("gradient: rotate a linear gradient by this many degrees on the filled items."),
        items: items.optional(),
        from: z.string().optional().describe('replace: "#rrggbb" to find.'),
        to: color.optional().describe("replace: the new color."),
        strokes: z.boolean().default(true).describe("replace: also strokes."),
      },
      annotations: WRITE,
    },
    handle(async (a) => (a.op === "listSwatches" ? call("color", a) : write("color", a))),
  );

  server.registerTool(
    "ai_place_image",
    {
      title: "Place an image",
      description: `Place an image, PDF or SVG at x, y (top-left), optionally sized (one side keeps the ratio). ${xy} embed:true embeds it; editable:true brings an SVG in as editable paths.`,
      inputSchema: {
        doc, artboard,
        path: absPath,
        x: z.number().optional(), y: z.number().optional(),
        width: z.number().positive().optional(), height: z.number().positive().optional(),
        embed: z.boolean().default(false),
        editable: z.boolean().default(false).describe("SVG only."),
        layer: z.union([z.string(), z.number().int()]).optional(),
        group: itemRef.optional(),
        name: z.string().optional(),
      },
      annotations: WRITE,
    },
    handle(async (a) => write("placeImage", a, 120_000)),
  );

  server.registerTool(
    "ai_history",
    {
      title: "Undo / redo",
      description: "Undo or redo steps in Illustrator. Each ai_* call that changed the document is one step.",
      inputSchema: { op: z.enum(["undo", "redo"]), steps: z.number().int().min(1).max(50).default(1) },
      annotations: WRITE,
    },
    handle(async (a) => write("history", a)),
  );

  if (process.env.AI_MCP_DISABLE_SCRIPT !== "1") {
    server.registerTool(
      "ai_run_jsx",
      {
        title: "Run ExtendScript",
        description: "Escape hatch: run ExtendScript (ES3) in Illustrator. The code is a function body; `return` a JSON-able value. `args` is in scope, plus AIMCP helpers (doc, items, info, colorIn, colorOut, rectOut). Coordinates are artboard-relative with y UP (negate y). Runs as one undo step. Disable with AI_MCP_DISABLE_SCRIPT=1.",
        inputSchema: {
          code: z.string().describe("e.g. `return app.activeDocument.pageItems.length;`"),
          args: z.record(z.unknown()).optional(),
          timeoutSeconds: z.number().int().min(1).max(3600).default(60),
        },
        annotations: DESTRUCTIVE,
      },
      handle(async ({ code, args, timeoutSeconds }) => ok(await bridge.run(code, args ?? {}, { write: true, label: "runJsx", timeoutMs: timeoutSeconds * 1000 }))),
    );
  }
}
