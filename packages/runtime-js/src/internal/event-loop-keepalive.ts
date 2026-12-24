/**
 * Event-loop keepalive for run-to-completion child realms
 * ADR-0152. A libuv-style refcount of handles that keep the
 * loop alive (timers/immediates/pending dynamic imports). `awaitDrain` resolves
 * once the count hits zero — the kernel drain seam (ADR-0039) awaits it before
 * reaping, so a child exits on "loop empty" like Node, not at top-level resolve.
 *
 * Loud-fail (no silent stub): a recorded `unhandledrejection` rejects the drain
 * (→ stderr + exit 1: the process's fatal terminal, else the kernel's); a
 * never-draining loop rejects with a self-explanatory cap error rather than
 * hanging the worker forever. The cap is a SAFETY-NET, not a faithfulness
 * feature (Node has no cap) — generous + loud + documented (see ADR + compat
 * matrix).
 */

import { setCompletionProbe } from '@riftydev/io';
import {
  beginNodeProcessNaturalExit,
  isDrainOnlyNodeProcess,
  isRiftyProcessExit,
  nodeFatalReportInstalled,
  readNodeProcessTerminal,
  terminateNodeProcess,
} from '../builtins/process-lifecycle-events.ts';

const PromiseConstructorPrimordial = Promise;
const promiseResolvePrimordial = Promise.resolve;
const promiseThenPrimordial = Promise.prototype.then;
const reflectApplyPrimordial = Reflect.apply;
const mathMaxPrimordial = Math.max;
const mathTruncPrimordial = Math.trunc;

