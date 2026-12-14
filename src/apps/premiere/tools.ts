import * as fs from "node:fs";
import * as path from "node:path";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { Hub } from "../../core/hub.js";
import { shrinkImage, waitForStableFile } from "../../core/image.js";
import { bridgeRoot } from "../../core/paths.js";
import { handle, ok, receipt } from "../../core/respond.js";

const APP = "premiere";
const READ = { readOnlyHint: true, destructiveHint: false, openWorldHint: false } as const;
const WRITE = { readOnlyHint: false, destructiveHint: false, openWorldHint: false } as const;

const absPath = z
  .string()
  .refine((p) => path.isAbsolute(p), { message: "Use an absolute path (e.g. C:\\Users\\me\\clip.mp4 or /Users/me/clip.mp4)." });

const sequence = z
  .string()
  .optional()
  .describe("Sequence id (from pr_list_sequences) or exact name. Omit to use the open sequence; the result then says usedActiveSequence.");

export function registerPremiereTools(server: McpServer, hub: Hub) {
  const call = async (cmd: string, args: Record<string, unknown>, timeoutMs?: number) => {
    await ensureConnected(hub);
    return ok(await hub.call(APP, cmd, args, timeoutMs));
  };

  server.registerTool(
    "pr_status",
    {
      title: "Premiere Pro status",
      description: "Check the connection to Premiere Pro and get its version, the open project and the active sequence. Call this first.",
      inputSchema: {},
      annotations: READ,
    },
    handle(async () => {
      const info = await hub.waitFor(APP, 2500);
      if (!info) {
        return ok({
          connected: false,
          hint: "Open Premiere Pro, then Window > UXP Plugins > Adobe MCP (once). Not installed? Run: npx -y github:gshudhanshu/adobe-mcp-server install premiere, then restart Premiere.",
          hubPort: hub.port,
        });
      }
      const t0 = Date.now();
      const res = (await hub.call(APP, "status", {}, 15_000)) as object;
      return ok({ connected: true, roundTripMs: Date.now() - t0, hub: hub.mode, ...res });
    }),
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
}

async function ensureConnected(hub: Hub) {
  await hub.waitFor(APP, 2500);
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
