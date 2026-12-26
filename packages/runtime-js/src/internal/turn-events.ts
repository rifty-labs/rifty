/**
 * The realm's one way in for browser events (`io` `util/turn.ts`): a listener a program or rifty
 * itself puts on a port, a channel, a Worker, a socket or the global scope runs as a turn of the
 * event loop, whichever file added it. Only events the browser delivers in a task of their own
 * (`isDelivered`). A receiver that stands for an `EventTarget` (a `Proxy`, an heir) works as in Node.
 */
import {
  closeTurn,
  installedProxyIdentity,
  openTurn,
  runtimeProxy,
  turnEvents,
  turnMustWait,
} from '@riftydev/io/internal';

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

const { apply } = Reflect;
// A program may replace the global one; the browser's reasons are of this one.
const { DOMException, Event: NativeEvent } = globalThis;
const turns = new WeakMap<object, Handler>();

/** Read through a receiver's traps, as Node reads the symbols it keeps listeners under. */
const kSelf = Symbol('kSelf');
/** Who `dispatchEvent` was called on, where the browser knows only the object behind. */
const receivers = new WeakMap<object, object>();
const RECEIVER_KEYS = ['target', 'srcElement', 'currentTarget', 'composedPath'] as const;

/** The browser's own object behind `target`: its methods refuse any other (`Illegal invocation`). */
function behind(target: unknown, brand: NativeMethod): unknown {
  let at = target;
  while (typeof at === 'object' && at !== null) {
    try {
      apply(brand, at, ['', null]);
      return at;
    } catch {
      const self = (at as { [kSelf]?: unknown })[kSelf];
      at =
        self !== undefined && self !== at
          ? self
          : (installedProxyIdentity()?.targetOf(at) ?? Object.getPrototypeOf(at));
    }
  }
  return target;
}

/** `dispatchEvent` on `target`, which the event names as its own while the browser runs it on `self`. */
function dispatchAs(native: NativeMethod, target: object, self: unknown, event: Event): unknown {
  receivers.set(event, target);
  for (const key of RECEIVER_KEYS)
    Object.defineProperty(event, key, {
      value: key === 'composedPath' ? () => [target] : target,
      configurable: true,
    });
  try {
    return apply(native, self, [event]);
  } finally {
    for (const key of RECEIVER_KEYS.slice(2)) Reflect.deleteProperty(event, key);
  }
}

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
          ? apply(listener, receivers.get(event) ?? this, [event])
          : (listener as EventListenerObject).handleEvent(event);
      returned = true;
      return result;
    } finally {
      closeTurn(turn, returned);
    }
  };
  turns.set(listener, run);
  return run;
}

/** The arguments of `addEventListener` or `removeEventListener`, with the listener's turn for it. */
function withTurn(
  target: unknown,
  args: unknown[],
  turnOf: (listener: object) => Handler | undefined,
): unknown[] {
  const [type, listener, ...rest] = args;
  if (target === globalThis && OWN.has(type)) return args;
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
  const { prototype } = EventTarget;
  const brand = prototype.removeEventListener as NativeMethod;
  Object.defineProperty(prototype, kSelf, {
    get(this: unknown) {
      return this;
    },
  });
  wrapMethod(prototype, 'addEventListener', (native, target, args) =>
    apply(native, behind(target, brand), withTurn(target, args, asTurn)),
  );
  // Not known: added before this module came, under its own identity.
  wrapMethod(prototype, 'removeEventListener', (native, target, args) =>
    apply(
      native,
      behind(target, brand),
      withTurn(target, args, (listener) => turns.get(listener)),
    ),
  );
  wrapMethod(prototype, 'dispatchEvent', (native, target, args) => {
    const self = behind(target, brand);
    const event = args[0];
    if (event instanceof NativeEvent && event.eventPhase === 0) {
      if (self !== target) return dispatchAs(native, target as object, self, event);
      if (receivers.delete(event))
        for (const key of RECEIVER_KEYS) Reflect.deleteProperty(event, key);
    }
    return apply(native, self, args);
  });
  for (const name of SOURCES) {
    const source = (globalThis as unknown as Record<string, { prototype: object } | undefined>)[
      name
    ];
    if (source !== undefined) wrapHandlers(source.prototype);
  }
}
