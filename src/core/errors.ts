/**
 * What happened to a change the agent asked for.
 * - verified: applied and read back, matches the request
 * - partial: some of it applied, or the app stored different values (see mismatches/failed)
 * - not_applied: refused before anything changed; safe to fix and retry
 * - unknown: the app started but never answered; check state before retrying
 */
export type Outcome = "verified" | "partial" | "not_applied" | "unknown";

/** An error raised inside the Adobe app, or by the bridge, with an optional fix hint. */
export class HostError extends Error {
  outcome?: Outcome;
  constructor(message: string, public hint?: string, public line?: number) {
    super(message);
    this.name = "HostError";
  }
}

export class BridgeError extends Error {
  constructor(message: string, public hint?: string, public outcome?: Outcome) {
    super(message);
    this.name = "BridgeError";
  }
}
