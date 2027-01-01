import type { PersistOperation, PersistOperationKind } from './opfs-drain-scheduler.ts';
import type { IndexEntry } from './opfs-preload.ts';
import {
  PERSIST_REPORT_SAMPLE,
  type PersistFailure,
  type PersistFailureReport,
  type TrackedPersistFailure,
} from './opfs-sync-types.ts';
import { dirnameNormalized } from './path.ts';

const LOST = 'Maximum call stack size exceeded before the change was queued to be saved';

/** `OpfsFsSync`'s exact, uncapped logical-path failures; later successful state heals them. */
export class PersistLedger {
  readonly #failures = new Map<string, TrackedPersistFailure>();
  /** Ops offered to the drain, counted before it is asked, and those it returned from. The difference threw
   * on the way (the end of the stack, E07): memory may be ahead of the disk. One the drain queued before it
   * threw counts too, until its own landing heals it. */
  offered = 0;
  queued = 0;
  /** The first op offered since the counts last agreed, and its sequence. */
  offer: Pick<PersistOperation, 'paths' | 'op'> = { paths: [], op: 'write' };
  offerSequence = 0;

  /** Ops whose failure is recorded, whole: a second report of it changes nothing. */
  readonly #recorded = new WeakSet<PersistOperation>();

  constructor(private readonly drain: { sequence: number } = { sequence: 0 }) {}

  /** With the ops lost since the last read, carried: the next replica batch writes them from memory. */
  get failures(): Map<string, TrackedPersistFailure> {
    if (this.offered !== this.queued) this.#settleLost();
    return this.#failures;
  }

