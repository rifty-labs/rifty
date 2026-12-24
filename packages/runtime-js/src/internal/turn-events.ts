/**
 * The realm's one way in for browser events (`io` `util/turn.ts`): a listener a program or rifty
 * itself puts on a port, a channel, a Worker, a socket or the global scope runs as a turn of the
 * event loop, whichever file added it. Only events the browser delivers in a task of their own:
 * `dispatchEvent` (`isTrusted` false) and an `AbortSignal`'s `abort` run inside their caller's turn.
 */
import { closeTurn, openTurn, runtimeProxy, turnMustWait } from '@riftydev/io/internal';

type Handler = (this: unknown, event: Event) => unknown;
/** Their answer (`preventDefault`) is read when the listener returns. */
const ANSWERED = new Set(['error', 'unhandledrejection', 'beforeunload']);
const SOURCES = ['MessagePort', 'BroadcastChannel', 'Worker', 'WebSocket', 'EventSource'] as const;

const { apply } = Reflect;
const turns = new WeakMap<object, Handler>();

function asTurn(listener: object): Handler {
  const known = turns.get(listener);
  if (known !== undefined) return known;
  const run: Handler = function (event) {
    if (
      event.isTrusted &&
      !ANSWERED.has(event.type) &&
      turnMustWait(() => apply(run, this, [event]))
    )
      return;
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

function wrapMethod(owner: object, key: string): void {
  const descriptor = Object.getOwnPropertyDescriptor(owner, key);
  if (typeof descriptor?.value !== 'function') return;
  Object.defineProperty(owner, key, {
    ...descriptor,
    value: runtimeProxy(descriptor.value as (...args: unknown[]) => unknown, {
      apply: (native, target, args) =>
        args[0] !== 'abort' && isListener(args[1])
          ? apply(native, target, [args[0], asTurn(args[1]), ...args.slice(2)])
          : apply(native, target, args),
    }),
  });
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
          if (typeof listener !== 'function') return apply(native, target, args);
          const run = asTurn(listener);
          apply(native, target, [run]);
          assigned.set(target as object, { listener, run });
        },
      }),
    });
  }
}

/** Once per realm, before its first listener that must be a turn. */
export function installTurnEvents(): void {
  wrapMethod(EventTarget.prototype, 'addEventListener');
  wrapMethod(EventTarget.prototype, 'removeEventListener');
  for (const name of SOURCES) {
    const source = (globalThis as unknown as Record<string, { prototype: object } | undefined>)[
      name
    ];
    if (source !== undefined) wrapHandlers(source.prototype);
  }
}
