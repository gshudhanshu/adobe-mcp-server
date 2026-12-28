import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { describeActivity, type Hub } from "../../core/hub.js";
import { PLUGIN_APPS, pluginStatus, waitForPlugin } from "../../core/plugin-start.js";
import { STATUS_WAIT_MS } from "../../core/startup.js";
import { shrinkImage, waitForStableFile } from "../../core/image.js";
import { bridgeRoot } from "../../core/paths.js";
import { handle, ok, receipt } from "../../core/respond.js";
import { checkForUpdate, isNewer } from "../../core/update.js";
import { toPremiereTranscript } from "./transcript.js";
import { registerPremiereAudioTools } from "./audio-tools.js";
import { bundledPluginVersion, pluginPackage } from "./install.js";

const APP = "premiere";
const READ = { readOnlyHint: true, destructiveHint: false, openWorldHint: false } as const;
const WRITE = { readOnlyHint: false, destructiveHint: false, openWorldHint: false } as const;

const absPath = z
  .string()
  .refine((p) => path.isAbsolute(p), { message: "Use an absolute path (e.g. C:\\Users\\me\\clip.mp4 or /Users/me/clip.mp4)." });

const sequence = z
  .string()
  .optional()
  .describe("Sequence id or exact name; omit for the open sequence.");

