/**
 * The realm's one way in for browser events (`io` `util/turn.ts`): a listener a program or rifty
 * itself puts on a port, a channel, a Worker, a socket or the global scope runs as a turn of the
 * event loop, whichever file added it. Only events the browser delivers in a task of their own
 * (`isDelivered`). A receiver that stands for an `EventTarget` (a `Proxy`, an heir) works as in Node.
 */
import { browserGlobals, isOwnTarget } from '@riftydev/io';
import {
  closeTurn,
  installedProxyIdentity,
  openTurn,
  runtimeProxy,
  turnEvents,
  turnMustWait,
} from '@riftydev/io/internal';
import { throwFromTick } from './realm-error-traps.ts';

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
// A program may replace the global ones. Under names of their own: a bundle that has Node's classes
// (the isolate's) would rename those, and a program reads a class's name.
const {
  AbortController: NativeController,
  AbortSignal: NativeSignal,
  EventTarget: NativeTarget,
} = globalThis;
const turns = new WeakMap<object, Handler>();

const isObject = (value: unknown): value is object => Object(value) === value;
// The browser's own, from before `installTurnEvents` puts its wrappers there.
let brand: NativeMethod;

/**
 * Whom a read through `target`'s traps ends on, as Node's reads of the symbols it keeps listeners
 * under. The getter stands for this one read: a global object inherits its key. It gives nothing a
 * trap could wrap into one more `Proxy`.
 */
function readThrough(target: object): unknown {
  const key = Symbol('kSelf');
  let self: unknown;
  Reflect.defineProperty(NativeTarget.prototype, key, {
    get(this: unknown) {
      self = this;
      return undefined;
    },
    configurable: true,
  });
  try {
    void (target as { [key]?: undefined })[key];
  } finally {
    Reflect.deleteProperty(NativeTarget.prototype, key);
  }
  return self;
}

/** The browser's own object behind `target`: its methods refuse any other (`Illegal invocation`). */
function behind(target: unknown): unknown {
  let at = target;
  while (isObject(at)) {
    try {
      apply(brand, at, ['', null]);
      return at;
    } catch {
      const self = readThrough(at);
      at =
        self === undefined || self === at
          ? (installedProxyIdentity()?.targetOf(at) ?? Object.getPrototypeOf(at))
          : self;
    }
  }
  return target;
}

/** `native` on the object behind `target`; the browser's own object pays nothing for it. */
function through(native: NativeMethod, target: unknown, args: unknown[]): unknown {
  try {
    return apply(native, target, args);
  } catch (error) {
    const self = behind(target);
    if (self === target) throw error;
    return apply(native, self, args);
  }
}

/**
 * `dispatchEvent` and `AbortController#abort`, which ends an `AbortSignal.timeout()` too, run their
 * listeners inside the caller's turn.
 */
const isDelivered = (event: Event): boolean => event.isTrusted && event.type !== 'abort';

/** What a listener threw, or its promise was rejected with (Node's `addCatch`). */
function refused(error: unknown): void {
  if (!throwFromTick(error)) throw error;
}

/** Node calls an object's method from an `async` function of its own. */
export async function handled(listener: Partial<EventListenerObject>, event: Event): Promise<void> {
  if (listener.handleEvent) await listener.handleEvent(event);
}

/** `run` for an event the browser is done with: its listener reads it as at the dispatch to `target`. */
function atTarget(event: Event, target: unknown, run: () => void): void {
  let at = true;
  const seen = {
    currentTarget: { get: () => (at ? target : null) },
    eventPhase: { get: () => (at ? 2 : 0) },
    composedPath: { value: () => (at ? [target] : []), writable: true },
  };
  // Refused by an event the program sealed. One sealed in `run` keeps them: they read as after it.
  for (const [key, own] of Object.entries(seen))
    Reflect.defineProperty(event, key, { ...own, configurable: true });
  try {
    run();
  } finally {
    at = false;
    for (const key of Object.keys(seen)) Reflect.deleteProperty(event, key);
  }
}

