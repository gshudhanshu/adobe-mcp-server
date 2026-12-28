import type { DialogApp } from "../../core/dialogs.js";
import { buildScriptJob, ScriptBridge } from "../../core/script-bridge.js";
import { deliverJob, findIllustrator, type AiInstall } from "./host.js";
import LIB from "./jsx/lib.jsx";
import OPS from "./jsx/ops.jsx";

export const AI_WINDOWS: DialogApp = { process: "Illustrator", mainClass: "illustrator", label: "Illustrator" };

/** Illustrator over COM / AppleScript. One call is one undo step (tested on 29.3). */
export class IllustratorBridge extends ScriptBridge<AiInstall> {
  constructor() {
    super({
      key: "illustrator", label: "Illustrator", prefix: "ai", windows: AI_WINDOWS, env: "AI_MCP_EXECUTABLE",
      undoHint: "If anything changed before the error, ai_history undo reverts this whole call.",
      find: findIllustrator, deliver: deliverJob, buildJob: buildAiJob,
    });
  }
}

/** Alerts off and artboard coordinates on for the length of the call. */
export function buildAiJob(id: string, body: string, args: unknown, resultFile: string, cancelFile: string, startedFile: string): string {
  return buildScriptJob({
    library: `${LIB}\n${OPS}`,
    before: `var __ui = app.userInteractionLevel, __cs = app.coordinateSystem;
try { app.userInteractionLevel = UserInteractionLevel.DONTDISPLAYALERTS; } catch (__e0) {}
try { app.coordinateSystem = CoordinateSystem.ARTBOARDCOORDINATESYSTEM; } catch (__e1) {}`,
    after: `try { app.coordinateSystem = __cs; } catch (__e2) {}
try { app.userInteractionLevel = __ui; } catch (__e3) {}`,
  }, id, body, args, resultFile, cancelFile, startedFile);
}
