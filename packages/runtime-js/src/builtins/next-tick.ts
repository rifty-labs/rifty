/** `process.nextTick`'s queue, one per realm. */
import { installTickQueue, tickQueued } from '@riftydev/io/internal';
import { ref as refEventLoop, unref as unrefEventLoop } from '../internal/event-loop-keepalive.ts';
import { invalidCallback } from '../internal/node-received.ts';
import { installTurnEvents } from '../internal/turn-events.ts';
import { readActiveNodeProcess } from './process-bootstrap-identity.ts';
import {
  dispatchUncaughtException,
  isActiveProcessNodeExiting,
  rethrowUndispatched,
} from './process-lifecycle-events.ts';

const nextTickQueue: Array<{ owner?: object; fn: (...args: unknown[]) => void; args: unknown[] }> =
  [];
// Head cursor instead of shift()-per-item: O(n) drain, not O(n^2) (#27, perf-audit
// 2026-06-05). Reset to 0 only after a full drain (see drainNextTicks).
let drainHead = 0;
let promisePatched = false;

/** The process a throwing tick belongs to where none is active (the REPL's). */
let rootProcess: object | undefined;
export function setTickRootProcess(process: object): void {
  rootProcess = process;
}

const reflectApply = Reflect.apply;

function drainNextTicks(): void {
  // Re-read `.length` each iteration so items enqueued mid-drain (nextTick from
  // inside nextTick) are processed — same as the old shift()-until-empty loop.
  // Do NOT snapshot the array.
  while (drainHead < nextTickQueue.length) {
    const item = nextTickQueue[drainHead++];
    if (!item) continue;
    try {
      // Node calls a tick callback plainly: its frame has no receiver name.
      reflectApply(item.fn, undefined, item.args);
    } catch (err) {
      // Guest code can replace globalThis.process, but not the installed lifecycle.
      const target = item.owner ?? readActiveNodeProcess() ?? rootProcess;
      const outcome = dispatchUncaughtException(err, 'uncaughtException', target);
      if (outcome.kind === 'handled') continue;
      // ADR-0445: the process is terminating — later ticks never run. An exit()
      // already sent its request; a fatal error goes to the realm terminal path
      // without a second dispatch.
      nextTickQueue.length = 0;
      drainHead = 0;
      if (outcome.kind !== 'exited') rethrowUndispatched(err);
      return;
    }
  }
  // Fully drained: clear the array + cursor so the next nextTick sees length
  // 0->1 and re-arms ensureDrainScheduled. Reached exactly once per drain.
  nextTickQueue.length = 0;
  drainHead = 0;
}

/** Node's order where the realm can hop past its microtasks; else a microtask of its own. */
const hops = installTickQueue({
  waiting: () => drainHead < nextTickQueue.length,
  drain: drainNextTicks,
  push(run) {
    nextTickQueue.push({ fn: run, args: [] });
    ensureDrainScheduled();
  },
  hold: refEventLoop,
  release: unrefEventLoop,
});

if (hops) installTurnEvents();

function ensureDrainScheduled(): void {
  if (hops) tickQueued();
  else if (nextTickQueue.length === 1) queueMicrotask(drainNextTicks);
}

export function enqueueTick(
  fn: (...args: unknown[]) => void,
  args: unknown[],
  owner?: { _exiting?: boolean },
  invoke?: (run: () => void) => void,
): void {
  if (typeof fn !== 'function') throw invalidCallback(fn);
  // Node `task_queues.js`: nothing is queued once the process is exiting (`_exiting`).
  if (owner ? owner._exiting : isActiveProcessNodeExiting()) return;
  nextTickQueue.push(
    invoke
      ? { fn: () => invoke(() => reflectApply(fn, undefined, args)), args: [] }
      : { owner, fn, args },
  );
  ensureDrainScheduled();
}

/** Patch `Promise.prototype.then` so nextTick beats `.then` (Node ordering). */
export function patchPromiseForNextTick(): void {
  if (promisePatched || hops) return;
  promisePatched = true;
  const origThen = Promise.prototype.then;
  Promise.prototype.then = function (this: Promise<unknown>, onF, onR) {
    const wrapF =
      typeof onF === 'function'
        ? (value: unknown) => {
            drainNextTicks();
            return (onF as (v: unknown) => unknown)(value);
          }
        : onF;
    const wrapR =
      typeof onR === 'function'
        ? (reason: unknown) => {
            drainNextTicks();
            return (onR as (r: unknown) => unknown)(reason);
          }
        : onR;
    return origThen.call(this, wrapF as never, wrapR as never);
  } as typeof Promise.prototype.then;
}