  #settleLost(): void {
    const { paths, op } = this.offer;
    const sequence = this.offerSequence;
    if (this.offered - this.queued === 1)
      for (const path of paths) {
        // A rename names all it moved: below a target nothing else is lost, and its own landing heals it.
        this.#record(path, op, LOST, sequence, op === 'rename' && path !== paths[0]);
        const tracked = this.#failures.get(path);
        if (tracked) tracked.carried = sequence;
      }
    // Which ones is not known: the whole tree.
    else
      this.#failures.set('/', {
        failure: { path: '/', op: 'write', message: LOST },
        operationSequence: sequence,
        subtreeSequence: sequence,
        carried: sequence,
      });
    if (this.drain.sequence < sequence) this.drain.sequence = sequence;
    this.queued = this.offered; // last: a throw before it leaves the difference for the next read
  }

  report(): PersistFailureReport {
    const failures: PersistFailure[] = [];
    for (const tracked of this.failures.values()) {
      if (failures.length >= PERSIST_REPORT_SAMPLE) break;
      failures.push(tracked.failure);
    }
    return {
      failures,
      total: this.failures.size,
      anyFailure: (predicate) => {
        let whole = false; // one that answers for every path: after each recorded one was asked about
        for (const [path, { failure, subtreeSequence }] of this.failures) {
          if (predicate(path, failure)) return true;
          whole ||= path === '/' && subtreeSequence !== undefined;
        }
        return whole;
      },
    };
  }

  /** Re-admit paths, never old bytes. A delete heals a subtree: the batch's capture writes all that is
   * below its root now. Enqueue in one turn before batch capture. */
  retryReplica(
    matches: (path: string) => boolean,
    index: ReadonlyMap<string, IndexEntry>,
    enqueue: (operation: {
      readonly paths: readonly string[];
      readonly op: PersistOperationKind;
    }) => void,
  ): void {
    const replace = new Set<string>();
    const entries = new Set<string>();
    for (const [path, failure] of this.failures) {
      const whole = path === '/' && failure.subtreeSequence !== undefined; // answers for every path
      if (!whole && !matches(path)) continue;
      if (failure.subtreeSequence !== undefined || !index.has(path)) replace.add(path);
      else entries.add(path);
    }
    if (replace.size) enqueue({ paths: [...replace], op: 'rm' });
    for (const path of entries)
      enqueue({ paths: [path], op: index.get(path)?.kind === 'dir' ? 'mkdir' : 'write' });
  }

  /** Replica: the paths the next batch captures again with its own (ADR-0682 §4) — a program went on
   * past its sync, so no later batch lands without them. Each heals with the ledger's own heal. */
  carried(): PersistOperation[] {
    const lost: PersistOperation[] = [];
    for (const [path, { carried, failure, operationSequence: sequence }] of this.failures)
      if (carried !== undefined) lost.push({ paths: [path], op: failure.op, sequence });
    return lost;
  }

  /** Per-file ops that settled as failed. The mirror already reflects the intent; the divergence is recorded, so a
   * caller that promises durability (install stamp) can see it. A mkdir names its leaf; a rename all it
   * moved: any of it can differ now, and a cross-root move must not be missed. */
  recordFailed(operations: readonly PersistOperation[], err: unknown): void {
    for (const operation of operations) {
      if (this.#recorded.has(operation)) continue;
      if (operation.op === 'mkdir')
        this.record(operation.paths.at(-1) ?? '/', 'mkdir', err, operation.sequence);
      else this.recordOperation(operation, err);
      this.#recorded.add(operation);
    }
  }

  /** A failed replica batch: carried if a sync request covered one of its ops or one is carried. */
  recordBatch(operations: readonly PersistOperation[], err: unknown, syncedThrough: number): void {
    const last = operations.at(-1);
    if (!last || this.#recorded.has(last)) return;
    let carry = operations.some(({ sequence }) => sequence <= syncedThrough);
    for (const { carried } of this.failures.values()) carry ||= carried !== undefined;
    for (const operation of operations) this.recordOperation(operation, err);
    if (carry)
      for (const { paths, sequence } of operations)
        for (const path of paths) {
          const tracked = this.failures.get(path);
          if (tracked) tracked.carried = Math.max(tracked.carried ?? 0, sequence);
        }
    this.#recorded.add(last);
  }

  record(
    path: string,
    op: PersistFailure['op'],
    err: unknown,
    operationSequence: number,
    provisional = false,
  ): void {
    // What was lost first. Not for a report from inside a hand-off: its op is offered, not queued yet.
    if (!provisional) this.failures;
    this.#record(path, op, err, operationSequence, provisional);
  }

  #record(
    path: string,
    op: PersistFailure['op'],
    err: unknown,
    operationSequence: number,
    provisional: boolean,
  ): void {
    const current = this.#failures.get(path);
    const subtreeSequence =
      !provisional && (op === 'rm' || op === 'rename')
        ? Math.max(operationSequence, current?.subtreeSequence ?? 0)
        : current?.subtreeSequence;
    if (current && current.operationSequence > operationSequence) {
      current.subtreeSequence = subtreeSequence;
      return;
    }
    const message = err instanceof Error ? err.message : String(err);
    this.#failures.set(path, {
      failure: { path, op, message },
      operationSequence,
      subtreeSequence,
      carried: current?.carried,
    });
  }

  heal(path: string, operationSequence: number, entryOnly = false): void {
    const current = this.failures.get(path);
    if (!current || (entryOnly && current.subtreeSequence !== undefined)) return;
    if (current.carried !== undefined && current.carried <= operationSequence)
      current.carried = undefined; // healed: what it lost is saved again
    if (current.operationSequence <= operationSequence) {
      this.failures.delete(path);
    } else if (
      current.subtreeSequence !== undefined &&
      current.subtreeSequence <= operationSequence
    ) {
      current.subtreeSequence = undefined;
    }
  }

  recordOperation(operation: PersistOperation, err: unknown, provisional = false): void {
    // `record` without its frame: a report near the end of the stack has no room for one more (E07).
    if (!provisional) this.failures;
    for (const path of operation.paths) {
      this.#record(path, operation.op, err, operation.sequence, provisional);
    }
  }

  /** A landed batch's records: a delete clears its subtree, any other heals the
   * path (a dir its entry only) and the ancestors it proves. */
  healLanded(
    records: readonly { readonly kind: string; readonly path: string }[],
    operationSequence: number,
  ): void {
    const deleted = new Set<string>();
    for (const { kind, path } of records) {
      if (kind === 'delete') deleted.add(path);
      else {
        this.heal(path, operationSequence, kind === 'dir');
        this.healAncestors(path, operationSequence);
      }
    }
    this.clearUnder(deleted, operationSequence);
  }

  /** Heal each root and every ledger entry beneath it (recursive rm / moved-away
   * subtree): once disk agrees the subtree is gone, its unhealed write
   * failures no longer describe a divergence. One pass over the ledger. */
  clearUnder(under: string | ReadonlySet<string>, operationSequence: number): void {
    const roots = typeof under === 'string' ? new Set([under]) : under;
    if (roots.size === 0) return;
    for (const key of [...this.failures.keys()])
      for (let path = key; ; path = dirnameNormalized(path)) {
        if (roots.has(path)) {
          this.heal(key, operationSequence);
          break;
        }
        if (path === '/') break;
      }
  }

  /** A persisted write/dir at `path` proves each ANCESTOR directory exists on
   * disk: mkdir creates the chain, and writeFile can now only succeed when the
   * chain is already present. A stale ancestor mkdir failure no longer
   * describes a divergence — clear it. Guarded on a non-empty ledger so the
   * common (nothing-failed) path stays O(1). */
  healAncestors(path: string, operationSequence: number): void {
    if (this.failures.size === 0) return;
    let parent = dirnameNormalized(path);
    while (parent !== '/') {
      this.heal(parent, operationSequence, true);
      const next = dirnameNormalized(parent);
      if (next === parent) break;
      parent = next;
    }
  }
}
