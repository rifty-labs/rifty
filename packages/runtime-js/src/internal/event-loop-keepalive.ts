/**
 * Event-loop keepalive for run-to-completion child realms
 * ADR-0152. A libuv-style refcount of handles that keep the
 * loop alive (timers/immediates/pending dynamic imports). `awaitDrain` resolves
 * once the count hits zero — the kernel drain seam (ADR-0039) awaits it before
 * reaping, so a child exits on "loop empty" like Node, not at top-level resolve.
 *
 * Loud-fail (no silent stub): a recorded `unhandledrejection` rejects the drain
 * (→ stderr + exit 1: the process's fatal terminal, else the kernel's). Given a
 * cap, a never-draining loop rejects with a self-explanatory error: a kernel
 * child's safety-net, not Node's, which has none (see ADR + compat matrix).
 */

import { realmRecord } from '@riftydev/io';
import { enqueueMicrotask, runTurn } from '@riftydev/io/internal';
import {
  beginNodeProcessNaturalExit,
  dispatchUncaughtException,
  emitProcessBeforeExit,
  hearNodeProcessEnd,
  isDrainOnlyNodeProcess,
  isRiftyProcessExit,
  readNodeProcessTerminal,
  terminateFatal,
  terminateNodeProcess,
} from '../builtins/process-lifecycle-events.ts';
import { DrainedLoop } from './drained-loop.ts';
import { callNoting } from './throw-place.ts';

/** The machine's: a program may put a clock of its own over `performance`'s later. */
const hostNow = performance.now.bind(performance);
const PromiseConstructorPrimordial = Promise;
const promiseResolvePrimordial = Promise.resolve;
const promiseThenPrimordial = Promise.prototype.then;
const reflectApplyPrimordial = Reflect.apply;

interface KeepaliveState {
  refCount: number;
  /** Times it came down to 0: no hold taken before that stands now. */
  emptied: number;
  /** The same, by Node's name for what holds. */
  holds: Record<string, number>;
  /** Ticks (or a turn behind them) waiting for their hop (`holdForHop`). */
  tickHops: number;
  onHopsDone: (() => void)[];
  loop: DrainedLoop | null;
  rejection: { reason: unknown; origin: NodeEvalTerminalOrigin } | null;
  nodeEvalLifecycle: NodeEvalLifecycleRecord | null;
  nodeEvalDrainOwner: object | null;
  nodeEvalDirectTerminalPending: boolean;
  /** `unhandledrejection` events seen: a handler may leave another (`exitNodeProcessAfterJobs`). */
  rejectionEvents: number;
  readonly hostSetTimeout: typeof globalThis.setTimeout;
}

export interface NodeEvalDrainLifecycle {
  beforeExit(): void | Promise<void>;
  projectUnhandled(reason: unknown, origin: NodeEvalUnhandledOrigin): unknown;
  terminateUnhandled(reason: unknown, origin: NodeEvalTerminationOrigin): unknown;
}

export type NodeEvalUnhandledOrigin = 'rejection' | 'uncaught-error';
export type NodeEvalTerminationOrigin = NodeEvalUnhandledOrigin | 'lifecycle-failure';
type NodeEvalTerminalOrigin = NodeEvalUnhandledOrigin | 'explicit-exit';

interface NodeEvalLifecycleRecord {
  readonly lifecycle: NodeEvalDrainLifecycle;
  flush: Promise<void> | null;
  terminalClaimed: boolean;
  pendingTerminal: NodeEvalPendingTerminal | null;
}

type NodeEvalPendingTerminal =
  | {
      readonly kind: 'explicit-exit';
      readonly reason: unknown;
      readonly onFlushed: () => unknown;
    }
  | {
      readonly kind: 'unhandled';
      readonly reason: unknown;
      readonly origin: NodeEvalUnhandledOrigin;
    };

const KEEPALIVE_STATE = Symbol.for('rifty.runtime-js.event-loop-keepalive.v1');

