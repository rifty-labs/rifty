/** Node timers, scheduled one host turn at a time. */
import { primordials } from '@riftydev/io';
import { inspect } from '@riftydev/io/internal';
import { ref as keepaliveRef, unref as keepaliveUnref } from '../internal/event-loop-keepalive.ts';
import { invalidCallback } from '../internal/node-received.ts';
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
const addTimer = Set.prototype.add;
const deleteTimer = Set.prototype.delete;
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
  _idlePrev?: Link | null;
  _idleNext?: Link | null;
};

class TimersList {
  _idleNext: Link = this;
  _idlePrev: Link = this;
  constructor(readonly msecs: number) {}
}

function remove(timer: TimerLike): void {
  if (timer._idleNext) timer._idleNext._idlePrev = timer._idlePrev!;
  if (timer._idlePrev) timer._idlePrev._idleNext = timer._idleNext!;
  timer._idleNext = null;
  timer._idlePrev = null;
}

// Node v24.16.0 lib/timers.js and internal/timers.js. Each logical process owns
// its list membership and primitive ids. Only coercion publishes an id to clear*.
interface ChildTimers {
  invoke(run: () => void): void;
  wake(): void;
  retired(): boolean;
}

export function createTimerScope(child?: ChildTimers) {
  const known: Record<string, Timeout> = Object.create(null);
  const scope = {
    child,
    dispatch: child ? (timer: Timeout) => child.invoke(() => fire(timer)) : fire,
    known,
    lists: new primordials.SafeMap<number, TimersList>(),
    active: new primordials.Set<Timeout>(),
    refs: 0,
    currentId: 1,
    nextId: 2,
    setTimeout(callback: Callback, after?: number, ...args: unknown[]) {
      return new Timeout(scope, callback, after, args, false);
    },
    setInterval(callback: Callback, repeat?: number, ...args: unknown[]) {
      return new Timeout(scope, callback, repeat, args, true);
    },
    clearTimeout(timer: unknown) {
      const item = timer as TimerLike | null;
      if (item?._onTimeout) {
        item._onTimeout = null;
        unenroll(item);
      } else if (typeof timer === 'number' || typeof timer === 'string') {
        const handle = known[timer];
        if (handle !== undefined) {
          handle._onTimeout = null;
          unenroll(handle);
        }
      }
    },
    clearInterval(timer: unknown) {
      scope.clearTimeout(timer);
    },
    retire(boundary = 0) {
      primordials.SetPrototypeForEach(scope.active, (timer) => {
        timer.disposeScopesSince(boundary);
        if (timer[asyncId] >= boundary) unenroll(timer);
      });
      // Coercion can publish an already-destroyed handle.
      for (const key of primordials.ObjectKeys(known)) {
        if (+key >= boundary) delete known[key];
      }
    },
  };
  return scope;
}

function unenroll(item: TimerLike): void {
  if (item._destroyed) return;
  if (isTimeout(item)) destroy(item);
  else {
    item._destroyed = true;
    remove(item);
  }
  item._idleTimeout = -1;
}

type Scope = ReturnType<typeof createTimerScope>;

export function captureTimerBoundary(): number {
  return root.nextId;
}

export function clearTimersSince(boundary: number): void {
  root.retire(boundary);
}

/** @internal — a watcher can add a new listener to a pre-invocation timer. */
export function onTimerScopeDispose(handle: unknown, dispose: () => void): () => void {
  return handle instanceof Timeout ? handle.onScopeDispose(dispose) : () => {};
}

class Timeout {
  _idleTimeout: number;
  _idlePrev: Link | null = null;
  _idleNext: Link | null = null;
  _idleStart = 0;
  _onTimeout: Callback | null;
  _timerArgs: unknown[] | undefined;
  _repeat: number | null;
  _destroyed = false;
  [refed] = true;
  [hasPrimitive] = false;
  [asyncId]: number;
  [triggerId]: number;
  [contextFrame]: unknown;
  readonly #scope: Scope;
  #raw: HostTimeout | undefined;
  #list!: TimersList;
  #disposers?: { id: number; dispose: () => void }[];

  constructor(
    scope: Scope,
    callback: Callback,
    delay: number | undefined,
    args: unknown[],
    repeat: boolean,
  ) {
    if (typeof callback !== 'function') throw invalidCallback(callback);
    const requested = delay === undefined ? 0 : delay * 1;
    const after = requested >= 1 && requested <= 0x7fffffff ? requested : 1;
    this._idleTimeout = after;
    this._onTimeout = callback;
    this._timerArgs = args.length ? args : undefined;
    this._repeat = repeat ? after : null;
    this.#scope = scope;
    this[asyncId] = scope.nextId++;
    this[triggerId] = scope.currentId;
    // Keep Chromium's initial zero-delay task ahead of its rejection report
    // (ADR-0445). The handle and every rearm use Node's clamped delay.
    this.#insert(undefined, requested < 1 ? 0 : undefined);
    reflectApply(addTimer, scope.active, [this]);
    this.#count(1);
    if (scope.child?.retired()) unenroll(this);
  }

