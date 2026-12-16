/** Node timers, scheduled one host turn at a time. */
import { primordials } from '@riftydev/io';
import { inspect, installTimeoutInspector, installedProxyIdentity } from '@riftydev/io/internal';
import { ref as keepaliveRef, unref as keepaliveUnref } from '../internal/event-loop-keepalive.ts';
import { invalidCallback } from '../internal/node-received.ts';
import { sameRealmCallbacks } from './process-bootstrap-identity.ts';
import { isActiveProcessExiting } from './process-lifecycle-events.ts';

/** Node's `Immediate`: the callback's `this`; `_onImmediate` is null once run or cleared. */
class Immediate {
  _onImmediate: ((...a: unknown[]) => void) | null;
  constructor(
    readonly id: number,
    callback: (...a: unknown[]) => void,
  ) {
    this._onImmediate = callback;
  }
}
type ImmediateHandle = Immediate;
const reflectApply = Reflect.apply;

type HostTimeout = ReturnType<typeof globalThis.setTimeout>;
interface HostTimerRefHooks {
  ref?: () => unknown;
  unref?: () => unknown;
}

// Capture host timers BEFORE installTimerGlobals can overwrite globals.
const hostSetTimeout = globalThis.setTimeout.bind(globalThis);
const hostClearTimeout = globalThis.clearTimeout.bind(globalThis);
const now = performance.now.bind(performance);
const max = Math.max;
const ownKeys = Reflect.ownKeys;
const create = Object.create;
const SafeSet = primordials.SafeSet as SetConstructor;
const forEachList = Map.prototype.forEach;
const { SymbolDispose: dispose, MathTrunc: trunc } = primordials;
const refed = Symbol('refed');
const hasPrimitive = Symbol('kHasPrimitive');
const asyncId = Symbol('asyncId');
const triggerId = Symbol('triggerId');
const contextFrame = Symbol('kAsyncContextFrame');
type Callback = (...args: unknown[]) => void;
const customInspect = Symbol.for('nodejs.util.inspect.custom');
type Link = TimersList | Timeout;
type TimerLike = {
  _onTimeout?: unknown;
  _destroyed?: boolean;
  _idleTimeout?: number;
  _idlePrev?: TimerLike | null;
  _idleNext?: TimerLike | null;
};

class TimersList {
  constructor(readonly msecs: number) {}
}
class Group extends SafeSet<Timeout> {
  readonly order = this.values();
  readonly view: TimersList;
  constructor(
    readonly ms: number,
    public head: Timeout,
  ) {
    super();
    this.view = new TimersList(ms);
    this.add(head);
    this.order.next();
  }
}

// Node v24.16.0 lib/timers.js and internal/timers.js. Each logical process owns
// its list membership and primitive ids. Only coercion publishes an id to clear*.
interface ChildTimers {
  invoke(run: () => void): void;
  wake(): void;
  retired(): boolean;
}

interface TimerBoundary {
  id: number;
  retired: boolean;
  parent?: TimerBoundary;
}

export function createTimerScope(child?: ChildTimers) {
  const known: Record<string, Timeout> = create(null);
  const scope = {
    child,
    dispatch: child ? (timer: Timeout) => child.invoke(() => fire(timer)) : fire,
    known,
    lists: new primordials.SafeMap<number, Group>(),
    refs: 0,
    boundary: undefined as TimerBoundary | undefined,
    currentId: 1,
    nextId: 2,
    setTimeout(callback: Callback, after?: number, ...args: unknown[]) {
      return new Timeout(callback, after, args.length ? args : undefined, false, true, scope);
    },
    setInterval(callback: Callback, repeat?: number, ...args: unknown[]) {
      return new Timeout(callback, repeat, args.length ? args : undefined, true, true, scope);
    },
    clearTimeout(timer: unknown) {
      const id = typeof timer === 'number' || typeof timer === 'string';
      const item = (id ? known[timer] : timer) as TimerLike | null;
      if (!item || (!id && !item._onTimeout)) return;
      item._onTimeout = null;
      const handle = timeoutOf(item);
      if (handle) destroy(handle, true);
      else if (!item._destroyed) {
        item._destroyed = true;
        if (item._idleNext) item._idleNext._idlePrev = item._idlePrev!;
        if (item._idlePrev) item._idlePrev._idleNext = item._idleNext!;
        item._idleNext = null;
        item._idlePrev = null;
        item._idleTimeout = -1;
      }
    },
    clearInterval(timer: unknown) {
      scope.clearTimeout(timer);
    },
    retire(boundary = 0) {
      reflectApply(forEachList, scope.lists, [
        (list: Group) => {
          primordials.SetPrototypeForEach(list, (timer) => disposeSince(timer, boundary));
        },
      ]);
      // Coercion can publish an already-destroyed handle.
      for (const key in known) if (+key >= boundary) delete known[key];
    },
  };
  return scope;
}