const record = realmRecord as { [KEEPALIVE_STATE]?: KeepaliveState };

/** The realm's one state; created at load, before guest code, and read only from here after. */
function createKeepaliveState(): KeepaliveState {
  if (record[KEEPALIVE_STATE] === undefined) {
    Object.defineProperty(record, KEEPALIVE_STATE, {
      value: {
        refCount: 0,
        emptied: 0,
        holds: {},
        tickHops: 0,
        onHopsDone: [],
        loop: null,
        rejection: null,
        nodeEvalLifecycle: null,
        nodeEvalDrainOwner: null,
        nodeEvalDirectTerminalPending: false,
        rejectionEvents: 0,
        // awaitDrain MUST use the host timer, not installTimerGlobals' ref-counted
        // wrapper. Store the first bundle's capture on the realm so later
        // node-entry chunks share both the counter and the original timer.
        hostSetTimeout: globalThis.setTimeout.bind(globalThis),
      } satisfies KeepaliveState,
      configurable: false,
      enumerable: false,
      writable: false,
    });
  }
  return record[KEEPALIVE_STATE] as KeepaliveState;
}
// Created later, at a first `ref()`, the slot could be a guest's accessor and its creation ran
// `Object.defineProperty`/`bind` inside post-guest paths (a hold).
const STATE = createKeepaliveState();
const keepaliveState = (): KeepaliveState => STATE;

/** What came to the process from outside (a signal): its loop reads it, or ends without. */
export function readByLoop(run: () => void, kept = run): void {
  const { loop } = keepaliveState();
  if (loop === null) run();
  else loop.read(run, kept);
}

/** Increment the active-handle count (timer/immediate/import scheduled). `kind`: as `process.getActiveResourcesInfo()` names it; none for what Node's list leaves out. */
export function ref(kind?: string): void {
  const state = keepaliveState();
  state.refCount += 1;
  if (kind !== undefined) name(kind, 1);
}

/** One more, or less, of `kind`, which something else holds the loop for. */
export function name(kind: string, by: 1 | -1): void {
  const { holds } = keepaliveState();
  const held = (holds[kind] ?? 0) + by; // no `Math.max`: every timer comes here, and a program may replace it
  holds[kind] = held < 0 ? 0 : held;
}

/** Decrement the active-handle count (handle fired/cleared/settled). Floors at 0. */
export function unref(kind?: string): void {
  const state = keepaliveState();
  if (state.refCount > 0 && --state.refCount === 0) state.emptied += 1;
  if (kind !== undefined) name(kind, -1);
}

/** Active handles by kind. */
export const loopHolds = (): Readonly<Record<string, number>> => keepaliveState().holds;

/** Ticks (or a turn behind them) wait for their hop: the drain waits, the loop is not held. */
export function holdForHop(): () => void {
  const state = keepaliveState();
  state.tickHops++;
  return () => {
    if (--state.tickHops > 0) return;
    const done = state.onHopsDone;
    state.onHopsDone = [];
    for (const run of done) run();
  };
}

/** Current active-handle count. */
export function activeRefs(): number {
  return keepaliveState().refCount + keepaliveState().tickHops;
}

/** An `unhandledrejection` came, handled or not (`exitNodeProcessAfterJobs`). */
export function countRejectionEvent(): void {
  keepaliveState().rejectionEvents += 1;
}

/** Record the first unhandled rejection so `awaitDrain` surfaces it loudly. */
export function recordRejection(
  reason: unknown,
  origin: NodeEvalUnhandledOrigin = 'rejection',
): void {
  if (beginNodeEvalUnhandled(reason, origin)) return;
  const state = keepaliveState();
  if (currentRejection(state) === null) state.rejection = { reason, origin };
}

/** A serialized invocation reports this failure once; live handles and eval lifecycle remain. */
export function takeUnhandledRejection(): { readonly reason: unknown } | null {
  const state = keepaliveState();
  const rejection = currentRejection(state);
  state.rejection = null;
  return rejection;
}

