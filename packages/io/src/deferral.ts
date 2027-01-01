/**
 * The one way rifty code runs work that in Node is not a promise job (ADR-0557, PR #486):
 * - tick — `process.nextTick`: refused once `process._exiting`, read through the property;
 * - pool — a thread-pool completion (fs, async crypto, a name lookup);
 * - task — another completion the event loop delivers (handles, workers, children).
 *
 * Node refuses nothing, it never runs the deferred step: a pool or task completion never comes
 * once the process is ending, its loop has stopped. So the gate takes the continuation and
 * nothing else — what Node does inside the call (argument checks, option getters, a synchronous
 * answer) is outside it, and the kind is chosen per path, as Node's source chooses it
 * (`tools/checks/deferral-sites.mjs`). A continuation that is no function throws, refused or not.
 *
 * `deferX` schedules: until the process is exiting the microtask it always was (no order changes
 * here: the user's decision of 2026-11-29), refused when scheduled — what was scheduled before an
 * `exit()` is `backlog/runtime-js/node-eval-work-queued-at-exit-runs`. `admitX` runs a
 * continuation that is deferred already, or that rifty runs inside the call. A real promise job
 * keeps `queueMicrotask`, listed with its reason (`check:deferrals`).
 */
import { readBuiltinUncached } from './builtin-registry.ts';
import { primordials } from './primordials/node-primordials.ts';
import { asyncContext, bindFrame } from './util/async-context.ts';
import { endTakes } from './util/async-owner.ts';
import { queuePending, queueTick, queueTurn } from './util/turn.ts';

type Run = () => void;
let isEnding: (owner?: unknown) => boolean = () => false;
/** Whose `_exiting` it is: a same-realm child's takes all its ticks, the realm's program's as `endTakes` says. */
let ticksEnd: () => boolean = endTakes;

/** runtime-js: whether `owner`'s process (default: the active one) is ending, and takes the work under way; `ticks`: for its `_exiting`. */
export function setProcessEndingProbe(
  probe: (owner?: unknown) => boolean,
  ticks: () => boolean = endTakes,
): void {
  isEnding = probe;
  ticksEnd = ticks;
}

let runCallback = (run: Run): void => {
  try {
    run();
  } catch (error) {
    deferTick(() => {
      throw error;
    });
  }
};
/** runtime-js: runs a callback of the program's; its throw is uncaught, told at once. */
export function setCallbackRunner(runner: (run: Run) => void): void {
  runCallback = runner;
}
/** A callback Node calls from C++: its throw is no failure of the caller. */
export const callProgram = (run: Run): void => runCallback(run);

let endPoll = (): void => {};
/** runtime-js: its `immediatesFirst`. */
export function setPollEnd(run: () => void): void {
  endPoll = run;
}
/** An event of the loop's poll phase is over: the immediates that wait come ahead of a due timer. */
export const pollEnded = (): void => endPoll();
/** Callbacks of rifty's whose timer stands for a turn of the loop: Node has none there, its timers phase neither. Pure: a page carries none of it. */
export const loopTurns = /* @__PURE__ */ new (
  primordials.SafeWeakSet as unknown as WeakSetConstructor
)<object>();

/** io's own streams only: Node's `nextTick` queues nothing now. The no-COI page's does: no command's exit is its own. */
export function tickRefused(): boolean {
  return !!readBuiltinUncached('process')?._exiting && ticksEnd();
}

/** io's own streams only: the process's event loop has stopped. */
export function loopStopped(owner?: unknown): boolean {
  return isEnding(owner);
}

function defer(queue: (run: Run) => void, run: Run, refused: boolean, inCall?: Run): void {
  if (!refused || typeof run !== 'function') queue(asyncContext.active ? bindFrame(run) : run);
  else inCall?.();
}

function admit(run: Run, refused: boolean): void {
  if (!refused) run();
}

export const deferTick = (run: Run): void => defer(queueTick, run, tickRefused());
/** `inCall`: what Node does inside the call whatever follows (a submitted request's effect). */
export const deferPool = (run: Run, inCall?: Run): void =>
  defer(queueTurn, run, loopStopped(), inCall);
/** `owner`: the process the completion is delivered to, where it is not the active one. */
export const deferTask = (run: Run, owner?: unknown): void =>
  defer(queueTurn, run, loopStopped(owner));
/** A task libuv runs right behind the poll phase (a connection's shutdown). */
export const deferPending = (run: Run): void => defer(queuePending, run, loopStopped());
/** A tick that submits a pool request (a file stream's open, its close), or the reverse. */
export const deferTickThenPool = (run: Run): void =>
  defer(queueTurn, run, loopStopped() || tickRefused());
export const admitTick = (run: Run): void => admit(run, tickRefused());
export const admitPool = (run: Run): void => admit(run, loopStopped());
/** `owner`'s task a host already delivers a task later (a thread's end, from the kernel). */
export const admitTask = (run: Run, owner?: unknown): void => admit(run, loopStopped(owner));

/** `deferTick` for `destroy()`, where Node catches what reading `_exiting` throws: no tick then. */
export function deferDestroyTick(run: Run): void {
  let refused = true;
  try {
    refused = tickRefused();
  } catch {}
  defer(queueTick, run, refused);
}
