/// <reference lib="webworker" />
/**
 * ADR-0358 — bounded per-path parallel OPFS write-through drain. Internal
 * lane scheduler of `OpfsFsSync`, the SINGLE OPFS write-through owner; this
 * module is that owner's mechanism, never a second write-through owner.
 *
 * Contract (replacement pins in opfs-sync.test.ts):
 * - At most {@link MAX_ACTIVE_PERSIST_LANES} ops ACTIVE at once; admission is
 *   FIFO among ready ops. Unrelated ops drain in parallel.
 * - Op B waits for every earlier PENDING op A it relates to: A registered on
 *   any prefix of one of B's scope paths (same-path order + ancestor-chain
 *   gating); A last-registered in B's immediate parent dir, root excluded
 *   (sibling link — per-directory enqueue order, main's trace, which the
 *   row-f differential pins bind); for structural B (rm/rename) any A
 *   registered strictly under one of B's scope subtrees (subtree fences: no
 *   overtake, no straddle); and for a create-chain B (mkdir/rename —
 *   `{ create: true }` can RE-create a chain dir a foreign realm removed) the
 *   last A registered inside each dir on B's chain. Unrelated paths — in
 *   particular root-level siblings — drain in parallel. The full cross-realm
 *   class stays owned by `vfs/opfs-sync-cross-realm-mirror-coherence`. B
 *   starts only after all its deps REALLY settle (success or failure), never
 *   on a reporting release.
 * - Per-lane watchdog: the report bound starts at ADMISSION — capacity/fence
 *   queue wait is not I/O time. A timed-out op keeps its lane and its fences
 *   (the browser op cannot be cancelled); only its reporting is released, and
 *   its transitively-fenced QUEUED dependents get bounded blocked reporting
 *   so flush() stays bounded. Full-wedge saturation is bounded too: while a
 *   TIMED-OUT holder occupies a lane and every lane is held, capacity-starved
 *   READY ops (no fence, no lane, no watchdog of their own) get the same
 *   bounded blocked reporting — healed on later success. Healthy saturation
 *   (no holder timed out) never blocked-reports a queued op.
 * - Drain-scoped dir-handle cache: cleared when the drain goes idle and on
 *   every structural REGISTRATION; generation-guarded so an in-flight walk
 *   never re-inserts a pre-clear handle.
 * - Flush progress observers (ADR-0359): events-out only, never a scheduling
 *   input. `total` is fixed at registration = |pending| (the reporting-barrier
 *   watermark universe); `persisted` counts watermark ops settled
 *   SUCCESSFULLY — failure-settles and timed-out (watchdog-released) ops never
 *   advance it, so an unclean drain never mints `persisted === total`. One
 *   snapshot per settle: an op, or a whole replica batch.
 * - Replica batches are spaced (ADR-0643): an idle drain admits the ready ops
 *   on main's microtask, unless a batch was admitted less than
 *   {@link REPLICA_GATHER_MS} ago — then when that much has passed since it;
 *   at once when they reach {@link REPLICA_GATHER_MAX_OPS} ops or
 *   {@link REPLICA_GATHER_MAX_BYTES} capture bytes, and at once on every
 *   barrier (reporting, settled, `afterMutations`) for the ops before it. A
 *   commit in flight still holds the next batch until it settles. Under a
 *   {@link OpfsDrainScheduler.hold} only a barrier admits; its end is one. A
 *   sync request ({@link OpfsDrainScheduler.requestSync}, ADR-0682) is no
 *   barrier: under a hold the ops before it go at the spacing. After `k`
 *   commits refused in a row the next spaced one waits min(100 · 2^k,
 *   {@link REPLICA_REFUSED_MAX_MS}) ms from the last; a landing resets it.
 */

import { DrainDirHandleCache } from './opfs-drain-dir-handles.ts';
import { dirnameNormalized } from './path.ts';

export type PersistOperationKind = 'write' | 'mkdir' | 'rm' | 'rename';

export interface PersistOperation {
  readonly paths: readonly string[];
  readonly op: PersistOperationKind;
  readonly sequence: number;
}

