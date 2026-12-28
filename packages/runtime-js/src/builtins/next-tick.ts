/** `process.nextTick`'s queue, one per realm. */
import {
  asyncContext,
  enqueueMicrotask,
  installTickQueue,
  tickQueued,
} from '@riftydev/io/internal';
import { holdForHop } from '../internal/event-loop-keepalive.ts';
import { hostSetTimeout } from '../internal/node-ipc-inbox.ts';
import { invalidCallback } from '../internal/node-received.ts';
import { installTurnEvents } from '../internal/turn-events.ts';
import { readActiveNodeProcess } from './process-bootstrap-identity.ts';
import {
  dispatchUncaughtException,
  readNodeProcessTerminal,
  rethrowUndispatched,
  terminateFatal,
} from './process-lifecycle-events.ts';

type Callback = (...args: unknown[]) => void;
type Tick = { owner?: object; fn: Callback; args: unknown[]; frame: object | null };
const nextTickQueue: Tick[] = [];
// Head cursor, not shift() per item: O(n) drain. Reset to 0 only after a full one.
let drainHead = 0;
let promisePatched = false;

/** The process a throwing tick belongs to where none is active (the REPL's). */
let rootProcess: object | undefined;
export function setTickRootProcess(process: object): void {
  rootProcess = process;
}

/** A project command's program, in the toolchain Worker that outlives it: is its entry still evaluating? */
let programEvaluating: (() => boolean) | null = null;
export function setTickProgram(evaluating: typeof programEvaluating): void {
  programEvaluating = evaluating;
}

/** Ends that program where it threw. */
function endProgram(error: unknown, target: object | undefined): boolean {
  const evaluating = programEvaluating;
  if (evaluating === null || terminateFatal(error, target) === null) return false;
  // Every job has run by then: an entry still evaluating is suspended at a top-level await and could
  // resume after its end (ADR-0594 §7). The Worker ends with it.
  hostSetTimeout(() => {
    if (evaluating()) rethrowUndispatched(error);
  }, 0);
  return true;
}

const reflectApply = Reflect.apply;

function drainNextTicks(): void {
  const { c: frame } = asyncContext;
  try {
    // `.length` read each time: a tick queued by a tick runs in this drain.
    while (drainHead < nextTickQueue.length) {
      const item = nextTickQueue[drainHead++] as Tick;
      // Queued before its process ended, in a realm that outlives it: Node's is gone with it.
      if (item.owner && readNodeProcessTerminal(item.owner) !== null) continue;
      const { domains } = asyncContext;
      try {
        if (domains) domains.run(item.frame, item.fn, undefined, item.args);
        else {
          asyncContext.c = item.frame;
          // Node calls a tick callback plainly: its frame has no receiver name.
          reflectApply(item.fn, undefined, item.args);
        }
      } catch (err) {
        domains?.put(item.frame); // where the error is told, as without a domain
        // Guest code can replace globalThis.process, but not the installed lifecycle.
        const target = item.owner ?? readActiveNodeProcess() ?? rootProcess;
        const outcome = dispatchUncaughtException(err, 'uncaughtException', target);
        if (outcome.kind === 'handled') continue;
        // ADR-0445: the process is terminating, later ticks never run. An exit() already sent its
        // request; a fatal error goes to the realm terminal path without a second dispatch.
        nextTickQueue.length = 0;
        drainHead = 0;
        // An eval has no process of its own to end: its error is the Worker's.
        if (outcome.kind === 'unhandled' && endProgram(err, target)) return;
        if (outcome.kind !== 'exited') rethrowUndispatched(err);
      }
    }
    // Fully drained: the next nextTick sees length 0->1 and schedules a drain again.
    nextTickQueue.length = 0;
    drainHead = 0;
  } finally {
    if (!asyncContext.domains || frame === null) asyncContext.c = frame;
  }
}

/** Node's order where the realm can hop past its microtasks; else a microtask of its own. */
const hops = installTickQueue({
  waiting: () => drainHead < nextTickQueue.length,
  drain: drainNextTicks,
  push(run) {
    nextTickQueue.push({ fn: run, args: [], frame: asyncContext.c });
    ensureDrainScheduled();
  },
  hold: holdForHop,
});

if (hops) installTurnEvents();

function ensureDrainScheduled(): void {
  if (hops) tickQueued();
  else if (nextTickQueue.length === 1) enqueueMicrotask(drainNextTicks);
}

export function enqueueTick(
  fn: Callback,
  args: unknown[],
  owner: { _exiting?: boolean },
  invoke?: (run: () => void) => void,
): void {
  if (typeof fn !== 'function') throw invalidCallback(fn);
  // Node `task_queues.js`: nothing is queued once the process is exiting (`_exiting`).
  if (owner._exiting) return;
  const frame = asyncContext.c;
  nextTickQueue.push(
    invoke
      ? { fn: () => invoke(() => reflectApply(fn, undefined, args)), args: [], frame }
      : { owner, fn, args, frame },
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
