// The tool call being served: lets slow steps notice that the AI app stopped waiting for it.
import { AsyncLocalStorage } from "node:async_hooks";
import { BridgeError } from "./errors.js";

const calls = new AsyncLocalStorage<AbortSignal | undefined>();

export const withSignal = <T>(signal: AbortSignal | undefined, fn: () => T): T => calls.run(signal, fn);

/** Throws when the client cancelled this call (or timed out), before anything is sent to an app. */
export function throwIfCancelled(label: string) {
  if (calls.getStore()?.aborted) throw new BridgeError(`The call was cancelled while ${label} was starting. Nothing was sent to it.`, "Try again.", "not_applied");
}