/** One REAL progress snapshot of an observed flush watermark (ADR-0359). */
export interface FlushProgressSnapshot {
  readonly persisted: number;
  readonly total: number;
}

interface WatermarkProgressObserver {
  /** Sequences still unsettled from the registration-time pending universe. */
  readonly watermark: Set<number>;
  readonly total: number;
  persisted: number;
  readonly onProgress: (snapshot: FlushProgressSnapshot) => void;
}

export interface DrainSchedulerHooks {
  /** Replica batches: file bytes the next capture copies for `path` (0 for none). */
  bytesOf?(path: string): number;
  /** Record its ledger failure: an active op crossed the report bound, or a queued
   * one is transitively fenced behind a timed-out op, or capacity-starved while a
   * timed-out holder wedges a full lane window (then released). */
  onTimeout(operation: PersistOperation, error: Error): void;
  /** A failure-settle, at the bottom of the stack: record it unless its task or batch did (E07). */
  onFailure?(operations: readonly PersistOperation[], error: unknown): void;
}

/** Reporting bound for one ACTIVE OPFS side effect. Starts at lane admission
 * — capacity/fence queue wait is not I/O time (ADR-0358). Only `flush()`
 * reporting is released on timeout so durability callers fail loudly instead
 * of hanging; the operation itself keeps its lane and fences. */
export const PERSIST_OPERATION_REPORT_TIMEOUT_MS = 30_000;

/** Replica: the least time between two batch admissions, barriers and caps aside (ADR-0643). */
const REPLICA_GATHER_MS = 100;
/** Replica: the most a run of refused commits spaces the next spaced one from the last (ADR-0682 §4). */
const REPLICA_REFUSED_MAX_MS = 3200;
/** Replica: a gather of this many ops is admitted at once (ADR-0643). */
const REPLICA_GATHER_MAX_OPS = 4096;
/** Replica: a gather whose capture copies this many file bytes is admitted at once (ADR-0643). */
const REPLICA_GATHER_MAX_BYTES = 16 * 1024 * 1024;

/** The clock a replica drain reads and arms: its gather deadline and batch watchdog (ADR-0643). */
export interface DrainTimers {
  readonly now: () => number;
  readonly setTimeout: (run: () => void, ms: number) => ReturnType<typeof globalThis.setTimeout>;
  readonly clearTimeout: (id: ReturnType<typeof globalThis.setTimeout>) => void;
}

/**
 * The realm's own clock, taken when this module loads — before any runtime installs Node's, in
 * whichever order it later opens storage (ADR-0643): a guest's timers hold its event loop open, die
 * with its invocation scope (no-COI) and drop callbacks once its process exits (runtime Worker); a
 * guest may replace `performance` (fake timers).
 */
const REALM_TIMERS: DrainTimers = {
  now: performance.now.bind(performance),
  setTimeout: globalThis.setTimeout.bind(globalThis),
  clearTimeout: globalThis.clearTimeout.bind(globalThis),
};
const queueMicrotask = globalThis.queueMicrotask.bind(globalThis);

/** Measured saturation of the per-origin OPFS backend (ADR-0358 Context). */
const MAX_ACTIVE_PERSIST_LANES = 16;

interface ScheduledOp {
  readonly operation: PersistOperation;
  readonly structural: boolean;
  readonly run: ((operation: PersistOperation) => Promise<void>) | null;
  phase: 'queued' | 'active';
  timedOut: boolean;
  /** While QUEUED: the timed-out op this one was blocked-reported behind. */
  blockedBehind: PersistOperation | null;
  pendingDeps: number;
  readonly dependents: Set<ScheduledOp>;
  reporting: Promise<void>;
  reportingSettled: boolean;
  settleReporting: () => void;
  readonly settled: Promise<
    { readonly ok: true } | { readonly ok: false; readonly error: unknown }
  >;
  readonly settleOp: (
    result: { readonly ok: true } | { readonly ok: false; readonly error: unknown },
  ) => void;
}

