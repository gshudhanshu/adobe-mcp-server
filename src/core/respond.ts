import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { BridgeError, HostError } from "./errors.js";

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
  return { content: [{ type: "text", text: lines.join("\n") }], isError: true };
}

/** Wrap a tool handler so thrown errors become MCP tool errors. */
export function handle<A>(fn: (args: A) => Promise<CallToolResult>) {
  return async (args: A): Promise<CallToolResult> => {
    try {
      return await fn(args);
    } catch (e) {
      return fail(e);
    }
  };
}
