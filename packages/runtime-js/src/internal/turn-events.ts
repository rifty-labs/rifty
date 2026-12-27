/**
 * The realm's one way in for browser events (`io` `util/turn.ts`): a listener a program or rifty
 * itself puts on a port, a channel, a Worker, a socket or the global scope runs as a turn of the
 * event loop, whichever file added it. Only events the browser delivers in a task of their own
 * (`isDelivered`).
 */
import { closeTurn, openTurn, runtimeProxy, turnEvents, turnMustWait } from '@riftydev/io/internal';
import { letsOut } from './throw-place.ts';

type NativeMethod = (...args: unknown[]) => unknown;
type Handler = (this: unknown, event: Event) => unknown;
/**
 * Not wrapped: the global scope's error traps (`realm-error-traps.ts`) answer before they return
 * and open their turn themselves.
 */
const OWN = new Set<unknown>(['error', 'unhandledrejection']);
const SOURCES = [
  'MessagePort',
  'BroadcastChannel',
  'Worker',
  'WebSocket',
  'EventSource',
  'AbortSignal',
] as const;

const isTrap = (target: unknown, type: unknown): boolean =>
  (target ?? globalThis) === globalThis && OWN.has(type);

const { apply } = Reflect;
// A program may replace the global one; the browser's reasons are of this one.
const { DOMException } = globalThis;
const turns = new WeakMap<object, Handler>();

/**
 * `dispatchEvent` and `AbortController#abort` run their listeners inside the caller's turn; an
 * `AbortSignal.timeout()`, alone or in an `AbortSignal.any()`, ends in a task: its reason tells.
 */
function isDelivered({ isTrusted, type, target }: Event): boolean {
  if (!isTrusted || type !== 'abort') return isTrusted;
  const reason: unknown = (target as AbortSignal | null)?.reason;
  return reason instanceof DOMException && reason.name === 'TimeoutError';
}

function asTurn(listener: object): Handler {
  const known = turns.get(listener);
  if (known !== undefined) return known;
  const run: Handler = function (event) {
    const delivered = isDelivered(event);
    if (delivered && turnMustWait(() => apply(run, this, [event]))) return;
    const turn = delivered && openTurn();
    let returned = false;
    try {
      const result =
        typeof listener === 'function'
          ? apply(listener, this, [event])
          : (listener as EventListenerObject).handleEvent(event);
      returned = true;
      return result;
    } finally {
      if (!returned) letsOut('listener');
      closeTurn(turn, returned);
    }
  };
  turns.set(listener, run);
  return run;
}

/** A program's own listeners of the realm's error events: the realm may run another one (no-COI). */
let traps: unknown[][] | undefined;
const TRAPS = ['onerror', 'onunhandledrejection'] as const;
export function captureTrapListeners(): () => void {
  const outer = traps;
  const own: unknown[][] = [];
  traps = own;
  const realm = globalThis as unknown as Record<string, unknown>;
  const before = TRAPS.map((key) => realm[key]);
  return () => {
    traps = outer;
    // Its options may have changed since.
    for (const [type, listener] of own)
      for (const capture of [false, true])
        apply(globalThis.removeEventListener, globalThis, [type, listener, capture]);
    TRAPS.forEach((key, index) => {
      realm[key] = before[index];
    });
  };
}

/** The arguments of `addEventListener` or `removeEventListener`, with the listener's turn for it. */
function withTurn(
  target: unknown,
  args: unknown[],
  turnOf: (listener: object) => Handler | undefined,
): unknown[] {
  const [type, listener, ...rest] = args;
  if (isTrap(target, type)) return args;
  if (typeof listener !== 'function' && (typeof listener !== 'object' || listener === null))
    return args;
  const run = turnEvents.opensOwnTurn.has(listener) ? undefined : turnOf(listener);
  return run === undefined ? args : [type, run, ...rest];
}

function wrapMethod(
  owner: object,
  key: string,
  call: (native: NativeMethod, target: unknown, args: unknown[]) => unknown,
): void {
  const descriptor = Object.getOwnPropertyDescriptor(owner, key);
  if (typeof descriptor?.value !== 'function') return;
  const value = runtimeProxy(descriptor.value as NativeMethod, { apply: call });
  Object.defineProperty(owner, key, { ...descriptor, value });
}

function wrapHandlers(owner: object): void {
  for (const [key, descriptor] of Object.entries(Object.getOwnPropertyDescriptors(owner))) {
    const { get, set } = descriptor;
    if (!key.startsWith('on') || get === undefined || set === undefined) continue;
    const assigned = new WeakMap<object, { listener: object; run: Handler }>();
    Object.defineProperty(owner, key, {
      ...descriptor,
      get: runtimeProxy(get, {
        apply(native, target, args) {
          const run = apply(native, target, args);
          const last = assigned.get(target as object);
          return last !== undefined && last.run === run ? last.listener : run;
        },
      }),
      set: runtimeProxy(set, {
        apply(native, target, args) {
          const listener = args[0];
          if (typeof listener !== 'function' || turnEvents.opensOwnTurn.has(target as object))
            return apply(native, target, args);
          const run = asTurn(listener);
          apply(native, target, [run]);
          assigned.set(target as object, { listener, run });
        },
      }),
    });
  }
}

/** Before the realm's first listener that must be a turn. */
export function installTurnEvents(): void {
  if (turnEvents.installed) return;
  turnEvents.installed = true;
  wrapMethod(EventTarget.prototype, 'addEventListener', (native, target, args) => {
    if (isTrap(target, args[0])) traps?.push(args);
    return apply(native, target, withTurn(target, args, asTurn));
  });
  // Not known: added before this module came, under its own identity.
  wrapMethod(EventTarget.prototype, 'removeEventListener', (native, target, args) =>
    apply(
      native,
      target,
      withTurn(target, args, (listener) => turns.get(listener)),
    ),
  );
  for (const name of SOURCES) {
    const source = (globalThis as unknown as Record<string, { prototype: object } | undefined>)[
      name
    ];
    if (source !== undefined) wrapHandlers(source.prototype);
  }
}