/**
 * The recorded rejection, unless it is an exit signal reported as a rejection
 * that is not this invocation's terminal: a reused process (no-COI) may record
 * an earlier invocation's late exit-signal rejection before it is reset; it is
 * dropped. An eval-owned explicit exit is never stale.
 */
function currentRejection(state: KeepaliveState): KeepaliveState['rejection'] {
  const rejection = state.rejection;
  if (
    rejection !== null &&
    rejection.origin !== 'explicit-exit' &&
    isRiftyProcessExit(rejection.reason) &&
    readNodeProcessTerminal() !== rejection.reason
  ) {
    state.rejection = null;
    return null;
  }
  return rejection;
}

/** Install the one eval invocation's deferred print/error work into the existing drain. */
export function registerNodeEvalDrainLifecycle(lifecycle: NodeEvalDrainLifecycle): void {
  const state = keepaliveState();
  if (state.nodeEvalLifecycle !== null) {
    throw new Error('node eval drain lifecycle is already registered');
  }
  state.nodeEvalLifecycle = {
    lifecycle,
    flush: null,
    terminalClaimed: false,
    pendingTerminal: null,
  };
}

function flushNodeEvalDrainLifecycle(record: NodeEvalLifecycleRecord): Promise<void> {
  startNodeEvalFlush(record);
  const flush = record.flush as Promise<void>;
  const clear = (): void => {
    const state = keepaliveState();
    if (state.nodeEvalLifecycle === record) state.nodeEvalLifecycle = null;
  };
  // Keep the terminal claim through asynchronous printing, until its consumer owns the result.
  void reflectApplyPrimordial(promiseThenPrimordial, flush, [clear, clear]);
  return flush;
}

/** Starts `record.flush` once; true = `beforeExit` returned at once with nothing left to flush. */
function startNodeEvalFlush(record: NodeEvalLifecycleRecord): boolean {
  if (record.flush !== null) return false;
  let resolveFlush!: () => void;
  let rejectFlush!: (reason: unknown) => void;
  record.flush = new PromiseConstructorPrimordial<void>((resolve, reject) => {
    resolveFlush = resolve;
    rejectFlush = reject;
  });
  let beforeExit: void | Promise<void>;
  try {
    beforeExit = record.lifecycle.beforeExit();
  } catch (error) {
    rejectFlush(error);
    return false;
  }
  if (beforeExit === undefined) {
    resolveFlush();
    return true;
  }
  let settled: Promise<void>;
  try {
    settled = reflectApplyPrimordial(promiseResolvePrimordial, PromiseConstructorPrimordial, [
      beforeExit,
    ]) as Promise<void>;
  } catch (error) {
    rejectFlush(error);
    return false;
  }
  void reflectApplyPrimordial(promiseThenPrimordial, settled, [resolveFlush, rejectFlush]);
  return false;
}

/**
 * Own a post-evaluation `process.exit`: the active drain flushes + rejects with
 * the exit sentinel, while a served/no-drain eval flushes before its caller
 * sends the physical exit control. `direct` (a Worker the kernel ends on that
 * control): a flush done at once sends it now, inside `exit()`, as Node's.
 */
export function beginNodeEvalExplicitExit(
  reason: unknown,
  onFlushed: () => unknown,
  direct = false,
): boolean {
  const state = keepaliveState();
  const record = state.nodeEvalLifecycle;
  if (record === null) return false;
  if (record.terminalClaimed) return true;
  record.terminalClaimed = true;
  const pending = { kind: 'explicit-exit', reason, onFlushed } satisfies NodeEvalPendingTerminal;
  record.pendingTerminal = pending;
  state.rejection = { reason, origin: 'explicit-exit' };
  if (direct) {
    if (startNodeEvalFlush(record)) {
      if (state.nodeEvalLifecycle === record) state.nodeEvalLifecycle = null;
      state.nodeEvalDirectTerminalPending = true;
      settleNodeEvalExplicitExit(state, record, pending);
      return true;
    }
    // A failed or asynchronous print still belongs to the drain (or its serve handoff).
    // Observe rejection now, before the next task takes the very same promise.
    if (state.nodeEvalDrainOwner !== null) {
      void reflectApplyPrimordial(promiseThenPrimordial, record.flush, [undefined, () => {}]);
    }
  }
  if (state.nodeEvalDrainOwner !== null) return true;
  completeNodeEvalTerminalWithoutDrain(state, record, pending);
  return true;
}