/** A promise and its resolve; an executor's throw (end of the stack, E07) would reject it unseen. */
function deferred<T>() {
  let resolve: ((value: T | PromiseLike<T>) => void) | undefined;
  let reject: ((error: unknown) => void) | undefined;
  const promise = new Promise<T>((settle, fail) => {
    resolve = settle;
    reject = fail;
  });
  if (resolve && reject) return { promise, resolve, reject };
  promise.catch(() => {}); // its rejection is this throw
  throw new RangeError('Maximum call stack size exceeded');
}

/** Settles `finish` with the outcome of `start`'s call. Its handlers go on before the commit; after it
 * only a resolve or a reject of a promise that has them: a handler put on a rejected promise on the
 * program's stack wakes the host's hook there, which can throw at its end (E07) — `finish` never runs
 * and the rejection has no owner. A rejected outcome is adopted from a microtask. */
function launcher(finish: (succeeded: boolean, error?: unknown) => void) {
  const { promise, resolve, reject } = deferred<void>();
  promise.then(
    () => finish(true),
    (error) => finish(false, error),
  );
  return { resolve, reject };
}

function resetReporting(op: ScheduledOp): void {
  const { promise, resolve } = deferred<void>();
  op.reportingSettled = false;
  op.reporting = promise;
  op.settleReporting = () => {
    if (op.reportingSettled) return;
    op.reportingSettled = true;
    resolve();
  };
}

/** Stack the built-ins a commit calls after it need (they check the stack too, E07): a commit starts
 * past {@link room}, so a throw at the end of the stack comes before its first store. Argument slots,
 * pushed by the call itself: no tier folds them away, as it could a pure recursion. */
const COMMIT_ROOM = new Array<number>(256).fill(0);
const room = (slots: readonly number[]) => Reflect.apply(Math.max, undefined, slots);

/** Yields '/a', '/a/b', … up to and including `path` itself ('/' yields '/'). */
function* pathPrefixes(path: string): Generator<string> {
  if (path === '/') {
    yield '/';
    return;
  }
  let index = 0;
  for (;;) {
    const next = path.indexOf('/', index + 1);
    if (next === -1) {
      yield path;
      return;
    }
    yield path.slice(0, next);
    index = next;
  }
}

export class OpfsDrainScheduler {
  /** The latest queued op's; read-only outside (a plain field: a read is no call, E07). */
  sequence = 0;
  private activeCount = 0;
  /** Unsettled ops keyed by sequence — the flush/fence watermark universe. */
  private readonly pending = new Map<number, ScheduledOp>();
  /** Last PENDING op registered on each exact scope path. Same-path chains
   * make depending on `last` sufficient — transitivity covers the rest. */
  private readonly registry = new Map<string, ScheduledOp>();
  /** Last PENDING op registered on an IMMEDIATE child path of each dir (root
   * excluded — '/' can never be re-created). Feeds the create-chain fence
   * (lanes) and a replica read's direct-child check (batch). */
  private readonly lastChildIn = new Map<string, ScheduledOp>();
  private isAwaited = false;
  /** Ready (all deps settled), awaiting a lane — FIFO admission. */
  private readonly ready: ScheduledOp[] = [];
  /** ACTIVE ops past their report bound — still holding lanes (the browser op
   * cannot be cancelled). Non-empty + full window ⇒ capacity-starved READY
   * ops need bounded blocked reporting or flush() parks forever. */
  private readonly timedOutHolders = new Set<ScheduledOp>();
  /** Live flush-progress observers (ADR-0359); each dies with its watermark. */
  private readonly progressObservers = new Set<WatermarkProgressObserver>();
  private readonly hooks: DrainSchedulerHooks;
  private batchScheduled = false;
  /** Replica: armed while the drain is idle with ready ops not yet due; fires when they are. */
  private gatherTimer: { clear(): void; readonly at: number } | null = null;
  /** Replica: when the latest batch was admitted. */
  private lastAdmission = Number.NEGATIVE_INFINITY;
  /** Replica: commits refused in a row, and when the last of them settled. */
  private refused = 0;
  private lastRefusal = Number.NEGATIVE_INFINITY;
  /** Replica gather: capture bytes per ready path, and their sum. */
  private readonly gatherBytes = new Map<string, number>();
  private gatherTotal = 0;
  /** Replica: the latest barrier's watermark — ready ops at or below it are due now. */
  private dueThrough = 0;
  /** Replica: {@link hold}s not yet released. */
  private holds = 0;
  /** Replica: the latest sync request's watermark — a hold keeps no ready op at or below it. */
  private syncThrough = 0;
  readonly dirHandles = new DrainDirHandleCache();