type Scope = ReturnType<typeof createTimerScope>;

export function captureTimerBoundary(): number {
  const id = root.nextId++;
  root.boundary = { id, retired: false, parent: root.boundary };
  return id;
}

export function clearTimersSince(boundary: number): void {
  while (root.boundary && root.boundary.id >= boundary) {
    root.boundary.retired = true;
    root.boundary = root.boundary.parent;
  }
  root.retire(boundary);
}

/** @internal — a watcher can add a new listener to a pre-invocation timer. */
export function onTimerScopeDispose(handle: unknown, dispose: () => void): () => void {
  const timer = timeoutOf(handle);
  return timer ? onDispose(timer, dispose) : () => {};
}

let timeoutOf: (value: unknown) => Timeout | undefined;
let fire: (timer: Timeout) => void;
let destroy: (timer: Timeout, cleared?: boolean) => void;
let disposeSince: (timer: Timeout, boundary: number) => void;
let onDispose: (timer: Timeout, dispose: () => void) => () => void;

class Timeout {
  _idleTimeout: number;
  _idlePrev: Link | null = this;
  _idleNext: Link | null = this;
  _idleStart: number | null = null;
  _onTimeout: Callback | null;
  _timerArgs: unknown[] | undefined;
  _repeat: number | null;
  _destroyed = false;
  [refed]: boolean;
  [hasPrimitive] = false;
  [asyncId]: number;
  [triggerId]: number;
  [contextFrame]: unknown;
  readonly #scope: Scope;
  #owner?: TimerBoundary;
  #raw: HostTimeout | undefined | null;
  #list?: Group;
  #held: boolean;
  #id: number;
  #coerced = false;
  #disposers?: Record<string, () => void>;

  constructor(
    callback: Callback,
    delay: number | undefined,
    args: unknown[] | undefined,
    repeat: boolean,
    ref: boolean,
    owner: Scope | undefined = undefined,
  ) {
    if (typeof callback !== 'function') throw invalidCallback(callback);
    const requested = delay === undefined ? 0 : delay * 1;
    const after = requested >= 1 && requested <= 0x7fffffff ? requested : 1;
    this._idleTimeout = after;
    this._onTimeout = callback;
    this._timerArgs = args;
    this._repeat = repeat ? after : null;
    this.#held = ref;
    this[refed] = ref;
    const scope = owner ?? sameRealmCallbacks()?.timers ?? root;
    this.#scope = scope;
    this.#owner = scope.boundary;
    this.#id = scope.nextId++;
    this[asyncId] = this.#id;
    this[triggerId] = scope.currentId;
    if (owner) this.#arm(trunc(after), undefined, requested < 1);
  }

