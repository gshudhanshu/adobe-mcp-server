import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { outcomeOf } from "./activity-log.js";
import { withSignal } from "./cancel.js";
import { BridgeError, HostError, type Outcome } from "./errors.js";

const MAX_TEXT = 60_000;

export function ok(value: unknown, meta?: Record<string, unknown>): CallToolResult {
  let text = JSON.stringify(meta ? { ...meta, result: value } : value);
  if (text.length > MAX_TEXT) {
    text = text.slice(0, MAX_TEXT) + `\n... [truncated ${text.length - MAX_TEXT} chars; narrow the request]`;
  }
  return { content: [{ type: "text", text }] };
}

export function fail(e: unknown): CallToolResult {
  const err = e as Error & { hint?: string; line?: number };
  const lines = [`Error: ${err?.message ?? String(e)}`];
  if (e instanceof HostError && e.line) lines.push(`(ExtendScript line ${err.line})`);
  if ((e instanceof HostError || e instanceof BridgeError) && e.hint) lines.push(`Hint: ${err.hint}`);
  if ((e instanceof HostError || e instanceof BridgeError) && e.outcome) lines.push(`Outcome: ${e.outcome}`);
  return { content: [{ type: "text", text: lines.join("\n") }], isError: true };
}

/**
 * Result of a write: adds an `outcome` from the readback the host returned.
 * A write where nothing applied is reported as an error, never as success.
 */
export function receipt(value: unknown): CallToolResult {
  if (!value || typeof value !== "object" || Array.isArray(value)) return ok({ outcome: "verified", result: value });
  const outcome: Outcome = outcomeOf(value) ?? "verified";
  const res = ok({ outcome, ...(value as Record<string, unknown>) });
  if (outcome === "not_applied") res.isError = true;
  return res;
}

/** Wrap a tool handler so thrown errors become MCP tool errors. */
export function handle<A>(fn: (args: A) => Promise<CallToolResult>) {
  return async (args: A, extra?: { signal?: AbortSignal }): Promise<CallToolResult> => {
    try {
      return await withSignal(extra?.signal, () => fn(args));
    } catch (e) {
      return fail(e);
    }
  };
}
