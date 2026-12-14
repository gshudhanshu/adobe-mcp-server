import * as fs from "node:fs";
import * as path from "node:path";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { shrinkImage } from "../../core/image.js";
import { dismissDialogs, getDialogs } from "./dialogs.js";
import { handle, ok, receipt } from "../../core/respond.js";
import { checkForUpdate } from "../../core/update.js";

declare const __VERSION__: string;
const VERSION = typeof __VERSION__ === "string" ? __VERSION__ : "dev";
import { AfterEffectsBridge } from "./bridge.js";
import { findAfterEffects, launchAfterEffects } from "./host.js";

// ------------------------------------------------------------ shared schemas
const comp = z
  .union([z.string(), z.number().int()])
  .optional()
  .describe("Composition name, or numeric comp id. Omit to use the active comp.");

const layer = z
  .union([z.number().int().positive(), z.string(), z.object({ id: z.number().int() })])
  .describe("Layer: 1-based index, exact name, or { id } (stable across reorders).");

const color = z
  .union([z.string().regex(/^#?[0-9a-fA-F]{3}([0-9a-fA-F]{3})?$/), z.array(z.number()).length(3)])
  .describe('Color as "#rrggbb" or [r,g,b] (0-1 or 0-255).');

const textStyle = z
  .object({
    text: z.string().optional(),
    font: z.string().optional().describe("PostScript font name, e.g. \"Montserrat-Bold\"."),
    fontSize: z.number().positive().optional(),
    fillColor: color.optional(),
    strokeColor: color.optional(),
    strokeWidth: z.number().optional(),
    tracking: z.number().optional(),
    leading: z.number().optional(),
    justification: z.enum(["left", "center", "right"]).optional(),
  })
  .describe("Text styling.");

const value = z
  .unknown()
  .describe("Property value: number, array ([x,y] / [x,y,z]), color, string or text style object for Source Text.");

const absPath = z
  .string()
  .refine((p) => path.isAbsolute(p), { message: "Use an absolute path (e.g. C:\\Users\\me\\clip.mp4 or /Users/me/clip.mp4)." });

const READ = { readOnlyHint: true, destructiveHint: false, openWorldHint: false } as const;
const WRITE = { readOnlyHint: false, destructiveHint: false, openWorldHint: false } as const;
const DESTRUCTIVE = { readOnlyHint: false, destructiveHint: true, openWorldHint: false } as const;

export function registerAfterEffectsTools(server: McpServer, bridge = new AfterEffectsBridge()) {
  const call = async (op: string, args: Record<string, unknown>, undo?: string, timeoutMs?: number) => {
    const res = await bridge.call(op, args, { undo, timeoutMs });
    return ok(res.value);
  };
  /** Writes: the result carries an outcome (verified / partial / not_applied) from AE's readback. */
  const write = async (op: string, args: Record<string, unknown>, undo?: string, timeoutMs?: number) => {
    const res = await bridge.call(op, args, { undo, timeoutMs, label: op });
    return receipt(res.value);
  };

  // ------------------------------------------------------------- status
  server.registerTool(
    "ae_status",
    {
      title: "After Effects status",
      description:
        "Check the connection to After Effects and get the version, open project, active comp and which bridge is in use. Call this first.",
      inputSchema: {},
      annotations: READ,
    },
    handle(async () => {
      const ae = await findAfterEffects(true);
      const panel = bridge.panelStatus();
      if (!ae?.running && !panel.alive) {
        return ok({
          connected: false,
          installed: ae ? { executable: ae.executable, version: ae.year } : null,
          hint: ae ? "After Effects is installed but not running. Use ae_launch or open it." : "After Effects was not found.",
        });
      }
      const res = await bridge.call("status", {}, { timeoutMs: 20_000 });
      const upd = await checkForUpdate(VERSION).catch(() => null);
      return ok({
        connected: true, transport: res.transport, roundTripMs: res.ms, panelOpen: panel.alive,
        panelVersion: panel.info?.version, serverVersion: VERSION,
        ...(upd?.available ? { update: { latest: upd.latest, howTo: upd.howTo } } : {}),
        ...(res.value as object),
      });
    }),
  );

  server.registerTool(
    "ae_launch",
    {
      title: "Launch After Effects",
      description: "Start After Effects (optionally opening a .aep project). Returns immediately; call ae_status after ~30s.",
      inputSchema: { project: absPath.optional().describe("Absolute path to an .aep file to open.") },
      annotations: WRITE,
    },
    handle(async ({ project }) => {
      const ae = await findAfterEffects(true);
      if (!ae) throw new Error("After Effects is not installed (or set AE_MCP_EXECUTABLE).");
      if (ae.running) return ok({ alreadyRunning: true });
      await launchAfterEffects(ae, project);
      return ok({ launching: ae.executable });
    }),
  );

  // -------------------------------------------------------------- reading
  server.registerTool(
    "ae_project_overview",
    {
      title: "Project overview",
      description: "List compositions (and optionally footage and folders) in the open project with ids, sizes, durations and frame rates.",
      inputSchema: {
        include: z.enum(["comps", "all"]).default("comps").describe("\"all\" also lists footage, solids and folders."),
        offset: z.number().int().min(0).default(0).describe("Skip this many items (use nextOffset from the previous page)."),
        limit: z.number().int().min(1).max(1000).default(200),
      },
      annotations: READ,
    },
    handle(async (args) => call("projectOverview", args)),
  );

  server.registerTool(
    "ae_comp_info",
    {
      title: "Composition info",
      description:
        "Get a composition's settings, its layers (index, id, type, timing, parent, effects, text) and markers. Large comps come in pages: pass nextOffset back as offset. Use brief for a compact layer list.",
      inputSchema: {
        comp,
        offset: z.number().int().min(0).default(0).describe("Skip this many layers."),
        limit: z.number().int().min(1).max(500).default(100).describe("Layers per page."),
        brief: z.boolean().default(false).describe("Only index, id, name, type, in/out and enabled per layer."),
      },
      annotations: READ,
    },
    handle(async (args) => call("compInfo", args)),
  );

  server.registerTool(
    "ae_layer_info",
    {
      title: "Layer properties",
      description:
        "Get a layer's property tree with current values, keyframes and expressions. Use `groups` (e.g. [\"Transform\",\"Effects\"]) and `onlyChanged` to keep it small.",
      inputSchema: {
        comp,
        layer,
        groups: z.array(z.string()).optional().describe("Top-level groups to include, by name or matchName."),
        onlyChanged: z.boolean().default(false).describe("Only properties that are animated, expression-driven or changed from default."),
        depth: z.number().int().min(1).max(8).default(4),
      },
      annotations: READ,
    },
    handle(async (args) => call("layerInfo", args)),
  );

  server.registerTool(
    "ae_list_effects",
    {
      title: "Search installed effects",
      description: "Search the effects installed in After Effects (including third-party plug-ins) by name or category.",
      inputSchema: {
        search: z.string().optional().describe("Part of the display name or matchName, e.g. \"blur\"."),
        category: z.string().optional(),
        limit: z.number().int().min(1).max(500).default(50),
      },
      annotations: READ,
    },
    handle(async (args) => call("listEffects", args)),
  );

  // ---------------------------------------------------------------- comps
  server.registerTool(
    "ae_create_comp",
    {
      title: "Create composition",
      description: "Create a composition and open it in the viewer.",
      inputSchema: {
        name: z.string(),
        width: z.number().int().positive().default(1920),
        height: z.number().int().positive().default(1080),
        duration: z.number().positive().default(10).describe("Seconds."),
        frameRate: z.number().positive().default(30),
        pixelAspect: z.number().positive().default(1),
        bgColor: color.optional(),
        open: z.boolean().default(true),
      },
      annotations: WRITE,
    },
    handle(async (args) => write("createComp", args, `MCP: Create comp ${args.name}`)),
  );

  server.registerTool(
    "ae_set_comp",
    {
      title: "Change composition settings",
      description: "Change a composition's name, size, duration, frame rate, background, work area, current time or motion blur switch.",
      inputSchema: {
        comp,
        settings: z.object({
          name: z.string().optional(),
          width: z.number().int().positive().optional(),
          height: z.number().int().positive().optional(),
          duration: z.number().positive().optional(),
          frameRate: z.number().positive().optional(),
          bgColor: color.optional(),
          workArea: z.tuple([z.number(), z.number()]).optional().describe("[start, end] in seconds."),
          time: z.number().optional().describe("Move the playhead (seconds)."),
          motionBlur: z.boolean().optional(),
          open: z.boolean().optional().describe("Open the comp in the viewer."),
        }),
      },
      annotations: WRITE,
    },
    handle(async (args) => write("setComp", args, "MCP: Composition settings")),
  );

  // --------------------------------------------------------------- layers
  server.registerTool(
    "ae_add_layer",
    {
      title: "Add layer",
      description:
        "Add a text, solid, adjustment, shape (rect/ellipse/polygon/star), null, camera, light or footage layer. Returns the new layer with its stable id.",
      inputSchema: {
        comp,
        type: z.enum(["text", "solid", "adjustment", "shape", "null", "camera", "light", "footage"]),
        name: z.string().optional(),
        text: z.string().optional().describe("Text layers: the text."),
        style: textStyle.optional().describe("Text layers: font, size, colors, justification."),
        boxSize: z.tuple([z.number(), z.number()]).optional().describe("Text layers: make paragraph (box) text of this size."),
        color: color.optional().describe("Solid layers: fill color."),
        width: z.number().int().positive().optional().describe("Solid layers (default: comp width)."),
        height: z.number().int().positive().optional(),
        shape: z
          .object({
            kind: z.enum(["rect", "ellipse", "polygon", "star"]).default("rect"),
            size: z.tuple([z.number(), z.number()]).optional(),
            roundness: z.number().optional(),
            points: z.number().int().optional(),
            radius: z.number().optional(),
            innerRadius: z.number().optional(),
            fill: color.nullable().optional().describe("null for no fill."),
            stroke: color.optional(),
            strokeWidth: z.number().optional(),
          })
          .optional()
          .describe("Shape layers."),
        lightType: z.enum(["parallel", "spot", "point", "ambient"]).optional(),
        itemId: z.number().int().optional().describe("Footage layers: project item id (from ae_import or ae_project_overview)."),
        position: z.array(z.number()).optional().describe("[x, y] or [x, y, z]."),
        startTime: z.number().optional(),
        inPoint: z.number().optional(),
        outPoint: z.number().optional(),
        threeD: z.boolean().optional(),
        index: z.number().int().positive().optional().describe("Place below this layer index (default: top)."),
      },
      annotations: WRITE,
    },
    handle(async (args) => write("addLayer", args, `MCP: Add ${args.type} layer`)),
  );

  server.registerTool(
    "ae_set_layer",
    {
      title: "Set layer attributes and properties",
      description:
        "Set layer switches/timing/parent and any property values in one undo step. Property keys are paths like \"Position\", \"Transform/Opacity\", \"Text/Source Text\", \"Effects/Gaussian Blur/Blurriness\". Every value is read back; the result lists what was applied and what failed.",
      inputSchema: {
        comp,
        layer,
        attributes: z
          .object({
            name: z.string().optional(),
            enabled: z.boolean().optional(),
            solo: z.boolean().optional(),
            shy: z.boolean().optional(),
            locked: z.boolean().optional(),
            label: z.number().int().min(0).max(16).optional(),
            startTime: z.number().optional(),
            inPoint: z.number().optional(),
            outPoint: z.number().optional(),
            threeD: z.boolean().optional(),
            motionBlur: z.boolean().optional(),
            blendingMode: z
              .enum(["normal", "add", "screen", "multiply", "overlay", "softLight", "hardLight", "colorDodge", "colorBurn", "darken", "lighten", "difference", "color", "luminosity", "hue", "saturation"])
              .optional(),
            parent: z.union([layer, z.null()]).optional().describe("Parent layer, or null to unparent."),
          })
          .optional(),
        properties: z.record(z.string(), value).optional().describe("Map of property path -> value."),
        overrideKeyframes: z.boolean().default(false).describe("Remove existing keyframes before setting a static value."),
      },
      annotations: WRITE,
    },
    handle(async (args) => write("setLayer", args, "MCP: Set layer")),
  );

  server.registerTool(
    "ae_keyframes",
    {
      title: "Animate with keyframes",
      description:
        "Add keyframes to one property. Default interpolation is a smooth ease (33% influence); use linear, hold, easeIn, easeOut or set easeIn/easeOut influence (0.1-100) per key.",
      inputSchema: {
        comp,
        layer,
        property: z.string().describe("Property path, e.g. \"Position\", \"Scale\", \"Opacity\", \"Effects/Glow/Glow Intensity\"."),
        keyframes: z
          .array(
            z.object({
              time: z.number().describe("Seconds (comp time)."),
              value,
              interpolation: z.enum(["ease", "easeIn", "easeOut", "linear", "hold"]).optional(),
              easeIn: z.number().min(0.1).max(100).optional(),
              easeOut: z.number().min(0.1).max(100).optional(),
            }),
          )
          .min(1),
        interpolation: z.enum(["ease", "easeIn", "easeOut", "linear", "hold"]).default("ease"),
        replace: z.boolean().default(false).describe("Delete existing keyframes on this property first."),
      },
      annotations: WRITE,
    },
    handle(async (args) => write("setKeyframes", args, `MCP: Keyframe ${args.property}`)),
  );

  server.registerTool(
    "ae_expression",
    {
      title: "Set expression",
      description: "Set (or clear with \"\") an expression on a property. Returns the evaluated value and any expression error.",
      inputSchema: {
        comp,
        layer,
        property: z.string(),
        expression: z.string().describe("Expression source (JavaScript engine). Empty string removes it."),
      },
      annotations: WRITE,
    },
    handle(async (args) => write("setExpression", args, `MCP: Expression on ${args.property}`)),
  );

  server.registerTool(
    "ae_add_effect",
    {
      title: "Add effect",
      description:
        "Apply an installed effect by display name (\"Gaussian Blur\") or matchName (\"ADBE Gaussian Blur 2\") and set its parameters. Returns all parameters with their values.",
      inputSchema: {
        comp,
        layer,
        effect: z.string(),
        name: z.string().optional().describe("Rename the effect instance."),
        settings: z.record(z.string(), value).optional().describe("Parameter name -> value, e.g. { \"Blurriness\": 20 }."),
        listParameters: z.boolean().default(true),
      },
      annotations: WRITE,
    },
    handle(async (args) => write("addEffect", args, `MCP: Add ${args.effect}`)),
  );

  server.registerTool(
    "ae_markers",
    {
      title: "Add markers",
      description: "Add comp markers, or layer markers when `layer` is given.",
      inputSchema: {
        comp,
        layer: layer.optional(),
        markers: z.array(z.object({ time: z.number(), comment: z.string().optional(), duration: z.number().optional() })).min(1),
      },
      annotations: WRITE,
    },
    handle(async (args) => write("addMarkers", args, "MCP: Add markers")),
  );

  server.registerTool(
    "ae_layer_op",
    {
      title: "Layer operations",
      description: "Duplicate, delete, reorder, select, set a track matte, or precompose layers.",
      inputSchema: {
        comp,
        op: z.enum(["duplicate", "delete", "moveTo", "select", "trackMatte", "precompose"]),
        layer: layer.optional().describe("Target layer (all ops except precompose)."),
        layers: z.array(layer).optional().describe("precompose: layers to move into the new comp."),
        index: z.number().int().positive().optional().describe("moveTo: new 1-based index."),
        name: z.string().optional().describe("duplicate/precompose: name for the result."),
        matteLayer: layer.optional().describe("trackMatte: layer to use as the matte."),
        matteType: z.enum(["alpha", "alphaInverted", "luma", "lumaInverted"]).optional(),
        moveAllAttributes: z.boolean().optional(),
      },
      annotations: DESTRUCTIVE,
    },
    handle(async (args) => write("layerOps", args, `MCP: ${args.op}`)),
  );

  // ----------------------------------------------------- workarounds
  server.registerTool(
    "ae_split_layer",
    {
      title: "Split layer",
      description: "Split a layer at a time, like Edit > Split Layer: the layer ends there and a duplicate starts there. Both are returned.",
      inputSchema: {
        comp,
        layer,
        time: z.number().optional().describe("Comp time in seconds (snapped to a frame). Omit for the current time."),
        name: z.string().optional().describe("Name for the second part."),
      },
      annotations: WRITE,
    },
    handle(async (args) => write("splitLayer", args, "MCP: split layer")),
  );

  server.registerTool(
    "ae_sequence_layers",
    {
      title: "Sequence layers",
      description: "Place layers one after another in the given order (Animation > Keyframe Assistant > Sequence Layers), optionally overlapping.",
      inputSchema: {
        comp,
        layers: z.array(layer).min(1).describe("Layers in playback order."),
        start: z.number().optional().describe("Start time of the first layer in seconds. Default: where it starts now."),
        overlap: z.number().min(0).optional().describe("Seconds each layer overlaps the previous one."),
      },
      annotations: WRITE,
    },
    handle(async (args) => write("sequenceLayers", args, "MCP: sequence layers")),
  );

  server.registerTool(
    "ae_layer_style",
    {
      title: "Layer style",
      description:
        "Turn a Layer Style (drop shadow, stroke, glow, …) on or off. Returns the style's properties; set them with ae_set_layer using the returned path, e.g. \"ADBE Layer Styles/dropShadow/enabled/dropShadow/opacity\".",
      inputSchema: {
        comp,
        layer,
        style: z.enum(["dropShadow", "innerShadow", "outerGlow", "innerGlow", "bevelEmboss", "satin", "colorOverlay", "gradientOverlay", "stroke"]),
        enabled: z.boolean().optional().describe("Default true."),
      },
      annotations: WRITE,
    },
    handle(async (args) => write("layerStyle", args, "MCP: layer style")),
  );

  server.registerTool(
    "ae_layer_command",
    {
      title: "Layer menu command",
      description:
        "Run a layer command that only exists as a menu item, by its language-independent id, and check the new layers it made: audioToKeyframes (Keyframe Assistant > Convert Audio to Keyframes), shapesFromVectorLayer (Create Shapes from Vector Layer), createShapesFromText.",
      inputSchema: {
        comp,
        command: z.enum(["audioToKeyframes", "shapesFromVectorLayer", "createShapesFromText"]),
        layers: z.array(layer).min(1).describe("Layers to run it on."),
      },
      annotations: WRITE,
    },
    handle(async (args) => write("layerCommand", args, `MCP: ${args.command}`)),
  );

  server.registerTool(
    "ae_collect_files",
    {
      title: "Collect files",
      description:
        "Copy the project's footage into <folder>/Footage, relink it there and save the project into <folder> (like File > Dependencies > Collect Files). Image sequences are listed as skipped.",
      inputSchema: {
        folder: absPath.describe("Destination folder (created if missing)."),
        projectName: z.string().optional().describe("Project file name. Default: the current name."),
        usedOnly: z.boolean().optional().describe("Only footage used in a comp."),
      },
      annotations: WRITE,
    },
    handle(async (args) => write("collectFiles", args, undefined, 600_000)),
  );

  server.registerTool(
    "ae_label_colors",
    {
      title: "Label colors",
      description: "Read the 16 label colors and names, or change some. Stored in After Effects preferences; the UI may show changes after a restart.",
      inputSchema: {
        set: z
          .array(z.object({ label: z.number().int().min(1).max(16), color: color.optional(), name: z.string().optional() }))
          .optional()
          .describe("Labels to change. Omit to read."),
      },
      annotations: WRITE,
    },
    handle(async (args) => (args.set?.length ? write("labelColors", args) : call("labelColors", args))),
  );

  server.registerTool(
    "ae_color_settings",
    {
      title: "Project color settings",
      description:
        "Read or change project color management: engine (adobe or ocio, e.g. for ACES), OCIO config file, bit depth, working space, linear blending. Every change is read back.",
      inputSchema: {
        engine: z.enum(["adobe", "ocio"]).optional(),
        ocioConfig: z.string().optional().describe("OCIO config name or path (engine ocio)."),
        bitsPerChannel: z.union([z.literal(8), z.literal(16), z.literal(32)]).optional(),
        workingSpace: z.string().optional().describe("Working color profile name; listProfiles shows the choices."),
        linearBlending: z.boolean().optional(),
        linearizeWorkingSpace: z.boolean().optional(),
        listProfiles: z.boolean().optional().describe("Also return the available color profiles."),
      },
      annotations: WRITE,
    },
    handle(async (args) => {
      const changes = ["engine", "ocioConfig", "bitsPerChannel", "workingSpace", "linearBlending", "linearizeWorkingSpace"].some((k) => (args as Record<string, unknown>)[k] !== undefined);
      return changes ? write("colorSettings", args, "MCP: color settings") : call("colorSettings", args);
    }),
  );

  // --------------------------------------------------------------- project
  server.registerTool(
    "ae_import",
    {
      title: "Import files",
      description: "Import footage, images, audio or image sequences into the project, optionally adding them to a comp.",
      inputSchema: {
        paths: z.array(absPath).min(1).describe("Absolute file paths."),
        sequence: z.boolean().default(false).describe("Import numbered images as one sequence."),
        addToComp: z.union([z.string(), z.number().int()]).optional().describe("Comp name or id to add the imported items to."),
      },
      annotations: WRITE,
    },
    handle(async (args) => write("importFiles", args, "MCP: Import")),
  );

  server.registerTool(
    "ae_preview_frame",
    {
      title: "See a frame",
      description:
        "Render one frame of a comp and return it as an image so you can check your work visually. Does not change the project.",
      inputSchema: {
        comp,
        time: z.number().optional().describe("Seconds. Defaults to the current playhead time."),
        maxSize: z.number().int().min(128).max(2048).default(1024).describe("Longest side of the returned image in pixels."),
      },
      annotations: READ,
    },
    handle(async ({ comp: c, time, maxSize }) => {
      const file = path.join(bridge.previewsDir, `frame-${Date.now()}.png`);
      const res = await bridge.call<{ comp: string; time: number; width: number; height: number; bgColor?: number[] }>(
        "saveFrame", { comp: c, time, path: file }, { timeoutMs: 60_000, waitForFile: file, waitForFileTimeoutMs: 120_000 },
      );
      try {
        const img = await shrinkImage(file, maxSize, 85, res.value.bgColor);
        return {
          content: [
            { type: "image", data: img.data.toString("base64"), mimeType: img.mimeType },
            { type: "text", text: JSON.stringify(res.value) },
          ],
        };
      } finally {
        try { fs.unlinkSync(file); } catch { /* ignore */ }
      }
    }),
  );

  server.registerTool(
    "ae_render",
    {
      title: "Render",
      description:
        "Add a comp to the Render Queue, optionally applying output-module / render-settings templates, and optionally render it now (blocks After Effects until done).",
      inputSchema: {
        comp,
        outputPath: absPath.optional().describe("Absolute output file path."),
        outputModuleTemplate: z.string().optional().describe("e.g. \"H.264 - Match Render Settings - 15 Mbps\" or \"Lossless\"."),
        renderSettingsTemplate: z.string().optional().describe("e.g. \"Best Settings\"."),
        renderNow: z.boolean().default(false),
      },
      annotations: WRITE,
    },
    handle(async (args) => write("render", args, undefined, args.renderNow ? 3_600_000 : 60_000)),
  );

  server.registerTool(
    "ae_save_project",
    {
      title: "Save project",
      description: "Save the project (to `path` for Save As).",
      inputSchema: { path: absPath.optional().describe("Absolute .aep path for Save As.") },
      annotations: WRITE,
    },
    handle(async (args) => write("saveProject", args)),
  );

  server.registerTool(
    "ae_undo",
    {
      title: "Undo / redo",
      description: "Undo or redo steps. Every change this server makes is a single undo step named \"MCP: ...\".",
      inputSchema: {
        action: z.enum(["undo", "redo"]).default("undo"),
        steps: z.number().int().min(1).max(50).default(1),
      },
      annotations: DESTRUCTIVE,
    },
    handle(async (args) => call("history", args)),
  );

  server.registerTool(
    "ae_dialogs",
    {
      title: "Check or close After Effects dialogs",
      description:
        "See whether After Effects is blocked by a modal dialog (error popups, warnings) and read its text, or close it. \"dismiss\" closes it like Esc / the window's close button: OK for error boxes, Cancel for questions, so it never confirms a destructive choice. Windows only.",
      inputSchema: { action: z.enum(["check", "dismiss"]).default("check") },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    handle(async ({ action }) => {
      if (action === "check") {
        const state = await getDialogs(bridge.previewsDir);
        const content: CallToolResult["content"] = [];
        for (const d of state.dialogs) {
          if (!d.screenshot) continue;
          try {
            const img = await shrinkImage(d.screenshot, 800);
            content.push({ type: "image", data: img.data.toString("base64"), mimeType: img.mimeType });
          } catch { /* text result still useful */ }
          try { fs.unlinkSync(d.screenshot); } catch { /* ignore */ }
          delete d.screenshot;
        }
        content.push({ type: "text", text: JSON.stringify(state) + (content.length ? "\nThe image shows the dialog as the user sees it." : "") });
        return { content };
      }
      const before = await dismissDialogs();
      await new Promise((r) => setTimeout(r, 400));
      const after = await getDialogs();
      return ok({ closed: before.dialogs, stillBlocked: after.blocked, remaining: after.dialogs });
    }),
  );

  server.registerTool(
    "ae_logs",
    {
      title: "Recent bridge log",
      description: "Show the most recent commands sent to After Effects with timing, transport and errors. Useful when something failed or felt slow.",
      inputSchema: { count: z.number().int().min(1).max(200).default(30) },
      annotations: READ,
    },
    handle(async ({ count }) => ok(bridge.readLog(count))),
  );

  if (process.env.AE_MCP_DISABLE_SCRIPT !== "1") {
    server.registerTool(
      "ae_run_script",
      {
        title: "Run ExtendScript",
        description:
          "Escape hatch: run ExtendScript (ES3) inside After Effects for anything the other tools don't cover. The code is a function body: `return` a JSON-able value. `args` holds your input, and helpers are in scope: AEMCP.findComp(ref), AEMCP.findLayer(comp, ref), AEMCP.findProperty(layer, \"Transform/Position\"), AEMCP.color(\"#ff0000\"). Runs as one undo step. Disable with AE_MCP_DISABLE_SCRIPT=1.",
        inputSchema: {
          code: z.string().describe("Function body, e.g. `var c = AEMCP.findComp(); return c.numLayers;`"),
          args: z.record(z.string(), z.unknown()).optional(),
          undoName: z.string().default("MCP: Script"),
          timeoutSeconds: z.number().int().min(1).max(3600).default(60),
        },
        annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true },
      },
      handle(async ({ code, args, undoName, timeoutSeconds }) => {
        const res = await bridge.run(code, args ?? {}, { undo: undoName, timeoutMs: timeoutSeconds * 1000 });
        return ok(res.value ?? null);
      }),
    );
  }
}