  #count(delta: number) {
    const scope = this.#scope;
    if (scope.child) {
      scope.refs += delta;
      scope.child.wake();
    } else if (delta > 0) keepaliveRef();
    else keepaliveUnref();
  }

  // A turn owns exactly one host handle and, when refed, one hold. Neither
  // guest accessors nor public links participate in disarm or retirement.
  #disarm() {
    const list = this.#list;
    if (!list) return;
    if (this.#raw != null) hostClearTimeout(this.#raw);
    this.#raw = undefined;
    this.#list = undefined;
    if (this.#held) this.#count(-1);
    list.delete(this);
    if (!list.size) this.#scope.lists.delete(list.ms);
    else if (list.head === this) {
      list.head = list.order.next().value!;
      if (list.head.#raw === undefined) list.head.#schedule(0);
    }
  }

  #schedule(delay: number) {
    const raw = hostSetTimeout(this.#scope.dispatch, delay, this);
    this.#raw = raw;
    if (!this.#held && typeof raw === 'object') (raw as HostTimerRefHooks).unref?.();
  }

  #arm(ms: number, start?: number, zero = false) {
    const scope = this.#scope;
    if (scope.child?.retired() || this.#owner?.retired) return;
    const revive = this.#raw === null;
    this.#disarm();
    const time = trunc(now());
    const stamp = start ?? time;
    let list = scope.lists.get(ms);
    const delay = zero && !list ? 0 : max(1, ms + stamp - time);
    if (!list) {
      list = new Group(ms, this);
      scope.lists.set(ms, list);
    } else list.add(this);
    this.#list = list;
    this.#schedule(delay);
    if (this.#held) this.#count(1);
    if (revive) {
      this.#id = scope.nextId++;
      this[asyncId] = this.#id;
      this[triggerId] = scope.currentId;
      this._destroyed = false;
    }
    this._idlePrev = this._idleNext = list.view;
    this._idleStart = stamp;
  }

  static {
    timeoutOf = (v) => {
      if (typeof v !== 'object' || !v) return;
      let current: object = v;
      while (!(#scope in current)) {
        const target = installedProxyIdentity()?.targetOf(current);
        if (!target) return;
        current = target;
      }
      return current;
    };
    destroy = (timer, cleared) => {
      if (timer.#raw === null) return;
      timer.#disarm();
      timer.#raw = null;
      delete timer.#scope.known[timer.#id];
      timer.#disposers = undefined;
      timer._destroyed = true;
      if (cleared) {
        timer._idlePrev = timer._idleNext = null;
        timer._idleTimeout = -1;
      }
    };
    onDispose = (timer, fn) => {
      if (!timer.#list) return () => {};
      const id = timer.#scope.nextId++;
      timer.#disposers ??= create(null) as Record<string, () => void>;
      const disposers = timer.#disposers;
      disposers[id] = fn;
      return () => {
        delete disposers[id];
      };
    };
    disposeSince = (timer, boundary) => {
      if (timer.#id >= boundary) {
        timer.#owner = { id: boundary, retired: true };
        timer.#disarm();
      }
      const disposers = timer.#disposers;
      for (const id in disposers) {
        if (+id < boundary) continue;
        const dispose = disposers[id]!;
        delete disposers[id];
        dispose();
      }
    };
    // Keep the host frame anonymous in a callback's stack.
    fire = createDispatch();
    function createDispatch() {
      return (timer: Timeout) => {
        const scope = timer.#scope;
        // An interval can become due before a peer added by its callback.
        // The old head's removal schedules that waiting turn.
        if (timer.#list?.head !== timer) {
          timer.#raw = undefined;
          return;
        }
        timer.#disarm();
        timer._idlePrev = timer._idleNext = null;
        const callback = timer._onTimeout;
        if (isActiveProcessExiting() || !callback) {
          if (!timer.#list) destroy(timer);
          return;
        }
        const start = timer._repeat ? trunc(now()) : undefined;
        const previous = scope.currentId;
        scope.currentId = timer.#id;
        try {
          const args = timer._timerArgs;
          if (args === undefined && typeof callback !== 'function')
            throw new primordials.TypeError('timer._onTimeout is not a function');
          reflectApply(callback, timer, args === undefined ? [] : args);
        } finally {
          scope.currentId = previous;
          const repeat = timer._repeat;
          if (repeat && timer._idleTimeout !== -1 && !isActiveProcessExiting()) {
            timer._idleTimeout = repeat;
            timer.#arm(trunc(repeat), start);
          } else if (!timer.#list) destroy(timer);
        }
      };
    }
  }

  [customInspect](): string {
    const timer = timeoutOf(this)!;
    let last: Timeout | undefined;
    if (timer.#list)
      primordials.SetPrototypeForEach(timer.#list, (member) => {
        last = member;
      });
    const keys = ownKeys(this);
    let entries = '';
    for (let i = 0; i < keys.length; i++) {
      const key = keys[i]!;
      const d = primordials.ObjectGetOwnPropertyDescriptor(this, key);
      if (!d?.enumerable) continue;
      const value = d.value;
      let text: string;
      if (d.get || d.set) text = d.get ? (d.set ? '[Getter/Setter]' : '[Getter]') : '[Setter]';
      else if (value instanceof TimersList)
        text =
          (key === '_idlePrev' ? last : timer.#list?.head) === timer ? '[TimersList]' : '[Timeout]';
      else if (timeoutOf(value)) text = '[Timeout]';
      else if (typeof value === 'function') {
        const kind = primordials.ObjectGetPrototypeOf(value)?.constructor?.name ?? 'Function';
        text = value.name ? `[${kind}: ${value.name}]` : `[${kind} (anonymous)]`;
      } else text = inspect(value, { depth: -1, customInspect: false });
      if (entries) entries += ',\n  ';
      entries += `${primordials.String(key)}: ${text}`;
    }
    return `Timeout {\n  ${entries}\n}`;
  }

  refresh(): this {
    const delay = this._idleTimeout;
    if (delay !== undefined && !(delay < 0)) timeoutOf(this)!.#arm(trunc(delay));
    return this;
  }

  #setRef(ref: boolean) {
    if (this.#held === ref) return;
    this.#held = ref;
    if (this.#list) {
      this.#count(ref ? 1 : -1);
      if (this.#raw && typeof this.#raw === 'object')
        (this.#raw as HostTimerRefHooks)[ref ? 'ref' : 'unref']?.();
    }
    this[refed] = ref;
  }

  unref(): this {
    timeoutOf(this)!.#setRef(false);
    return this;
  }

  ref(): this {
    timeoutOf(this)!.#setRef(true);
    return this;
  }

  hasRef(): boolean {
    return timeoutOf(this)!.#held;
  }

  close(): this {
    (sameRealmCallbacks()?.timers ?? root).clearTimeout(this);
    return this;
  }

  [dispose](): void {
    (sameRealmCallbacks()?.timers ?? root).clearTimeout(this);
  }

  [Symbol.toPrimitive](): number {
    const timer = timeoutOf(this)!;
    const id = timer.#id;
    if (!timer.#coerced) {
      timer.#coerced = true;
      if (!timer.#owner?.retired && !timer.#scope.child?.retired()) timer.#scope.known[id] = timer;
      this[hasPrimitive] = true;
    }
    return id;
  }
}

for (const key of ['close', dispose, Symbol.toPrimitive])
  Object.defineProperty(Timeout.prototype, key, { enumerable: true });

const root = createTimerScope();
export const { setTimeout, setInterval, clearTimeout, clearInterval } = root;

installTimeoutInspector((value) => {
  const timer = timeoutOf(value);
  const hook = timer?.[customInspect];
  if (typeof hook !== 'function') return;
  const result: unknown = reflectApply(hook, timer, []);
  if (result !== timer) return typeof result === 'string' ? result : inspect(result);
});

// ADR-0085: setImmediate queue rep + check-phase drain-order contract.
// `./builtins/timers` is a PUBLIC cross-package subpath export (ADR-0018), so
// the drain order is a contract, not an internal detail.
//
// Rep: a Map<id, item> keyed by the monotonic id. ids are positive integers, so
// a Map iterates them in numeric-ascending = insertion order → FIFO drain for
// free. clearImmediate is O(1) (`delete`), replacing the old O(n) findIndex+splice.
//
// Drain: EXACTLY ONE immediate per host turn, the turn bound to its id. One turn per setImmediate call ⇒
// the microtask queue drains BETWEEN consecutive immediates — Node check-phase
// parity. A nested setImmediate gets its own (higher-id) turn, serviced later.
// The host turn: the host's own `setImmediate` where it has one (a Node process,
// the isolate host's bridge) — its check phase yields to due timers every loop
// turn, where a Node MessagePort drains up to 1000 messages first; else a
// MessageChannel (Chromium), which keeps setImmediate ahead of a setTimeout(0)
// task; else setTimeout(0) (realm-specific, no check phase).
const immediates = new Map<number, { handle: Immediate; args: unknown[] }>();

/** Node's processImmediate: `immediate._onImmediate(...argv)`, then `_onImmediate = null`. */
function runImmediate(item: { handle: Immediate; args: unknown[] }): void {
  const callback = item.handle._onImmediate;
  if (callback === null) return;
  try {
    reflectApply(callback, item.handle, item.args);
  } finally {
    item.handle._onImmediate = null;
  }
}
let nextImmediateId = 1;

const hostSetImmediate: ((fn: () => void) => unknown) | null =
  typeof globalThis.setImmediate === 'function' ? globalThis.setImmediate.bind(globalThis) : null;
const channel: MessageChannel | null =
  hostSetImmediate === null && typeof MessageChannel === 'function' ? new MessageChannel() : null;
// Native Node test/embedding hosts auto-ref onmessage. Chromium lifetime is
// already owned by keepaliveRef; never invoke the guest MessagePort ref shim.
const nativeImmediatePort =
  typeof WorkerGlobalScope === 'undefined'
    ? (channel?.port1 as HostTimerRefHooks | undefined)
    : undefined;
const refImmediateHost = nativeImmediatePort?.ref?.bind(nativeImmediatePort);
const unrefImmediateHost = nativeImmediatePort?.unref?.bind(nativeImmediatePort);

/** One host turn per immediate, bound to its id: a cleared immediate's turn runs nothing. */
function runImmediateTurn(id: number): void {
  const item = immediates.get(id);
  if (item === undefined) return;
  immediates.delete(id);
  keepaliveUnref();
  if (immediates.size === 0) unrefImmediateHost?.();
  // A dying process runs no later task (a host turn can come before its terminal lands).
  if (isActiveProcessExiting()) return;
  runImmediate(item);
}

if (channel) {
  channel.port1.onmessage = (event: MessageEvent<number>) => runImmediateTurn(event.data);
  unrefImmediateHost?.();
}

export function setImmediate(
  fn: (...args: unknown[]) => void,
  ...args: unknown[]
): ImmediateHandle {
  const id = nextImmediateId++;
  const handle = new Immediate(id, fn);
  immediates.set(id, { handle, args });
  if (immediates.size === 1) refImmediateHost?.();
  keepaliveRef();
  if (hostSetImmediate) hostSetImmediate(() => runImmediateTurn(id));
  else if (channel) channel.port2.postMessage(id);
  else hostSetTimeout(() => runImmediateTurn(id), 0);
  return handle;
}

// An I/O completion's turn (`fs-io-turn.ts`). A Node host delivers it in its poll
// phase (a MessagePort), so the check phase that follows runs the immediates the
// completion queues before any timer, as Node's guarantee; the submitting turn stays
// a check-phase immediate, so timers get their phase every loop turn. Other hosts
// have no phases to tell apart: the immediate queue.
const ioCompletions = new Map<number, () => void>();
let nextIoCompletionId = 1;
const ioChannel: MessageChannel | null =
  hostSetImmediate !== null && typeof MessageChannel === 'function' ? new MessageChannel() : null;
const ioPort = ioChannel?.port1 as (MessagePort & HostTimerRefHooks) | undefined;
if (ioChannel && ioPort) {
  ioPort.onmessage = (event: MessageEvent<number>) => {
    const run = ioCompletions.get(event.data);
    if (run === undefined) return;
    ioCompletions.delete(event.data);
    keepaliveUnref();
    if (ioCompletions.size === 0) ioPort.unref?.();
    run();
  };
  ioPort.unref?.();
}

/** @internal Queue `run` in an I/O completion turn; returns its cancel. */
export function queueIoCompletion(run: () => void): () => void {
  if (ioChannel === null || ioPort === undefined) {
    const handle = setImmediate(run);
    return () => clearImmediate(handle);
  }
  const id = nextIoCompletionId++;
  ioCompletions.set(id, run);
  if (ioCompletions.size === 1) ioPort.ref?.();
  keepaliveRef();
  ioChannel.port2.postMessage(id);
  return () => {
    if (!ioCompletions.delete(id)) return;
    keepaliveUnref();
    if (ioCompletions.size === 0) ioPort.unref?.();
  };
}

export function clearImmediate(handle: ImmediateHandle | undefined): void {
  if (!handle) return;
  // Only a pending one: inside its own callback Node keeps `_onImmediate` until it returns.
  if (immediates.delete(handle.id)) {
    if (handle instanceof Immediate) handle._onImmediate = null;
    keepaliveUnref();
  }
  if (immediates.size === 0) unrefImmediateHost?.();
}

export const timers = {
  setTimeout,
  clearTimeout,
  setInterval,
  clearInterval,
  setImmediate,
  clearImmediate,
  queueMicrotask: globalThis.queueMicrotask,
};

// ───────────────────────────── timers/promises ─────────────────────────────
// Node's `node:timers/promises`: promise-returning timers. opencode imports
// `setTimeout as sleep` (`shell/shell.ts`, several plugins/commands); pino/avvio
// reach it transitively. AbortSignal cancellation is honoured.

interface TimerPromiseOptions {
  readonly signal?: AbortSignal;
  readonly ref?: boolean;
}

/** Node rejects an aborted timer with the signal's `reason`, else an AbortError. */
function abortError(signal: AbortSignal): unknown {
  const reason = (signal as { reason?: unknown }).reason;
  if (reason !== undefined) return reason;
  const err = new Error('The operation was aborted');
  err.name = 'AbortError';
  return err;
}

function setTimeoutPromise<T = void>(
  delay = 1,
  value?: T,
  options: TimerPromiseOptions = {},
): Promise<T> {
  const { signal, ref = true } = options;
  return new Promise<T>((resolve, reject) => {
    if (signal?.aborted) {
      reject(abortError(signal));
      return;
    }
    let onAbort: (() => void) | undefined;
    const handle = setTimeout(() => {
      if (onAbort && signal) signal.removeEventListener('abort', onAbort);
      resolve(value as T);
    }, delay);
    if (ref === false) (handle as unknown as { unref?: () => void }).unref?.();
    if (signal) {
      onAbort = () => {
        clearTimeout(handle);
        reject(abortError(signal));
      };
      signal.addEventListener('abort', onAbort, { once: true });
      const abortListener = onAbort;
      onTimerScopeDispose(handle, () => signal.removeEventListener('abort', abortListener));
    }
  });
}

function setImmediatePromise<T = void>(value?: T, options: TimerPromiseOptions = {}): Promise<T> {
  const { signal } = options;
  return new Promise<T>((resolve, reject) => {
    if (signal?.aborted) {
      reject(abortError(signal));
      return;
    }
    let onAbort: (() => void) | undefined;
    const handle = setImmediate(() => {
      if (onAbort && signal) signal.removeEventListener('abort', onAbort);
      resolve(value as T);
    });
    if (signal) {
      onAbort = () => {
        clearImmediate(handle);
        reject(abortError(signal));
      };
      signal.addEventListener('abort', onAbort, { once: true });
    }
  });
}

async function* setIntervalPromise<T = void>(
  delay = 1,
  value?: T,
  options: TimerPromiseOptions = {},
): AsyncGenerator<T> {
  // Forward `ref` so `{ref:false}` opts the between-iterations timer out of
  // keepalive (Node parity); `signal` aborts the iterator.
  const { signal, ref } = options;
  while (true) {
    if (signal?.aborted) throw abortError(signal);
    await setTimeoutPromise(delay, undefined, { signal, ref });
    yield value as T;
  }
}

export const timersPromises = {
  setTimeout: setTimeoutPromise,
  setImmediate: setImmediatePromise,
  setInterval: setIntervalPromise,
  scheduler: {
    wait(delay?: number, options: TimerPromiseOptions = {}): Promise<void> {
      return setTimeoutPromise(delay, undefined, options);
    },
    yield(): Promise<void> {
      return setImmediatePromise(undefined);
    },
  },
};

/** Install setImmediate / clearImmediate + keepalive-wrapped setTimeout/setInterval on globalThis. */
export function installTimerGlobals(): void {
  const g = globalThis as unknown as Record<string, unknown>;
  g.setImmediate = setImmediate;
  g.clearImmediate = clearImmediate;
  g.setTimeout = setTimeout;
  g.clearTimeout = clearTimeout;
  g.setInterval = setInterval;
  g.clearInterval = clearInterval;
}

export default timers;