  #count(delta: number) {
    const scope = this.#scope;
    if (scope.child) {
      scope.refs += delta;
      scope.child.wake();
    } else if (delta > 0) keepaliveRef();
    else keepaliveUnref();
  }

  #unlink() {
    remove(this);
    if (this.#list._idleNext === this.#list) this.#scope.lists.delete(this.#list.msecs);
  }

  // The host schedules each turn. As in insert(), list membership distinguishes
  // a refresh during the callback from a one-shot that's done.
  #insert(start?: number, delay = trunc(this._idleTimeout)) {
    if (this.#raw !== undefined) {
      hostClearTimeout(this.#raw);
      this.#unlink();
    }
    const ms = trunc(this._idleTimeout);
    const time = trunc(now());
    this._idleStart = start ?? time;
    this.#raw = hostSetTimeout(
      this.#scope.dispatch,
      start === undefined ? delay : max(1, ms + start - time),
      this,
    );
    if (!this[refed]) (this.#raw as HostTimerRefHooks).unref?.();
    const lists = this.#scope.lists;
    let list = lists.get(ms);
    if (!list) {
      list = new TimersList(ms);
      lists.set(ms, list);
    }
    this.#list = list;
    this._idlePrev = list;
    this._idleNext = list._idleNext;
    list._idleNext._idlePrev = this;
    list._idleNext = this;
  }

  // One anonymous host frame, as before, including on a rethrown error.
  static createDispatch() {
    return (timer: Timeout) => {
      const scope = timer.#scope;
      timer.#raw = undefined;
      timer.#unlink();
      if (!timer._onTimeout || isActiveProcessExiting()) {
        if (!timer._destroyed) destroy(timer);
        return;
      }
      const previous = scope.currentId;
      scope.currentId = timer[asyncId];
      const start = timer._repeat ? trunc(now()) : undefined;
      try {
        const args = timer._timerArgs;
        if (args === undefined) timer._onTimeout();
        else reflectApply(timer._onTimeout, timer, args);
      } finally {
        scope.currentId = previous;
        if (timer._repeat && timer._idleTimeout !== -1) {
          timer._idleTimeout = timer._repeat;
          timer.#insert(start);
        } else if (!timer._idleNext && !timer._idlePrev && !timer._destroyed) {
          destroy(timer);
        }
      }
    };
  }

  static isTimeout(value: unknown): value is Timeout {
    return typeof value === 'object' && value !== null && #scope in value;
  }

  [customInspect](): string {
    const entries: string[] = [];
    for (const key of Reflect.ownKeys(this)) {
      const d = Object.getOwnPropertyDescriptor(this, key);
      if (!d?.enumerable) continue;
      const value = d.value;
      let text: string;
      if (d.get || d.set) text = d.get ? (d.set ? '[Getter/Setter]' : '[Getter]') : '[Setter]';
      else if (value instanceof TimersList || isTimeout(value))
        text = `[${value.constructor.name}]`;
      else if (typeof value === 'function' && !value.name) text = '[Function (anonymous)]';
      else text = inspect(value, { depth: -1, customInspect: false });
      entries.push(`${String(key)}: ${text}`);
    }
    return `Timeout {\n  ${entries.join(',\n  ')}\n}`;
  }

  static destroy(timer: Timeout) {
    timer._destroyed = true;
    const scope = timer.#scope;
    if (timer[hasPrimitive]) delete scope.known[timer[asyncId]];
    if (timer.#raw !== undefined) {
      hostClearTimeout(timer.#raw);
      timer.#raw = undefined;
      timer.#unlink();
    }
    timer.#disposers = undefined;
    if (reflectApply(deleteTimer, scope.active, [timer]) && timer[refed]) timer.#count(-1);
  }

  refresh(): this {
    if (this._idleTimeout < 0 || this._idleTimeout === undefined) return this;
    this.#insert();
    if (this._destroyed) {
      const scope = this.#scope;
      this._destroyed = false;
      this[asyncId] = scope.nextId++;
      this[triggerId] = scope.currentId;
      reflectApply(addTimer, scope.active, [this]);
      if (this[refed]) this.#count(1);
    }
    return this;
  }

  close(): this {
    this.#scope.clearTimeout(this);
    return this;
  }

  [dispose](): void {
    this.#scope.clearTimeout(this);
  }

  onScopeDispose(dispose: () => void): () => void {
    if (this._destroyed) return () => {};
    const entry = { id: this.#scope.nextId++, dispose };
    this.#disposers ??= [];
    this.#disposers.push(entry);
    return () => {
      const index = this.#disposers?.indexOf(entry) ?? -1;
      if (index !== -1) this.#disposers?.splice(index, 1);
    };
  }

  disposeScopesSince(boundary: number): void {
    if (!this.#disposers) return;
    const retiring = this.#disposers.filter((entry) => entry.id >= boundary);
    this.#disposers = this.#disposers.filter((entry) => entry.id < boundary);
    for (const entry of retiring) entry.dispose();
  }

  ref(): this {
    if (!this[refed]) {
      this[refed] = true;
      if (!this._destroyed) this.#count(1);
      (this.#raw as HostTimerRefHooks | undefined)?.ref?.();
    }
    return this;
  }

  unref(): this {
    if (this[refed]) {
      this[refed] = false;
      if (!this._destroyed) this.#count(-1);
      (this.#raw as HostTimerRefHooks | undefined)?.unref?.();
    }
    return this;
  }

  hasRef(): boolean {
    return this[refed];
  }

  [Symbol.toPrimitive](): number {
    const id = this[asyncId];
    if (!this[hasPrimitive]) {
      this[hasPrimitive] = true;
      this.#scope.known[id] = this;
    }
    return id;
  }
}

// Keep the host callbacks independent of guest writes to the constructor.
// A class self-reference also makes esbuild name it _Timeout in V8 frames.
const { isTimeout, destroy } = Timeout;
const fire = Timeout.createDispatch();
const root = createTimerScope();
export const { setTimeout, setInterval, clearTimeout, clearInterval } = root;

/** Timeout's depth-zero view. General guest inspect hooks are a separate util surface. */
export function inspectTimeout(value: unknown): string | undefined {
  if (isTimeout(value)) return value[customInspect]();
}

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
