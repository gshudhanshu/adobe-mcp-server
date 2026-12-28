// Finding, starting and talking to Illustrator from outside it.
// Windows: COM (Illustrator.Application.DoJavaScriptFile) from a fresh cscript (JScript)
// process per call, or PowerShell where Windows Script Host is switched off.
// macOS: AppleScript `do javascript file`. No plugin is installed in Illustrator.
import * as path from "node:path";
import { createAppHost } from "../../core/app-host.js";
import { appleQuote, deliverCom } from "../../core/com-job.js";
import type { Delivery, FoundApp } from "../../core/script-bridge.js";

export const illustratorHost = createAppHost({
  label: "Illustrator", env: "AI_MCP_EXECUTABLE", image: "Illustrator.exe", folder: /^Adobe Illustrator/i,
  winExe: path.join("Support Files", "Contents", "Windows", "Illustrator.exe"),
});

/** Run a job file in Illustrator. */
export function deliverJob(_ai: FoundApp, jobFile: string, runnerDir: string, label: string): Delivery {
  return deliverCom({
    label: "Illustrator", progId: "Illustrator.Application",
    js: "ai.DoJavaScriptFile(job)", ps: "$ai.DoJavaScriptFile($Job)",
    appleScript: (f) => `tell application id "com.adobe.illustrator" to do javascript file (POSIX file "${appleQuote(f)}")`,
  }, jobFile, runnerDir, label);
}
