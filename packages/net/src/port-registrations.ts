import { loopTurns } from '@riftydev/io';
import type { Inflow } from './pipe.ts';
import type { PortRequest } from './port-exchange.ts';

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
/**
 * Lets a client's connection in as a socket of bytes (`net.Server`). Settles once that is told to the
 * client; `false`: that server closed.
 */
export type AcceptConnection = (
  connection: string,
  realm: string,
  from?: ConnectionEnds,
  inflow?: Inflow,
) => Promise<boolean>;
/** The addresses a client connects by, as it has them. */
export interface ConnectionEnds {
  readonly address: string;
  readonly port: number;
}
/** On the handler of a port whose server takes bytes. Without it the server answers requests, one at a time. */
export const kAccept = Symbol('accept');
/** How `port`'s server in this realm lets connections in; `undefined`: it answers requests. */
export const acceptOf = (handler: PortHandler): AcceptConnection | undefined =>
  (handler as { [kAccept]?: AcceptConnection })[kAccept];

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
export const connectionClosed = new WeakMap<PortRequest, Promise<void>>();

/** An `http.Server`'s side of the connection that brought a request. */
export interface ServedRequest {
  /** Its response is ended, on its way out or not. */
  readonly ended: () => boolean;
  /** The client's FIN is in. */
  readonly clientEnded: () => void;
  /** How long it waits for the next request; 0: for ever. */
  readonly keepMs: () => number;
}
export const servedRequests = new WeakMap<PortRequest, ServedRequest>();

/** A client's connection between its requests, for a server that ends those (`closeIdleConnections`). */
export interface KeptConnection {
  readonly server: PortRegistration;
  /** `all`: whatever it is in the middle of. */
  readonly end: (all: boolean) => void;
}
export const keptConnections = new Set<KeptConnection>();

const holds = new Set<{ hasRef(): boolean; readonly kind?: string }>();
/** Made for the no-COI page (ADR-0748): they hold no program, and no program's end is theirs. */
let pageHolds = new WeakSet<object>();
/** A resident bin's process takes the page in (`adoptPage`): its connections and servers hold it. */
export function adoptPageHolds(): void {
  pageHolds = new WeakSet();
}
/** Whether the work under way is the page's: the realm's net tells (this file is in a page's bundle too). */
let pageWork = (): boolean => false;
/** Of what is opened now, or in `frame`: whether a program's end, when it comes, takes it (`endTakes`). Told too. */
export let endOf =
  (_frame?: object | null): (() => boolean) =>
  () =>
    true;
export function tellPageWork(is: () => boolean, end = endOf): void {
  pageWork = is;
  endOf = end;
}
/** The frame each server's `listen()` was called in: whose it is, for the end of a program. */
export const serverFrames = new WeakMap<object, object | null>();
/** A server the page listens on: its `listen()` was the page's. */
export function markPageServer(handler: PortHandler): void {
  if (pageWork()) pageHolds.add(handler);
}
/** Requests a program of this realm asks of a server here: their connection holds it, whoever serves. */
const askedByProgram = new WeakSet<object>();
export function askedHere(request: object): void {
  if (!pageWork()) askedByProgram.add(request);
}
/** The page's: made in its work, or for its `server`, unless a program here asked `request`. */
const hold = <T extends object>(handle: T, server?: PortHandler, request?: object): T => {
  const page = server === undefined ? pageWork() : pageHolds.has(server);
  if (page && !(request !== undefined && askedByProgram.has(request))) pageHolds.add(handle);
  holds.add(handle as never);
  return handle;
};
/** What the realm had open before its present program. */
let earlier: ReadonlySet<unknown> | undefined;

/** What a socket is to its process's event loop: it holds it until `unref()` or `end()`. */
export class LoopHandle {
  #held = true;

  /** `request`: the one it brought, if any. */
  constructor(request?: object) {
    hold(this, undefined, request);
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
 * `hasRef`: whether it does now. `kind`: Node's name for it, '' for what Node has none of.
 */
export function holdLoop(
  hasRef: () => boolean = () => true,
  kind = 'TCPSocketWrap',
  /** Of a request to this server, from another realm. */
  server?: PortHandler,
): () => void {
  const made = hold({ hasRef, kind }, server);
  return () => void holds.delete(made);
}

/** Of a request from another process: ends the hold its bridge has on this one before the answer is out. */
export const bridgeHold = new WeakMap<PortRequest, () => void>();

/** The page's connections open now. */
export function pageConnections(): ReadonlySet<unknown> {
  const open = new Set<unknown>();
  for (const hold of holds) if (pageHolds.has(hold)) open.add(hold);
  return open;
}

/** Handlers of the open ports, and holds, `unref()`ed too, as `portsHoldLoop` takes those of an earlier program. */
export function openHandles(): readonly unknown[] {
  const open: unknown[] = [];
  for (const { handler } of registrations.values()) if (!pageHolds.has(handler)) open.push(handler);
  for (const hold of holds) if (!pageHolds.has(hold)) open.push(hold);
  return open;
}

/**
 * A listening server holds its process's event loop, unless the program called `unref()` on it.
 * `before`: what the realm had open when the program started is not the program's.
 */
export function portsHoldLoop(before?: ReadonlySet<unknown>): boolean {
  for (const hold of holds)
    if (!pageHolds.has(hold) && !before?.has(hold) && hold.hasRef()) return true;
  for (const { handler, holdsLoop } of registrations.values())
    if (!pageHolds.has(handler) && !before?.has(handler) && (holdsLoop?.() ?? true)) return true;
  return false;
}

/** The program's own from here on. */
export function startProgram(before: ReadonlySet<unknown>): void {
  earlier = before;
  turns = new Set();
}

/** Timers that stand for a turn of Node's loop, which `process.getActiveResourcesInfo()` does not name. */
let turns = new Set<unknown>();
/** `later`: rifty's own `setTimeout`. The caller has it: this file is in a page's bundle too. */
export function loopTurn(run: () => void, later: (run: () => void, ms: number) => unknown): void {
  const mine = turns;
  mine.add(run);
  const turn = (): void => {
    mine.delete(run);
    run();
  };
  loopTurns.add(turn); // Not the timer: a clock the program put in may give one of its own.
  later(turn, 0);
}

/** `http` clients' sockets that carry a request (a server's has its `LoopHandle`); `timed`: a timer holds the loop for it. */
export const clientConnections = new Set<{ readonly timed: boolean }>();

/**
 * What holds the loop now, as `process.getActiveResourcesInfo()` names it. A `-Timeout` takes away
 * a timer the program did not make: a connection's, a turn's.
 */
export function handleNames(): string[] {
  const names: string[] = [];
  for (const hold of holds)
    if (!pageHolds.has(hold) && !earlier?.has(hold) && hold.hasRef() && hold.kind !== '')
      names.push(hold.kind ?? 'TCPSocketWrap');
  for (const { timed } of clientConnections) {
    names.push('TCPSocketWrap');
    if (timed) names.push('-Timeout');
  }
  for (let i = 0; i < turns.size; i++) names.push('-Timeout');
  for (const { handler, holdsLoop } of registrations.values())
    if (!pageHolds.has(handler) && !earlier?.has(handler) && (holdsLoop?.() ?? true))
      names.push('TCPServerWrap');
  return names;
}
