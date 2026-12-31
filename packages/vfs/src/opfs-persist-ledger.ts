import type { PersistOperation, PersistOperationKind } from './opfs-drain-scheduler.ts';
import type { IndexEntry } from './opfs-preload.ts';
import {
  PERSIST_REPORT_SAMPLE,
  type PersistFailure,
  type PersistFailureReport,
  type TrackedPersistFailure,
} from './opfs-sync-types.ts';
import { dirnameNormalized } from './path.ts';

/** The drain's count of the ops it queued: every op offered to it has a sequence, or was lost. */
interface QueuedCount {
  sequence: number;
}
const LOST = 'Maximum call stack size exceeded before the change was queued to be saved';

/** `OpfsFsSync`'s exact, uncapped logical-path failures; later successful state heals them. */
export class PersistLedger {
  readonly #failures = new Map<string, TrackedPersistFailure>();
  /** Ops offered to the drain, counted before it is asked. More than it queued: the difference threw on
   * the way (the end of the stack, E07), and memory is ahead of the disk. */
  offered = 0;
  /** The first op offered since the counts last agreed, and its sequence. */
  offer: Pick<PersistOperation, 'paths' | 'op'> = { paths: [], op: 'write' };
  offerSequence = 0;

  constructor(private readonly drain: QueuedCount = { sequence: 0 }) {}

  /** With the ops lost since the last read, carried: the next replica batch writes them from memory. */
  get failures(): Map<string, TrackedPersistFailure> {
    const lost = this.offered - this.drain.sequence;
    if (lost > 0) {
      const { paths, op } = this.offer;
      if (lost === 1)
        for (const path of paths) {
          this.#record(path, op, LOST, this.offerSequence, false);
          const tracked = this.#failures.get(path);
          if (tracked) tracked.carried = this.offerSequence;
        }
      // Which ones is not known: the whole tree.
      else
        this.#failures.set('/', {
          failure: { path: '/', op: 'write', message: LOST },
          operationSequence: this.offered,
          subtreeSequence: this.offered,
          carried: this.offered,
        });
      this.drain.sequence = this.offered; // last: a throw before it leaves the difference for the next read
    }
    return this.#failures;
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
        for (const [path, { failure, subtreeSequence }] of this.failures)
          if ((path === '/' && subtreeSequence !== undefined) || predicate(path, failure))
            return true;
        return false;
      },
    };
  }

  /** Re-admit paths, never old bytes. A delete heals a subtree: include even children
   * healed individually since the refusal. Enqueue in one turn before batch capture. */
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
      if (!matches(path)) continue;
      if (failure.subtreeSequence !== undefined || !index.has(path)) replace.add(path);
      else entries.add(path);
    }
    if (replace.size) enqueue({ paths: [...replace], op: 'rm' });
    const subtrees = new Set(replace);
    for (const path of subtrees) {
      const children = index.get(path)?.children;
      if (!children) continue;
      for (const name of children) {
        const child = `${path}/${name}`;
        subtrees.add(child);
        if (!replace.has(child)) entries.add(child);
      }
    }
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

  /** A failure-settle. A replica batch's record; per-file, what its task left unrecorded (no room at the
   * end of the stack, E07); a structural op's timeout report is no record of it. */
  recordSettled(
    operations: readonly PersistOperation[],
    err: unknown,
    replica: { readonly syncedThrough: number } | undefined,
  ): void {
    if (replica) {
      this.recordBatch(operations, err, replica.syncedThrough);
      return;
    }
    for (const { op, paths, sequence } of operations) {
      const structural = op === 'rm' || op === 'rename';
      // `mkdir -p` waits for its whole chain; its task's record is the leaf.
      for (const path of op === 'mkdir' ? paths.slice(-1) : paths) {
        const failure = this.failures.get(path);
        const at = structural ? failure?.subtreeSequence : failure?.operationSequence;
        if (at === undefined || at < sequence) this.record(path, op, err, sequence);
      }
    }
  }

  /** A failed replica batch: carried if a sync request covered one of its ops or one is carried. */
  recordBatch(operations: readonly PersistOperation[], err: unknown, syncedThrough: number): void {
    let carry = operations.some(({ sequence }) => sequence <= syncedThrough);
    for (const { carried } of this.failures.values()) carry ||= carried !== undefined;
    for (const operation of operations) this.recordOperation(operation, err);
    if (!carry) return;
    for (const { paths, sequence } of operations)
      for (const path of paths) {
        const tracked = this.failures.get(path);
        if (tracked) tracked.carried = sequence;
      }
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
    for (const path of operation.paths) {
      this.record(path, operation.op, err, operation.sequence, provisional);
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
