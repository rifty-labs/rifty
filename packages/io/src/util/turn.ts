/**
 * Node's callback scope (`InternalCallbackScope`, `src/api/callback.cc`) over the turns the event
 * loop enters: when a turn's callback returns its ticks run, before its microtasks. A tick queued
 * by a microtask waits until that queue is empty; a page learns that only from its next task, so
 * the tick queue hops through one `user-blocking` task, which Chromium runs before due timers and
 * posted messages (`pollCallbackQueue` rests on the same).
 * Browser events come in through `runtime-js` `internal/turn-events.ts`. rifty's own steps open
 * their turn: `openTurn` … `closeTurn` in the function itself where a guest can read its stack.
 * Without `scheduler.postTask` every function here just runs its argument (compat `process.md`).
 */
import { browserGlobals } from '../browser-globals.ts';
import { realmRecord } from '../realm-record.ts';
import { enqueueMicrotask } from './async-context.ts';
import {
  type CpuReading,
  type LoopReading,
  cpuAsked,
  cpuStretch,
  readCpuTime,
  readLoopTime,
} from './cpu-time.ts';

type Run = () => void;
type PostTask = (run: Run, options: { priority: 'user-blocking' }) => unknown;

export interface TickQueue {
  waiting(): boolean;
  drain(): void;
  /** Queues `run` as `process.nextTick` does, whatever a program put in its place. */
  push(run: Run): void;
  /** The process does not end before the hop. */
  hold(): () => void;
}

interface Turns {
  /** One per bundle that carries `process.nextTick`. */
  readonly queues: TickQueue[];
  depth: number;
  /** The turn that just closed threw: an uncaught error told now is its. */
  threw: boolean;
  hopping: boolean;
  deferring: boolean;
  readonly deferred: Run[];
  readonly postTask: PostTask | undefined;
  /** The browser events' one way in: put in once, however many bundles ask. */
  readonly events: {
    installed: boolean;
    readonly opensOwnTurn: WeakSet<object>;
    /** The browser's own object that `target`, a `Proxy` or an heir, stands for. */
    behind(target: unknown): unknown;
    /** An event listener's error is the program's: true, it is thrown on from a tick. */
    refused(error: unknown): boolean;
  };
}

// Realm-wide: a production realm loads several bundles, each with a copy of this module.
const KEY = Symbol.for('rifty.io.turns.v1');
const realm = realmRecord as { [KEY]?: Turns };
const host = browserGlobals() as {
  scheduler?: { postTask?: PostTask };
  process?: { nextTick(run: Run): void };
};
/** A Node host's, read before a program's `process` is there: it runs once no microtask is left. */
const hostTick = host.process?.nextTick;
const turns: Turns = realm[KEY] ?? {
  queues: [],
  depth: 0,
  threw: false,
  hopping: false,
  deferring: false,
  deferred: [],
  // None on a page, also where it runs programs (`createModuleLoader`): it keeps its listeners and microtasks.
  // Once per realm: a program may define a `document` later.
  postTask: 'document' in host ? undefined : host.scheduler?.postTask?.bind(host.scheduler),
  events: {
    installed: false,
    opensOwnTurn: new WeakSet(),
    behind: (target) => target,
    refused: () => false,
  },
};
if (realm[KEY] === undefined) Object.defineProperty(realm, KEY, { value: turns });
/** `opensOwnTurn`: a port of rifty's whose handler does, where a guest can read its stack; or a listener. */
export const turnEvents = turns.events;

/** The realm's tick queue. False: this realm has no hop, the queue schedules itself. */
export function installTickQueue(queue: TickQueue): boolean {
  if (turns.postTask === undefined) return false;
  turns.queues.push(queue);
  return true;
}

const installed = (): boolean => turns.queues.length > 0;

function ticksWait(): boolean {
  for (const queue of turns.queues) if (queue.waiting()) return true;
  return false;
}

/** A step Node schedules with `process.nextTick`. */
export function queueTick(run: Run): void {
  if (!installed() || typeof run !== 'function') enqueueMicrotask(run);
  else turns.queues[0]!.push(run);
}

/** A completion the event loop delivers, some microtasks from now. */
export function queueTurn(run: Run): void {
  if (!installed() || typeof run !== 'function') enqueueMicrotask(run);
  else enqueueMicrotask(() => enterTurn(run));
}

