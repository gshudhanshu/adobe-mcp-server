import { createAppHost } from "../../core/app-host.js";
import { appleQuote, deliverCom, type ComTarget } from "../../core/com-job.js";
import type { DialogApp } from "../../core/dialogs.js";
import { buildScriptJob, ScriptBridge, type Delivery, type FoundApp } from "../../core/script-bridge.js";
import BASE from "../../core/jsx/base.jsx";
import OPS from "./jsx/ops.jsx";

export const ID_WINDOWS: DialogApp = { process: "InDesign", mainClass: "indesign", startup: true, label: "InDesign" };

export const indesignHost = createAppHost({
  label: "InDesign", env: "ID_MCP_EXECUTABLE", image: "InDesign.exe", folder: /^Adobe InDesign( CC)? \d/i, winExe: "InDesign.exe",
});

/** Each version has its own COM name, so the copy that is open is the one that gets the script. */
function target(app: FoundApp): ComTarget {
  // The whole script is one undo step. Undo and redo themselves must not run inside one.
  const mode = (quote: string) => `${quote}history${quote}`;
  return {
    label: "InDesign",
    progId: app.year ? `InDesign.Application.${app.year}` : "InDesign.Application",
    js: `ai.DoScript('app.doScript(File("' + job.replace(/\\\\/g, "/") + '"),ScriptLanguage.JAVASCRIPT,[],UndoModes.' + (label === ${mode('"')} ? "SCRIPT_REQUEST" : "ENTIRE_SCRIPT") + ',"MCP: ' + label + '")', 1246973031)`,
    ps: `$ai.DoScript('app.doScript(File("' + $Job.Replace('\\', '/') + '"),ScriptLanguage.JAVASCRIPT,[],UndoModes.' + $(if ($Label -eq 'history') { 'SCRIPT_REQUEST' } else { 'ENTIRE_SCRIPT' }) + ',"MCP: ' + $Label + '")', 1246973031)`,
    appleScript: (job) => `tell application "${appleQuote(app.executable)}" to do script (POSIX file "${appleQuote(job)}") language javascript undo mode entire script undo name "MCP"`,
  };
}

const deliver = (app: FoundApp, jobFile: string, runnerDir: string, label: string): Delivery => deliverCom(target(app), jobFile, runnerDir, label.replace(/[^\w -]/g, ""));

/** No dialogs, and points for every measurement, for the length of the call. */
const BEFORE = `var __ui = app.scriptPreferences.userInteractionLevel, __mu = app.scriptPreferences.measurementUnit;
try { app.scriptPreferences.userInteractionLevel = UserInteractionLevels.NEVER_INTERACT; } catch (__e0) {}
try { app.scriptPreferences.measurementUnit = MeasurementUnits.POINTS; } catch (__e1) {}`;
const AFTER = `try { app.scriptPreferences.measurementUnit = __mu; } catch (__e2) {}
try { app.scriptPreferences.userInteractionLevel = __ui; } catch (__e3) {}`;

export class InDesignBridge extends ScriptBridge {
  constructor() {
    super({
      key: "indesign", label: "InDesign", prefix: "id", windows: ID_WINDOWS, env: "ID_MCP_EXECUTABLE",
      undoHint: "If anything changed before the error, id_history undo reverts this whole call.",
      find: indesignHost.find, deliver,
      buildJob: (id, body, args, result, cancel, started) => buildScriptJob({ library: `${BASE}\n${OPS}`, before: BEFORE, after: AFTER }, id, body, args, result, cancel, started),
    });
  }
}