function completeNodeEvalTerminalWithoutDrain(
  state: KeepaliveState,
  record: NodeEvalLifecycleRecord,
  pending: NodeEvalPendingTerminal,
): void {
  // No control port (an in-process host) = no physical direct terminal: the
  // claim stays pending, and the drain the host opens next settles with it.
  if (state.nodeEvalDirectTerminalPending || isDrainOnlyNodeProcess()) return;
  state.nodeEvalDirectTerminalPending = true;
  const flush = flushNodeEvalDrainLifecycle(record);
  void reflectApplyPrimordial(promiseThenPrimordial, flush, [
    () => {
      if (pending.kind === 'explicit-exit') {
        settleNodeEvalExplicitExit(state, record, pending);
        return;
      }
      terminateNodeEvalWithoutDrain(state, record, pending.reason, pending.origin);
    },
    (error: unknown) => terminateNodeEvalWithoutDrain(state, record, error, 'lifecycle-failure'),
  ]);
}

function settleNodeEvalExplicitExit(
  state: KeepaliveState,
  record: NodeEvalLifecycleRecord,
  pending: Extract<NodeEvalPendingTerminal, { readonly kind: 'explicit-exit' }>,
): void {
  try {
    const terminal = pending.onFlushed();
    if (!isRiftyProcessExit(terminal)) {
      throw new Error('node eval explicit exit callback did not terminate the process');
    }
    state.rejection = { reason: terminal, origin: 'explicit-exit' };
  } catch (error) {
    terminateNodeEvalWithoutDrain(state, record, error, 'lifecycle-failure');
  }
}

function throwOutsideLifecycle(error: unknown): void {
  keepaliveState().hostSetTimeout(() => {
    throw error;
  }, 0);
}

function terminateNodeEvalWithoutDrain(
  state: KeepaliveState,
  record: NodeEvalLifecycleRecord,
  reason: unknown,
  origin: NodeEvalTerminationOrigin,
): void {
  let projected: unknown;
  try {
    projected =
      origin === 'lifecycle-failure' ? reason : record.lifecycle.projectUnhandled(reason, origin);
  } catch (error) {
    terminateNodeEvalWithoutDrain(state, record, error, 'lifecycle-failure');
    return;
  }
  try {
    const terminal = record.lifecycle.terminateUnhandled(projected, origin);
    if (!isRiftyProcessExit(terminal)) {
      throw new Error('node eval lifecycle terminator did not terminate the process');
    }
    state.rejection = { reason: terminal, origin: 'explicit-exit' };
  } catch (error) {
    if (origin !== 'lifecycle-failure') {
      terminateNodeEvalWithoutDrain(state, record, error, 'lifecycle-failure');
      return;
    }
    throwOutsideLifecycle(error);
  }
}

/** Claim the first post-evaluation error/rejection and flush before it terminates. */
export function beginNodeEvalUnhandled(reason: unknown, origin: NodeEvalUnhandledOrigin): boolean {
  const state = keepaliveState();
  const record = state.nodeEvalLifecycle;
  if (record === null || isRiftyProcessExit(reason)) return false;
  if (record.terminalClaimed) return true;
  record.terminalClaimed = true;
  const pending = { kind: 'unhandled', reason, origin } satisfies NodeEvalPendingTerminal;
  record.pendingTerminal = pending;
  state.rejection = { reason, origin };
  if (state.nodeEvalDrainOwner !== null) return true;
  completeNodeEvalTerminalWithoutDrain(state, record, pending);
  return true;
}