  constructor(
    hooks: DrainSchedulerHooks,
    readonly reportTimeoutMs = PERSIST_OPERATION_REPORT_TIMEOUT_MS,
    private readonly batch?: (operations: readonly PersistOperation[]) => Promise<void>,
    /** Replica timers: the realm's; a supplied clock only in tests (the OS boundary). */
    private readonly timers: DrainTimers = REALM_TIMERS,
  ) {
    this.hooks = hooks;
  }

  /** Enqueues one persist op. A ready op with a free lane starts
   * SYNCHRONOUSLY (its task must capture already-copied bytes before the
   * caller can reuse a buffer). A call may throw at the end of the stack (E07):
   * all come before {@link register} (the op whole or not at all) or after it
   * (ready for the next settle, enqueue or barrier). */
  enqueue(
    kind: PersistOperationKind,
    paths: readonly string[],
    run?: (operation: PersistOperation) => Promise<void>,
  ): void {
    if ((this.batch === undefined) === (run === undefined))
      throw new Error('OPFS drain requires exactly one execution mode');
    const structural = kind === 'rm' || kind === 'rename';
    // Structural REGISTRATION invalidates the whole dir-handle cache: no
    // later resolution may serve a pre-rm/pre-rename handle. Whole-clear is
    // the smallest honest scope (subtree bookkeeping buys nothing the pins
    // observe; extra fresh resolutions are always admissible).
    if (structural && !this.batch) this.dirHandles.clear();
    const operation = { paths: [...paths], op: kind, sequence: this.sequence + 1 };
    const settled = deferred<Awaited<ScheduledOp['settled']>>();
    const op: ScheduledOp = {
      operation,
      structural,
      run: run ?? null,
      phase: 'queued',
      timedOut: false,
      blockedBehind: null,
      pendingDeps: 0,
      dependents: new Set(),
      reporting: Promise.resolve(),
      reportingSettled: true,
      settleReporting: () => {},
      settled: settled.promise,
      settleOp: settled.resolve,
    };
    resetReporting(op);
    const parents = operation.paths.map(dirnameNormalized);
    if (this.batch) {
      for (const path of operation.paths) this.countGathered(path);
      const root = operation.paths[0]; // a rename's source, an rm's path
      if ((operation.op === 'rename' || operation.op === 'rm') && root !== undefined) {
        // Moved or removed with its subtree: what it held counts at its size now.
        const under = root === '/' ? '/' : `${root}/`;
        for (const held of this.gatherBytes.keys())
          if (held.startsWith(under)) this.countGathered(held);
      }
      // The batch watchdog already reported the queue. Replica ops have no dependents.
      const wedge = this.activeCount > 0 ? this.timedOutHolders.values().next().value : undefined;
      if (wedge) this.reportBlocked(op, wedge.operation);
      room(COMMIT_ROOM);
      this.register(op, parents, new Set());
      if (this.activeCount > 0) return;
      // Never admitted inside the caller's mutation: due ops wait for main's microtask.
      if (this.gatherWait() > 0) this.armGather();
      else if (!this.batchScheduled) {
        this.batchScheduled = true;
        queueMicrotask(() => {
          this.batchScheduled = false;
          this.admit();
        });
      }
      return;
    }
    const deps = this.collectDependencies(op);
    // Fenced behind an already-timed-out op (directly or transitively):
    // bounded blocked reporting immediately, so flush() never parks on it.
    for (const dep of deps) {
      const wedge = dep.timedOut
        ? dep.operation
        : dep.phase === 'queued'
          ? dep.blockedBehind
          : null;
      if (wedge) {
        this.reportBlocked(op, wedge);
        break;
      }
    }
    room(COMMIT_ROOM);
    this.register(op, parents, deps);
    if (op.pendingDeps === 0) this.admit();
  }

