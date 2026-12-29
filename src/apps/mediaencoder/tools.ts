import * as path from "node:path";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { registerAppTools } from "../../core/app-tools.js";
import { BridgeError } from "../../core/errors.js";
import { describeActivity, type Hub } from "../../core/hub.js";
import { STATUS_WAIT_MS } from "../../core/startup.js";
import { handle, ok, receipt } from "../../core/respond.js";
import { checkForUpdate, isNewer } from "../../core/update.js";
import { ME_WINDOWS, MediaEncoderBridge, mediaEncoderHost, pickRoute, type Route } from "./bridge.js";
import { checkOutputs, checkPaths, type JobInfo } from "./files.js";
import { bundledMediaEncoderVersion, mediaEncoderPackage } from "./install.js";
import { ScriptRoute } from "./script-route.js";

const APP = "mediaencoder";
const READ = { readOnlyHint: true, destructiveHint: false, openWorldHint: false } as const;
const WRITE = { readOnlyHint: false, destructiveHint: false, openWorldHint: false } as const;
const DESTRUCTIVE = { readOnlyHint: false, destructiveHint: true, openWorldHint: false } as const;

const absPath = z
  .string()
  .refine((p) => path.isAbsolute(p), { message: "Use an absolute path (e.g. C:\\Users\\me\\clip.mp4 or /Users/me/clip.mp4)." });
const preset = z.string().min(1).describe('Preset name (e.g. "High Quality 1080p HD"), id, or full path to an .epr file. Find names with me_presets.');
const format = z.string().optional().describe('Export format, when several presets share a name (e.g. "H.264").');
const range = z.tuple([z.number().min(0), z.number().positive()]).refine(([a, b]) => b > a, { message: "The end must be after the start." }).describe("[start, end] in seconds: render only this part.");
const workArea = z.enum(["sequence", "inOut", "workArea", "default"]).describe("Project items: whole sequence, its in/out points, its work area, or Media Encoder's default.");
const rotate = z.number().describe("Degrees.");

