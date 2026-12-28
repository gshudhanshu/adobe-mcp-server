import * as fs from "node:fs";
import * as path from "node:path";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { absPath, DESTRUCTIVE, READ, registerAppTools, WRITE } from "../../core/app-tools.js";
import { shrinkImage } from "../../core/image.js";
import { handle, ok, receipt } from "../../core/respond.js";
import { ID_WINDOWS, InDesignBridge, indesignHost } from "./bridge.js";

const int = () => z.number().int().min(0);
const doc = z.union([z.string(), int()]).optional().describe("Document name or 0-based index; default: the active one.");
const len = z.union([z.number(), z.string()]);
const page = z.union([int().min(1), z.string()]).optional().describe('Page counted from 1, or a parent page\'s name ("A-Parent"). Default: the page on screen.');
const id = int().describe("Item id.");
const ids = z.array(int()).min(1).max(200);
const place = { x: len.optional(), y: len.optional(), width: len.optional(), height: len.optional() };
const pair = z.tuple([int(), int()]);
const itemProps = z.record(z.unknown()).describe("fill, stroke, strokeWeight, rotation, opacity, blend, shadow (true or {xOffset,...}), corner (radius), layer, name, locked, visible, objectStyle, columns, gutter, inset, vAlign (top|center|bottom|justify), autoSize (off|height|width|both), wrap (none|box|shape|jump), or any InDesign property.");
const textProps = z.record(z.unknown()).describe('paragraphStyle, characterStyle, font, fontStyle, size, leading, tracking, color, align (left|center|right|justify), spaceBefore, spaceAfter, leftIndent, firstLineIndent, or any InDesign property ("Enum.VALUE" for constants).');
const range = {
  find: z.string().optional().describe("Only this text (first match)."), all: z.boolean().optional().describe("With find: every match."),
  paragraphs: pair.optional().describe("[first, last], from 0."), characters: pair.optional(),
};
const fit = z.enum(["fill", "fit", "center", "stretch", "frameToContent"]).optional();
const EXT: Record<string, string> = { epubFixed: "epub", jpg: "jpg" };