  /** Queues `op`: stores and built-ins alone, past {@link room} (E07). */
  private register(op: ScheduledOp, parents: readonly string[], deps: ReadonlySet<ScheduledOp>) {
    const { paths, sequence } = op.operation;
    this.sequence = sequence;
    this.pending.set(sequence, op);
    for (const dep of deps) dep.dependents.add(op);
    op.pendingDeps = deps.size;
    for (let index = 0; index < paths.length; index += 1) {
      const path = paths[index] as string;
      const parent = parents[index] as string;
      this.registry.set(path, op);
      if (parent !== '/') this.lastChildIn.set(parent, op); // replica reads (hasPendingFor)
    }
    if (op.pendingDeps === 0) this.ready.push(op);
  }

  /** Existing registry is the authority; a reporting timeout is still pending. */
  hasPendingAtOrAbove(path: string): boolean {
    for (const prefix of pathPrefixes(path)) {
      if (this.registry.has(prefix)) return true;
    }
    return false;
  }

  /** Replica: a batch to come has an op directly inside `path`; it writes the directory's image too.
   * {@link afterMutations} needs an op to wait for. */
  willSaveDirectory(path: string): boolean {
    return !this.isAwaited && this.lastChildIn.get(path)?.phase === 'queued';
  }

  /** Until the returned call no batch starts by itself, so what is written in pieces, the thread
   * given up in between, is saved as one: then at once. A barrier does not wait for it; a
   * {@link requestSync} lets the ops before it go at the spacing. */
  hold(): () => void {
    let held = true;
    this.holds += 1;
    return () => {
      if (!held) return;
      held = false;
      this.holds -= 1;
      if (this.holds === 0) this.hurry();
    };
  }

  /** Replica: the sequence the latest sync request covered. */
  get syncedThrough(): number {
    return this.syncThrough;
  }

  /** Replica sync request (ADR-0682): the ops before it go at the spacing, a {@link hold}
   * notwithstanding; it makes nothing due sooner. */
  requestSync(): void {
    if (!this.batch) return;
    this.syncThrough = this.sequence;
    if (this.activeCount === 0) this.armGather();
  }

  /** Replica reads: an op is pending at `path`, an ancestor, or (`children`) a direct child —
   * a directory's listing and mtime; a grandchild changes neither. */
  hasPendingFor(path: string, children: boolean): boolean {
    if (this.hasPendingAtOrAbove(path)) return true;
    if (!children) return false;
    if (path !== '/') return this.lastChildIn.has(path);
    for (const key of this.registry.keys()) if (dirnameNormalized(key) === '/') return true;
    return false;
  }

  /** Bounded reporting barrier over every op enqueued so far — the flush()
   * contract (never rejects; timed-out lanes release reporting only). */
  reportingBarrier(): Promise<void> {
    this.hurry();
    const barriers: Promise<void>[] = [];
    for (const op of this.pending.values()) barriers.push(op.reporting);
    return Promise.allSettled(barriers).then(() => undefined);
  }

  /** Observes flush progress over the CURRENT pending watermark (ADR-0359).
   * `onProgress` fires synchronously per settle (an op, or a replica batch)
   * in which watermark ops REALLY settled successfully; the observer unregisters itself once every watermark op has
   * settled (success or failure). No pending ops → nothing to observe. */
  observeFlushProgress(onProgress: (snapshot: FlushProgressSnapshot) => void): void {
    if (this.pending.size === 0) return;
    this.progressObservers.add({
      watermark: new Set(this.pending.keys()),
      total: this.pending.size,
      persisted: 0,
      onProgress,
    });
  }

  /** Every op enqueued so far has really settled. */
  get idle(): boolean {
    return this.pending.size === 0;
  }

  /** REAL-settle barrier over every op enqueued so far (ADR-0358 stamp full
   * fence): resolves only when each has settled at the OPFS surface —
   * cap-queued and past-report-timeout ops included. Never rejects. */
  settledBarrier(): Promise<void> {
    this.hurry();
    const barriers: ScheduledOp['settled'][] = [];
    for (const op of this.pending.values()) barriers.push(op.settled);
    return Promise.all(barriers).then(() => undefined);
  }