export function registerMediaEncoderTools(server: McpServer, hub: Hub, version: string) {
  const bridge = new MediaEncoderBridge(), script = new ScriptRoute(bridge);
  const pluginUpdate = (pluginVersion: unknown) => {
    const bundled = bundledMediaEncoderVersion();
    return bundled && isNewer(bundled, typeof pluginVersion === "string" ? pluginVersion : "0") ? bundled : null;
  };
  const updateInfo = async (pluginVersion: unknown, force: boolean) => {
    const u = await checkForUpdate(version, force).catch(() => null);
    return {
      server: version, latest: u?.latest ?? null, serverUpdate: !!u?.available, pluginUpdate: pluginUpdate(pluginVersion),
      howTo: "Restart your AI app to get the newest server (it downloads it on start), then click Update plugin in this panel.",
    };
  };
  let cached: Awaited<ReturnType<typeof updateInfo>> | null = null;
  void updateInfo("0", false).then((u) => { cached = u; });
  const prevWelcome = hub.welcome;
  hub.welcome = (app, hello) => {
    if (app !== APP) return prevWelcome ? prevWelcome(app, hello) : {};
    return { update: { ...(cached ?? { server: version, latest: null, serverUpdate: false, howTo: "" }), pluginUpdate: pluginUpdate(hello.pluginVersion) } };
  };
  const updatePlugin = async () => await hub.call(APP, "installUpdate", mediaEncoderPackage(), 60_000);
  const prevRequests = hub.requests;
  hub.requests = async (app, what, msg) => {
    if (app !== APP) { if (prevRequests) return prevRequests(app, what, msg); throw new Error("Unknown app."); }
    const info = (await hub.connected()).find((a) => a.app === APP);
    if (what === "checkUpdate") return await updateInfo(info?.pluginVersion, true);
    if (what === "updatePlugin") return await updatePlugin();
    throw new Error(`Unknown request "${what}".`);
  };

  // Media Encoder Beta answers through the plugin, the release version through the runner.
  const raw = async (cmd: string, args: Record<string, unknown>, timeoutMs?: number) =>
    (await pickRoute(hub, bridge)) === "plugin" ? await hub.call(APP, cmd, args, timeoutMs) : await script.run(cmd, args, timeoutMs);

  registerAppTools(server, {
    prefix: "me", label: "Media Encoder", windows: ME_WINDOWS, env: "ME_MCP_EXECUTABLE", host: mediaEncoderHost, bridge, scriptOffEnv: "ME_MCP_DISABLE_SCRIPT", ownStatus: true,
    scriptNote: "Needs the runner (release version). Never call getLogOutput() on a waiting job: it ends the script. Never call addItemToBatch(): a file it can't read freezes Media Encoder; use me_add_job. app.getExporter().removeAllBatchItems() also deletes the user's own jobs.",
  });

  server.registerTool(
    "me_status",
    {
      title: "Media Encoder status",
      description: "Check the connection to Media Encoder and get its version, whether the queue is running, how many jobs are waiting, encoding or finished, and the progress of the current one. Call this first.",
      inputSchema: {},
      annotations: READ,
    },
    handle(async () => {
      const running = bridge.activity();
      if (running.running) return ok({ connected: true, route: "script", responding: "busy", busy: describeActivity(running, "Media Encoder") });
      let route: Route;
      try { route = await pickRoute(hub, bridge, STATUS_WAIT_MS); } catch (e) {
        if (!(e instanceof BridgeError)) throw e;
        const app = await mediaEncoderHost.find();
        return ok({ connected: false, installed: app ? { executable: app.executable, version: app.year, running: app.running } : null, message: e.message, hint: e.hint, hubPort: hub.port });
      }
      if (route === "script") {
        const t0 = Date.now(), res = (await script.run("status", {})) as Record<string, unknown>;
        const u = await updateInfo(undefined, false);
        return ok({ connected: true, roundTripMs: Date.now() - t0, ...res, ...(u.serverUpdate ? { update: { server: `v${u.latest} is available: restart your AI app.` } } : {}) });
      }
      const busy = describeActivity(await hub.activity(APP), "Media Encoder");
      const t0 = Date.now();
      let res: Record<string, unknown>;
      try {
        res = (await hub.call(APP, "status", {}, busy ? 5_000 : 15_000)) as Record<string, unknown>;
      } catch (e) {
        return ok({ connected: true, responding: false, error: (e as Error).message, busy, hub: hub.mode, hint: "Media Encoder is connected but not answering. Look for an open dialog in Media Encoder." });
      }
      const u = await updateInfo(res.pluginVersion, false);
      const update = u.serverUpdate || u.pluginUpdate
        ? { ...(u.serverUpdate ? { server: `v${u.latest} is available: restart your AI app.` } : {}), ...(u.pluginUpdate ? { plugin: `Plugin v${u.pluginUpdate} is ready: call me_update_plugin, then restart Media Encoder.` } : {}) }
        : undefined;
      return ok({ connected: true, route: "plugin", roundTripMs: Date.now() - t0, hub: hub.mode, ...res, update, busy });
    }),
  );

  server.registerTool(
    "me_update_plugin",
    {
      title: "Update the Media Encoder plugin",
      description: "Media Encoder Beta only: install the plugin version bundled with this server (the plugin writes its own files). Restart Media Encoder afterwards, when nothing is rendering.",
      inputSchema: {},
      annotations: WRITE,
    },
    handle(async () => {
      if ((await pickRoute(hub, bridge)) !== "plugin") throw new BridgeError("There is no plugin to update: this Media Encoder is driven by the runner.", "To renew the runner, run: npx -y adobe-mcp-server@latest install mediaencoder");
      return receipt(await updatePlugin());
    }),
  );

  server.registerTool(
    "me_presets",
    {
      title: "Export formats and presets",
      description: "With no arguments: list the export formats. With format, search or type: list matching presets (name, id, format, path). With preset: read one preset's full settings (codec, size, bitrate, audio).",
      inputSchema: {
        search: z.string().optional().describe('Words in the name, format or folder, e.g. "youtube 1080".'),
        format,
        type: z.enum(["system", "custom"]).optional().describe("custom: presets the user made."),
        preset: z.string().optional().describe("Read this preset's settings (name, id or .epr path)."),
        offset: z.number().int().min(0).default(0),
        limit: z.number().int().min(1).max(500).default(50),
      },
      annotations: READ,
    },
    handle(async (args) => ok(await raw("presets", args, 60_000))),
  );

  server.registerTool(
    "me_project_items",
    {
      title: "List what a project can render",
      description: "List the sequences of a Premiere Pro project or the compositions of an After Effects project on disk, with the ids me_add_job takes. After Effects: top-level compositions, ids only. Reads the saved file, not unsaved changes.",
      inputSchema: { project: absPath.describe(".prproj or .aep file.") },
      annotations: READ,
    },
    handle(async (args) => {
      checkPaths({ sources: [args.project] });
      return ok(await raw("projectItems", args, 180_000));
    }),
  );

  server.registerTool(
    "me_add_job",
    {
      title: "Add a render job",
      description:
        "Add one job to Media Encoder's queue: a media file, a sequence or composition from a project (source + item), several files joined into one (stitch), or a folder of numbered images (imageFolder + firstImage). Doesn't start rendering unless start is true, and starting also renders every other waiting job. Never replaces an existing file. Follow it with me_wait.",
      inputSchema: {
        source: absPath.optional().describe("Media file, .prproj or .aep."),
        item: z.string().optional().describe("With a project: sequence or composition name or id (me_project_items). Omit for the first one."),
        stitch: z.array(absPath).min(2).max(500).optional().describe("Join these files, in this order."),
        imageFolder: absPath.optional(),
        firstImage: absPath.optional().describe("With imageFolder: the first image. Files with the same extension are used, in alphabetical order."),
        preset,
        format,
        output: absPath.describe("Output file. Its folder must exist."),
        overwrite: z.boolean().default(false).describe("Media Encoder Beta only: replace an existing output file. Ask the user first."),
        range: range.optional(),
        workArea: workArea.optional(),
        rotate: rotate.optional(),
        includeXmp: z.boolean().optional().describe("Beta only: copy the source's XMP metadata to the output."),
        nativeSequences: z.boolean().optional().describe("Beta only. Premiere projects: true imports sequences without Premiere, false through Dynamic Link."),
        start: z.boolean().default(false).describe("Start the queue after adding."),
      },
      annotations: DESTRUCTIVE,
    },
    handle(async (args) => {
      const kinds = [args.source, args.stitch, args.imageFolder].filter(Boolean).length;
      if (kinds !== 1) throw new BridgeError("Pass exactly one of source, stitch or imageFolder.");
      if (args.imageFolder && !args.firstImage) throw new BridgeError("imageFolder also needs firstImage.");
      if (args.item && !args.source) throw new BridgeError("item needs source: the project file.");
      if (!args.source && (args.overwrite || args.includeXmp !== undefined || args.nativeSequences !== undefined)) {
        throw new BridgeError("overwrite, includeXmp and nativeSequences only work with source.", "Media Encoder's API takes no such options for joined files or image sequences. Use a new output name.");
      }
      checkPaths({
        sources: [args.source, ...(args.stitch ?? []), args.firstImage, /\.epr$/i.test(args.preset) ? args.preset : undefined],
        folders: [args.imageFolder], output: args.output, overwrite: args.overwrite,
      });
      return receipt(await raw("add", args, 180_000));
    }),
  );

  server.registerTool(
    "me_jobs",
    {
      title: "List render jobs",
      description: "List the jobs in the queue with status, progress, source, output, preset and error text; or read one job by id with its video, audio and bitrate summary. The release version only knows jobs added by this server and jobs that rendered since Media Encoder opened.",
      inputSchema: {
        id: z.string().optional().describe("Read this job in full."),
        status: z.enum(["waiting", "encoding", "done", "done_warning", "failed", "paused", "stopped", "skipped"]).optional(),
        limit: z.number().int().min(1).max(500).default(100),
      },
      annotations: READ,
    },
    handle(async (args) => ok(await raw("jobs", args, 30_000))),
  );

  server.registerTool(
    "me_wait",
    {
      title: "Wait for a job to finish",
      description: "Wait until a job finishes, then check that its output file is really on disk. Returns early with the progress when the time is up, so call it again for long renders.",
      inputSchema: { id: z.string(), timeoutSeconds: z.number().int().min(1).max(3600).default(50) },
      annotations: READ,
    },
    handle(async ({ id, timeoutSeconds }) => {
      const end = Date.now() + timeoutSeconds * 1000;
      for (;;) {
        const r = (await raw("jobs", { id }, 30_000)) as { queue: string; job: JobInfo };
        if (r.job.finished || ["done", "done_warning", "failed", "stopped", "skipped"].includes(r.job.status)) {
          const { files, images, problem } = checkOutputs(r.job);
          return receipt({ queue: r.queue, job: r.job, files, ...(images ? { images } : {}), applied: problem ? [] : ["rendered"], failed: problem ? [{ field: "output", error: problem }] : undefined });
        }
        if (r.queue === "stopped" && r.job.status === "waiting") return ok({ finished: false, queue: r.queue, job: r.job, hint: "The queue is not running, so this job will not start by itself. Use me_queue with op start." });
        if (Date.now() >= end) return ok({ finished: false, queue: r.queue, job: r.job, hint: "Still working. Call me_wait again." });
        await new Promise((res) => setTimeout(res, Math.min(1000, Math.max(50, end - Date.now()))));
      }
    }),
  );

  server.registerTool(
    "me_set_job",
    {
      title: "Change a waiting job",
      description: "Change a waiting job's range, work area or rotation (release version: only the job added last). Beta only: move it to the top, or add another output of the same source. Media Encoder can't change a job's preset or output path: add a new job instead.",
      inputSchema: {
        id: z.string(),
        range: range.optional(),
        workArea: workArea.optional(),
        rotate: rotate.optional(),
        moveToTop: z.boolean().optional(),
        addOutput: z.object({ preset, format, output: absPath }).optional(),
      },
      annotations: WRITE,
    },
    handle(async (args) => {
      if (args.range === undefined && args.workArea === undefined && args.rotate === undefined && !args.moveToTop && !args.addOutput) throw new BridgeError("Nothing to change: pass range, workArea, rotate, moveToTop or addOutput.");
      if (args.addOutput) checkPaths({ output: args.addOutput.output });
      return receipt(await raw("setJob", args, 60_000));
    }),
  );

  server.registerTool(
    "me_queue",
    {
      title: "Start, pause, stop or clear the queue",
      description: "Control the whole queue, including jobs the user or other Adobe apps added: start (or continue after a pause), pause, stop (ends the current render). Beta only: skipCurrent (ends this job, goes on with the next) or clear (removes every job; only while stopped). Check me_jobs first, and ask the user before stop, skipCurrent or clear if any job isn't yours.",
      inputSchema: {
        op: z.enum(["start", "pause", "stop", "skipCurrent", "clear"]),
        expectedJobs: z.number().int().min(0).optional().describe("clear: how many jobs me_jobs listed. If it differs, nothing is removed."),
      },
      annotations: DESTRUCTIVE,
    },
    handle(async (args) => {
      if (args.op === "clear" && args.expectedJobs === undefined) throw new BridgeError("clear needs expectedJobs.", "List the jobs with me_jobs, then pass their number.");
      return receipt(await raw("queue", args, 60_000));
    }),
  );

  server.registerTool(
    "me_watch_folders",
    {
      title: "Watch folders",
      description: "Media Encoder Beta only (Adobe gives scripts in the release version no access). List watch folders; create one (every new file in the folder is encoded with the preset into the destination); add or remove an extra output; or removeAll. Media Encoder's API can't remove a single watch folder.",
      inputSchema: {
        op: z.enum(["list", "create", "addOutput", "removeOutput", "removeAll"]).default("list"),
        id: z.string().optional().describe("addOutput/removeOutput: the watch folder."),
        folder: absPath.optional().describe("create: the folder to watch."),
        destination: absPath.optional().describe("create/addOutput: where encoded files go."),
        preset: preset.optional(),
        format,
        outputId: z.string().optional().describe("removeOutput."),
        expectedFolders: z.number().int().min(0).optional().describe("removeAll: how many op list showed."),
      },
      annotations: DESTRUCTIVE,
    },
    handle(async (args) => {
      const need = { list: [], create: ["folder", "destination", "preset"], addOutput: ["id", "destination", "preset"], removeOutput: ["id", "outputId"], removeAll: ["expectedFolders"] }[args.op] as (keyof typeof args)[];
      const missing = need.filter((k) => args[k] === undefined);
      if (missing.length) throw new BridgeError(`${args.op} needs ${missing.join(", ")}.`);
      checkPaths({ folders: [args.folder, args.destination], sources: [args.preset && /\.epr$/i.test(args.preset) ? args.preset : undefined] });
      if (args.op === "create" && path.resolve(args.folder!) === path.resolve(args.destination!)) throw new BridgeError("The destination must be another folder.", "Otherwise every encoded file would be encoded again.");
      const r = await raw("watchFolders", args, 60_000);
      return args.op === "list" ? ok(r) : receipt(r);
    }),
  );
}
