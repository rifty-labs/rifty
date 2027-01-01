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
  /** Record that the ops failed, before a waiter hears of it. A task's own `catch` may have no stack (E07). */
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

/** At load: a program may put its own in its place, whose callbacks end with it (ADR-0697). */
const HostPromise = Promise;
/** Its `then` runs a callback at the bottom of the stack, and rejects nothing where it is called. */
const TURN = HostPromise.resolve();
const { apply } = Reflect;
/** 128 KB of stack, as arguments of one call. A first start, compiled on the way, takes 40–48 KB in Node (of
 * 984) and in a Chromium Worker (of 496). */
const ROOM: readonly number[] = new Array<number>(16_384).fill(0);
const take = () => {};
/** Whether the caller's stack has room for all a start runs, the compiler and the host's rejection notes
 * included (E07). Without it a start waits for a turn: nothing is refused. */
function hasRoom(): boolean {
  try {
    apply(take, undefined, ROOM);
    return true;
  } catch {
    return false;
  }
}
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

type OpResult = { readonly ok: true } | { readonly ok: false; readonly error: unknown };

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
  /** Barriers in wait: for its report, or its end. */
  readonly onReported: (() => void)[];
  reportingSettled: boolean;
  readonly onSettled: ((result: OpResult) => void)[];
  result: OpResult | null;
}

function settleReporting(op: ScheduledOp): void {
  if (op.reportingSettled) return;
  op.reportingSettled = true;
  for (const reported of op.onReported.splice(0)) reported();
}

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

/**
 * Drain-scoped OPFS dir-handle cache (ADR-0358). Keys are normalized dir
 * paths; values are in-flight/settled `getDirectoryHandle` promises so
 * concurrent lanes share one resolution per dir. Rejected resolutions evict
 * themselves. `clear()` bumps the generation: a walk started before the clear
 * neither reads nor re-inserts afterwards — a cached handle never survives a
 * structural op or the drain that warmed it.
 */
export class DrainDirHandleCache {
  private generation = 0;
  private readonly handles = new Map<string, Promise<FileSystemDirectoryHandle>>();

  clear(): void {
    this.generation += 1;
    this.handles.clear();
  }

  /** Walks `parts` from `root`, caching every chain node. `create(index)`
   * mirrors the caller's per-segment `{ create }` option. `reuse: false`
   * still POPULATES the cache but never consumes it: a create-chain walk
   * (mkdir / rename dir-create) must hit the LIVE tree exactly like main's
   * fresh resolution — a cached handle a foreign realm detached would
   * silently re-create the subtree in the dead node (row-f differential). */
  async resolveDir(
    root: FileSystemDirectoryHandle,
    parts: readonly string[],
    create: (index: number) => boolean,
    reuse = true,
  ): Promise<FileSystemDirectoryHandle> {
    const generation = this.generation;
    let dir = root;
    let prefix = '';
    for (let index = 0; index < parts.length; index += 1) {
      const part = parts[index] as string;
      prefix = `${prefix}/${part}`;
      dir = await this.step(dir, part, prefix, create(index), generation, reuse);
    }
    return dir;
  }

  /** Returns the raw handle promise synchronously — no async-adoption hop —
   * so a fresh resolution keeps the pre-cache microtask timing. */
  private step(
    parent: FileSystemDirectoryHandle,
    name: string,
    path: string,
    create: boolean,
    generation: number,
    reuse: boolean,
  ): Promise<FileSystemDirectoryHandle> {
    if (reuse && generation === this.generation) {
      const cached = this.handles.get(path);
      if (cached) {
        if (!create) return cached;
        // Cached non-creating resolution may have failed; retry creating.
        return cached.catch(() => this.freshStep(parent, name, path, true, generation));
      }
    }
    return this.freshStep(parent, name, path, create, generation);
  }

  private freshStep(
    parent: FileSystemDirectoryHandle,
    name: string,
    path: string,
    create: boolean,
    generation: number,
  ): Promise<FileSystemDirectoryHandle> {
    const fresh = parent.getDirectoryHandle(name, { create });
    if (generation === this.generation) {
      this.handles.set(path, fresh);
      void fresh.catch(() => {
        if (this.handles.get(path) === fresh) this.handles.delete(path);
      });
    }
    return fresh;
  }
}