  /** Paired native mutations await their own real result, not a later ledger snapshot. */
  async afterMutations(apply: () => void): Promise<void> {
    const before = this.sequence;
    this.isAwaited = true;
    try {
      apply();
    } finally {
      this.isAwaited = false;
    }
    this.hurry();
    const admitted = [...this.pending.values()].filter((op) => op.operation.sequence > before);
    const results = await Promise.all(admitted.map((op) => op.settled));
    for (const result of results) if (!result.ok) throw result.error;
  }

  private collectDependencies(op: ScheduledOp): Set<ScheduledOp> {
    const deps = new Set<ScheduledOp>();
    const createChain = op.operation.op === 'mkdir' || op.operation.op === 'rename';
    for (const path of op.operation.paths) {
      // Sibling link: ops sharing an immediate parent dir (non-root) drain in
      // enqueue order — main's per-directory trace, which the row-f
      // differential pins bind (a same-dir successor must observe, loudly,
      // what a foreign realm did to the dir after its predecessor's persist).
      const sibling = this.lastChildIn.get(dirnameNormalized(path));
      if (sibling) deps.add(sibling);
      for (const prefix of pathPrefixes(path)) {
        const last = this.registry.get(prefix);
        if (last) deps.add(last);
        if (createChain) {
          const lastChild = this.lastChildIn.get(prefix);
          if (lastChild) deps.add(lastChild);
        }
      }
      if (op.structural) {
        const subtree = path === '/' ? '/' : `${path}/`;
        for (const [registered, last] of this.registry) {
          if (registered.startsWith(subtree)) deps.add(last);
        }
      }
    }
    return deps;
  }

  /** Barrier. Replica: every op so far is due, now or when the commit in flight settles; per-file: a ready op a throw left (E07) starts. */
  private hurry(): void {
    if (!this.batch) return void this.admit();
    this.dueThrough = this.sequence;
    if (this.activeCount === 0) this.admitBatch();
  }

  /** Replica: ms until the gathered ops are due; ≤ 0 = due now, Infinity = nothing is or it is held. */
  private gatherWait(): number {
    const first = this.ready[0];
    if (!first) return Number.POSITIVE_INFINITY;
    if (first.operation.sequence <= this.dueThrough) return 0;
    if (this.holds > 0 && first.operation.sequence > this.syncThrough)
      return Number.POSITIVE_INFINITY;
    // A refusing disk: twice the spacing after each refused commit, the caps notwithstanding.
    const backoff = this.refused === 0 ? 0 : REPLICA_GATHER_MS * 2 ** this.refused;
    const retry = this.lastRefusal + Math.min(backoff, REPLICA_REFUSED_MAX_MS) - this.timers.now();
    if (retry > 0) return retry;
    if (this.ready.length >= REPLICA_GATHER_MAX_OPS) return 0;
    if (this.gatherTotal >= REPLICA_GATHER_MAX_BYTES) return 0;
    return this.lastAdmission + REPLICA_GATHER_MS - this.timers.now();
  }

  /** Replica: a gathered path's capture bytes, each path once at its current size. */
  private countGathered(path: string): void {
    const bytes = this.hooks.bytesOf?.(path) ?? 0;
    this.gatherTotal += bytes - (this.gatherBytes.get(path) ?? 0);
    this.gatherBytes.set(path, bytes);
  }

  /** Arms the gather timer for when the ready ops are due, unless one armed fires no later. */
  private armGather(): void {
    const wait = Math.max(0, this.gatherWait());
    if (wait === Number.POSITIVE_INFINITY) return;
    const at = this.timers.now() + wait;
    if (this.gatherTimer && this.gatherTimer.at <= at) return;
    this.gatherTimer?.clear();
    const timer = this.armRealmTimer(() => {
      this.gatherTimer = null;
      // A timer may fire early (a truncated fractional delay): it waits out the rest.
      if (this.ready.length > 0 && this.gatherWait() > 0) this.armGather();
      else this.admitBatch();
    }, wait);
    this.gatherTimer = { clear: timer.clear, at };
  }

