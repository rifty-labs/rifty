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
// A program may replace the global ones. Under names of their own: a bundle that has Node's classes
// (the isolate's) would rename those, and a program reads a class's name.
const {
  AbortController: NativeController,
  AbortSignal: NativeSignal,
  DOMException: NativeException,
  Event: NativeEvent,
  EventTarget: NativeTarget,
} = globalThis;
const turns = new WeakMap<object, Handler>();

/** Who `dispatchEvent` was called on, where the browser knows only the object behind. */
const receivers = new WeakMap<object, object>();

const isObject = (value: unknown): value is object => Object(value) === value;
// The browser's own, from before `installTurnEvents` puts its wrappers there.
let brand: NativeMethod;
let phaseOf: NativeMethod;
let targetOf: NativeMethod;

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

/** `value` the browser gives as `event`'s target, named as the program called it. */
const named = (event: object, value: unknown): unknown =>
  receivers.has(event) && value === apply(targetOf, event, []) && value !== null
    ? receivers.get(event)
    : value;

/** Before `event` is dispatched on `target`: a dispatch under way keeps its receiver. */
function receive(event: unknown, target: object, self: unknown): void {
  try {
    if (apply(phaseOf, event, []) !== 0) return;
  } catch {
    return;
  }
  if (self === target) receivers.delete(event as object);
  else receivers.set(event as object, target);
}

/**
 * `dispatchEvent` and `AbortController#abort` run their listeners inside the caller's turn; an
 * `AbortSignal.timeout()`, alone or in an `AbortSignal.any()`, ends in a task: its reason tells.
 */
function isDelivered(event: Event): boolean {
  if (!event.isTrusted || event.type !== 'abort') return event.isTrusted;
  const reason: unknown = (event.target as AbortSignal | null)?.reason;
  return reason instanceof NativeException && reason.name === 'TimeoutError';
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
          ? apply(listener, named(event, this), [event])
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

/** `signal` reaches the browser as its own object; the program's options are read once. */
function withSignal(args: unknown[]): unknown[] {
  const options = args[2];
  if (!isObject(options)) return args;
  const { capture, once, passive, signal } = options as AddEventListenerOptions;
  return [args[0], args[1], { capture, once, passive, signal: signalOf(signal) }];
}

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
  const getterOf = (key: string) =>
    Object.getOwnPropertyDescriptor(NativeEvent.prototype, key)?.get as NativeMethod;
  brand = prototype.removeEventListener as NativeMethod;
  phaseOf = getterOf('eventPhase');
  targetOf = getterOf('target');
  abortedOf = Object.getOwnPropertyDescriptor(NativeSignal.prototype, 'aborted')
    ?.get as NativeMethod;
  turnEvents.behind = behind;
  wrapMethod(prototype, 'addEventListener', (native, target, args) =>
    apply(native, behind(target), withSignal(withTurn(target, args, asTurn))),
  );
  // Not known: added before this module came, under its own identity.
  wrapMethod(prototype, 'removeEventListener', (native, target, args) =>
    apply(
      native,
      behind(target),
      withTurn(target, args, (listener) => turns.get(listener)),
    ),
  );
  wrapMethod(prototype, 'dispatchEvent', (native, target, args) => {
    const self = behind(target);
    if (self !== target || receivers.has(args[0] as object)) {
      if (self === target) apply(brand, self, ['', null]);
      receive(args[0], target as object, self);
    }
    return apply(native, self, args);
  });
  for (const key of ['target', 'srcElement', 'currentTarget'])
    wrapMethod(
      NativeEvent.prototype,
      key,
      (native, event) => named(event as object, apply(native, event, [])),
      'get',
    );
  wrapMethod(NativeEvent.prototype, 'composedPath', (native, event) =>
    (apply(native, event, []) as unknown[]).map((step) => named(event as object, step)),
  );
  const through = (native: NativeMethod, target: unknown, args: unknown[]) =>
    apply(native, behind(target), args);
  for (const key of ['aborted', 'reason']) wrapMethod(NativeSignal.prototype, key, through, 'get');
  wrapMethod(NativeSignal.prototype, 'throwIfAborted', through);
  // Chromium 116+.
  const any = Object.getOwnPropertyDescriptor(NativeSignal, 'any');
  if (any !== undefined) {
    const value = runtimeProxy(any.value as NativeMethod, {
      apply(native, target, args) {
        const [signals] = args as [Iterable<unknown> | undefined];
        const all = typeof signals?.[Symbol.iterator] === 'function';
        return apply(native, target, all ? [Array.from(signals as object[], signalOf)] : args);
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
