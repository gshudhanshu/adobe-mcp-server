// After Effects dialogs: the shared Win32 probe, pointed at AfterFX.
import { describeAppDialogs, dismissAppDialogs, getAppDialogs, type DialogApp, type DialogState } from "../../core/dialogs.js";

export type { AeDialog, DialogState } from "../../core/dialogs.js";

export const AE_WINDOWS: DialogApp = { process: "AfterFX", mainClass: "AE_CApplication*", startup: true, label: "After Effects" };

/** Is After Effects showing a modal dialog? (Windows only; macOS reports supported=false.) */
export function getDialogs(screenshotDir?: string): Promise<DialogState> {
  return getAppDialogs(AE_WINDOWS, screenshotDir);
}

/** Close blocking dialogs like Esc / the close button (OK for errors, Cancel for questions). */
export function dismissDialogs(): Promise<DialogState> {
  return dismissAppDialogs(AE_WINDOWS);
}

/** One-line description for error messages. */
export function describeDialogs(state: DialogState): string | null {
  return describeAppDialogs(AE_WINDOWS, state);
}
