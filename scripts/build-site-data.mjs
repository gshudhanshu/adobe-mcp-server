// Writes site/data/tools.json from the built server (dist/index.js), so the website's
// tool reference always matches the code. Run after `npm run build`. No Adobe app needed.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";

const APPS = { ae: "After Effects", pr: "Premiere Pro", ps: "Photoshop", ai: "Illustrator", id: "InDesign", an: "Animate", au: "Audition", me: "Media Encoder" };
const c = new Client({ name: "site", version: "0" });
await c.connect(new StdioClientTransport({
  command: process.execPath,
  args: ["dist/index.js"],
  env: { ...process.env, ADOBE_MCP_APPS: Object.keys(APPS).join(","), ADOBE_MCP_NO_UPDATE_CHECK: "1" },
}));
const { tools } = await c.listTools();
await c.close();

const firstSentence = (s = "") => {
  const m = s.replace(/\s+/g, " ").match(/^(.+?[.!?])(\s|$)/);
  const t = (m ? m[1] : s).trim();
  return t.charAt(0).toUpperCase() + t.slice(1);
};
// Coverage rows look like "| Feature | mark | notes |". Classify by the first mark in the status cell.
const coverage = (file) => {
  try {
    const out = { works: 0, script: 0, missing: 0 };
    for (const line of readFileSync(file, "utf8").split("\n")) {
      const cell = line.startsWith("|") ? line.split("|")[2] ?? "" : "";
      const m = cell.match(/✅|☑️|🧩|⚙️|🛠️|⚠️|❌/u)?.[0];
      if (!m) continue;
      if (m === "✅" || m === "☑️") out.works++;
      else if (m === "❌") out.missing++;
      else out.script++;
    }
    return out;
  } catch { return null; }
};

const out = {
  version: JSON.parse(readFileSync("package.json", "utf8")).version,
  generated: new Date().toISOString().slice(0, 10),
  apps: Object.entries(APPS).map(([key, name]) => ({
    key, name,
    coverage: coverage(key === "ae" ? "COVERAGE.md" : `COVERAGE-${key === "me" ? "mediaencoder" : name.toLowerCase().split(" ")[0]}.md`),
  })),
  tools: tools.map((t) => ({
    name: t.name,
    app: t.name.split("_")[0],
    summary: firstSentence(t.description),
    readOnly: t.annotations?.readOnlyHint === true,
  })),
};
mkdirSync("site/data", { recursive: true });
writeFileSync("site/data/tools.json", JSON.stringify(out, null, 1) + "\n");
console.log(`${out.tools.length} tools`, out.apps.map((a) => `${a.key}:${out.tools.filter((t) => t.app === a.key).length}`).join(" "), JSON.stringify(out.apps.map((a) => a.coverage)));
