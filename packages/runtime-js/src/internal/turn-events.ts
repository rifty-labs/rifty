/**
 * The realm's one way in for browser events (`io` `util/turn.ts`): a listener a program or rifty
 * itself puts on a port, a channel, a Worker, a socket or the global scope runs as a turn of the
 * event loop, whichever file added it. Only events the browser delivers in a task of their own:
 * `dispatchEvent` (`isTrusted` false) and an `AbortSignal`'s `abort` run inside their caller's turn.
 */
import { closeTurn, openTurn, runtimeProxy, turnEvents, turnMustWait } from '@riftydev/io/internal';

type NativeMethod = (...args: unknown[]) => unknown;
type Handler = (this: unknown, event: Event) => unknown;
/**
 * Not wrapped: an `abort` runs inside its caller's turn; the global scope's error traps
 * (`event-loop-keepalive.ts`) answer before they return and open their turn themselves.
 */
const OWN = new Set<unknown>(['error', 'unhandledrejection']);
const SOURCES = ['MessagePort', 'BroadcastChannel', 'Worker', 'WebSocket', 'EventSource'] as const;

const { apply } = Reflect;
const turns = new WeakMap<object, Handler>();

function asTurn(listener: object): Handler {
  const known = turns.get(listener);
  if (known !== undefined) return known;
  const run: Handler = function (event) {
    if (event.isTrusted && turnMustWait(() => apply(run, this, [event]))) return;
    const turn = event.isTrusted && openTurn();
    let returned = false;
    try {
      const result =
        typeof listener === 'function'
          ? apply(listener, this, [event])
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

const isListener = (value: unknown): value is object =>
  typeof value === 'function' || (typeof value === 'object' && value !== null);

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
  wrapMethod(EventTarget.prototype, 'addEventListener', (native, target, args) =>
    args[0] !== 'abort' && !(target === globalThis && OWN.has(args[0])) && isListener(args[1])
      ? apply(native, target, [args[0], asTurn(args[1]), ...args.slice(2)])
      : apply(native, target, args),
  );
  wrapMethod(EventTarget.prototype, 'removeEventListener', (native, target, args) => {
    const run = isListener(args[1]) ? turns.get(args[1]) : undefined;
    if (run !== undefined) apply(native, target, [args[0], run, ...args.slice(2)]);
    // Added before this module came: under its own identity.
    return apply(native, target, args);
  });
  for (const name of SOURCES) {
    const source = (globalThis as unknown as Record<string, { prototype: object } | undefined>)[
      name
    ];
    if (source !== undefined) wrapHandlers(source.prototype);
  }
}
