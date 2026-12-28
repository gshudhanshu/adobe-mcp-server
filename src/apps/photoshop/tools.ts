import * as path from "node:path";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { describeActivity, type Hub } from "../../core/hub.js";
import { PLUGIN_APPS, pluginStatus, waitForPlugin } from "../../core/plugin-start.js";
import { STATUS_WAIT_MS } from "../../core/startup.js";
import { handle, ok, receipt } from "../../core/respond.js";
import { checkForUpdate, isNewer } from "../../core/update.js";
import { bundledPhotoshopVersion, photoshopPackage } from "./install.js";

const APP = "photoshop";
const READ = { readOnlyHint: true, destructiveHint: false, openWorldHint: false } as const;
const WRITE = { readOnlyHint: false, destructiveHint: false, openWorldHint: false } as const;
const DESTRUCTIVE = { readOnlyHint: false, destructiveHint: true, openWorldHint: false } as const;

const absPath = z
  .string()
  .refine((p) => path.isAbsolute(p), { message: "Use an absolute path (e.g. C:\\Users\\me\\photo.jpg or /Users/me/photo.jpg)." });

const doc = z
  .union([z.number().int(), z.string()])
  .optional()
  .describe("Document id or title. Omit for the active document.");

const layer = z
  .union([z.number().int(), z.string(), z.object({ id: z.number().int() })])
  .describe('Layer id, unique name, or "Group/Layer" path (ids come from ps_document_info).');