export class OpfsDrainScheduler {
  /** The latest op's; `PersistLedger` reads it, and raises it past the ops it found lost (E07). */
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
  private turnAsked = false;
  /** Enqueued behind a timed-out op, not reported yet. */
  private readonly blocked: ScheduledOp[] = [];
  /** Replica gather: how many of the ready ops are counted. */
  private counted = 0;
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
  /** The turn asked for admits: an op of it was not {@link isHeld}, or a barrier waits. */
  private admits = false;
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
   * caller can reuse a buffer), unless the caller is near the end of its stack (E07). There the drain makes no
   * promise, timer or I/O: a rejection may have no stack for its handler, nor the host for the note that
   * it has one. It asks for a turn, then stores the op. */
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
    this.sequence += 1;
    const operation: PersistOperation = { paths: [...paths], op: kind, sequence: this.sequence };
    const parents = operation.paths.map((path) => dirnameNormalized(path));
    const deps = this.batch ? undefined : this.collectDependencies(operation, structural);
    // Fenced behind an already-timed-out op (directly or transitively):
    // bounded blocked reporting, so flush() never parks on it.
    let wedge: PersistOperation | null = null;
    for (const dep of deps ?? [])
      wedge ??= dep.timedOut ? dep.operation : dep.phase === 'queued' ? dep.blockedBehind : null;
    const op: ScheduledOp = {
      operation,
      structural,
      run: run ?? null,
      phase: 'queued',
      timedOut: false,
      blockedBehind: wedge,
      pendingDeps: deps?.size ?? 0,
      dependents: new Set(),
      onReported: [],
      reportingSettled: false,
      onSettled: [],
      result: null,
    };
    // Never admitted inside the caller's mutation on the replica: its ops wait for main's microtask.
    const free = !this.batch && this.activeCount < MAX_ACTIVE_PERSIST_LANES;
    // Behind a timed-out op too: an fsync in the same turn hears of it.
    const reports = wedge !== null || this.timedOutHolders.size > 0;
    const inCall = (reports || (free && op.pendingDeps === 0)) && hasRoom();
    // Asked whether needed or not: code first run near the end of the stack would have to compile there.
    this.askTurn();
    // Stores alone from here, but for what has room.
    this.pending.set(operation.sequence, op);
    for (const [index, path] of operation.paths.entries()) {
      this.registry.set(path, op);
      const parent = parents[index];
      if (parent !== undefined && parent !== '/') this.lastChildIn.set(parent, op);
    }
    for (const dep of deps ?? []) dep.dependents.add(op);
    if (wedge) this.blocked.push(op);
    if (op.pendingDeps === 0) this.ready.push(op);
    if (!this.isHeld()) this.admits = true;
    if (inCall) this.turn();
  }

  /** One microtask for all that a turn's ops and barriers leave for the bottom of the stack. */
  private askTurn(): void {
    if (this.turnAsked) return;
    queueMicrotask(() => {
      this.turnAsked = false;
      this.turn();
      this.admits = false;
    });
    this.turnAsked = true;
  }

  private turn(): void {
    for (const op of this.blocked.splice(0))
      if (op.blockedBehind) this.reportBlocked(op, op.blockedBehind);
    // All held as they came: what a sync request let go since goes by its timer (ADR-0682).
    if (this.admits || this.activeCount > 0) this.admit();
    else this.armGather();
  }

  /** Replica: a {@link hold} keeps the ready ops, no barrier or sync request having covered the first. */
  private isHeld(): boolean {
    const first = this.ready[0]?.operation.sequence ?? 0;
    if (!this.batch || this.holds === 0) return false;
    return first > this.dueThrough && first > this.syncThrough;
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
    if (this.activeCount > 0 || this.ready.length === 0) return;
    if (hasRoom()) this.armGather();
    else this.askTurn();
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
    return this.barrier((op) => (op.reportingSettled ? null : op.onReported));
  }

  /** Waits for the ops enqueued before the call, in the list `of` names for each (null: no wait), once the turn
   * that admits them has run. Answers as late as a combinator of their promises would. */
  private barrier(of: (op: ScheduledOp) => { push(done: () => void): number } | null) {
    this.hurry();
    if (this.pending.size === 0) return TURN.then(() => undefined);
    const through = this.sequence;
    return TURN.then(() => {
      const ops = [...this.pending.values()].filter((op) => op.operation.sequence <= through);
      const lists = ops.map(of).filter((list) => list !== null);
      let left = lists.length;
      if (left === 0) return;
      return new HostPromise<void>((resolve) => {
        for (const list of lists)
          list.push(() => {
            left -= 1;
            if (left === 0) resolve();
          });
      });
    }).then(() => undefined);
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
    return this.barrier((op) => op.onSettled);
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
    await TURN;
    const results = await HostPromise.all(
      admitted.map((op) => op.result ?? new HostPromise<OpResult>((end) => op.onSettled.push(end))),
    );
    for (const result of results) if (!result.ok) throw result.error;
  }

  private collectDependencies(operation: PersistOperation, structural: boolean): Set<ScheduledOp> {
    const deps = new Set<ScheduledOp>();
    const createChain = operation.op === 'mkdir' || operation.op === 'rename';
    for (const path of operation.paths) {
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
      if (structural) {
        const subtree = path === '/' ? '/' : `${path}/`;
        for (const [registered, last] of this.registry) {
          if (registered.startsWith(subtree)) deps.add(last);
        }
      }
    }
    return deps;
  }

  /** Replica barrier: every op enqueued so far is due — admitted now, or when the commit in flight settles. */
  private hurry(): void {
    this.dueThrough = this.sequence;
    if (!this.batch || this.activeCount > 0 || this.ready.length === 0) return;
    if (hasRoom()) return void this.admitBatch();
    this.admits = true;
    this.askTurn();
  }

  /** Replica: ms until the gathered ops are due; ≤ 0 = due now, Infinity = nothing is or it is held. */
  private gatherWait(): number {
    const first = this.ready[0];
    if (!first) return Number.POSITIVE_INFINITY;
    if (first.operation.sequence <= this.dueThrough) return 0;
    if (this.isHeld()) return Number.POSITIVE_INFINITY;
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

  private countOp({ op, paths }: PersistOperation): void {
    for (const path of paths) this.countGathered(path);
    const root = paths[0]; // a rename's source, an rm's path
    if ((op !== 'rename' && op !== 'rm') || root === undefined) return;
    // Moved or removed with its subtree: what it held counts at its size now.
    const under = root === '/' ? '/' : `${root}/`;
    for (const held of this.gatherBytes.keys())
      if (held.startsWith(under)) this.countGathered(held);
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
      for (const op of this.ready.slice(this.counted)) this.countOp(op.operation);
      this.counted = this.ready.length;
      // Due ops go now (main's behavior), the rest wait out the spacing.
      if (this.activeCount > 0) this.reportCapacityStarved();
      else if (this.ready.length === 0) return;
      else if (this.gatherWait() <= 0) this.admitBatch();
      else this.armGather();
      return;
    }
    while (this.activeCount < MAX_ACTIVE_PERSIST_LANES) {
      const op = this.ready.shift();
      if (!op) return;
      this.start([op]);
    }
    // Lanes full with ready ops left over: if a holder already timed out,
    // the leftovers are starved behind an uncancellable wedge — bound them.
    this.reportCapacityStarved();
  }

  /** One immutable capture/commit; logical operation identities retain the old barriers. */
  private admitBatch(): void {
    if (this.activeCount > 0 || this.ready.length === 0) return;
    this.gatherTimer?.clear();
    this.gatherTimer = null;
    this.gatherBytes.clear();
    this.gatherTotal = 0;
    this.counted = 0;
    this.lastAdmission = this.timers.now();
    this.start(this.ready.splice(0));
  }

  /** Starts ops taken from the ready ones: one, or a whole batch. */
  private start(ops: readonly ScheduledOp[]): void {
    this.activeCount += ops.length;
    for (const op of ops) {
      op.phase = 'active';
      op.blockedBehind = null;
      // A blocker timeout may have released this op's reporting while queued.
      // Active now: later flushes get a fresh active-I/O barrier; earlier
      // flushes keep their bounded dirty result.
      op.reportingSettled = false;
    }
    const timer = this.armRealmTimer(() => {
      for (const op of ops) {
        op.timedOut = true;
        this.timedOutHolders.add(op);
        this.reportTimedOut(op.operation);
        settleReporting(op);
        this.reportBlockedDependents(op);
      }
      this.reportCapacityStarved();
    }, this.reportTimeoutMs);
    const finish = (succeeded: boolean, error?: unknown): void => {
      timer.clear();
      this.refused = succeeded ? 0 : this.refused + 1;
      if (!succeeded) this.lastRefusal = this.timers.now();
      this.settle(ops, succeeded, error);
    };
    const [first] = ops;
    let outcome: Promise<void> | undefined;
    try {
      outcome = this.batch
        ? this.batch(ops.map((op) => op.operation))
        : first?.run?.(first.operation);
      if (!outcome) throw new Error('Missing OPFS executor');
    } catch (error) {
      outcome = HostPromise.reject(error); // still settles, as a failure
    }
    // Task rejection = failure-settle signal (ADR-0359); it never escapes the scheduler.
    outcome.then(
      () => finish(true),
      (error) => finish(false, error),
    );
  }

  /** Settles ops that ended together: one op, or a whole atomic batch (one commit). */
  private settle(ops: readonly ScheduledOp[], succeeded: boolean, error?: unknown): void {
    const failed = succeeded ? [] : ops.map((op) => op.operation);
    if (failed.length > 0) this.hooks.onFailure?.(failed, error);
    for (const op of ops) {
      op.result = succeeded ? { ok: true } : { ok: false, error };
      settleReporting(op);
      for (const settled of op.onSettled.splice(0)) settled(op.result);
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
    settleReporting(op);
  }
}