export function registerInDesignTools(server: McpServer, bridge = new InDesignBridge()) {
  const read = async (op: string, args: Record<string, unknown>) => ok(await bridge.call(op, args));
  const write = async (op: string, args: Record<string, unknown>, timeoutMs = 60_000) => receipt(await bridge.call(op, args, { write: true, timeoutMs }));

  registerAppTools(server, {
    prefix: "id", label: "InDesign", windows: ID_WINDOWS, env: "ID_MCP_EXECUTABLE", host: indesignHost, bridge, scriptOffEnv: "ID_MCP_DISABLE_SCRIPT",
    scriptNote: "Measurements are in points; geometricBounds is [top, left, bottom, right]. For books, buttons, indexes, XML tags and conditional text.",
  });

  server.registerTool("id_document_info", {
    title: "Document info",
    description: "Pages (size, margins, columns, parent), layers, counts, and problems: overset text, missing fonts, missing or changed links.",
    inputSchema: { doc, offset: int().optional() },
    annotations: READ,
  }, handle(async (a) => read("documentInfo", a)));

  server.registerTool("id_new_document", {
    title: "New document",
    description: 'Create a document. Lengths everywhere are points, or text such as "10 mm".',
    inputSchema: {
      size: z.enum(["A3", "A4", "A5", "A6", "Letter", "Legal", "Tabloid"]).optional(), width: len.optional(), height: len.optional(), landscape: z.boolean().optional(),
      pages: int().min(1).max(999).optional(), facingPages: z.boolean().default(false), margins: z.union([len, z.record(len)]).optional().describe("One value or {top,bottom,left,right}; left is the inside on facing pages."),
      columns: int().min(1).optional(), gutter: len.optional(), bleed: len.optional(), preset: z.string().optional().describe("Document preset."),
    },
    annotations: WRITE,
  }, handle(async (a) => write("newDocument", a)));

  server.registerTool("id_open", {
    title: "Open a file", description: "Open an .indd, .indt or .idml file. Lists missing fonts and links.",
    inputSchema: { path: absPath }, annotations: WRITE,
  }, handle(async (a) => write("open", a, 180_000)));

  server.registerTool("id_save", {
    title: "Save", description: "Save in place, or to a path (.indd, .indt template), which the document then becomes; copy:true writes a copy. An .idml path always writes a copy. Checked on disk.",
    inputSchema: { doc, path: absPath.optional(), copy: z.boolean().default(false) }, annotations: DESTRUCTIVE,
  }, handle(async (a) => write("save", a, 180_000)));

  server.registerTool("id_close", {
    title: "Close", description: "Close a document. Refuses when it has unsaved changes unless discard is true.",
    inputSchema: { doc, discard: z.boolean().default(false) }, annotations: DESTRUCTIVE,
  }, handle(async (a) => write("close", a)));

  server.registerTool("id_export", {
    title: "Export",
    description: "Export pdf, png, jpg, epub (reflowable), epubFixed or html. png and jpg write one file per page. Files are checked on disk; overset text and other problems are listed.",
    inputSchema: {
      doc, path: absPath, format: z.enum(["pdf", "png", "jpg", "epub", "epubFixed", "html"]).optional().describe("Default: from the extension."),
      pages: z.string().optional().describe('"1-3,5", counted from the first page.'), preset: z.string().optional().describe('PDF preset, e.g. "[PDF/X-4:2008]".'),
      interactive: z.boolean().optional().describe("PDF with working links and buttons."), spreads: z.boolean().optional(), marks: z.boolean().optional().describe("PDF crop marks and bleed."),
      resolution: int().min(20).max(1200).optional(), transparent: z.boolean().optional(),
    },
    annotations: WRITE,
  }, handle(async (a) => {
    const ext = path.extname(a.path).slice(1).toLowerCase(), format = a.format ?? (ext === "jpeg" ? "jpg" : ext);
    if (!["pdf", "png", "jpg", "epub", "epubFixed", "html"].includes(format)) throw new Error("Pass a format, or a path ending in .pdf, .png, .jpg, .epub or .html.");
    const dir = path.dirname(a.path), stem = path.basename(a.path, path.extname(a.path)), e = EXT[format] ?? format;
    if (!fs.existsSync(dir)) throw new Error(`The folder ${dir} does not exist.`);
    const start = Date.now() - 2000, target = ext ? a.path : `${a.path}.${e}`;
    const res = await bridge.call<object>("export", { ...a, path: target, format }, { write: true, timeoutMs: 600_000 });
    // Several pages: name.png, name2.png, name3.png ...
    const files = fs.readdirSync(dir).filter((f) => f.startsWith(stem) && /^\d*$/.test(path.basename(f, path.extname(f)).slice(stem.length)) && path.extname(f).toLowerCase() === path.extname(target).toLowerCase())
      .map((f) => ({ f: path.join(dir, f), s: fs.statSync(path.join(dir, f)) })).filter((x) => x.s.mtimeMs >= start && x.s.size > 0)
      .map((x) => ({ path: x.f, bytes: x.s.size })).sort((x, y) => x.path.localeCompare(y.path, undefined, { numeric: true }));
    if (!files.length) throw new Error(`InDesign reported success, but ${target} was not written.`);
    return receipt({ files, ...res });
  }));

  server.registerTool("id_preview", {
    title: "See a page", description: "Render a page and return it as an image so you can check your work. Lists overset text.",
    inputSchema: { doc, page: int().min(1).optional(), maxSize: int().min(128).max(2048).default(1024) }, annotations: READ,
  }, handle(async (a) => {
    const out = path.join(bridge.previewsDir, `preview-${Date.now()}.png`);
    const res = await bridge.call("preview", { ...a, out }, { timeoutMs: 120_000 });
    try {
      const img = await shrinkImage(out, a.maxSize, 85, [1, 1, 1]);
      return { content: [{ type: "image", data: img.data.toString("base64"), mimeType: img.mimeType }, { type: "text", text: JSON.stringify(res) }] };
    } finally { try { fs.unlinkSync(out); } catch { /* ignore */ } }
  }));

  server.registerTool("id_pages", {
    title: "Pages and parents",
    description: "add, remove, duplicate, move or set (size, margins, columns, parent, numbering) pages; addParent; guides (listed in the reply); override makes a page's parent items editable there.",
    inputSchema: {
      doc, op: z.enum(["add", "remove", "duplicate", "move", "set", "addParent", "override", "guides"]), page,
      guides: z.object({ vertical: z.array(len).optional(), horizontal: z.array(len).optional(), columns: int().min(1).max(50).optional(), rows: int().min(1).max(50).optional(), gutter: len.optional(), within: z.enum(["page", "margins"]).optional(), clear: z.boolean().optional() }).optional(), count: int().min(1).max(500).optional(), at: int().min(1).optional().describe("New position."),
      parent: z.string().optional().describe('Parent page name or "None".'), width: len.optional(), height: len.optional(), margins: z.union([len, z.record(len)]).optional(), columns: int().min(1).optional(), gutter: len.optional(),
      startNumber: int().optional(), numberStyle: z.enum(["arabic", "roman", "ROMAN", "letters", "LETTERS"]).optional(), sectionPrefix: z.string().optional(), name: z.string().optional(), prefix: z.string().optional(), withItems: z.boolean().optional(),
    },
    annotations: DESTRUCTIVE,
  }, handle(async (a) => write("pages", a)));

  server.registerTool("id_layers", {
    title: "Layers", description: "List, add, remove or change layers.",
    inputSchema: { doc, op: z.enum(["list", "add", "set", "remove"]), name: z.string().optional(), rename: z.string().optional(), visible: z.boolean().optional(), locked: z.boolean().optional(), printable: z.boolean().optional(), position: z.enum(["front", "back"]).optional(), withItems: z.boolean().optional() },
    annotations: DESTRUCTIVE,
  }, handle(async (a) => write("layers", a)));

  server.registerTool("id_list_items", {
    title: "List items", description: "Items on a page (or everywhere) with id, position from the page's top left, text start, image and overset text. Pass ids for full detail.",
    inputSchema: { doc, page, ids: ids.optional(), type: z.enum(["text", "image", "group", "empty"]).optional(), layer: z.string().optional(), name: z.string().optional(), offset: int().optional(), limit: int().min(1).max(500).optional() },
    annotations: READ,
  }, handle(async (a) => read("listItems", a)));

  server.registerTool("id_add_item", {
    title: "Add text, image or shape",
    description: "Add a text frame, image, shape, line or a text document (.docx, .rtf, .txt; autoflow adds pages until the text fits).",
    inputSchema: {
      doc, page, type: z.enum(["text", "image", "document", "rectangle", "ellipse", "polygon", "line"]), ...place, x2: len.optional(), y2: len.optional(),
      text: z.string().optional().describe("\\r or \\n starts a paragraph."), format: textProps.optional(), file: absPath.optional(), filePage: int().min(1).optional().describe("PDF page to place."), fit, autoflow: z.boolean().optional(),
      sides: int().min(3).max(100).optional(), star: z.number().min(0).max(100).optional().describe("Polygon inset %."), name: z.string().optional(), props: itemProps.optional(),
    },
    annotations: WRITE,
  }, handle(async (a) => {
    if ((a.type === "image" || a.type === "document") && !a.file) throw new Error("Pass file.");
    return write("addItem", { ...a, text: cr(a.text) }, 180_000);
  }));

  server.registerTool("id_set_items", {
    title: "Change items", description: "Move, resize, restyle or replace the image of items. Every value is read back.",
    inputSchema: { doc, ids, page, ...place, props: itemProps.optional(), file: absPath.optional(), fit },
    annotations: WRITE,
  }, handle(async (a) => write("setItems", a)));

  server.registerTool("id_item_op", {
    title: "Arrange items",
    description: "duplicate (dx, dy, page), delete, group, ungroup, stacking order, align or distribute (edge, to), thread text frames in order, unthread, outline (text to shapes).",
    inputSchema: {
      doc, op: z.enum(["duplicate", "delete", "group", "ungroup", "front", "back", "forward", "backward", "align", "distribute", "thread", "unthread", "outline"]), ids,
      dx: len.optional(), dy: len.optional(), page, name: z.string().optional(), edge: z.enum(["left", "right", "top", "bottom", "centerX", "centerY"]).optional(), to: z.enum(["items", "page", "margins"]).optional(), space: len.optional(),
    },
    annotations: DESTRUCTIVE,
  }, handle(async (a) => write("itemOp", a)));

  server.registerTool("id_text", {
    title: "Read, write and format text",
    description: "Work on the whole story of a text frame. get; set (all, or the given range); insert (at start, end or a character; special for page numbers, breaks, footnotes); format (a range or all). Reports overset text.",
    inputSchema: {
      doc, item: id, op: z.enum(["get", "set", "insert", "format"]), text: z.string().optional(), ...range, at: z.union([z.enum(["start", "end"]), int()]).optional(),
      special: z.enum(["pageNumber", "nextPageNumber", "section", "columnBreak", "frameBreak", "pageBreak", "footnote"]).optional(), format: textProps.optional(), offset: int().optional(),
    },
    annotations: WRITE,
  }, handle(async (a) => {
    if (a.op === "set" && a.text === undefined) throw new Error("Pass text.");
    if (a.op === "insert" && a.text === undefined && !a.special) throw new Error("Pass text or special.");
    if (a.op === "format" && !a.format) throw new Error("Pass format.");
    return a.op === "get" ? read("text", a) : write("text", { ...a, text: cr(a.text), find: cr(a.find) });
  }));

  server.registerTool("id_find_change", {
    title: "Find and change", description: "Find text or a GREP pattern (and formatting) in the document or one story; change it when change or changeFormat is given.",
    inputSchema: { doc, item: id.optional(), mode: z.enum(["text", "grep"]).default("text"), find: z.string().optional(), change: z.string().optional(), findFormat: textProps.optional(), changeFormat: textProps.optional(), caseSensitive: z.boolean().optional(), wholeWord: z.boolean().optional(), parents: z.boolean().optional().describe("Also parent pages.") },
    annotations: WRITE,
  }, handle(async (a) => {
    if (a.find === undefined && !a.findFormat) throw new Error("Pass find or findFormat.");
    return a.change === undefined && !a.changeFormat ? read("findChange", a) : write("findChange", a, 180_000);
  }));

  server.registerTool("id_styles", {
    title: "Styles", description: "List, create, update or remove paragraph, character, object, table and cell styles.",
    inputSchema: { doc, op: z.enum(["list", "create", "update", "remove"]), kind: z.enum(["paragraph", "character", "object", "table", "cell"]).default("paragraph"), name: z.string().optional(), basedOn: z.string().optional(), rename: z.string().optional(), replaceWith: z.string().optional(), props: z.record(z.unknown()).optional().describe("As in id_text format or id_set_items props.") },
    annotations: DESTRUCTIVE,
  }, handle(async (a) => {
    if (a.op !== "list" && !a.name) throw new Error("Pass name.");
    return a.op === "list" ? read("styles", a) : write("styles", a);
  }));

  server.registerTool("id_colors", {
    title: "Swatches", description: 'List, add, set or remove swatches. Colours are "#RRGGBB", "C=0 M=100 Y=0 K=0" or a swatch name; stops make a gradient.',
    inputSchema: { doc, op: z.enum(["list", "add", "set", "remove"]), name: z.string().optional(), color: z.string().optional(), spot: z.boolean().optional(), stops: z.array(z.object({ color: z.string(), at: z.number().min(0).max(100) })).min(2).optional(), radial: z.boolean().optional(), replaceWith: z.string().optional() },
    annotations: DESTRUCTIVE,
  }, handle(async (a) => {
    if (a.op !== "list" && !a.name) throw new Error("Pass name.");
    if ((a.op === "add" || a.op === "set") && !a.color && !a.stops) throw new Error("Pass color.");
    return a.op === "list" ? read("colors", a) : write("colors", a);
  }));

  const n = int().optional();
  server.registerTool("id_table", {
    title: "Tables", description: "Create a table in a text frame, read it, fill it, add or remove rows and columns, merge cells, and format cells. Rows and columns count from 0; row/column to toRow/toColumn is the range, all cells if left out.",
    inputSchema: {
      doc, item: id, table: n, op: z.enum(["create", "get", "set", "addRows", "removeRows", "addColumns", "removeColumns", "merge"]), data: z.array(z.array(z.union([z.string(), z.number(), z.null()]))).optional(), headerRows: n,
      row: n, column: n, toRow: n, toColumn: n, count: int().min(1).optional(), columnWidths: z.array(len.nullable()).optional(), format: textProps.optional(),
      cellProps: z.record(z.unknown()).optional().describe("fill, style, vAlign, topInset, bottomEdgeStrokeWeight, ..."), tableProps: z.record(z.unknown()).optional().describe("style, or any table property."),
    },
    annotations: DESTRUCTIVE,
  }, handle(async (a) => {
    if (a.op === "create" && !a.data?.length) throw new Error("Pass data.");
    if (a.op === "removeRows" && a.row === undefined) throw new Error("Pass row.");
    if (a.op === "removeColumns" && a.column === undefined) throw new Error("Pass column.");
    if (a.op === "merge" && [a.row, a.column, a.toRow, a.toColumn].some((v) => v === undefined)) throw new Error("Pass row, column, toRow and toColumn.");
    return a.op === "get" ? read("table", a) : write("table", a);
  }));

  server.registerTool("id_links", {
    title: "Links", description: "List placed files with status and resolution; relink one, relinkFolder (same names in another folder), update changed ones, or embed.",
    inputSchema: { doc, op: z.enum(["list", "relink", "relinkFolder", "update", "embed"]), link: int().optional().describe("Link id; default all."), path: absPath.optional() },
    annotations: WRITE,
  }, handle(async (a) => {
    if (/^relink/.test(a.op) && !a.path) throw new Error("Pass path.");
    return a.op === "list" ? read("links", a) : write("links", a, 180_000);
  }));

  server.registerTool("id_preflight", {
    title: "Preflight", description: "Check before printing: overset text, fonts, links, image resolution, RGB images, plus an InDesign preflight profile.",
    inputSchema: { doc, minPpi: int().optional(), profile: z.string().optional() }, annotations: READ,
  }, handle(async (a) => ok(await bridge.call("preflight", a, { timeoutMs: 120_000 }))));

  server.registerTool("id_package", {
    title: "Package", description: "Collect the saved document with its fonts, links, IDML and report in a folder for the printer.",
    inputSchema: { doc, path: absPath.describe("New folder."), idml: z.boolean().default(true), pdf: z.boolean().default(false) }, annotations: WRITE,
  }, handle(async (a) => {
    if (fs.existsSync(a.path) && fs.readdirSync(a.path).length) throw new Error(`${a.path} is not empty.`);
    return write("package", a, 600_000);
  }));

  server.registerTool("id_references", {
    title: "Contents, links and cross-references", description: "crossRef puts a live \"see ... on page 5\" at find (replacing it) or the end of item, pointing to the paragraph with toText in toItem; updateCrossRefs. toc builds a table of contents from paragraph styles; updateToc; link makes text (find) or an item a hyperlink to a url or page; bookmark; list.",
    inputSchema: {
      doc, op: z.enum(["list", "toc", "updateToc", "link", "bookmark", "crossRef", "updateCrossRefs"]), toItem: id.optional(), toText: z.string().optional(), format: z.string().optional().describe("Cross-reference format; list shows them."), item: id.optional(), find: z.string().optional(), all: z.boolean().optional(), url: z.string().optional(), toPage: int().min(1).optional().describe("Target page; toc: where to put it."),
      name: z.string().optional(), title: z.string().optional(), titleStyle: z.string().optional(), levels: z.array(z.object({ style: z.string(), entryStyle: z.string().optional() })).optional(),
    },
    annotations: WRITE,
  }, handle(async (a) => {
    if (a.op === "toc" && !a.levels?.length) throw new Error("Pass levels: the paragraph styles to collect.");
    if (a.op === "crossRef" && (a.item === undefined || a.toItem === undefined || !a.toText)) throw new Error("Pass item, toItem and toText.");
    if ((a.op === "link" || a.op === "updateToc") && a.item === undefined) throw new Error("Pass item.");
    if (a.op === "link" && !a.url && !a.toPage) throw new Error("Pass url or toPage.");
    return a.op === "list" ? read("references", a) : write("references", a);
  }));

  server.registerTool("id_index", {
    title: "Index", description: "Index: add marks every place a word occurs, generate puts the finished index on a page (or refreshes it).",
    inputSchema: {
      doc, op: z.enum(["list", "add", "remove", "generate"]), topic: z.string().optional().describe("remove: which."), page, title: z.string().optional(), titleStyle: z.string().optional(), replace: z.boolean().optional().describe("Default true: refresh the existing index."),
      entries: z.array(z.object({ topic: z.string().optional().describe('"Fruit/Apples" is Apples under Fruit; default: find.'), find: z.string().optional(), item: id.optional(), wholeWord: z.boolean().optional(), caseSensitive: z.boolean().optional() })).min(1).optional(),
    },
    annotations: DESTRUCTIVE,
  }, handle(async (a) => {
    if (a.op === "add" && (!a.entries || a.entries.some((e) => !e.topic && !e.find))) throw new Error("Pass entries, each with topic or find.");
    if (a.op === "remove" && !a.topic) throw new Error("Pass topic.");
    return a.op === "list" ? read("index", a) : write("index", a);
  }));

  server.registerTool("id_book", {
    title: "Books", description: "Several documents as one .indb book: page numbers run on, styles synchronize, one PDF. Not undoable.",
    inputSchema: {
      op: z.enum(["list", "create", "add", "remove", "move", "synchronize", "export", "close"]), book: z.string().optional().describe("Open book's name or .indb path."), path: absPath.optional().describe("New .indb, or the .pdf to export."),
      documents: z.array(z.string()).min(1).optional().describe(".indd paths in order; remove and move: names."), at: int().min(1).optional(), styleSource: z.string().optional(), preset: z.string().optional().describe("PDF preset."),
    },
    annotations: DESTRUCTIVE,
  }, handle(async (a) => {
    if (a.op === "list") return read("book", a);
    if (["add", "remove", "move"].includes(a.op) && !a.documents) throw new Error("Pass documents.");
    if (a.op === "create" && !/\.indb$/i.test(a.path ?? "")) throw new Error("path must be a new .indb file.");
    if (a.op !== "export") return write("book", a);
    if (!/\.pdf$/i.test(a.path ?? "")) throw new Error("path must be a .pdf file.");
    if (fs.existsSync(a.path!)) throw new Error(`${a.path} exists. Choose a new name.`);
    const r = await write("book", a, 300_000);
    if (!fs.existsSync(a.path!)) throw new Error("InDesign did not write the PDF.");
    return r;
  }));

  server.registerTool("id_data_merge", {
    title: "Data merge", description: "Fill a template from a .csv or tab-separated file: <<Column>> in the text becomes that column. Makes a new document with every record.",
    inputSchema: { doc, data: absPath, records: z.string().optional().describe('"1-10,15"; default all.') }, annotations: WRITE,
  }, handle(async (a) => write("dataMerge", a, 300_000)));

  server.registerTool("id_history", {
    title: "Undo and redo", description: "Undo or redo steps, or list them. Each id_* change is one step named \"MCP: ...\".",
    inputSchema: { doc, op: z.enum(["undo", "redo", "list"]), steps: int().min(1).max(50).optional() }, annotations: DESTRUCTIVE,
  }, handle(async (a) => ok(await bridge.call("history", a, { write: true }))));
}

/** InDesign's paragraph mark is a carriage return. */
const cr = (s?: string) => s?.replace(/\r\n|\n/g, "\r");
