import * as fs from "node:fs";
import * as path from "node:path";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { decodePcm, findBeats, findSilence, measureLoudness, requireFfmpeg } from "../../core/audio.js";
import { shrinkImage } from "../../core/image.js";
import { describeDialogs, dismissDialogs, getDialogs } from "./dialogs.js";
import { launchResult } from "../../core/app-tools.js";
import { describeActivity } from "../../core/hub.js";
import { describeStartup, launchedRecently, STATUS_WAIT_MS } from "../../core/startup.js";
import { AE_WINDOWS } from "./dialogs.js";
import { handle, ok, receipt } from "../../core/respond.js";
import { checkForUpdate } from "../../core/update.js";

declare const __VERSION__: string;
const VERSION = typeof __VERSION__ === "string" ? __VERSION__ : "dev";
import { AfterEffectsBridge } from "./bridge.js";
import { findAfterEffects, launchAfterEffects } from "./host.js";
import { backgroundInstalled, userBackgroundPath } from "./install.js";

// ------------------------------------------------------------ shared schemas
const comp = z
  .union([z.string(), z.number().int()])
  .optional()
  .describe("Comp name or numeric id; omit for the active comp.");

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
        "Check the connection to After Effects and get the version, open project, active comp and which bridge is in use. If a command is still running or timed out, says which one and for how long, and names any open dialog. Call this first.",
      inputSchema: {},
      annotations: READ,
    },
    handle(async () => {
      const ae = await findAfterEffects(true);
      const panel = bridge.panelStatus();
      if (!ae?.running && !panel.alive && !launchedRecently(AE_WINDOWS)) {
        return ok({
          connected: false,
          installed: ae ? { executable: ae.executable, version: ae.year } : null,
          hint: ae ? "After Effects is installed but not running. Use ae_launch or open it." : "After Effects was not found.",
        });
      }
      // After Effects runs one script at a time. If a command is in progress, answer from
      // what we know instead of queueing behind it.
      const act = bridge.activity();
      const busy = describeActivity(act, "After Effects");
      if (act.running) {
        const dialog = describeDialogs(await getDialogs());
        return ok({
          connected: true, responding: "busy", panelOpen: panel.alive, busy,
          ...(dialog ? { dialog, hint: "A dialog is open in After Effects. Call ae_dialogs to read or dismiss it." } : {}),
        });
      }
      const starting = describeStartup("After Effects", "ae", await bridge.waitUntilStarted(STATUS_WAIT_MS));
      if (starting) return ok({ connected: false, starting: true, message: starting.message, hint: starting.hint });
      const res = await bridge.call("status", {}, { timeoutMs: 20_000 });
      const upd = await checkForUpdate(VERSION).catch(() => null);
      return ok({
        connected: true, transport: res.transport, roundTripMs: res.ms, panelOpen: panel.alive,
        panelVersion: panel.info?.version, serverVersion: VERSION,
        route: res.transport === "cli" ? "command line" : panel.info?.runner === "background" ? "background runner" : "panel",
        ...(res.transport === "cli" ? {
          focusWarning: "Commands are going through After Effects' command line, which brings AE to the front each time.",
          hint: backgroundInstalled()
            ? `The background runner is installed but not loaded in this AE session: restart After Effects, or run File > Scripts > Run Script File... > ${userBackgroundPath()} once.`
            : "Run `npx -y adobe-mcp-server@latest install` (as administrator on Windows) and restart After Effects, so commands run in the background.",
        } : {}),
        ...(upd?.available ? { update: { latest: upd.latest, howTo: upd.howTo } } : {}),
        ...(res.value as object),
        ...(busy ? { busy } : {}),
      });
    }),
  );

  server.registerTool(
    "ae_launch",
    {
      title: "Launch After Effects",
      description: "Start After Effects (optionally opening a .aep project) and wait until it has loaded (up to 45 s; if it needs longer, the next command waits for the rest).",
      inputSchema: { project: absPath.optional().describe("Absolute path to an .aep file to open.") },
      annotations: WRITE,
    },
    handle(async ({ project }) => {
      const ae = await findAfterEffects(true);
      if (!ae) throw new Error("After Effects is not installed (or set AE_MCP_EXECUTABLE).");
      if (!ae.running) await launchAfterEffects(ae, project);
      return ok({
        ...(ae.running ? { alreadyRunning: true } : { launched: ae.executable }),
        ...(await launchResult("After Effects", "ae", () => bridge.waitUntilStarted(STATUS_WAIT_MS))),
      });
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
    "ae_analyze_audio",
    {
      title: "Beats, pauses and loudness of audio",
      description:
        "Analyze a footage layer's audio (or any file by path): beats and tempo, pauses, loudness (LUFS, true peak). Times are comp seconds for a layer. markers: \"layer\" or \"comp\" adds markers at the beats (or pauses), ready for expressions or beat-synced animation. Needs ffmpeg.",
      inputSchema: {
        comp,
        layer: layer.optional(),
        path: absPath.optional(),
        analyses: z.array(z.enum(["beats", "silence", "loudness"])).default(["beats"]),
        sensitivity: z.number().min(0).max(1).optional().describe("Beats: 0-1, higher finds more onsets."),
        markers: z.enum(["none", "layer", "comp"]).default("none"),
      },
      annotations: WRITE,
    },
    handle(async (args) => {
      requireFfmpeg();
      if ((args.layer === undefined) === (args.path === undefined)) throw new Error("Give layer or path.");
      let file = args.path as string, offset = 0, from = 0, dur: number | undefined, speed = 1;
      const out: Record<string, unknown> = {};
      if (args.layer !== undefined) {
        const src = (await bridge.call("layerSource", { comp: args.comp, layer: args.layer })).value as Record<string, number | string | boolean>;
        file = src.path as string;
        speed = 100 / ((src.stretch as number) || 100);
        // Only the part of the media that plays in the comp.
        offset = src.startTime as number;
        from = Math.max(0, ((src.inPoint as number) - offset) * speed);
        dur = ((src.outPoint as number) - (src.inPoint as number)) * speed;
        out.layer = { name: src.layer, index: src.index, path: file };
        if (src.timeRemap) out.warning = "Time remapping is on; times assume normal playback.";
        if (speed !== 1) out.note = `Layer stretch ${src.stretch}%: times are converted to comp time.`;
      }
      const toComp = (t: number) => Math.round((offset + (from + t) / speed) * 1000) / 1000;
      const want = new Set(args.analyses);
      if (want.has("loudness")) out.loudness = await measureLoudness(file, { start: from, duration: dur });
      let beats: number[] = [], pauses: { start: number; end: number }[] = [];
      if (want.has("beats") || want.has("silence")) {
        const rate = want.has("beats") ? 22050 : 8000;
        const pcm = await decodePcm(file, { start: from, duration: dur, rate });
        if (want.has("beats")) {
          const b = findBeats(pcm, rate, { sensitivity: args.sensitivity });
          beats = b.beats.map(toComp);
          out.beats = { bpm: b.bpm, confidence: b.confidence, count: beats.length, beats: beats.slice(0, 400), onsets: b.onsets.map(toComp).slice(0, 400) };
        }
        if (want.has("silence")) {
          const s = findSilence(pcm, rate);
          pauses = s.silences.map((x) => ({ start: toComp(x.start), end: toComp(x.end) }));
          out.silence = { thresholdDb: s.thresholdDb, pauses: pauses.slice(0, 400) };
        }
      }
      out.times = args.layer !== undefined ? "comp seconds" : "seconds from the start of the file";
      if (args.markers !== "none") {
        if (args.markers === "layer" && args.layer === undefined) throw new Error("markers: \"layer\" needs a layer.");
        const list = beats.length ? beats.map((t, i) => ({ time: t, comment: "Beat " + (i + 1) })) : pauses.map((p) => ({ time: p.start, duration: Math.round((p.end - p.start) * 1000) / 1000, comment: "Pause" }));
        if (!list.length) throw new Error("Nothing found to mark.");
        const res = await bridge.call("addMarkers", { comp: args.comp, layer: args.markers === "layer" ? args.layer : undefined, markers: list.slice(0, 2000) }, { undo: "MCP: Audio markers", label: "addMarkers" });
        out.markers = res.value;
      }
      return ok(out);
    }),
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