  private armRealmTimer(run: () => void, ms: number): { clear(): void } {
    const id = this.timers.setTimeout(run, ms);
    return { clear: () => this.timers.clearTimeout(id) };
  }

  private admit(): void {
    if (this.batch) {
      // A settle: due ops go now (main's behavior), the rest wait out the spacing.
      if (this.ready.length === 0) return;
      if (this.gatherWait() <= 0) this.admitBatch();
      else this.armGather();
      return;
    }
    while (this.activeCount < MAX_ACTIVE_PERSIST_LANES) {
      const op = this.ready[0];
      if (!op) return;
      this.activate(op);
    }
    // Lanes full with ready ops left over: if a holder already timed out,
    // the leftovers are starved behind an uncancellable wedge — bound them.
    this.reportCapacityStarved();
  }

  /** One immutable capture/commit; ops keep old barriers. Calls first (E07: a barrier's, on the program's stack). */
  private admitBatch(): void {
    if (this.activeCount > 0 || this.ready.length === 0) return;
    const batch = this.batch;
    if (!batch) throw new Error('Missing OPFS batch executor');
    const ops = this.ready.slice();
    const operations = ops.map((op) => op.operation);
    for (const op of ops) if (op.reportingSettled) resetReporting(op);
    const now = this.timers.now();
    const settle = launcher((ok, error) => {
      timer.clear();
      this.refused = ok ? 0 : this.refused + 1;
      this.lastRefusal = this.timers.now();
      this.settle(ops, ok, error);
    });
    room(COMMIT_ROOM); // before the watchdog: one armed for ops a throw left ready would fire
    const timer = this.armRealmTimer(() => {
      for (const op of ops) {
        op.timedOut = true;
        this.timedOutHolders.add(op);
        this.reportTimedOut(op.operation);
        op.settleReporting();
      }
      this.reportCapacityStarved();
    }, this.reportTimeoutMs);
    const gather = this.gatherTimer;
    this.gatherTimer = null;
    this.gatherBytes.clear();
    this.gatherTotal = 0;
    this.lastAdmission = now;
    this.ready.length = 0;
    this.activeCount = ops.length;
    for (const op of ops) {
      op.phase = 'active';
      op.blockedBehind = null;
    }
    try {
      settle.resolve(batch(operations));
    } catch (error) {
      settle.reject(error);
    }
    gather?.clear(); // last: a gather timer left armed by a throw finds nothing due
  }

  /** Starts the first ready op. The calls come first (E07): a throw leaves it ready. */
  private activate(op: ScheduledOp): void {
    const run = op.run;
    if (!run) throw new Error('Missing per-file OPFS executor');
    // A blocker timeout may have released this op's reporting while queued.
    // Active now: later flushes get a fresh active-I/O barrier; earlier
    // flushes keep their bounded dirty result.
    if (op.reportingSettled) resetReporting(op);
    // Task rejection = failure-settle signal (ADR-0359): tasks record their
    // ledger failure, then rethrow; it never escapes the scheduler.
    const settle = launcher((succeeded, error) => {
      timer.clear();
      this.settle([op], succeeded, error);
    });
    room(COMMIT_ROOM); // before the watchdog, as a batch's
    const timer = this.armRealmTimer(() => {
      op.timedOut = true;
      this.timedOutHolders.add(op);
      this.reportTimedOut(op.operation);
      op.settleReporting();
      this.reportBlockedDependents(op);
      this.reportCapacityStarved();
    }, this.reportTimeoutMs);
    this.ready.shift();
    this.activeCount += 1;
    op.phase = 'active';
    op.blockedBehind = null;
    try {
      settle.resolve(run(op.operation));
    } catch (error) {
      settle.reject(error); // a synchronous throw still settles — as a failure-settle
    }
  }

