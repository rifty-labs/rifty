/**
 * Node-compatible timers. We rely on the host's `setTimeout`/`clearTimeout`/
 * `setInterval`/`clearInterval` and polyfill `setImmediate`/`clearImmediate`
 * over one host turn per immediate (see the drain contract below).
 */

import { bindParityTurn, currentLoopRefs, timerRefs } from '../internal/event-loop-keepalive.ts';
import { isActiveProcessExiting } from './process-lifecycle-events.ts';
import { type TimerPromiseOptions, abortError, createTimerPromises } from './timer-promises.ts';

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
type HostInterval = ReturnType<typeof globalThis.setInterval>;
type HostTimer = HostTimeout | HostInterval;
type HostTimerClear = (handle: HostTimer) => void;
interface HostTimerRefHooks {
  ref?: () => unknown;
  unref?: () => unknown;
}

// Capture host timers BEFORE installTimerGlobals can overwrite globals.
const hostSetTimeout = globalThis.setTimeout.bind(globalThis);
const hostClearTimeout = globalThis.clearTimeout.bind(globalThis);
const hostSetInterval = globalThis.setInterval.bind(globalThis);
const hostClearInterval = globalThis.clearInterval.bind(globalThis);

let nextTimerId = 1;

// primitiveId -> handle, so `clearTimeout(Number(handle))` resolves the live
// handle the way Node does (its Timeout exposes a [Symbol.toPrimitive] id that
// clear* honors). Without this, a coerced numeric id would miss the `instanceof`
// branch and be forwarded to the host clear as an unrelated integer — a no-op
// clear + a leaked keepalive ref (and a possible cross-clear of a host timer
// whose id collides). One-shot timeouts deregister on fire; intervals on clear.
// Keep the owning counter off the public handle: a Proxy may receive ref/unref.
type Refs = ReturnType<typeof currentLoopRefs>;
interface ScopeDisposer {
  owner: Refs;
  id: number;
  dispose: () => void;
}
const handlesById = new Map<number, { handle: Timeout; refs: Refs; disposers: ScopeDisposer[] }>();

/** Invocation boundary in the existing timer registry; capture before running guest code. */
export function captureTimerBoundary(): number {
  return nextTimerId;
}

/** Retire even referenced timers after a failed entry. Detaching an abort listener can throw
 * or arm another timer: the live iterator visits each new handle once. */
export function clearTimersSince(boundary: number): void {
  const errors: unknown[] = [];
  const owner = timerRefs();
  for (const [id, { handle, refs }] of handlesById) {
    try {
      handle.disposeScopesSince(boundary);
    } catch (error) {
      errors.push(error);
    }
    if (id >= boundary && refs === owner) handle.unenroll();
  }
  if (errors.length === 1) throw errors[0];
  if (errors.length > 1) throw new AggregateError(errors, 'timer cleanup failed');
}

/** @internal — a watcher can add a new listener to a pre-invocation timer. */
export function onTimerScopeDispose(handle: unknown, dispose: () => void): () => void {
  return resolveHandle(handle)?.onScopeDispose(dispose) ?? (() => {});
}

class Timeout {
  /** The callback, as Node's `Timeout#_onTimeout`; clear* nulls it (`clearTimer`). */
  _onTimeout: ((...a: unknown[]) => void) | null = () => {};
  private active = true;
  private refed = true;
  private readonly primitiveId = nextTimerId++;

  constructor(
    private readonly raw: HostTimer,
    private readonly clearRaw: HostTimerClear,
  ) {
    const refs = timerRefs();
    if (refs.timersClosed) {
      this.active = false;
      clearRaw(raw);
      return;
    }
    refs.ref();
    handlesById.set(this.primitiveId, { handle: this, refs, disposers: [] });
  }

  fireTimeout(): boolean {
    if (!this.active) return false;
    this.active = false;
    if (this.refed) handlesById.get(this.primitiveId)?.refs.unref();
    handlesById.delete(this.primitiveId);
    return true;
  }

  shouldRunInterval(): boolean {
    return this.active;
  }

  /** Node's `unenroll`: the timer stops; `_onTimeout` is left as it is. */
  unenroll(): void {
    if (this.active) {
      this.active = false;
      if (this.refed) handlesById.get(this.primitiveId)?.refs.unref();
    }
    handlesById.delete(this.primitiveId);
    this.clearRaw(this.raw);
  }

  onScopeDispose(dispose: () => void): () => void {
    const registration = handlesById.get(this.primitiveId);
    if (!registration) return () => {};
    const entry = { owner: timerRefs(), id: nextTimerId++, dispose };
    registration.disposers.push(entry);
    return () => {
      const index = registration.disposers.indexOf(entry);
      if (index !== -1) registration.disposers.splice(index, 1);
    };
  }

  disposeScopesSince(boundary: number): void {
    const registration = handlesById.get(this.primitiveId);
    if (!registration) return;
    const owner = timerRefs();
    const retiring = registration.disposers.filter((d) => d.id >= boundary && d.owner === owner);
    registration.disposers = registration.disposers.filter(
      (d) => d.id < boundary || d.owner !== owner,
    );
    for (const d of retiring) d.dispose();
  }

  ref(): this {
    if (!this.refed) {
      this.refed = true;
      if (this.active) handlesById.get(this.primitiveId)?.refs.ref();
    }
    const hostRef = (this.raw as HostTimerRefHooks).ref;
    if (typeof hostRef === 'function') hostRef.call(this.raw);
    return this;
  }

  unref(): this {
    if (this.refed) {
      this.refed = false;
      if (this.active) handlesById.get(this.primitiveId)?.refs.unref();
    }
    const hostUnref = (this.raw as HostTimerRefHooks).unref;
    if (typeof hostUnref === 'function') hostUnref.call(this.raw);
    return this;
  }

