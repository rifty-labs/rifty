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
  /** The port is given up, by its server or by the end of its program. */
  readonly closed?: (() => void) | undefined;
}

export const registrations = new Map<number, PortRegistration>();

// Preview bridges dispatch HTTP but cannot establish same-realm readiness.
export const kPreviewBridge = Symbol('previewBridge');
/** On the handler of an `http.Server`: it answers requests, and says nothing before one. */
export const kHttpServer = Symbol('httpServer');

/** The page's own calls of a port (`httpGet`, `dispatchToPort`) take its preview's bridge. */
export function registerPreview(port: number, handler: PortHandler): () => void {
  const entry = { handler };
  registrations.set(port, entry);
  return () => void (registrations.get(port) === entry && registrations.delete(port));
}

export function localServer(port: number): PortRegistration | undefined {
  const entry = registrations.get(port);
  return entry && !(kPreviewBridge in entry.handler) ? entry : undefined;
}

/** Settles once the connection of a request closed: later than its answer, a head can go out alone. */
export const connectionClosed = new WeakMap<Request, Promise<void>>();

/** An `http.Server`'s side of the connection that brought a request. */
export interface ServedRequest {
  /** Its response is ended, on its way out or not. */
  readonly ended: () => boolean;
  /** The client's FIN is in. */
  readonly clientEnded: () => void;
  /** How long it waits for the next request; 0: for ever. */
  readonly keepMs: () => number;
}
export const servedRequests = new WeakMap<Request, ServedRequest>();

/** A client's connection between its requests, for a server that ends those (`closeIdleConnections`). */
export interface KeptConnection {
  readonly server: PortRegistration;
  /** `all`: whatever it is in the middle of. */
  readonly end: (all: boolean) => void;
}
export const keptConnections = new Set<KeptConnection>();

const holds = new Set<{ hasRef(): boolean }>();

/** What a socket is to its process's event loop: it holds it until `unref()` or `end()`. */
export class LoopHandle {
  #held = true;

  constructor() {
    holds.add(this);
  }

  hasRef(): boolean {
    return this.#held;
  }

  ref(): void {
    this.#held = true;
  }

  unref(): void {
    this.#held = false;
  }

  end(): void {
    holds.delete(this);
  }
}

/**
 * An open connection, or a reply still on its way out, keeps the process past `server.close()`.
 * `hasRef`: whether it does now.
 */
export function holdLoop(hasRef: () => boolean = () => true): () => void {
  const hold = { hasRef };
  holds.add(hold);
  return () => void holds.delete(hold);
}

/** Of a request from another process: ends the hold its bridge has on this one before the answer is out. */
export const bridgeHold = new WeakMap<Request, () => void>();

/** Handlers of the open ports, and holds, `unref()`ed too, as `portsHoldLoop` takes those of an earlier program. */
export function openHandles(): readonly unknown[] {
  return [...[...registrations.values()].map(({ handler }) => handler), ...holds];
}

/**
 * A listening server holds its process's event loop, unless the program called `unref()` on it.
 * `before`: what the realm had open when the program started is not the program's.
 */
export function portsHoldLoop(before?: ReadonlySet<unknown>): boolean {
  for (const hold of holds) if (!before?.has(hold) && hold.hasRef()) return true;
  for (const { handler, holdsLoop } of registrations.values())
    if (!before?.has(handler) && (holdsLoop?.() ?? true)) return true;
  return false;
}