  /** Settles ops that ended together: one op, or a whole atomic batch (one commit). */
  private settle(ops: readonly ScheduledOp[], succeeded: boolean, error?: unknown): void {
    for (const op of ops) {
      op.settleReporting();
      op.settleOp(succeeded ? { ok: true } : { ok: false, error });
      this.timedOutHolders.delete(op);
      this.pending.delete(op.operation.sequence);
      for (const path of op.operation.paths) {
        if (this.registry.get(path) === op) this.registry.delete(path);
        const parent = dirnameNormalized(path);
        if (this.lastChildIn.get(parent) === op) this.lastChildIn.delete(parent);
      }
      this.activeCount -= 1;
      for (const dependent of op.dependents) {
        dependent.pendingDeps -= 1;
        if (dependent.pendingDeps === 0) this.ready.push(dependent);
      }
      op.dependents.clear();
    }
    if (!succeeded)
      this.hooks.onFailure?.(
        ops.map(({ operation }) => operation),
        error,
      );
    // Drain idle — the dir-handle cache dies with its drain (ADR-0358).
    if (this.pending.size === 0 && !this.batch) this.dirHandles.clear();
    this.notifyProgress(ops, succeeded);
    this.admit();
  }

  /** One synchronous snapshot per settle that advances an observer: watermark
   * members, task success, never timed out (a watchdog-released op's reporting
   * is already a dirty-report fact — its late success must not mint progress).
   * An atomic batch is one settle: its ops become durable together, so one
   * count, not one per op (ADR-0359: O(progress), not O(ops)). */
  private notifyProgress(ops: readonly ScheduledOp[], succeeded: boolean): void {
    for (const observer of this.progressObservers) {
      let advanced = false;
      for (const op of ops) {
        if (!observer.watermark.delete(op.operation.sequence)) continue;
        if (succeeded && !op.timedOut) {
          observer.persisted += 1;
          advanced = true;
        }
      }
      if (advanced) observer.onProgress({ persisted: observer.persisted, total: observer.total });
      if (observer.watermark.size === 0) this.progressObservers.delete(observer);
    }
  }

  /** A timed-out op RETAINS its fences; its transitively-fenced QUEUED
   * dependents get blocked reporting so flush() stays bounded. Active
   * dependents run under their own watchdog and are never touched.
   * `blocker` defaults to `from` itself (watchdog path); the starvation
   * cascade passes the WEDGE — the honest root cause. */
  private reportBlockedDependents(from: ScheduledOp, blocker?: PersistOperation): void {
    const rootBlocker = blocker ?? from.operation;
    const queue = [...from.dependents];
    for (let next = queue.pop(); next !== undefined; next = queue.pop()) {
      if (next.phase !== 'queued' || next.blockedBehind !== null) continue;
      this.reportBlocked(next, rootBlocker);
      queue.push(...next.dependents);
    }
  }

  /** Full-wedge starvation bound: a READY op behind a full lane window whose
   * holders include a TIMED-OUT wedge has no fence blocker and no watchdog of
   * its own — without this its reporting never settles and flush() parks
   * forever. Cascades transitively: ops FENCED behind a starved ready op
   * (same-path successors, sibling chains, child writes) are just as starved
   * and must report boundedly too. Reporting only (heals on later success,
   * like fence dependents); scheduling is untouched — the op still admits
   * when a lane REALLY frees. Healthy saturation never sweeps: capacity wait
   * is not I/O time. */
  private reportCapacityStarved(): void {
    if (!this.batch && this.activeCount < MAX_ACTIVE_PERSIST_LANES) return;
    const wedge: ScheduledOp | undefined = this.timedOutHolders.values().next().value;
    if (!wedge) return;
    for (const op of this.ready) {
      if (op.blockedBehind === null) this.reportBlocked(op, wedge.operation);
      this.reportBlockedDependents(op, wedge.operation);
    }
  }

  private reportTimedOut(operation: PersistOperation): void {
    const message = `OPFS ${operation.op} did not settle within ${this.reportTimeoutMs}ms`;
    this.hooks.onTimeout(operation, new Error(message));
  }

  private reportBlocked(op: ScheduledOp, blocker: PersistOperation): void {
    op.blockedBehind = blocker;
    const message = `OPFS ${op.operation.op} blocked behind timed out ${blocker.op} ${blocker.paths[0] ?? '/'}`;
    this.hooks.onTimeout(op.operation, new Error(message));
    op.settleReporting();
  }
}