interface KeepaliveState {
  refCount: number;
  rejection: { reason: unknown; origin: NodeEvalTerminalOrigin } | null;
  nodeEvalLifecycle: NodeEvalLifecycleRecord | null;
  nodeEvalDrainOwner: object | null;
  nodeEvalDirectTerminalPending: boolean;
  /** `unhandledrejection` events seen: a handler may leave another (`exitNodeProcessAfterJobs`). */
  rejectionEvents: number;
  /** The loop time when `refCount` last reached 0 (`idle`); +∞: not known, nothing parks. */
  idleSince: number;
  /** The running timer callback's pass time (`enterTimerPass`); +∞ since a non-timer release outside one (`unref`). */
  pass: number | null;
  /** The highest due time a fired timer had: libuv's loop time never goes back below it. */
  floor: number;
  /** The pending drain's caller holds (`DrainOptions.hasRef`); null: no drain judges the loop. */
  holds: (() => boolean) | null;
  /** Due unref'd timers the idle loop did not run (`parkUntilLoopHeld`). */
  parked: (() => void)[];
  readonly hostSetTimeout: typeof globalThis.setTimeout;
  readonly hostNow: () => number;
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

/** The realm at load: `globalThis` is a binding guest code can rebind around a call. */
const realm = globalThis as typeof globalThis & { [KEEPALIVE_STATE]?: KeepaliveState };

/** The realm's one state; created at load, before guest code, and read only from here after. */
function createKeepaliveState(): KeepaliveState {
  if (realm[KEEPALIVE_STATE] === undefined) {
    Object.defineProperty(realm, KEEPALIVE_STATE, {
      value: {
        refCount: 0,
        rejection: null,
        nodeEvalLifecycle: null,
        nodeEvalDrainOwner: null,
        nodeEvalDirectTerminalPending: false,
        rejectionEvents: 0,
        idleSince: Number.POSITIVE_INFINITY,
        pass: null,
        floor: 0,
        holds: null,
        parked: [],
        // awaitDrain MUST use the host timer, not installTimerGlobals' ref-counted
        // wrapper. Store the first bundle's capture on the realm so later
        // node-entry chunks share both the counter and the original timer.
        hostSetTimeout: realm.setTimeout.bind(realm),
        hostNow: performance.now.bind(performance),
      } satisfies KeepaliveState,
      configurable: false,
      enumerable: false,
      writable: false,
    });
  }
  return realm[KEEPALIVE_STATE] as KeepaliveState;
}
// Created later, at a first `ref()`, the slot could be a guest's accessor and its creation ran
// `Object.defineProperty`/`bind` inside post-guest paths (a hold).
const STATE = createKeepaliveState();
const keepaliveState = (): KeepaliveState => STATE;

/** Increment the active-handle count (timer/immediate/import scheduled); a held loop runs parked timers. */
export function ref(): void {
  const state = keepaliveState();
  if (state.refCount++ === 0) runParked(state);
}

/** Each parked timer's own host task: one the process retired or ended meanwhile runs nothing. */
function runParked(state: KeepaliveState): void {
  const parked = state.parked;
  if (parked.length === 0) return;
  state.parked = [];
  for (let i = 0; i < parked.length; i++) state.hostSetTimeout(parked[i]!, 0);
}

/**
 * Decrement the active-handle count: a handle other than a timer or the loader ended (fired, cleared,
 * settled). Floors at 0. Outside a timer's pass it ends in an untimed turn (`untimedTurn`).
 */
export function unref(): void {
  untimedTurn();
  const state = keepaliveState();
  if (state.refCount > 0 && --state.refCount === 0) idle(state);
}

/**
 * Outside a timer's pass, a turn of Node's loop rifty does not time (an immediate, an I/O, pool or
 * task completion, a host promise's reaction, a socket's event): Node's pass after it reads the time
 * after every job the turn queues — nothing parks until the next timer's pass, as on `main`.
 */
function untimedTurn(): void {
  keepaliveState().pass ??= Number.POSITIVE_INFINITY;
}
setCompletionProbe(untimedTurn);

/** A timer's hold ended (fired, cleared, unref'd): the loop is idle from its pass, else the clock. */
export function unrefTimer(): void {
  const state = keepaliveState();
  if (state.refCount > 0 && --state.refCount === 0) idle(state);
}

/** rifty's loader hold (`pending-imports`), no handle of Node's: it revives no parked timer. */
export function loaderHold(hold: boolean): void {
  const state = keepaliveState();
  if (hold) state.refCount++;
  else if (state.refCount > 0 && --state.refCount === 0) idle(state);
}

/**
 * Node checks its loop is alive after a timers pass: a timer callback's own (its loop time); after
 * a turn rifty cannot time (`unref`), +∞; else the clock now.
 */
function idle(state: KeepaliveState): void {
  state.idleSince = state.pass ?? clock(state);
}

/** The host clock in ms, never below a fired timer's due time (a host timer may fire early by it). */
function clock(state: KeepaliveState): number {
  return mathMaxPrimordial(mathTruncPrimordial(state.hostNow()), state.floor);
}

/** libuv's loop time, in ms: a timer callback's pass time at least (`setTimeout` in it counts from there). */
export function loopTime(): number {
  return clock(keepaliveState());
}

/** A timer callback runs (until `leaveTimerPass`): its pass's loop time, at least its due time. */
export function enterTimerPass(due: number): void {
  const state = keepaliveState();
  state.floor = mathMaxPrimordial(state.floor, due);
  state.pass = clock(state);
}

/** A new program on a reused realm: an earlier one's untimed turn is not its own. */
export function forgetHostTurn(): void {
  const state = keepaliveState();
  if (state.pass === Number.POSITIVE_INFINITY) state.pass = null;
}

export function leaveTimerPass(): void {
  keepaliveState().pass = null;
}

/**
 * The loop time of Node's last timers pass, while a drain judges the loop idle (nothing ref'd, no
 * caller hold); else null. An unref'd timer due after it never runs: Node's loop has ended (#935).
 */
export function loopIdleSince(): number | null {
  const state = keepaliveState();
  if (state.holds === null || state.refCount > 0 || state.holds()) return null;
  return state.idleSince;
}

/** An unref'd timer the idle loop did not run: `run` once a handle holds the loop again. */
export function parkUntilLoopHeld(run: () => void): void {
  const { parked } = keepaliveState();
  parked[parked.length] = run;
}

/** Current active-handle count. */
export function activeRefs(): number {
  return keepaliveState().refCount;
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
  state.rejection = null;
  state.nodeEvalLifecycle = null;
  state.nodeEvalDrainOwner = null;
  state.nodeEvalDirectTerminalPending = false;
  state.holds = null;
  state.parked = [];
  state.pass = null;
  state.floor = 0;
  state.idleSince = Number.POSITIVE_INFINITY;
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

/** Generous default cap — a safety-net against a genuine hang/leak, not Node parity. */
export const DEFAULT_DRAIN_CAP_MS = 30_000;

export interface DrainOptions {
  capMs?: number;
  /** Additional caller-owned handles (e.g. listening ports) that keep this realm alive. */
  hasRef?: () => boolean;
  /** Schedule a check on the MACROTASK queue (seam for tests; defaults to setTimeout 0). */
  scheduleMacrotask?: (cb: () => void) => void;
  /** Monotonic clock (seam for tests; defaults to performance.now). */
  now?: () => number;
  /** The program's entry still evaluates: the cap counts from its end (`drainProgramEntry`). */
  entryPending?: () => boolean;
  /** The caller stopped waiting (a resident listens): resolve, whatever the loop still holds. */
  released?: () => boolean;
}

/**
 * Resolve once the event loop has drained (refCount→0), reject on a recorded
 * rejection, with the active process's exit terminal, or once `capMs` elapses
 * without draining.
 *
 * The first check runs on the MACROTASK queue so all pending microtasks (e.g. a
 * detached `import(...).then(run)` chain whose loader reads are microtask-driven)
 * complete before refCount is first sampled — that is what makes the prettier-
 * class detached promise reach `run()` before the realm is reaped.
 *
 * While it waits, an unref'd timer due after the loop went idle parks (`loopIdleSince`, #935): Node's
 * loop has ended by then. Work that holds the loop again (a handle, a caller hold) runs it; so does
 * the drain's settling, for a process that lives on (a resident's server) — an exiting one runs no
 * timer.
 */
export function awaitDrain(opts: DrainOptions = {}): Promise<void> {
  const initialState = keepaliveState();
  if (initialState.nodeEvalDirectTerminalPending) {
    // A direct terminal already owns print + diagnostic/control. Resolving or
    // rejecting here would let a later run-vs-serve drain terminate it twice.
    return new PromiseConstructorPrimordial<void>(() => {});
  }
  const holds = (): boolean => opts.hasRef?.() === true;
  initialState.holds = holds;
  const nodeEvalDrainLease = initialState.nodeEvalLifecycle === null ? null : {};
  if (nodeEvalDrainLease !== null) initialState.nodeEvalDrainOwner = nodeEvalDrainLease;
  const capMs = opts.capMs ?? DEFAULT_DRAIN_CAP_MS;
  const schedule =
    opts.scheduleMacrotask ??
    ((cb: () => void) => {
      keepaliveState().hostSetTimeout(cb, 0);
    });
  const now = opts.now ?? (() => performance.now());
  let start = now();
  return new PromiseConstructorPrimordial<void>((resolveDrain, rejectDrain) => {
    // Settled (drained, a terminal, released to a server): no drain judges the loop. A timer it
    // parked that outlives the process (the realm's own, a server's) goes on.
    const end = (): void => {
      const state = keepaliveState();
      if (state.holds !== holds) return;
      state.holds = null;
      runParked(state);
    };
    const resolve = (): void => {
      end();
      resolveDrain();
    };
    const reject = (reason: unknown): void => {
      end();
      rejectDrain(reason);
    };
    let terminal = false;
    let idleConfirmed = false;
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
        resolve();
        return;
      }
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
              // The isolate's Node report prints a thrown non-Error as itself;
              // main's text elsewhere.
              reject(
                nodeFatalReportInstalled() || projected instanceof Error
                  ? projected
                  : new Error(String(projected)),
              );
            }
          } catch (error) {
            reject(error);
          }
        },
        reject,
      ]);
    };
    const tick = (): void => {
      const state = keepaliveState();
      if (nodeEvalDrainLease !== null && state.nodeEvalDrainOwner !== nodeEvalDrainLease) {
        terminal = true;
        resolve();
        return;
      }
      if (opts.released?.()) {
        terminal = true;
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
      if (state.refCount <= 0 && !opts.hasRef?.()) {
        // ADR-0445 rule 7: Chromium queues `unhandledrejection` as its own task,
        // possibly behind this sample — settle only when the next host task
        // still sees zero refs and no rejection.
        if (idleConfirmed) {
          finish({ kind: 'resolved' });
          return;
        }
        idleConfirmed = true;
        schedule(tick);
        return;
      }
      idleConfirmed = false;
      // A caller hold (a server's port) holds the loop without a handle: its parked timers run.
      runParked(state);
      if (opts.entryPending?.()) start = now();
      if (now() - start > capMs) {
        if (state.nodeEvalDrainOwner === nodeEvalDrainLease) {
          state.nodeEvalDrainOwner = null;
        }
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
 * A kernel child's natural exit. Its parent cuts output, files and status at the exit request, and
 * Node runs every job the `'exit'` listeners queued before it reads `exitCode`: the first host task
 * is behind those jobs, the second behind the `unhandledrejection` one of them left (ADR-0445 rule 7).
 * One that came and was handled may have left another: the wait starts again. Timer, I/O, message,
 * child and signal callbacks pass a gate the exiting process has closed; a task the browser delivers
 * itself (a raw port, `crypto.subtle`) does not (compat ⚠️). Rejects with the exit signal.
 */
export function exitNodeProcessAfterJobs(process: unknown): Promise<never> {
  return new PromiseConstructorPrimordial<never>((_, reject) => {
    beginNodeProcessNaturalExit(process);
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

/** An `unhandledrejection` event reached the realm (`exitNodeProcessAfterJobs` waits past it). */
export function countRejectionEvent(): void {
  keepaliveState().rejectionEvents += 1;
}
