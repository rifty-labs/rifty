// The registry subpath exposes handlers. HTTP also needs the identity of each bind.
export type PortHandler = (request: Request) => Promise<Response> | Response;
export type PortRegistrationOwner = symbol;

export interface PortRegistration {
  readonly handler: PortHandler;
  readonly owner?: PortRegistrationOwner;
  /** Ends its service to the project's other realms. */
  readonly stop?: () => void;
  /** Whether the listener keeps its process alive (`server.unref()`); absent: it does. */
  readonly holdsLoop?: (() => boolean) | undefined;
}

export const registrations = new Map<number, PortRegistration>();

// Preview bridges dispatch HTTP but cannot establish same-realm readiness.
export const kPreviewBridge = Symbol('previewBridge');

export function localServer(port: number): PortRegistration | undefined {
  const entry = registrations.get(port);
  return entry && !(kPreviewBridge in entry.handler) ? entry : undefined;
}

/** Settles once the connection of a request closed: later than its answer, a head can go out alone. */
export const connectionClosed = new WeakMap<Request, Promise<void>>();

let holds = 0;

/** An open connection, or a reply still on its way out, keeps the process past `server.close()`. */
export function holdLoop(): () => void {
  let held = true;
  holds++;
  return () => {
    if (held) holds--;
    held = false;
  };
}

/** Of a request from another process: ends the hold its bridge has on this one before the answer is out. */
export const bridgeHold = new WeakMap<Request, () => void>();

/** A listening server holds its process's event loop, unless the program called `unref()` on it. */
export function portsHoldLoop(): boolean {
  if (holds > 0) return true;
  for (const { holdsLoop } of registrations.values()) if (holdsLoop?.() ?? true) return true;
  return false;
}