/**
 * What libuv keeps for the end of its poll phase: behind every tick and promise job of the callback
 * that runs, however deep, ahead of immediates and timers. A Node host: behind two rounds of ticks.
 */
export function queuePending(run: Run): void {
  if (installed()) hop(() => enterTurn(run));
  else if (hostTick) enqueueMicrotask(() => hostTick(() => enqueueMicrotask(() => hostTick(run))));
  else enqueueMicrotask(run);
}

function hop(run: Run): void {
  const release = turns.queues[0]!.hold();
  turns.postTask!(
    () => {
      release();
      try {
        run();
      } catch (error) {
        // A task's throw would be a rejection.
        browserGlobals().reportError(error);
      }
    },
    { priority: 'user-blocking' },
  );
}

function afterJobs(run: Run): void {
  turns.postTask!(run, { priority: 'user-blocking' });
}

/** A process' program starts here (`process.cpuUsage()`). */
export function startCpuTime(): void {
  if (installed()) cpuStretch(afterJobs);
}

/** A program is entered: by a turn, or by a promise of the browser's (`fetch`), which opens none. */
export function cpuResumes(): void {
  if (cpuAsked()) cpuStretch(afterJobs);
}

/** Undefined: this realm has no hop, so no turns to sum. */
export function cpuTime(): CpuReading | undefined {
  return installed() ? readCpuTime(afterJobs) : undefined;
}

/** `null`: no turns to sum, as `cpuTime`. */
export function loopTime(): LoopReading | null | undefined {
  return installed() ? readLoopTime(afterJobs) : null;
}

function drain(): void {
  turns.depth++;
  cpuResumes();
  try {
    while (ticksWait()) for (const queue of turns.queues) if (queue.waiting()) queue.drain();
  } finally {
    turns.depth--;
  }
}

/** A tick was queued: it runs when the current turn closes, else once the microtasks are done. */
export function tickQueued(): void {
  if (turns.depth > 0 || turns.hopping) return;
  turns.hopping = true;
  hop(() => {
    turns.hopping = false;
    drain();
  });
}

/** Opens a turn; false inside one, or where the realm has no hop. Pair with `closeTurn`. */
export function openTurn(): boolean {
  if (!installed() || turns.depth > 0) return false;
  turns.depth++;
  cpuResumes();
  return true;
}

const forgetThrow = (): void => {
  turns.threw = false;
};
/** The realm tells an uncaught error: did it leave a turn, not a promise job of the program's own? Asked once each. */
export const turnThrew = (): boolean => {
  const { threw } = turns;
  forgetThrow();
  return threw;
};

/** `returned` false: the callback threw. Node reports that first, the ticks run after its handler. */
export function closeTurn(opened: boolean, returned: boolean): void {
  if (!opened) return;
  turns.depth--;
  if (!returned) {
    turns.threw = true;
    enqueueMicrotask(forgetThrow);
  }
  if (!ticksWait()) return;
  if (returned) drain();
  else tickQueued();
}

/** `run` as a turn that starts now: the caller wants its result. */
export function runTurn<T>(run: () => T): T {
  const opened = openTurn();
  let returned = false;
  try {
    const result = run();
    returned = true;
    return result;
  } finally {
    closeTurn(opened, returned);
  }
}

function runDeferred(): void {
  turns.deferring = false;
  try {
    // Their microtasks queued ticks again: those are ahead of this turn too.
    if (!ticksWait()) runTurn(turns.deferred.shift()!);
  } finally {
    armDeferred();
  }
}

function armDeferred(): void {
  if (turns.deferring || turns.deferred.length === 0) return;
  turns.deferring = true;
  hop(runDeferred);
}

/**
 * True: ticks still wait, which Node ran before this turn, so `again` runs as a turn behind them.
 * `behind`: the caller's previous one waits so, and `again` must not overtake it, even from a turn.
 */
export function turnMustWait(again: Run, behind = false): boolean {
  if (!installed()) return false;
  if (!behind && (turns.depth > 0 || (turns.deferred.length === 0 && !ticksWait()))) return false;
  turns.deferred.push(again);
  armDeferred();
  return true;
}

/** `run` as a turn of the event loop. */
export function enterTurn(run: Run): void {
  if (!turnMustWait(run)) runTurn(run);
}
