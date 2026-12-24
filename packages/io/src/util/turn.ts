/**
 * Node's callback scope (`InternalCallbackScope`, `src/api/callback.cc`) over the turns the event
 * loop enters: when a turn's callback returns its ticks run, before its microtasks. A tick queued
 * by a microtask waits until that queue is empty; a page learns that only from its next task, so
 * the tick queue hops through one `user-blocking` task, which Chromium runs before due timers and
 * posted messages (`pollCallbackQueue` rests on the same).
 * Without `scheduler.postTask` every function here just runs its argument (compat `process.md`).
 */
type Run = () => void;
type PostTask = (run: Run, options: { priority: 'user-blocking' }) => unknown;

export interface TickQueue {
  waiting(): boolean;
  drain(): void;
  /** Queues `run` as `process.nextTick` does, whatever a program put in its place. */
  push(run: Run): void;
  /** A hop is work the event loop waits for. */
  hold(): void;
  release(): void;
}

const { scheduler } = globalThis as { scheduler?: { postTask?: PostTask } };
const postTask = scheduler?.postTask?.bind(scheduler);
let ticks: TickQueue | undefined;
let depth = 0;
let hopping = false;
let deferring = false;
const deferred: Run[] = [];

/** The realm's tick queue. False: this realm has no hop, the queue schedules itself. */
export function installTickQueue(queue: TickQueue): boolean {
  if (postTask === undefined) return false;
  ticks = queue;
  return true;
}

/** A step Node schedules with `process.nextTick`. */
export function queueTick(run: Run): void {
  if (ticks === undefined || typeof run !== 'function') queueMicrotask(run);
  else ticks.push(run);
}

/** A completion the event loop delivers, some microtasks from now. */
export function queueTurn(run: Run): void {
  if (ticks === undefined || typeof run !== 'function') queueMicrotask(run);
  else queueMicrotask(() => enterTurn(run));
}

function hop(run: Run): void {
  ticks!.hold();
  postTask!(
    () => {
      ticks!.release();
      try {
        run();
      } catch (error) {
        // A task's throw would be a rejection.
        reportError(error);
      }
    },
    { priority: 'user-blocking' },
  );
}

function drain(): void {
  depth++;
  try {
    ticks!.drain();
  } finally {
    depth--;
  }
}

/** A tick was queued: it runs when the current turn closes, else once the microtasks are done. */
export function tickQueued(): void {
  if (depth > 0 || hopping) return;
  hopping = true;
  hop(() => {
    hopping = false;
    drain();
  });
}

/** `run` as a turn that starts now: the host's call wants its result. */
export function runTurn<T>(run: () => T): T {
  if (ticks === undefined || depth > 0) return run();
  let result: T;
  depth++;
  try {
    result = run();
  } catch (error) {
    // Node reports the error first; the ticks run after its handler.
    depth--;
    if (ticks.waiting()) tickQueued();
    throw error;
  }
  depth--;
  if (ticks.waiting()) drain();
  return result;
}

function runDeferred(): void {
  deferring = false;
  // Their microtasks queued ticks again: those are ahead of this turn too.
  if (!ticks!.waiting()) {
    const run = deferred.shift()!;
    try {
      runTurn(run);
    } finally {
      defer();
    }
  } else defer();
}

function defer(): void {
  if (deferring || deferred.length === 0) return;
  deferring = true;
  hop(runDeferred);
}

/** `run` as a turn of the event loop: behind the ticks that still wait, which Node ran before it. */
export function enterTurn(run: Run): void {
  if (ticks === undefined || depth > 0 || (deferred.length === 0 && !ticks.waiting())) {
    runTurn(run);
    return;
  }
  deferred.push(run);
  defer();
}

/** A host event's listener as a turn. */
export function turnListener<E>(listener: (event: E) => void): (event: E) => void {
  return (event) => enterTurn(() => listener(event));
}