const color = z
  .union([z.string().regex(/^#?[0-9a-fA-F]{3}([0-9a-fA-F]{3})?$/), z.array(z.number()).length(3)])
  .describe('Color as "#rrggbb" or [r,g,b] (0-255).');

const xy = z.tuple([z.number(), z.number()]);
const box = z.tuple([z.number(), z.number(), z.number(), z.number()]).describe("[left, top, right, bottom] in pixels.");

export function registerPhotoshopTools(server: McpServer, hub: Hub, version: string) {
  const updateInfo = async (pluginVersion: unknown, force: boolean) => {
    const u = await checkForUpdate(version, force).catch(() => null);
    const bundled = bundledPhotoshopVersion();
    const pv = typeof pluginVersion === "string" ? pluginVersion : "0";
    return {
      server: version,
      latest: u?.latest ?? null,
      serverUpdate: !!u?.available,
      pluginUpdate: bundled && isNewer(bundled, pv) ? bundled : null,
      howTo: "Restart your AI app to get the newest server (it downloads it on start), then click Update plugin in this panel.",
    };
  };
  let cached: Awaited<ReturnType<typeof updateInfo>> | null = null;
  void updateInfo("0", false).then((u) => { cached = u; });
  const prevWelcome = hub.welcome;
  hub.welcome = (app, hello) => {
    if (app !== APP) return prevWelcome ? prevWelcome(app, hello) : {};
    const bundled = bundledPhotoshopVersion();
    const pv = typeof hello.pluginVersion === "string" ? hello.pluginVersion : "0";
    return { update: { ...(cached ?? { server: version, latest: null, serverUpdate: false, howTo: "" }), pluginUpdate: bundled && isNewer(bundled, pv) ? bundled : null } };
  };
  const updatePlugin = async () => await hub.call(APP, "installUpdate", photoshopPackage(), 60_000);
  const prevRequests = hub.requests;
  hub.requests = async (app, what, msg) => {
    if (app !== APP) { if (prevRequests) return prevRequests(app, what, msg); throw new Error("Unknown app."); }
    const info = (await hub.connected()).find((a) => a.app === APP);
    if (what === "checkUpdate") return await updateInfo(info?.pluginVersion, true);
    if (what === "updatePlugin") return await updatePlugin();
    throw new Error(`Unknown request "${what}".`);
  };

  const call = async (cmd: string, args: Record<string, unknown>, timeoutMs?: number) => {
    await waitForPlugin(hub, PLUGIN_APPS.photoshop);
    return ok(await hub.call(APP, cmd, args, timeoutMs));
  };
  const write = async (cmd: string, args: Record<string, unknown>, timeoutMs?: number) => {
    await waitForPlugin(hub, PLUGIN_APPS.photoshop);
    return receipt(await hub.call(APP, cmd, args, timeoutMs));
  };

  server.registerTool(
    "ps_status",
    {
      title: "Photoshop status",
      description: "Check the connection to Photoshop and get its version, open documents and the active document. Also says what Photoshop is busy with if a command is running, queued or timed out. Call this first.",
      inputSchema: {},
      annotations: READ,
    },
    handle(async () => {
      const { info, starting } = await pluginStatus(hub, PLUGIN_APPS.photoshop, STATUS_WAIT_MS);
      if (starting) return ok(starting);
      if (!info) {
        return ok({
          connected: false,
          hint: "Open Photoshop (the plugin loads when Photoshop starts). Not installed? Run: npx -y adobe-mcp-server@latest install photoshop, then restart Photoshop.",
          hubPort: hub.port,
        });
      }
      const busy = describeActivity(await hub.activity(APP), "Photoshop");
      const t0 = Date.now();
      let res: Record<string, unknown>;
      try {
        // Status skips the command queue, so this answers even while a command is stuck.
        res = (await hub.call(APP, "status", {}, busy ? 5_000 : 15_000)) as Record<string, unknown>;
      } catch (e) {
        return ok({ connected: true, responding: false, error: (e as Error).message, busy, hub: hub.mode,
          hint: "Photoshop is connected but not answering. Look for an open dialog or a long operation in Photoshop." });
      }
      const u = await updateInfo(res.pluginVersion, false);
      const update = u.serverUpdate || u.pluginUpdate
        ? { ...(u.serverUpdate ? { server: `v${u.latest} is available: restart your AI app.` } : {}), ...(u.pluginUpdate ? { plugin: `Plugin v${u.pluginUpdate} is ready: call ps_update_plugin, then restart Photoshop.` } : {}) }
        : undefined;
      return ok({ connected: true, roundTripMs: Date.now() - t0, hub: hub.mode, ...res, update, busy });
    }),
  );

  server.registerTool(
    "ps_update_plugin",
    {
      title: "Update the Photoshop plugin",
      description: "Install the plugin version bundled with this server into Photoshop (the plugin writes its own files). Restart Photoshop afterwards.",
      inputSchema: {},
      annotations: WRITE,
    },
    handle(async () => { await waitForPlugin(hub, PLUGIN_APPS.photoshop); return receipt((await updatePlugin()) as Record<string, unknown>); }),
  );

  server.registerTool(
    "ps_document_info",
    {
      title: "Document and layers",
      description: "Read a document: size, resolution, mode, path, selection, history, and its layer tree (id, path, kind, visibility, opacity, blend mode, bounds, text). Paged over top-level layers.",
      inputSchema: {
        doc,
        depth: z.number().int().min(0).max(20).default(3).describe("How deep to list layers inside groups."),
        offset: z.number().int().min(0).default(0),
        limit: z.number().int().min(1).max(1000).default(200),
      },
      annotations: READ,
    },
    handle(async (args) => call("documentInfo", args, 60_000)),
  );

  server.registerTool(
    "ps_new_document",
    {
      title: "New document",
      description: "Create a new document with a size, resolution, color mode and background.",
      inputSchema: {
        name: z.string().optional(),
        width: z.number().positive().describe("Pixels."),
        height: z.number().positive().describe("Pixels."),
        resolution: z.number().positive().default(72).describe("Pixels per inch."),
        mode: z.enum(["rgb", "cmyk", "grayscale", "lab", "bitmap"]).optional(),
        fill: z.enum(["white", "black", "transparent"]).default("white"),
      },
      annotations: WRITE,
    },
    handle(async (args) => write("newDocument", args)),
  );

  server.registerTool(
    "ps_open",
    {
      title: "Open file",
      description: "Open an image or PSD in Photoshop.",
      inputSchema: { path: absPath },
      annotations: WRITE,
    },
    handle(async (args) => write("openDocument", args, 120_000)),
  );

  server.registerTool(
    "ps_save",
    {
      title: "Save / export",
      description: "Save the document, or save it to `path` as psd, png, jpg, gif or bmp (format from the extension). png/jpg/gif/bmp are saved as a copy by default, so the open document keeps its PSD. The file is checked on disk.",
      inputSchema: {
        doc,
        path: absPath.optional().describe("Omit to save in place (the document must have been saved before)."),
        format: z.enum(["psd", "png", "jpg", "gif", "bmp"]).optional(),
        quality: z.number().int().min(0).max(12).optional().describe("JPEG quality 0-12 (default 10)."),
        asCopy: z.boolean().optional(),
      },
      annotations: WRITE,
    },
    handle(async (args) => write("saveDocument", args, 300_000)),
  );

  server.registerTool(
    "ps_close",
    {
      title: "Close document",
      description: "Close a document. Unsaved changes are discarded unless save is true.",
      inputSchema: { doc, save: z.boolean().default(false) },
      annotations: DESTRUCTIVE,
    },
    handle(async (args) => write("closeDocument", args)),
  );

  server.registerTool(
    "ps_add_layer",
    {
      title: "Add layer",
      description:
        "Add a layer: pixel (empty), text, solid (color fill), group (optionally from existing layers) or adjustment (brightnessContrast, hueSaturation, vibrance, exposure, levels, blackAndWhite, photoFilter, invert). Lands above the selected layer.",
      inputSchema: {
        doc,
        type: z.enum(["pixel", "text", "solid", "group", "adjustment"]),
        name: z.string().optional(),
        text: z.string().optional().describe("text: the text."),
        fontSize: z.number().positive().optional().describe("text: size in points."),
        font: z.string().optional().describe('text: PostScript font name, e.g. "Arial-BoldMT".'),
        color: color.optional().describe("text color, or solid fill color."),
        position: xy.optional().describe("text: [x, y] of the baseline start, in pixels."),
        layers: z.array(layer).optional().describe("group: layers to move into it."),
        adjustment: z.enum(["brightnessContrast", "hueSaturation", "vibrance", "exposure", "levels", "blackAndWhite", "photoFilter", "invert"]).optional(),
        params: z
          .record(z.string(), z.unknown())
          .optional()
          .describe("adjustment values, e.g. {brightness, contrast} | {hue, saturation, lightness, colorize} | {vibrance, saturation} | {exposure, offset, gamma} | {inBlack, inWhite, gamma, outBlack, outWhite} | {tint} | {color, density}"),
        opacity: z.number().min(0).max(100).optional(),
        blendMode: z.string().optional().describe('e.g. "normal", "multiply", "screen", "overlay", "softLight".'),
      },
      annotations: WRITE,
    },
    handle(async (args) => write("addLayer", args)),
  );

  server.registerTool(
    "ps_set_layer",
    {
      title: "Change layer",
      description: "Change a layer: name, visibility, opacity, fill opacity, blend mode, lock, position (top-left, px), offset, scale (%), rotation (degrees) and text (contents, size, font, color, justification). Every field is read back.",
      inputSchema: {
        doc,
        layer: layer.optional().describe("Omit for the selected layer."),
        name: z.string().optional(),
        visible: z.boolean().optional(),
        opacity: z.number().min(0).max(100).optional(),
        fillOpacity: z.number().min(0).max(100).optional(),
        blendMode: z.string().optional(),
        locked: z.boolean().optional(),
        position: xy.optional().describe("Move the layer's top-left corner here (pixels)."),
        offset: xy.optional().describe("Move by [dx, dy] pixels."),
        scale: z.union([z.tuple([z.number()]), xy]).optional().describe("[percent] or [x%, y%]."),
        rotate: z.number().optional().describe("Degrees, clockwise."),
        text: z
          .object({
            contents: z.string().optional(),
            size: z.number().positive().optional(),
            font: z.string().optional(),
            color: color.optional(),
            justification: z.enum(["left", "center", "right"]).optional(),
          })
          .optional(),
      },
      annotations: WRITE,
    },
    handle(async (args) => write("setLayer", args)),
  );

  server.registerTool(
    "ps_layer_op",
    {
      title: "Layer operations",
      description: "duplicate, delete, select, rasterize, clip/unclip (clipping mask), moveTo (above/below/inside a target), bringToFront, sendToBack, merge several layers, or removeBackground (adds a mask that hides the background; checked).",
      inputSchema: {
        doc,
        op: z.enum(["duplicate", "delete", "select", "rasterize", "clip", "unclip", "moveTo", "bringToFront", "sendToBack", "merge", "removeBackground"]),
        layer: layer.optional(),
        layers: z.array(layer).optional().describe("merge: the layers."),
        target: layer.optional().describe("moveTo: the layer to move next to."),
        placement: z.enum(["above", "below", "inside"]).optional().describe("moveTo: default above. inside: into a group."),
        name: z.string().optional().describe("duplicate/merge: name for the result."),
      },
      annotations: DESTRUCTIVE,
    },
    handle(async (args) => write("layerOp", args)),
  );

  server.registerTool(
    "ps_filter",
    {
      title: "Apply filter",
      description: "Apply a filter to a pixel layer (inside the selection, if any). Checked by comparing the layer's pixels before and after. Smart Objects must be rasterized first.",
      inputSchema: {
        doc,
        layer: layer.optional(),
        filter: z.enum(["gaussianBlur", "motionBlur", "addNoise", "unsharpMask", "sharpen", "highPass", "median", "dustAndScratches", "despeckle"]),
        params: z
          .record(z.string(), z.unknown())
          .optional()
          .describe("{radius} | {angle, distance} | {amount, distribution, monochromatic} | {amount, radius, threshold}"),
      },
      annotations: WRITE,
    },
    handle(async (args) => write("filter", args, 120_000)),
  );

  server.registerTool(
    "ps_selection",
    {
      title: "Selection and fill",
      description: "Select all/none/invert, a rectangle or ellipse, a layer's pixels, or the main subject / sky (Photoshop's AI, runs on your computer); then optionally fill the selection with a color or clear it on `layer`. Use op keep to fill/clear the current selection.",
      inputSchema: {
        doc,
        op: z.enum(["all", "none", "invert", "rect", "ellipse", "layer", "subject", "sky", "keep"]),
        bounds: box.optional().describe("rect/ellipse."),
        mode: z.enum(["replace", "extend", "diminish", "intersect"]).optional().describe("Combine with the current selection."),
        feather: z.number().min(0).optional(),
        layer: layer.optional().describe("layer: whose pixels to select. fill/clear: which layer to paint on."),
        fill: color.optional(),
        fillOpacity: z.number().min(0).max(100).optional(),
        clear: z.boolean().optional().describe("Delete the selected pixels."),
        sampleAllLayers: z.boolean().optional().describe("subject/sky: look at all layers, not just `layer`."),
      },
      annotations: WRITE,
    },
    handle(async (args) => write("selection", args)),
  );

  server.registerTool(
    "ps_mask",
    {
      title: "Layer mask",
      description: "Add a layer mask (from the selection, or reveal/hide all), delete, apply, enable, disable or invert it, or read its status. Checked after each change.",
      inputSchema: {
        doc,
        layer: layer.optional(),
        op: z.enum(["add", "delete", "apply", "enable", "disable", "invert", "status"]),
        from: z.enum(["selection", "hideSelection", "revealAll", "hideAll"]).optional().describe("add: default selection if there is one, else revealAll."),
      },
      annotations: WRITE,
    },
    handle(async (args) => (args.op === "status" ? call("mask", args) : write("mask", args))),
  );

  server.registerTool(
    "ps_layer_style",
    {
      title: "Layer style",
      description: "Add or change a layer style (dropShadow, innerShadow, outerGlow, stroke, colorOverlay), hide one (enabled false), or clear all styles. Other styles on the layer are kept. Read back after setting.",
      inputSchema: {
        doc,
        layer: layer.optional(),
        style: z.enum(["dropShadow", "innerShadow", "outerGlow", "stroke", "colorOverlay", "clear"]),
        enabled: z.boolean().optional().describe("false hides the style. Default true."),
        params: z
          .object({
            color: color.optional(),
            opacity: z.number().min(0).max(100).optional(),
            size: z.number().min(0).optional().describe("Blur size, or stroke width, in pixels."),
            distance: z.number().min(0).optional().describe("Shadows."),
            angle: z.number().optional().describe("Shadows, degrees."),
            spread: z.number().min(0).optional().describe("Shadows/glow, pixels."),
            position: z.enum(["outside", "inside", "center"]).optional().describe("Stroke."),
            blendMode: z.string().optional(),
          })
          .optional(),
      },
      annotations: WRITE,
    },
    handle(async (args) => write("layerStyle", args)),
  );

  server.registerTool(
    "ps_canvas",
    {
      title: "Image size, canvas, color mode",
      description: "resizeImage (scale pixels), resizeCanvas (add/remove space), crop to bounds, trim transparent edges, flatten, mergeVisible, rotate (degrees), flip, or convert the whole document to another color mode, bit depth or ICC profile.",
      inputSchema: {
        doc,
        op: z.enum(["resizeImage", "resizeCanvas", "crop", "trim", "flatten", "mergeVisible", "rotate", "flip", "convert"]),
        width: z.number().positive().optional(),
        height: z.number().positive().optional(),
        resolution: z.number().positive().optional(),
        resample: z.string().optional().describe("resizeImage: bicubic (default), bilinear, nearestNeighbor, bicubicSharper, bicubicSmoother, preserveDetails, automatic."),
        anchor: z.string().optional().describe("resizeCanvas: e.g. middleCenter (default), topLeft, bottomRight."),
        bounds: box.optional().describe("crop."),
        angle: z.number().optional().describe("rotate."),
        axis: z.enum(["horizontal", "vertical"]).optional().describe("flip."),
        mode: z.enum(["rgb", "cmyk", "grayscale", "lab"]).optional().describe("convert."),
        bits: z.union([z.literal(8), z.literal(16), z.literal(32)]).optional().describe("convert: bits per channel."),
        profile: z.string().optional().describe('convert: ICC profile name, e.g. "sRGB IEC61966-2.1".'),
      },
      annotations: DESTRUCTIVE,
    },
    handle(async (args) => {
      if (args.op === "convert" && !args.mode && !args.bits && !args.profile) throw new Error("convert needs mode, bits or profile.");
      return write("canvas", args, 120_000);
    }),
  );

  server.registerTool(
    "ps_pixels",
    {
      title: "Read pixels",
      description: "Measure the document or one layer: exact color at points, and for an area (default: all of it) the average, main colors, brightness, contrast, clipped black/white and transparent share. Use it to check colors, exposure or empty space by numbers.",
      inputSchema: {
        doc,
        layer: layer.optional(),
        points: z.array(xy).max(50).optional().describe("[x, y] pixels to read."),
        bounds: box.optional(),
      },
      annotations: READ,
    },
    handle(async (args) => call("pixels", args, 60_000)),
  );

  server.registerTool(
    "ps_actions",
    {
      title: "Recorded Actions",
      description: "List the user's recorded Photoshop Actions, or play one on a document as a single undo step. An Action with dialogs or stops waits for the user.",
      inputSchema: {
        doc,
        op: z.enum(["list", "play"]).default("list"),
        action: z.string().optional().describe("play: exact name."),
        set: z.string().optional().describe("play: its set, if the name is not unique."),
      },
      annotations: DESTRUCTIVE,
    },
    handle(async (args) => {
      if (args.op === "list") return call("actions", args);
      if (!args.action) throw new Error("play needs action.");
      return write("actions", args, 600_000);
    }),
  );

  server.registerTool(
    "ps_place_image",
    {
      title: "Place image",
      description: "Place an image file as a Smart Object layer (embedded, or linked), optionally sized and positioned.",
      inputSchema: {
        doc,
        path: absPath,
        name: z.string().optional(),
        linked: z.boolean().default(false),
        position: xy.optional().describe("Top-left corner in pixels."),
        width: z.number().positive().optional().describe("Scale to this width (keeps the aspect ratio unless height is also given)."),
        height: z.number().positive().optional(),
      },
      annotations: WRITE,
    },
    handle(async (args) => write("placeImage", args, 120_000)),
  );

  server.registerTool(
    "ps_preview",
    {
      title: "Preview",
      description: "See the document (or one layer) as an image, to check your work visually. Does not change the document.",
      inputSchema: {
        doc,
        layer: layer.optional().describe("Only this layer."),
        maxSize: z.number().int().min(128).max(2048).default(1024).describe("Longest side in pixels."),
      },
      annotations: READ,
    },
    handle(async (args) => {
      await waitForPlugin(hub, PLUGIN_APPS.photoshop);
      const r = (await hub.call(APP, "preview", args, 60_000)) as { data: string; mimeType: string; width: number; height: number; document: unknown };
      return {
        content: [
          { type: "image", data: r.data, mimeType: r.mimeType },
          { type: "text", text: JSON.stringify({ width: r.width, height: r.height, document: r.document }) },
        ],
      };
    }),
  );

  server.registerTool(
    "ps_history",
    {
      title: "History / undo",
      description: "List the history, undo or redo steps, or jump to a history state. Each MCP change is one step named \"MCP: ...\".",
      inputSchema: {
        doc,
        op: z.enum(["list", "undo", "redo", "goto"]).default("list"),
        steps: z.number().int().min(1).optional(),
        index: z.number().int().min(0).optional().describe("goto: state index from list."),
        limit: z.number().int().min(1).max(500).optional(),
      },
      annotations: WRITE,
    },
    handle(async (args) => (args.op === "list" ? call("history", args) : write("history", args))),
  );

  if (process.env.PS_MCP_DISABLE_SCRIPT !== "1") {
    server.registerTool(
      "ps_run_js",
      {
        title: "Run Photoshop UXP JavaScript",
        description:
          "Escape hatch for anything the other tools don't cover: run JavaScript in the plugin (Photoshop UXP API). The code is an async function body; `return` a JSON-able value. In scope: ps, app, core, action (batchPlay), imaging, args, helpers {findDoc, findLayer, layerInfo, play(descriptors), solid(color), rgbDesc(color)}. Runs as one history step. Disable with PS_MCP_DISABLE_SCRIPT=1.",
        inputSchema: {
          code: z.string().describe("e.g. `const d = app.activeDocument; return d.layers.length;`"),
          args: z.record(z.string(), z.unknown()).optional(),
          undoName: z.string().optional(),
          modal: z.boolean().default(true).describe("false: run without a modal scope (reads only)."),
          timeoutSeconds: z.number().int().min(1).max(3600).default(60),
        },
        annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true },
      },
      handle(async ({ timeoutSeconds, ...args }) => call("runJs", args, timeoutSeconds * 1000)),
    );
  }
}