/** Test-only: reset module state between cases. */
export function resetKeepalive(): void {
  const state = keepaliveState();
  state.refCount = 0;
  state.holds = {};
  state.rejection = null;
  state.nodeEvalLifecycle = null;
  state.nodeEvalDrainOwner = null;
  state.nodeEvalDirectTerminalPending = false;
}

/**
 * Release a pending eval drain after a listened port wins the run-vs-serve
 * decision. The drain's identity check makes its later queued tick inert; the
 * live lifecycle remains registered for a served terminal to flush exactly once.
 */
export function releaseNodeEvalDrainOwnership(): void {
  const state = keepaliveState();
  if (state.nodeEvalDrainOwner === null) return;
  state.nodeEvalDrainOwner = null;
  const record = state.nodeEvalLifecycle;
  if (record?.pendingTerminal !== null && record?.pendingTerminal !== undefined) {
    completeNodeEvalTerminalWithoutDrain(state, record, record.pendingTerminal);
  }
}

export interface DrainOptions {
  /**
   * Rejects a loop held this long without a moment it was held by nothing: a hang or a leaked
   * handle, not a program whose awaits follow each other. Absent: none, as in Node.
   */
  capMs?: number;
  /** Additional caller-owned handles (e.g. listening ports) that keep this realm alive. */
  hasRef?: () => boolean;
  /** Schedule a check on the MACROTASK queue (seam for tests; defaults to setTimeout 0). */
  scheduleMacrotask?: (cb: () => void) => void;
  /** Monotonic clock (seam for tests; defaults to the machine's). */
  now?: () => number;
  /** The program's entry still evaluates: the cap counts from its end (`drainProgramEntry`). */
  entryPending?: () => boolean;
  /** The caller stopped waiting (a resident listens): resolve, whatever the loop still holds. */
  released?: () => boolean;
  /** The launcher drains the same loop after this: that one emits `'beforeExit'`. */
  followed?: true;
}

/** Microtask turns a `'beforeExit'` listener's promises and ticks get to start work in. */
const BEFORE_EXIT_TURNS = 64;

/**
 * `'beforeExit'` on a drained loop; false = nothing heard it, so the process ends. `alive` is called
 * if the loop is `held` once the listeners and their microtasks ran, as Node's `uv_loop_alive`: the
 * event is due again when that is done.
 */
function beforeExitTurn(held: () => boolean, alive: () => void): boolean {
  const heard = runTurn(() => {
    try {
      return emitProcessBeforeExit();
    } catch (error) {
      enqueueMicrotask(() => {
        throw error;
      });
      alive(); // Node's handled uncaught error holds the loop for one turn
      return undefined;
    }
  });
  if (heard !== true) return heard === undefined;
  afterBeforeExitTurns(() => {
    if (held()) alive();
  });
  return true;
}

/** `done` once a `'beforeExit'` listener's microtasks and ticks ran: where Node reads `uv_loop_alive`. */
export function afterBeforeExitTurns(done: () => void): void {
  let turns = BEFORE_EXIT_TURNS;
  const sample = (): void => {
    if (turns-- > 0) enqueueMicrotask(sample);
    else if (keepaliveState().tickHops > 0) {
      keepaliveState().onHopsDone.push(() => {
        turns = BEFORE_EXIT_TURNS;
        sample();
      });
    } else done();
  };
  sample();
}

/**
 * Resolve once the event loop has drained (refCount→0, `'beforeExit'` emitted), reject on a recorded
 * rejection, with the active process's exit terminal, or at a given `capMs`.
 *
 * The first check runs on the MACROTASK queue so all pending microtasks (e.g. a
 * detached `import(...).then(run)` chain whose loader reads are microtask-driven)
 * complete before refCount is first sampled — that is what makes the prettier-
 * class detached promise reach `run()` before the realm is reaped.
 */
