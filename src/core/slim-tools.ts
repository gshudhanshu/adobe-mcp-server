import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";

interface ToolLike { inputSchema?: Record<string, unknown>; execution?: { taskSupport?: string } }

/** Drafts disagree on array-form `items` (tuples), so schemas that use it must keep naming their draft. */
function hasTuple(v: unknown): boolean {
  if (!v || typeof v !== "object") return false;
  if (Array.isArray(v)) return v.some(hasTuple);
  const o = v as Record<string, unknown>;
  return Array.isArray(o.items) || Object.values(o).some(hasTuple);
}

/** Remove what only repeats a default from a tool list: it is loaded into the model's context every session. */
export function slimTools<T extends ToolLike>(tools: T[]): T[] {
  return tools.map((t) => {
    const out = { ...t };
    if (out.execution?.taskSupport === "forbidden" && Object.keys(out.execution).length === 1) delete out.execution;
    if (out.inputSchema?.$schema && !hasTuple(out.inputSchema)) {
      const { $schema: _drop, ...rest } = out.inputSchema;
      out.inputSchema = rest;
    }
    return out;
  });
}

/** Apply slimTools to every tools/list reply this transport sends. */
export function slimTransport<T extends Transport>(transport: T): T {
  const send = transport.send.bind(transport);
  transport.send = (message, options) => {
    const result = (message as { result?: { tools?: unknown } }).result;
    return send(result && Array.isArray(result.tools) ? ({ ...message, result: { ...result, tools: slimTools(result.tools) } } as typeof message) : message, options);
  };
  return transport;
}