function asTurn(listener: object): Handler {
  const known = turns.get(listener);
  if (known !== undefined) return known;
  const run: Handler = function (event) {
    const delivered = isDelivered(event);
    if (delivered && turnMustWait(() => atTarget(event, this, () => apply(run, this, [event]))))
      return;
    const turn = delivered && openTurn();
    const own = isOwnTarget(this);
    let returned = false;
    try {
      let result: unknown;
      try {
        result =
          typeof listener === 'function'
            ? apply(listener, this, [event])
            : handled(listener as EventListenerObject, event);
        const then = !own && isObject(result) && (result as { then?: unknown }).then;
        if (typeof then === 'function') apply(then as NativeMethod, result, [undefined, refused]);
      } catch (error) {
        if (own) throw error;
        refused(error);
      }
      returned = true;
      return result;
    } finally {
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
  const realm = browserGlobals() as unknown as Record<string, unknown>;
  const before = TRAPS.map((key) => realm[key]);
  return () => {
    traps = outer;
    // Its options may have changed since.
    for (const [type, listener] of own)
      for (const capture of [false, true])
        apply(realm.removeEventListener as NativeMethod, realm, [type, listener, capture]);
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

const followed = new WeakMap<object, AbortSignal>();
let abortedOf: NativeMethod;

/**
 * The browser's signal for `value`. An object that only inherits from `AbortSignal`, which Node takes
 * too (graphql-yoga's `request.signal`), gets one that aborts with it.
 */
function signalOf(value: unknown): unknown {
  if (!isObject(value)) return value;
  const self = behind(value);
  try {
    apply(abortedOf, self, []);
    return self;
  } catch {
    if (!(value instanceof NativeSignal)) return value;
  }
  let signal = followed.get(value);
  if (signal === undefined) {
    const controller = new NativeController();
    signal = controller.signal;
    const abort = () => controller.abort(value.reason);
    if (value.aborted) abort();
    else value.addEventListener('abort', abort, { once: true });
    followed.set(value, signal);
  }
  return signal;
}

/** The program's options for the browser, which reads each once, in its order: `signal` as its own object. */
function withSignal(args: unknown[]): unknown[] {
  const options = args[2] as AddEventListenerOptions;
  if (!isObject(options) || !('signal' in options)) return args;
  const view = {
    get capture() {
      return options.capture;
    },
    get once() {
      return options.once;
    },
    get passive() {
      return options.passive;
    },
    get signal() {
      return signalOf(options.signal);
    },
  };
  return [args[0], args[1], view];
}

/** For `abort-signal-timeout.ts`: the browser's own `AbortSignal.any`, and who hears what one follows. */
export const followedSignals: { any?: NativeMethod; hear?: (signal: object) => void } = {};

interface Taken {
  readonly signal: unknown;
  readonly before: Taken | undefined;
}
/**
 * The program's list for the browser, which takes it member by member: each as its own object,
 * and `took` hears it.
 */
const signalsOf = (list: object, took: (signal: unknown) => void): object => ({
  get [Symbol.iterator]() {
    const iterate = (list as Partial<Iterable<unknown>>)[Symbol.iterator];
    if (typeof iterate !== 'function') return iterate;
    return function* () {
      for (const signal of { [Symbol.iterator]: () => apply(iterate, list, []) }) {
        const own = signalOf(signal);
        took(own);
        yield own;
      }
    };
  },
});

function wrapMethod(
  owner: object,
  key: string,
  call: (native: NativeMethod, target: unknown, args: unknown[]) => unknown,
  part: 'value' | 'get' = 'value',
): void {
  const descriptor = Object.getOwnPropertyDescriptor(owner, key);
  if (typeof descriptor?.[part] !== 'function') return;
  const wrapped = runtimeProxy(descriptor[part] as NativeMethod, { apply: call });
  Object.defineProperty(owner, key, { ...descriptor, [part]: wrapped });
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
          const self = behind(target) as object;
          const run = apply(native, self, args);
          const last = assigned.get(self);
          return last !== undefined && last.run === run ? last.listener : run;
        },
      }),
      set: runtimeProxy(set, {
        apply(native, target, args) {
          const listener = args[0];
          const self = behind(target) as object;
          if (typeof listener !== 'function' || turnEvents.opensOwnTurn.has(self))
            return apply(native, self, args);
          const run = asTurn(listener);
          apply(native, self, [run]);
          assigned.set(self, { listener, run });
        },
      }),
    });
  }
}

/** Before the realm's first listener that must be a turn. */
export function installTurnEvents(): void {
  if (turnEvents.installed) return;
  turnEvents.installed = true;
  const { prototype } = NativeTarget;
  brand = prototype.removeEventListener as NativeMethod;
  abortedOf = Object.getOwnPropertyDescriptor(NativeSignal.prototype, 'aborted')
    ?.get as NativeMethod;
  turnEvents.behind = behind;
  turnEvents.refused = throwFromTick;
  wrapMethod(prototype, 'addEventListener', (native, target, args) => {
    if (isTrap(target, args[0])) traps?.push(args);
    return through(native, target, withSignal(withTurn(target, args, asTurn)));
  });
  // Not known: added before this module came, under its own identity.
  wrapMethod(prototype, 'removeEventListener', (native, target, args) =>
    through(
      native,
      target,
      withTurn(target, args, (listener) => turns.get(listener)),
    ),
  );
  wrapMethod(prototype, 'dispatchEvent', through);
  for (const key of ['aborted', 'reason']) wrapMethod(NativeSignal.prototype, key, through, 'get');
  wrapMethod(NativeSignal.prototype, 'throwIfAborted', through);
  // Chromium 116+.
  const any = Object.getOwnPropertyDescriptor(NativeSignal, 'any');
  if (any !== undefined) {
    followedSignals.any = any.value;
    const value = runtimeProxy(any.value as NativeMethod, {
      apply(native, target, args) {
        if (!isObject(args[0])) return apply(native, target, args);
        let last: Taken | undefined;
        const list = signalsOf(args[0], (signal) => {
          last = { signal, before: last };
        });
        const signal = apply(native, target, [list]);
        // An aborted one follows nothing.
        if (!apply(abortedOf, signal, []))
          for (; last !== undefined; last = last.before)
            followedSignals.hear?.(last.signal as object);
        return signal;
      },
    });
    Object.defineProperties(NativeSignal, { any: { ...any, value } });
  }
  for (const name of SOURCES) {
    const source = (globalThis as unknown as Record<string, { prototype: object } | undefined>)[
      name
    ];
    if (source !== undefined) wrapHandlers(source.prototype);
  }
}
