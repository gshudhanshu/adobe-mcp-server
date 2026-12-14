/** An error raised inside the Adobe app, or by the bridge, with an optional fix hint. */
export class HostError extends Error {
  constructor(message: string, public hint?: string, public line?: number) {
    super(message);
    this.name = "HostError";
  }
}

export class BridgeError extends Error {
  constructor(message: string, public hint?: string) {
    super(message);
    this.name = "BridgeError";
  }
}
