/**
 * Port registry shared by `@riftydev/net` and the Service Worker.
 *
 * In a real browser playground, the SW intercepts `/preview/<port>/...` and
 * forwards via a `MessageChannel` to the listening Worker. In tests (and
 * inside a single Worker), we keep an in-process table here so user code
 * can simulate the round-trip without involving a Worker.
 *
 * The `/preview/<port>/...` URL scheme, legacy explicit-HMR `preview.local`
 * host constant, and SW upstream `localhost:<port>` synthesis live in
 * `@riftydev/io/preview-protocol` (`PREVIEW_PREFIX_RE`, `PREVIEW_LOCAL_HOST`,
 * `synthesizePreviewUrl`, `parsePreviewPath`) — see ADR-0036 for the
 * rationale. Adapters that need to parse a preview URL or synthesise the
 * upstream form import from there, not from this file.
 */

import { markPreviewTransportError } from './cross-realm/preview-transport-error.ts';
import {
  type PortHandler,
  type PortRegistrationOwner,
  registrations,
} from './port-registrations.ts';

export type { PortHandler, PortRegistrationOwner } from './port-registrations.ts';

const boundOwners = new WeakMap<object, PortRegistrationOwner>();
const events = new EventTarget();

/** Bind/read an owner on a server instance without widening its Node-shaped API. */
export function bindPortRegistrationOwner(target: object, owner: PortRegistrationOwner): void {
  boundOwners.set(target, owner);
}

export function portRegistrationOwner(target: object): PortRegistrationOwner | undefined {
  return boundOwners.get(target);
}

export function registerPort(
  port: number,
  handler: PortHandler,
  owner?: PortRegistrationOwner,
  holdsLoop?: () => boolean,
  closed?: () => void,
): void {
  registrations.set(port, {
    handler,
    holdsLoop,
    closed,
    ...(owner === undefined ? {} : { owner }),
  });
  events.dispatchEvent(new CustomEvent('register', { detail: { port, owner } }));
}

export function unregisterPort(port: number): void {
  const { owner, closed } = registrations.get(port) ?? {};
  registrations.delete(port);
  closed?.();
  events.dispatchEvent(new CustomEvent('unregister', { detail: { port, owner } }));
}

export function getHandler(port: number): PortHandler | null {
  return registrations.get(port)?.handler ?? null;
}

/** Is a server already listening on `port` in THIS realm? (occupancy check) */
export function isPortBound(port: number): boolean {
  return registrations.has(port);
}

/** True only when the exact loader-generation owner registered this port. */
export function isPortRegisteredBy(port: number, owner: PortRegistrationOwner): boolean {
  return registrations.get(port)?.owner === owner;
}

/**
 * libuv-shaped `EADDRINUSE` for a double `listen()` on an already-bound port —
 * mirrors the `connect ECONNREFUSED` precedent (`http/server.ts`). errno is the
 * NEGATIVE libuv code (`-os.constants.errno.EADDRINUSE` = -98); hardcoded because
 * `@riftydev/net` is below runtime-js and cannot import `node:os`. Real Node
 * emits this as an asynchronous `'error'` event (NOT a sync throw), so callers
 * surface it via `emit('error', …)` and return the server.
 *
 * DELIBERATE divergence: rifty is loopback-only (host is ignored, see `request.ts`),
 * so this always reports `address: '127.0.0.1'`; real Node's default-host EADDRINUSE
 * reports `'::'`/`'0.0.0.0'`. An unhandled `'error'` exits the worker 1; its MESSAGE
 * now reaches the child stderr via the kernel worker-error forward (spawn-worker
 * `onUncaughtError` → `handle.stderr()`), so the terminal sees the EADDRINUSE text.
 */
export function addrInUseError(address: string, port: number): Error {
  return Object.assign(new Error(`listen EADDRINUSE: address already in use ${address}:${port}`), {
    code: 'EADDRINUSE',
    errno: -98,
    syscall: 'listen',
    address,
    port,
  });
}

export function listPorts(): number[] {
  return [...registrations.keys()].sort((a, b) => a - b);
}

/** Settles once the connection of a request closed: later than its answer, a head can go out alone. */
export const connectionClosed = new WeakMap<Request, Promise<void>>();

const holds = new Set<LoopHandle>();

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

/** An open connection, or a reply still on its way out, keeps the process past `server.close()`. */
export function holdLoop(): () => void {
  const handle = new LoopHandle();
  return () => handle.end();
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

// IANA dynamic/private port range — what a real OS draws ephemeral ports from.
const EPHEMERAL_MIN = 49152;
const EPHEMERAL_MAX = 65535;

/**
 * Allocate a free virtual ephemeral port for `listen(0)` (Node's "any free
 * port"). The registry is realm-local with no OS sockets, so this scans the
 * ephemeral range for the first port not registered nor `taken` (claimed): deterministic
 * from a clean registry, collision-free against live ports. Allocation does NOT
 * reserve — the caller (`server.listen`) registers the returned port
 * synchronously, before any other code can run, so two `listen(0)` calls get
 * distinct ports.
 */
export function allocateEphemeralPort(taken: (port: number) => boolean = () => false): number {
  for (let port = EPHEMERAL_MIN; port <= EPHEMERAL_MAX; port++) {
    if (!registrations.has(port) && !taken(port)) return port;
  }
  throw new Error('listen EADDRINUSE: no free virtual ephemeral port available');
}

export async function dispatchToPort(port: number, request: Request): Promise<Response> {
  const handler = registrations.get(port)?.handler;
  if (!handler) {
    return markPreviewTransportError(
      new Response(JSON.stringify({ error: 'no_listener', port }), {
        status: 502,
        headers: { 'Content-Type': 'application/json' },
      }),
      'no-listener',
    );
  }
  return handler(request);
}

export function onRegistryChange(
  handler: (
    port: number,
    action: 'register' | 'unregister',
    owner: PortRegistrationOwner | undefined,
  ) => void,
): () => void {
  const onReg = (event: Event) => {
    const { port, owner } = (
      event as CustomEvent<{ readonly port: number; readonly owner?: PortRegistrationOwner }>
    ).detail;
    handler(port, 'register', owner);
  };
  const onUnreg = (event: Event) => {
    const { port, owner } = (
      event as CustomEvent<{ readonly port: number; readonly owner?: PortRegistrationOwner }>
    ).detail;
    handler(port, 'unregister', owner);
  };
  events.addEventListener('register', onReg);
  events.addEventListener('unregister', onUnreg);
  return () => {
    events.removeEventListener('register', onReg);
    events.removeEventListener('unregister', onUnreg);
  };
}