export function registerPremiereTools(server: McpServer, hub: Hub, version: string) {
  // Update info for the panel (sent when it connects, and on "Check for updates").
  const updateInfo = async (pluginVersion: unknown, force: boolean) => {
    const u = await checkForUpdate(version, force).catch(() => null);
    const bundled = bundledPluginVersion();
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
    const bundled = bundledPluginVersion();
    const pv = typeof hello.pluginVersion === "string" ? hello.pluginVersion : "0";
    return { update: { ...(cached ?? { server: version, latest: null, serverUpdate: false, howTo: "" }), pluginUpdate: bundled && isNewer(bundled, pv) ? bundled : null } };
  };
  const updatePlugin = async () => {
    const pkg = pluginPackage();
    return await hub.call(APP, "installUpdate", pkg, 60_000);
  };
  const prevRequests = hub.requests;
  hub.requests = async (app, what, msg) => {
    if (app !== APP) { if (prevRequests) return prevRequests(app, what, msg); throw new Error("Unknown app."); }
    const info = (await hub.connected()).find((a) => a.app === APP);
    if (what === "checkUpdate") return await updateInfo(info?.pluginVersion, true);
    if (what === "updatePlugin") return await updatePlugin();
    throw new Error(`Unknown request "${what}".`);
  };

  const call = async (cmd: string, args: Record<string, unknown>, timeoutMs?: number) => {
    await ensureConnected(hub);
    return ok(await hub.call(APP, cmd, args, timeoutMs));
  };

  server.registerTool(
    "pr_status",
    {
      title: "Premiere Pro status",
      description: "Check the connection to Premiere Pro and get its version, the open project and the active sequence. Also says what Premiere is busy with if a command is running, queued or timed out. Call this first.",
      inputSchema: {},
      annotations: READ,
    },
    handle(async () => {
      const { info, starting } = await pluginStatus(hub, PLUGIN_APPS.premiere, STATUS_WAIT_MS);
      if (starting) return ok(starting);
      if (!info) {
        return ok({
          connected: false,
          hint: "Open Premiere Pro, then Window > UXP Plugins > Adobe MCP (once). Not installed? Run: npx -y adobe-mcp-server@latest install premiere, then restart Premiere.",
          hubPort: hub.port,
        });
      }
      const busy = describeActivity(await hub.activity(APP), "Premiere Pro");
      const t0 = Date.now();
      let res: Record<string, unknown>;
      try {
        // Status skips the command queue, so this answers even while a command is stuck.
        res = (await hub.call(APP, "status", {}, busy ? 5_000 : 15_000)) as Record<string, unknown>;
      } catch (e) {
        return ok({ connected: true, responding: false, error: (e as Error).message, busy, hub: hub.mode,
          hint: "Premiere Pro is connected but not answering. Look for an open dialog or a long operation in Premiere Pro." });
      }
      const u = await updateInfo(res.pluginVersion, false);
      const update = u.serverUpdate || u.pluginUpdate
        ? { ...(u.serverUpdate ? { server: `v${u.latest} is available: restart your AI app.` } : {}), ...(u.pluginUpdate ? { plugin: `Plugin v${u.pluginUpdate} is ready: call pr_update_plugin (or click Update plugin in the panel), then restart Premiere.` } : {}) }
        : undefined;
      return ok({ connected: true, roundTripMs: Date.now() - t0, hub: hub.mode, ...res, update, busy });
    }),
  );

  server.registerTool(
    "pr_update_plugin",
    {
      title: "Update the Premiere plugin",
      description: "Install the plugin version bundled with this server into Premiere (the plugin writes its own files, so it works from sandboxed AI apps too). Restart Premiere afterwards to load it.",
      inputSchema: {},
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    handle(async () => { await ensureConnected(hub); return receipt((await updatePlugin()) as Record<string, unknown>); }),
  );

  server.registerTool(
    "pr_project_overview",
    {
      title: "Premiere project items",
      description: "List the project's bins and items (clips, sequences, graphics) with ids, bin paths and media paths. Paged: pass nextOffset back as offset.",
      inputSchema: {
        offset: z.number().int().min(0).default(0),
        limit: z.number().int().min(1).max(1000).default(200),
        bins: z.boolean().default(false).describe("Only list bins."),
        depth: z.number().int().min(0).max(20).default(10).describe("How deep to walk nested bins."),
      },
      annotations: READ,
    },
    handle(async (args) => call("projectOverview", args, 60_000)),
  );

  server.registerTool(
    "pr_list_sequences",
    {
      title: "List sequences",
      description: "List all sequences with their ids, size, frame rate, duration, track counts and which one is open.",
      inputSchema: {},
      annotations: READ,
    },
    handle(async () => call("listSequences", {})),
  );

  server.registerTool(
    "pr_sequence_info",
    {
      title: "Sequence timeline",
      description:
        "Read a sequence's tracks and clips (track, name, timeline start/end, source in/out, disabled) plus markers, in seconds. Paged over clips: pass nextOffset back as offset.",
      inputSchema: {
        sequence,
        kind: z.enum(["video", "audio"]).optional().describe("Only video or only audio tracks."),
        effects: z.boolean().default(false).describe("Also list each clip's effects (name and matchName)."),
        markers: z.boolean().default(true),
        offset: z.number().int().min(0).default(0),
        limit: z.number().int().min(1).max(1000).default(200).describe("Clips per page."),
      },
      annotations: READ,
    },
    handle(async (args) => call("sequenceInfo", args, 60_000)),
  );

  const write = async (cmd: string, args: Record<string, unknown>, timeoutMs?: number) => {
    await ensureConnected(hub);
    return receipt(await hub.call(APP, cmd, args, timeoutMs));
  };

  server.registerTool(
    "pr_open_project",
    {
      title: "Open or create a Premiere project",
      description: "Open an existing .prproj, or create a new one (create: true). The opened project becomes the active project.",
      inputSchema: {
        path: absPath.describe("Absolute path to the .prproj file."),
        create: z.boolean().default(false).describe("Create a new project at this path (the file must not exist yet)."),
      },
      annotations: WRITE,
    },
    handle(async (args) => {
      if (args.create && fs.existsSync(args.path)) throw new Error(`${args.path} already exists. Open it instead (create: false), or pick a new name.`);
      if (!args.create && !fs.existsSync(args.path)) throw new Error(`${args.path} does not exist.`);
      return write("openProject", args, 180_000);
    }),
  );

  server.registerTool(
    "pr_import",
    {
      title: "Import media",
      description: "Import video, audio, image or graphics files into the open project. `applied` lists the new items with their ids (use them in pr_create_sequence); `failed` lists files that did not end up in the project.",
      inputSchema: {
        paths: z.array(absPath).min(1).describe("Absolute file paths."),
        asNumberedStills: z.boolean().default(false).describe("Import numbered images as one image sequence."),
      },
      annotations: WRITE,
    },
    handle(async (args) => {
      const missing = args.paths.filter((p) => !fs.existsSync(p));
      if (missing.length) throw new Error(`File not found: ${missing.join(", ")}`);
      return write("importFiles", args, 300_000);
    }),
  );

  server.registerTool(
    "pr_save_project",
    {
      title: "Save Premiere project",
      description: "Save the open project, or Save As to `path` (the copy becomes the open project). The file is checked on disk afterwards.",
      inputSchema: { path: absPath.optional().describe("Absolute .prproj path for Save As.") },
      annotations: WRITE,
    },
    handle(async (args) => {
      await ensureConnected(hub);
      const t0 = Date.now();
      const res = (await hub.call(APP, "saveProject", args, 180_000)) as { saved: string };
      let st: fs.Stats | undefined;
      try { st = fs.statSync(res.saved); } catch { /* checked below */ }
      if (!st) throw new Error(`Premiere reported a save, but ${res.saved} is not on disk.`);
      return ok({ outcome: st.mtimeMs >= t0 - 2000 ? "verified" : "partial", ...res, bytes: st.size, ...(st.mtimeMs < t0 - 2000 ? { mismatches: [{ problem: "The file on disk was not updated by this save." }] } : {}) });
    }),
  );

  server.registerTool(
    "pr_create_sequence",
    {
      title: "Create sequence",
      description: "Create a sequence. With itemIds, it is made from those clips (settings match the first clip, clips are placed in order); without, an empty sequence.",
      inputSchema: {
        name: z.string().min(1),
        itemIds: z.array(z.string()).optional().describe("Project item ids from pr_import or pr_project_overview."),
      },
      annotations: WRITE,
    },
    handle(async (args) => write("createSequence", args, 120_000)),
  );

  // ------------------------------------------------------------ editing
  const clip = z
    .object({
      track: z.string().regex(/^[VAva]\d+$/).describe("Track: V1, V2, ... or A1, A2, ..."),
      start: z.number().optional().describe("Clip start in seconds (from pr_sequence_info)."),
      index: z.number().int().positive().optional().describe("Or its 1-based position on the track."),
      name: z.string().optional().describe("Optional check of the clip's name."),
    })
    .describe("A clip on the timeline, e.g. { track: \"V1\", start: 4 }.");
  const linked = z.boolean().default(true).describe("Also apply to the linked audio/video part of the clip (same source and timing).");
  const DESTRUCTIVE = { readOnlyHint: false, destructiveHint: true, openWorldHint: false } as const;

  server.registerTool(
    "pr_place_clip",
    {
      title: "Insert or overwrite a clip",
      description:
        "Put a project item (clip, sequence, graphic) on the timeline at a time. insert pushes later clips right; overwrite replaces what is there. Times snap to frames. Returns the placed clips read back from the timeline, and `moved` lists clips that shifted on any track.",
      inputSchema: {
        sequence,
        itemId: z.string().describe("Project item id from pr_import or pr_project_overview."),
        time: z.number().min(0).describe("Timeline position in seconds."),
        mode: z.enum(["insert", "overwrite"]).default("overwrite"),
        videoTrack: z.string().regex(/^[Vv]\d+$/).default("V1"),
        audioTrack: z.string().regex(/^[Aa]\d+$/).default("A1"),
      },
      annotations: WRITE,
    },
    handle(async (args) => write("placeClip", args, 120_000)),
  );

  server.registerTool(
    "pr_move_clip",
    {
      title: "Move a clip",
      description: "Move a clip along its track: to a new start time (`to`) or by an offset (`by`, negative moves left). Linked audio/video moves with it.",
      inputSchema: {
        sequence, clip,
        to: z.number().min(0).optional().describe("New start time in seconds."),
        by: z.number().optional().describe("Seconds to shift (negative = earlier)."),
        linked,
      },
      annotations: WRITE,
    },
    handle(async (args) => write("moveClip", args, 60_000)),
  );

  server.registerTool(
    "pr_trim_clip",
    {
      title: "Trim a clip",
      description:
        "Change a clip's timeline start/end or its source in/out points (seconds). Each value is read back; anything Premiere adjusted is listed in mismatches.",
      inputSchema: {
        sequence, clip,
        start: z.number().min(0).optional().describe("New timeline start (trims or extends the head)."),
        end: z.number().min(0).optional().describe("New timeline end (trims or extends the tail)."),
        inPoint: z.number().min(0).optional().describe("Source in point, from the start of the media."),
        outPoint: z.number().min(0).optional().describe("Source out point."),
        linked,
      },
      annotations: WRITE,
    },
    handle(async (args) => write("trimClip", args, 60_000)),
  );

  server.registerTool(
    "pr_set_clip",
    {
      title: "Enable, disable or rename a clip",
      description: "Enable or disable a clip (and its linked part), or rename it.",
      inputSchema: { sequence, clip, enabled: z.boolean().optional(), name: z.string().optional(), linked },
      annotations: WRITE,
    },
    handle(async (args) => write("setClip", args, 60_000)),
  );

  server.registerTool(
    "pr_remove_clips",
    {
      title: "Remove clips (lift or ripple delete)",
      description:
        "Remove clips from the timeline. ripple: true closes the gap (later clips move left). `moved` lists every clip on any track that changed position. Linked parts are removed too.",
      inputSchema: {
        sequence,
        clips: z.array(clip).min(1),
        ripple: z.boolean().default(false),
        linked,
      },
      annotations: DESTRUCTIVE,
    },
    handle(async (args) => write("removeClips", args, 120_000)),
  );

  server.registerTool(
    "pr_duplicate_clip",
    {
      title: "Duplicate a clip",
      description: "Copy a clip along the timeline (default: right after itself) or onto another track. overwrite by default; insert: true pushes later clips right.",
      inputSchema: {
        sequence, clip,
        offset: z.number().optional().describe("Seconds after the original's start (default: the clip's length, so the copy follows it)."),
        trackOffset: z.number().int().default(0).describe("Tracks up (+) or down (-) for the copy."),
        insert: z.boolean().default(false),
      },
      annotations: WRITE,
    },
    handle(async (args) => write("duplicateClip", args, 60_000)),
  );

  server.registerTool(
    "pr_razor",
    {
      title: "Razor (split) at a time",
      description: "Cut clips at a time: all tracks, or only the given ones. Needs Premiere Pro 27.1+; older versions refuse without changing anything.",
      inputSchema: {
        sequence,
        time: z.number().min(0).describe("Seconds on the timeline."),
        tracks: z.array(z.string().regex(/^[VAva]\d+$/)).optional().describe("e.g. [\"V1\",\"A1\"]. Omit for all tracks."),
        linked,
      },
      annotations: WRITE,
    },
    handle(async (args) => write("razor", args, 60_000)),
  );

  server.registerTool(
    "pr_markers",
    {
      title: "Sequence markers",
      description: "Add markers (comment, chapter, web link; name, comment, duration, color 0-15), edit existing markers in place (by their time; can move them), and/or remove markers by time. Returns the sequence's markers afterwards.",
      inputSchema: {
        sequence,
        add: z
          .array(z.object({
            time: z.number().min(0),
            name: z.string().optional(),
            comment: z.string().optional(),
            duration: z.number().min(0).optional(),
            type: z.enum(["comment", "chapter", "weblink", "segmentation"]).optional(),
            color: z.number().int().min(0).max(15).optional(),
          }))
          .optional(),
        edit: z
          .array(z.object({
            time: z.number().min(0).describe("Current time (seconds) of the marker to change."),
            name: z.string().optional(),
            comment: z.string().optional(),
            duration: z.number().min(0).optional(),
            type: z.enum(["comment", "chapter", "weblink", "segmentation"]).optional(),
            color: z.number().int().min(0).max(15).optional(),
            moveTo: z.number().min(0).optional().describe("New time (seconds)."),
          }))
          .optional(),
        remove: z.array(z.number().min(0)).optional().describe("Times (seconds) of markers to remove."),
      },
      annotations: WRITE,
    },
    handle(async (args) => {
      if (!args.edit?.length) return write("markers", args, 60_000);
      await ensureConnected(hub);
      const edited = (await hub.call(APP, "editMarkers", { sequence: args.sequence, edits: args.edit }, 60_000)) as { applied: unknown[]; failed: unknown[] };
      const rest = (await hub.call(APP, "markers", { sequence: args.sequence, add: args.add, remove: args.remove }, 60_000)) as Record<string, unknown>;
      const applied = [...edited.applied, ...(rest.added ? [{ added: rest.added }] : []), ...(rest.removed ? [{ removed: rest.removed }] : [])];
      return receipt({ ...rest, applied, failed: edited.failed, mismatches: (rest.mismatches as unknown[]) ?? [] });
    }),
  );

  // ------------------------------------------------ organizing, interchange, media
  server.registerTool(
    "pr_bins",
    {
      title: "Bins and project items",
      description: "Organize the Project panel: create a bin (optionally inside another), rename any item, move items into a bin, or delete items. Bins are given by id or path like /Footage/Day 1; '/' is the project root. Deleting a clip used in a sequence removes it from the sequence too.",
      inputSchema: {
        op: z.enum(["create", "rename", "move", "delete"]),
        name: z.string().optional().describe("create: the bin's name. rename: the new name."),
        parent: z.string().optional().describe("create: parent bin id or path (default: root)."),
        makeUnique: z.boolean().optional().describe("create: add a number if the name is taken."),
        itemId: z.string().optional().describe("rename: the item's id."),
        itemIds: z.array(z.string()).optional().describe("move / delete: item ids."),
        bin: z.string().optional().describe("move: target bin id or path."),
      },
      annotations: { ...WRITE, destructiveHint: true },
    },
    handle(async (args) => write("bins", args)),
  );

  server.registerTool(
    "pr_tracks",
    {
      title: "Mute or rename tracks",
      description: "Mute or unmute tracks and/or rename them. Tracks are V1, V2, ... and A1, A2, ...",
      inputSchema: {
        sequence,
        tracks: z.array(z.string()).min(1).describe('e.g. ["A2", "A3"]'),
        mute: z.boolean().optional(),
        name: z.string().optional(),
      },
      annotations: WRITE,
    },
    handle(async (args) => write("tracks", args)),
  );

  server.registerTool(
    "pr_subsequence",
    {
      title: "Sub-sequence from in/out",
      description: "Make a new sequence from the part of a sequence between in and out points (Premiere's closest thing to nesting; the original is unchanged). Pass inPoint/outPoint, or use the sequence's existing ones.",
      inputSchema: {
        sequence,
        inPoint: z.number().min(0).optional().describe("Seconds; sets the sequence's in point first (with outPoint)."),
        outPoint: z.number().min(0).optional().describe("Seconds."),
        name: z.string().optional(),
        ignoreTrackTargeting: z.boolean().optional().describe("Include every track (default true), not only targeted ones."),
      },
      annotations: WRITE,
    },
    handle(async (args) => write("subsequence", args)),
  );

  server.registerTool(
    "pr_metadata",
    {
      title: "Clip XMP metadata",
      description: "Read a project item's XMP metadata (whole packet, or chosen fields), or set fields such as dc:description, dc:title, xmpDM:logComment, xmpDM:scene, xmpDM:shotName. Values are read back. XMP belongs to the media file, so relinking a clip brings the new file's metadata.",
      inputSchema: {
        itemId: z.string(),
        fields: z.array(z.string()).optional().describe('Fields to read, e.g. ["dc:description", "xmpDM:logComment"]. Omit for the whole XMP packet.'),
        set: z.record(z.string()).optional().describe('Fields to write, e.g. { "xmpDM:logComment": "Best take" }.'),
      },
      annotations: WRITE,
    },
    handle(async (args) => (args.set ? write("metadata", args) : call("metadata", args))),
  );

  server.registerTool(
    "pr_export_interchange",
    {
      title: "Export FCP XML, OTIO or AAF",
      description: "Export a sequence as Final Cut Pro XML (for DaVinci Resolve, Final Cut), OpenTimelineIO, or AAF (Avid, Pro Tools; Premiere 26.3+). The file is checked on disk.",
      inputSchema: {
        sequence,
        format: z.enum(["fcpxml", "otio", "aaf"]),
        path: absPath.describe("Output file (.xml, .otio or .aaf)."),
        handleFrames: z.number().int().min(0).optional().describe("AAF: handle length in frames."),
        embedAudio: z.boolean().optional().describe("AAF: embed audio in the file."),
      },
      annotations: WRITE,
    },
    handle(async (args) => {
      await ensureConnected(hub);
      const before = fs.existsSync(args.path) ? fs.statSync(args.path).mtimeMs : 0;
      const r = (await hub.call(APP, "exportInterchange", args, 300_000)) as Record<string, unknown>;
      try { await waitForStableFile(args.path, 60_000); } catch { /* checked below */ }
      const st = fs.existsSync(args.path) ? fs.statSync(args.path) : null;
      const fresh = !!st && st.size > 0 && st.mtimeMs !== before;
      return receipt({ ...r, applied: fresh ? [{ file: args.path, bytes: st!.size }] : [], failed: fresh ? [] : [{ file: args.path, problem: "no new file on disk after export" }] });
    }),
  );

  server.registerTool(
    "pr_media",
    {
      title: "Relink media and proxies",
      description: "For a clip in the project: info (media path, offline, proxy), relink to another file (fixes offline media), attach a proxy (or full-res media with hiRes), or refresh media. Relinking and proxies can't be undone in Premiere; the previous path is returned.",
      inputSchema: {
        itemId: z.string(),
        op: z.enum(["info", "relink", "proxy", "refresh"]),
        path: absPath.optional().describe("relink / proxy: the new file."),
        hiRes: z.boolean().optional().describe("proxy: attach `path` as the full-resolution media instead."),
        force: z.boolean().optional().describe("relink: skip Premiere's compatibility check (e.g. different frame rate)."),
      },
      annotations: { ...WRITE, destructiveHint: true },
    },
    handle(async (args) => {
      if ((args.op === "relink" || args.op === "proxy") && !args.path) throw new Error(`op "${args.op}" needs path.`);
      if (args.path && !fs.existsSync(args.path)) throw new Error(`No file at ${args.path}.`);
      return args.op === "info" ? call("media", args) : write("media", args);
    }),
  );

  // ------------------------------------------------ effects, audio, graphics, export
  const component = z.string().describe("Effect matchName (e.g. AE.ADBE Gaussian Blur 2, AE.ADBE Motion) or its display name, as listed by pr_clip_effects.");
  const value = z
    .union([z.number(), z.boolean(), z.string(), z.array(z.number()).length(2), z.object({ r: z.number(), g: z.number(), b: z.number(), a: z.number().optional() })])
    .describe("Number, boolean, text, [x, y] point (Motion position is 0-1 of the frame), or { r, g, b, a } color.");

  server.registerTool(
    "pr_list_effects",
    {
      title: "Available effects and transitions",
      description: "Search Premiere's installed video effects (with matchNames), audio effects (by name) or video transitions. Use the matchName with pr_effect and pr_transition; it works in every UI language.",
      inputSchema: {
        kind: z.enum(["video", "audio", "transition"]).default("video"),
        filter: z.string().optional().describe("Case-insensitive text to match, e.g. blur."),
        offset: z.number().int().min(0).default(0),
        limit: z.number().int().min(1).max(500).default(100),
      },
      annotations: READ,
    },
    handle(async (args) => call("listEffects", args, 60_000)),
  );

  server.registerTool(
    "pr_clip_effects",
    {
      title: "A clip's effects and values",
      description: "List a clip's effects (Motion, Opacity, Volume and added ones) with every parameter's current value and keyframe count.",
      inputSchema: { sequence, clip },
      annotations: READ,
    },
    handle(async (args) => call("clipEffects", args, 60_000)),
  );

  server.registerTool(
    "pr_effect",
    {
      title: "Add or remove an effect",
      description: "Add a video effect (by matchName) or audio effect (by name) to a clip, or remove one. Added effects are read back with all their parameters.",
      inputSchema: {
        sequence, clip,
        action: z.enum(["add", "remove"]).default("add"),
        component,
        index: z.number().int().min(0).optional().describe("add: position in the effect stack (default: last)."),
        occurrence: z.number().int().min(1).optional().describe("remove: which one if the clip has several (1 = first)."),
      },
      annotations: WRITE,
    },
    handle(async (args) => write("effect", args, 60_000)),
  );

  server.registerTool(
    "pr_set_params",
    {
      title: "Set effect parameters / keyframes",
      description:
        "Set parameters of one effect on a clip: a fixed value, or keyframes (time = seconds from the clip's start). Works for Motion (Position, Scale, Rotation), Opacity, and added effects. Every value is read back.",
      inputSchema: {
        sequence, clip, component,
        occurrence: z.number().int().min(1).optional(),
        params: z
          .array(z.object({
            param: z.union([z.string(), z.number().int().min(0)]).describe("Parameter display name (e.g. Scale) or index."),
            value: value.optional(),
            keyframes: z.array(z.object({ time: z.number().min(0), value })).optional(),
            interpolation: z.enum(["linear", "hold", "bezier"]).optional(),
          }))
          .min(1),
      },
      annotations: WRITE,
    },
    handle(async (args) => write("setParams", args, 60_000)),
  );

  server.registerTool(
    "pr_volume",
    {
      title: "Clip volume",
      description: "Set an audio clip's volume in dB (0 = unchanged), or volume keyframes for fades. Address the audio part, e.g. { track: \"A1\", start: 0 }.",
      inputSchema: {
        sequence, clip,
        db: z.number().min(-96).max(15).optional(),
        keyframes: z.array(z.object({ time: z.number().min(0).describe("Seconds from the clip's start."), db: z.number().min(-96).max(15) })).optional(),
      },
      annotations: WRITE,
    },
    handle(async (args) => {
      if (args.db === undefined && !args.keyframes?.length) throw new Error("Give db or keyframes.");
      return write("volume", args, 60_000);
    }),
  );

  server.registerTool(
    "pr_transition",
    {
      title: "Video transitions",
      description: "Add a video transition at a clip's start or end (default Cross Dissolve, 1 s), or remove one. Use pr_list_effects kind=transition for others.",
      inputSchema: {
        sequence, clip,
        action: z.enum(["add", "remove"]).default("add"),
        at: z.enum(["start", "end"]).default("end"),
        name: z.string().optional().describe("Transition matchName, e.g. AE.ADBE Cross Dissolve New, AE.ADBE Dip To Black."),
        duration: z.number().min(0.01).max(60).optional().describe("Seconds (default 1)."),
        alignment: z.enum(["center", "start", "end"]).optional().describe("Where the transition sits on the cut."),
        singleSided: z.boolean().optional(),
      },
      annotations: WRITE,
    },
    handle(async (args) => write("transition", args, 60_000)),
  );

  server.registerTool(
    "pr_insert_mogrt",
    {
      title: "Insert a Motion Graphics template (titles)",
      description:
        "Insert a .mogrt (title, lower third, caption style) on the timeline and optionally set its text controls, e.g. text: { \"Title\": \"Hello\" }. Returns the template's controls and values.",
      inputSchema: {
        sequence,
        path: absPath.describe("Absolute path to a .mogrt file."),
        time: z.number().min(0),
        videoTrack: z.string().regex(/^[Vv]\d+$/).default("V2"),
        audioTrack: z.string().regex(/^[Aa]\d+$/).default("A1"),
        text: z.record(z.string()).optional().describe("Control name (or 0-based text-control number) -> text."),
      },
      annotations: WRITE,
    },
    handle(async (args) => {
      if (!fs.existsSync(args.path)) throw new Error(`No file at ${args.path}`);
      return write("insertMogrt", args, 120_000);
    }),
  );

  server.registerTool(
    "pr_export",
    {
      title: "Export a sequence",
      description:
        "Render a sequence to a file with an export preset (name or .epr path; default H.264 Match Source - High bitrate) and wait until the file is written. The file is checked on disk (and its duration with ffprobe when installed). queue: true sends it to Media Encoder instead.",
      inputSchema: {
        sequence,
        output: absPath.describe("Output file, e.g. C:\\Exports\\cut.mp4."),
        preset: z.string().optional().describe("Preset name (e.g. YouTube 1080p HD, High Quality 1080 HD) or absolute .epr path."),
        workArea: z.boolean().default(false).describe("Export only the in/out range instead of the whole sequence."),
        queue: z.boolean().default(false),
        waitSec: z.number().int().min(5).max(7200).default(50).describe("How long to wait for the file. Longer renders keep going; check them with pr_export_status. Most AI apps cancel a tool call after about 60 s."),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    handle(async (args) => {
      const preset = findPreset(args.preset);
      fs.mkdirSync(path.dirname(args.output), { recursive: true });
      const before = Date.now();
      try { fs.unlinkSync(args.output); } catch { /* not there */ }
      await ensureConnected(hub);
      const res = (await hub.call(APP, "exportSequence", { sequence: args.sequence, output: args.output, preset, full: !args.workArea, queue: args.queue }, 120_000)) as Record<string, unknown>;
      if (args.queue) return receipt({ ...res, preset, applied: ["queued in Media Encoder"], hint: "Media Encoder renders it; the file is not checked." });
      exportsStarted.set(path.resolve(args.output).toLowerCase(), { since: before, duration: args.workArea ? null : (res.duration as number | null) });
      const file = await waitForExport(args.output, before, args.waitSec * 1000);
      if (!file) return ok({ ...res, preset, status: "rendering", hint: "Premiere is still rendering. Call pr_export_status with the same output path to check." });
      return receipt(checkExport(file, args.workArea ? null : (res.duration as number | null), { ...res, preset }));
    }),
  );

  server.registerTool(
    "pr_export_status",
    {
      title: "Check an export",
      description: "Check whether a pr_export file has finished rendering, and verify it (size, and duration with ffprobe when installed).",
      inputSchema: { output: absPath, waitSec: z.number().int().min(0).max(300).default(20) },
      annotations: READ,
    },
    handle(async (args) => {
      const known = exportsStarted.get(path.resolve(args.output).toLowerCase());
      const file = await waitForExport(args.output, known?.since ?? 0, args.waitSec * 1000);
      if (!file) {
        const temps = fs.existsSync(path.dirname(args.output)) ? fs.readdirSync(path.dirname(args.output)).filter((f) => f.toLowerCase().startsWith(stemOf(args.output)) && f.toLowerCase() !== path.basename(args.output).toLowerCase()) : [];
        return ok({ status: "rendering", output: args.output, tempFiles: temps.length || undefined, hint: "Not finished yet. If it never finishes, check Premiere for a dialog; templates made in After Effects render through After Effects and can be slow." });
      }
      return receipt(checkExport(file, known?.duration ?? null, {}));
    }),
  );

  server.registerTool(
    "pr_transcript",
    {
      title: "Clip transcript",
      description:
        "Read a clip's speech transcript (segments with times and text; words: true adds each word's times), or create one with Premiere's speech-to-text (transcribe: true; needs the language pack and can take a while), or import a Whisper JSON file with word times (importPath). Paged. To cut words out, use pr_cut_ranges.",
      inputSchema: {
        itemId: z.string().describe("Project item id of the clip."),
        transcribe: z.boolean().default(false),
        words: z.boolean().default(false),
        importPath: absPath.optional().describe("Whisper or Premiere transcript .json to attach to the clip."),
        overwrite: z.boolean().optional().describe("importPath: replace an existing transcript."),
        language: z.string().optional().describe("e.g. en-US"),
        timeoutSec: z.number().int().min(10).max(3600).optional().describe("Give up waiting after this long (default 900)."),
        offset: z.number().int().min(0).default(0),
        limit: z.number().int().min(1).max(1000).default(200),
      },
      annotations: WRITE,
    },
    handle(async ({ importPath, ...args }) => {
      if (!importPath) return call("transcript", args, args.transcribe ? ((args.timeoutSec ?? 900) + 60) * 1000 : 60_000);
      if (args.transcribe) throw new Error("Give transcribe or importPath, not both.");
      const t = toPremiereTranscript(JSON.parse(fs.readFileSync(importPath, "utf8").replace(/^\uFEFF/, "")), args.language);
      await ensureConnected(hub);
      const r = (await hub.call(APP, "transcript", { ...args, words: true, offset: 0, limit: 100_000, importJson: t.json }, 60_000)) as { segments: { words?: unknown[] }[]; total: number };
      const got = r.segments.reduce((n, s) => n + (s.words?.length ?? 0), 0);
      return receipt({ itemId: args.itemId, applied: [{ words: got, segments: r.total }], failed: [], mismatches: got === t.words ? [] : [{ field: "words", expected: t.words, actual: got }] });
    }),
  );

  server.registerTool(
    "pr_preview_frame",
    {
      title: "See a sequence frame",
      description: "Export one frame of a sequence and return it as an image so you can check the edit visually. Does not change the project.",
      inputSchema: {
        sequence,
        time: z.number().min(0).optional().describe("Seconds on the timeline. Defaults to the playhead."),
        maxSize: z.number().int().min(128).max(2048).default(1024).describe("Longest side of the returned image in pixels."),
      },
      annotations: READ,
    },
    handle(async ({ sequence: seq, time, maxSize }) => {
      await ensureConnected(hub);
      const folder = path.join(bridgeRoot(), "premiere", "previews");
      fs.mkdirSync(folder, { recursive: true });
      const file = path.join(folder, `frame-${Date.now()}.png`);
      const res = (await hub.call(APP, "exportFrame", { sequence: seq, time, filename: file, folder: folder + path.sep }, 60_000)) as object;
      const written = await findWritten(file);
      try {
        const img = await shrinkImage(written, maxSize, 85);
        return {
          content: [
            { type: "image", data: img.data.toString("base64"), mimeType: img.mimeType },
            { type: "text", text: JSON.stringify(res) },
          ],
        };
      } finally {
        try { fs.unlinkSync(written); } catch { /* ignore */ }
      }
    }),
  );

  registerPremiereAudioTools(server, hub);
}

/** An absolute .epr path, or a preset name searched in Premiere's and Media Encoder's preset folders. */
function findPreset(want?: string): string {
  const name = (want ?? "01 - Match Source - High bitrate").replace(/\.epr$/i, "");
  if (path.isAbsolute(name + ".epr") && fs.existsSync(name + ".epr")) return name + ".epr";
  if (want && path.isAbsolute(want)) {
    if (fs.existsSync(want)) return want;
    throw new Error(`No preset file at ${want}`);
  }
  const roots: string[] = [];
  const add = (dir: string, sub: string[]) => {
    try { for (const d of fs.readdirSync(dir)) if (/premiere pro|media encoder/i.test(d)) roots.push(path.join(dir, d, ...sub)); } catch { /* none */ }
  };
  if (process.platform === "win32") {
    add(path.join(process.env.ProgramFiles ?? "C:\\Program Files", "Adobe"), ["MediaIO", "systempresets"]);
    add(path.join(process.env.USERPROFILE ?? "", "Documents", "Adobe"), []);
  } else {
    try { for (const d of fs.readdirSync("/Applications")) if (/premiere pro/i.test(d)) roots.push(path.join("/Applications", d, `${d}.app`, "Contents", "MediaIO", "systempresets")); } catch { /* none */ }
    add(path.join(process.env.HOME ?? "", "Documents", "Adobe"), []);
  }
  const found: string[] = [];
  const walk = (dir: string, depth: number) => {
    if (depth > 4) return;
    let entries: fs.Dirent[] = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) walk(full, depth + 1);
      else if (e.name.toLowerCase().endsWith(".epr")) found.push(full);
    }
  };
  for (const r of roots) walk(r, 0);
  const base = (f: string) => path.basename(f, ".epr").toLowerCase();
  const n = name.toLowerCase();
  // Prefer H.264 (MP4) presets when several share a name.
  const rank = (f: string) => (/48323634/.test(f) ? 0 : 1);
  const exact = found.filter((f) => base(f) === n).sort((a, b) => rank(a) - rank(b));
  if (exact.length) return exact[0];
  const near = found.filter((f) => base(f).includes(n)).sort((a, b) => rank(a) - rank(b));
  if (near.length) return near[0];
  const sample = [...new Set(found.filter((f) => /48323634/.test(f)).map((f) => path.basename(f, ".epr")))].slice(0, 15);
  throw new Error(`No export preset named "${want}". H.264 presets include: ${sample.join(", ")}. You can also pass an absolute .epr path.`);
}

const exportsStarted = new Map<string, { since: number; duration: number | null }>();
const stemOf = (output: string) => path.basename(output).replace(/\.[^.]+$/, "").toLowerCase();

function checkExport(file: { path: string; bytes: number }, want: number | null, extra: Record<string, unknown>) {
  const out: Record<string, unknown> = { ...extra, file: file.path, bytes: file.bytes };
  const dur = probeDuration(file.path);
  if (dur !== null) {
    out.fileDuration = dur;
    if (typeof want === "number" && Math.abs(dur - want) > 0.25) out.mismatches = [{ field: "duration", expected: want, actual: dur }];
  }
  return out;
}

/**
 * Wait until the export file exists and stops growing. Premiere may add the preset's extension
 * (cut -> cut.mp4) and writes temp files like cut<guid>.m4v while rendering; those don't count.
 * Returns null if it isn't finished in time.
 */
async function waitForExport(output: string, since: number, timeoutMs: number): Promise<{ path: string; bytes: number } | null> {
  const dir = path.dirname(output), stem = stemOf(output);
  const named = new RegExp("^" + stem.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "(\\.[a-z0-9]{2,5})+$", "i");
  const end = Date.now() + timeoutMs;
  let last = -1, stableSince = 0;
  for (;;) {
    const hit = fs.readdirSync(dir).find((f) => {
      const full = path.join(dir, f);
      return named.test(f) && !/\.(xmp|tmp|part)$/i.test(f) && fs.statSync(full).mtimeMs >= since - 2000;
    });
    if (hit) {
      const full = path.join(dir, hit);
      const size = fs.statSync(full).size;
      let locked = false;
      try { fs.closeSync(fs.openSync(full, "r+")); } catch { locked = true; }
      if (size > 0 && size === last && !locked) {
        if (Date.now() - stableSince > 2500) return { path: full, bytes: size };
      } else { last = size; stableSince = Date.now(); }
    }
    if (Date.now() >= end) return null;
    await new Promise((r) => setTimeout(r, 500));
  }
}

function probeDuration(file: string): number | null {
  try {
    const out = execFileSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", file], { encoding: "utf8", timeout: 20_000, windowsHide: true });
    const d = Number(out.trim());
    return Number.isFinite(d) ? Math.round(d * 1000) / 1000 : null;
  } catch {
    return null;
  }
}

async function ensureConnected(hub: Hub) {
  await waitForPlugin(hub, PLUGIN_APPS.premiere);
}

/** Premiere may add its own extension; accept frame-123.png or frame-123.png.png etc. */
async function findWritten(file: string): Promise<string> {
  const end = Date.now() + 30_000;
  const dir = path.dirname(file), base = path.basename(file, ".png");
  while (Date.now() < end) {
    const hit = fs.readdirSync(dir).find((f) => f.startsWith(base));
    if (hit) {
      const full = path.join(dir, hit);
      await waitForStableFile(full, 15_000);
      return full;
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("Premiere reported success but no frame file appeared.");
}