export function awaitDrain(opts: DrainOptions = {}): Promise<void> {
  const initialState = keepaliveState();
  if (initialState.nodeEvalDirectTerminalPending) {
    // A direct terminal already owns print + diagnostic/control. Resolving or
    // rejecting here would let a later run-vs-serve drain terminate it twice.
    return new PromiseConstructorPrimordial<void>(() => {});
  }
  const nodeEvalDrainLease = initialState.nodeEvalLifecycle === null ? null : {};
  if (nodeEvalDrainLease !== null) initialState.nodeEvalDrainOwner = nodeEvalDrainLease;
  const { capMs } = opts;
  const schedule =
    opts.scheduleMacrotask ??
    ((cb: () => void) => {
      keepaliveState().hostSetTimeout(cb, 0);
    });
  const now = opts.now ?? hostNow;
  let start = now();
  let { emptied } = initialState;
  return new PromiseConstructorPrimordial<void>((resolve, reject) => {
    let terminal = false;
    let idleConfirmed = false;
    let beforeExitDue = true;
    const finish = (
      outcome:
        | { readonly kind: 'resolved' }
        | {
            readonly kind: 'rejected';
            readonly reason: unknown;
            readonly origin: NodeEvalTerminalOrigin;
          },
    ): void => {
      if (terminal) return;
      terminal = true;
      const state = keepaliveState();
      if (nodeEvalDrainLease !== null && state.nodeEvalDrainOwner !== nodeEvalDrainLease) {
        loop.release();
        resolve();
        return;
      }
      loop.end();
      if (state.nodeEvalDrainOwner === nodeEvalDrainLease) {
        state.nodeEvalDrainOwner = null;
      }
      const record = state.nodeEvalLifecycle;
      if (record !== null) record.terminalClaimed = true;
      const lifecycle = record?.lifecycle;
      const beforeExit = record === null ? undefined : flushNodeEvalDrainLifecycle(record);
      const settled = reflectApplyPrimordial(
        promiseResolvePrimordial,
        PromiseConstructorPrimordial,
        [beforeExit],
      ) as Promise<void>;
      void reflectApplyPrimordial(promiseThenPrimordial, settled, [
        () => {
          try {
            if (outcome.kind === 'resolved') resolve();
            else {
              const projected =
                outcome.origin === 'explicit-exit'
                  ? outcome.reason
                  : (lifecycle?.projectUnhandled(outcome.reason, outcome.origin) ?? outcome.reason);
              reject(
                isRiftyProcessExit(projected)
                  ? projected
                  : (terminateFatal(projected) ?? projected),
              );
            }
          } catch (error) {
            reject(error);
          }
        },
        reject,
      ]);
    };
    const held = (): boolean => keepaliveState().refCount > 0 || opts.hasRef?.() === true;
    const loop = new DrainedLoop(initialState, held, schedule);
    const tick = (): void => {
      const state = keepaliveState();
      const taken = nodeEvalDrainLease !== null && state.nodeEvalDrainOwner !== nodeEvalDrainLease;
      if (taken || opts.released?.()) {
        terminal = true;
        loop.release();
        resolve();
        return;
      }
      const rejection = currentRejection(state);
      if (rejection !== null) {
        finish({ kind: 'rejected', reason: rejection.reason, origin: rejection.origin });
        return;
      }
      // ADR-0445: the process's first terminal ends its loop in-realm, as the
      // control port ends a kernel child; no later task runs as that process.
      const exited = readNodeProcessTerminal();
      if (exited !== null) {
        finish({ kind: 'rejected', reason: exited, origin: 'explicit-exit' });
        return;
      }
      if (state.tickHops === 0 && !held()) {
        // ADR-0445 rule 7: Chromium queues `unhandledrejection` as its own task,
        // possibly behind this sample — settle only when the next host task
        // still sees zero refs and no rejection.
        if (idleConfirmed) {
          idleConfirmed = false;
          if (beforeExitDue && !opts.followed) {
            beforeExitDue = false;
            const alive = (): void => {
              beforeExitDue = true;
              // Ahead of the work the listener started, which may end before the next tick sees it.
              loop.goOn(enqueueMicrotask);
            };
            if (beforeExitTurn(held, alive)) {
              schedule(tick);
              return;
            }
          }
          finish({ kind: 'resolved' });
          return;
        }
        idleConfirmed = true;
        schedule(tick);
        return;
      }
      idleConfirmed = false;
      if (held()) {
        beforeExitDue = true;
        loop.goOn();
      }
      if (state.emptied !== emptied || opts.entryPending?.()) {
        emptied = state.emptied;
        start = now();
      }
      if (capMs !== undefined && now() - start > capMs) {
        if (state.nodeEvalDrainOwner === nodeEvalDrainLease) {
          state.nodeEvalDrainOwner = null;
        }
        loop.end();
        reject(
          new Error(
            `child realm exceeded keepalive drain cap (${capMs}ms) — suspected hang or leaked handle (${state.refCount} active ref(s))`,
          ),
        );
        return;
      }
      schedule(tick);
    };
    schedule(tick);
  });
}

