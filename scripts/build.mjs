import { build } from "esbuild";
import { readFileSync, chmodSync } from "node:fs";

const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));

await build({
  entryPoints: ["src/index.ts"],
  outfile: "dist/index.js",
  bundle: true,
  platform: "node",
  target: "node20",
  format: "esm",
  packages: "external",
  loader: { ".jsx": "text" },
  define: { __VERSION__: JSON.stringify(pkg.version) },
  banner: { js: "" },
  logLevel: "info",
});

try { chmodSync("dist/index.js", 0o755); } catch { /* windows */ }