  hasRef(): boolean {
    return this.refed;
  }

  [Symbol.toPrimitive](): number {
    return this.primitiveId;
  }
}

export function setTimeout(
  fn: (...a: unknown[]) => void,
  ms?: number,
  ...args: unknown[]
): Timeout {
  // Use a box so the inner callback can reference the handle (self-ref timeout pattern).
  const box: { handle: Timeout | null } = { handle: null };
  const raw = hostSetTimeout(
    (...a: unknown[]) => {
      const handle = box.handle;
      // Node's listOnTimeout: no `_onTimeout` → the timer is destroyed unrun; a process an earlier
      // callback ended (a fatal, `exit()`) runs no later timer (a host turn can precede its terminal).
      if (!handle?.fireTimeout() || !handle._onTimeout || isActiveProcessExiting()) return;
      reflectApply(handle._onTimeout, handle, a);
    },
    ms,
    ...args,
  );
  const handle = new Timeout(raw, hostClearTimeout as HostTimerClear);
  // Node's Timeout runs `this._onTimeout` with `this` the handle (frame `Timeout._onTimeout`).
  handle._onTimeout = fn;
  box.handle = handle;
  return handle;
}

/**
 * Node v24.16.0 `lib/timers.js` clearTimeout (clearInterval calls it): a handle
 * is unenrolled only `if (timer?._onTimeout)`, after `timer._onTimeout = null`
 * (so a cleared callback's frame reads `Timeout.<anonymous>`). A number that is
 * a live handle's id clears it (not Node's id lifecycle:
 * `backlog/runtime-js/timeout-state-not-node`); anything else goes to the host clear.
 */
function clearTimer(handle: unknown, hostClear: (raw: never) => void): void {
  if (handle instanceof Timeout) {
    if (handle._onTimeout) {
      handle._onTimeout = null;
      handle.unenroll();
    }
    return;
  }
  const tracked = resolveHandle(handle);
  if (tracked) {
    tracked._onTimeout = null;
    tracked.unenroll();
    return;
  }
  hostClear(handle as never);
}

/** Resolve a clear* argument (handle object OR coerced numeric id) to its handle. */
function resolveHandle(handle: unknown): Timeout | undefined {
  if (handle instanceof Timeout) return handle;
  if (typeof handle === 'number') return handlesById.get(handle)?.handle;
  return undefined;
}

export function clearTimeout(handle: unknown): void {
  clearTimer(handle, hostClearTimeout as (raw: never) => void);
}

export function setInterval(
  fn: (...a: unknown[]) => void,
  ms?: number,
  ...args: unknown[]
): Timeout {
  const box: { handle: Timeout | null } = { handle: null };
  const raw = hostSetInterval(
    (...a: unknown[]) => {
      const handle = box.handle;
      if (!handle?.shouldRunInterval()) return;
      // Node's listOnTimeout: no `_onTimeout`, or a process already ending → destroyed unrun.
      if (!handle._onTimeout || isActiveProcessExiting()) return handle.unenroll();
      reflectApply(handle._onTimeout, handle, a);
    },
    ms,
    ...args,
  );
  const handle = new Timeout(raw, hostClearInterval as HostTimerClear);
  handle._onTimeout = fn;
  box.handle = handle;
  return handle;
}

export function clearInterval(handle: unknown): void {
  clearTimer(handle, hostClearInterval as (raw: never) => void);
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
const immediates = new Map<number, { handle: Immediate; args: unknown[]; refs: Refs }>();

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
// already owned by the loop ref; never invoke the guest MessagePort ref shim.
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
  item.refs.unref();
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
  const refs = currentLoopRefs();
  immediates.set(id, { handle, args, refs });
  if (immediates.size === 1) refImmediateHost?.();
  refs.ref();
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
const ioCompletions = new Map<number, { run: () => void; refs: Refs }>();
let nextIoCompletionId = 1;
const ioChannel: MessageChannel | null =
  hostSetImmediate !== null && typeof MessageChannel === 'function' ? new MessageChannel() : null;
const ioPort = ioChannel?.port1 as (MessagePort & HostTimerRefHooks) | undefined;
if (ioChannel && ioPort) {
  ioPort.onmessage = (event: MessageEvent<number>) => {
    const item = ioCompletions.get(event.data);
    if (item === undefined) return;
    const { run, refs } = item;
    ioCompletions.delete(event.data);
    refs.unref();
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
  const refs = currentLoopRefs();
  ioCompletions.set(id, { run: bindParityTurn(run), refs });
  if (ioCompletions.size === 1) ioPort.ref?.();
  refs.ref();
  ioChannel.port2.postMessage(id);
  return () => {
    if (!ioCompletions.delete(id)) return;
    refs.unref();
    if (ioCompletions.size === 0) ioPort.unref?.();
  };
}

export function clearImmediate(handle: ImmediateHandle | undefined): void {
  if (!handle) return;
  // Only a pending one: inside its own callback Node keeps `_onImmediate` until it returns.
  const id = handle.id;
  const item = immediates.get(id);
  if (item) {
    immediates.delete(id);
    if (handle instanceof Immediate) handle._onImmediate = null;
    item.refs.unref();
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

export const timersPromises = createTimerPromises(
  (run, delay, repeat, ref, retire) => {
    const handle = repeat ? setInterval(run, delay) : setTimeout(run, delay);
    if (ref === false) handle.unref();
    onTimerScopeDispose(handle, retire);
    return () => clearTimeout(handle);
  },
  setImmediatePromise,
  () => timerRefs().timersClosed,
);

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