/**
 * A program entry's loop (ADR-0594): the drain runs from launch and the entry's
 * evaluation is no handle (Node's import job holds the loop only through the work it
 * starts). Resolves once drained — the entry settled, or stalled: its natural exit
 * reports that — and rejects with the entry's error, else the drain's.
 */
export function drainProgramEntry(entry: Promise<void>, opts: DrainOptions = {}): Promise<void> {
  let pending = true;
  return new PromiseConstructorPrimordial<void>((resolve, reject) => {
    // Guest code ran inside `entry`'s launch: no lookup on a promise it can reach.
    void reflectApplyPrimordial(promiseThenPrimordial, entry, [
      () => {
        pending = false;
      },
      (error: unknown) => {
        pending = false;
        reject(error);
      },
    ]);
    const drained = awaitDrain({ ...opts, entryPending: () => pending });
    void reflectApplyPrimordial(promiseThenPrimordial, drained, [resolve, reject]);
  });
}

/**
 * `ended`: `process` has ended; its entry's evaluation, still unsettled, may never settle.
 * A host task after it: an entry the end came from has settled.
 */
export function onNodeProcessEnd(process: unknown, ended: () => void): void {
  const { hostSetTimeout } = keepaliveState();
  hearNodeProcessEnd(process, () => void hostSetTimeout(ended, 0));
}

/**
 * A kernel child's natural exit. Its parent cuts output, files and status at the exit request, and
 * Node runs every job the `'exit'` listeners queued before it reads `exitCode`: the first host task
 * is behind those jobs, the second behind the `unhandledrejection` one of them left (ADR-0445 rule 7).
 * One that came and was handled may have left another: the wait starts again. Timer, I/O, message,
 * child and signal callbacks pass a gate the exiting process has closed; a task the browser delivers
 * itself (a raw port, `crypto.subtle`) does not (compat ⚠️). Rejects with the exit signal.
 */
export function exitNodeProcessAfterJobs(process: unknown): Promise<never> {
  return new PromiseConstructorPrimordial<never>((_, reject) => {
    try {
      callNoting(beginNodeProcessNaturalExit, undefined, process);
    } catch (error) {
      // Node: an uncaught error. One a listener took leaves the exit to go on.
      const outcome = dispatchUncaughtException(error, 'uncaughtException', process);
      if (outcome.kind === 'exited') return reject(outcome.signal);
      if (outcome.kind !== 'handled') return reject(terminateFatal(error, process) ?? error);
    }
    const state = keepaliveState();
    const { hostSetTimeout } = state;
    const endAfterJobs = (): void => {
      const seen = state.rejectionEvents;
      const end = (): void => {
        if (state.rejectionEvents !== seen) {
          endAfterJobs();
          return;
        }
        try {
          terminateNodeProcess(process, 0);
        } catch (signal) {
          reject(signal);
        }
      };
      hostSetTimeout(() => hostSetTimeout(end, 0), 0);
    };
    endAfterJobs();
  });
}
