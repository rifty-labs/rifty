import type { OpfsDrainScheduler, PersistOperation } from './opfs-drain-scheduler.ts';
import type { IndexEntry } from './opfs-preload.ts';
import {
  PERSIST_REPORT_SAMPLE,
  type PersistFailure,
  type PersistFailureReport,
  type TrackedPersistFailure,
} from './opfs-sync-types.ts';
import { dirnameNormalized } from './path.ts';

/** `OpfsFsSync`'s exact, uncapped logical-path failures; later successful state heals them. */
export class PersistLedger {
  readonly failures = new Map<string, TrackedPersistFailure>();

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
        for (const [path, { failure }] of this.failures) if (predicate(path, failure)) return true;
        return false;
      },
    };
  }

  /** Re-admit paths, never old bytes. A delete heals a subtree: include even children
   * healed individually since the refusal. Enqueue in one turn before batch capture. */
  retryReplica(
    matches: (path: string) => boolean,
    index: ReadonlyMap<string, IndexEntry>,
    scheduler: OpfsDrainScheduler,
  ): void {
    const replace = new Set<string>();
    const entries = new Set<string>();
    for (const [path, failure] of this.failures) {
      if (!matches(path)) continue;
      if (failure.subtreeSequence !== undefined || !index.has(path)) replace.add(path);
      else entries.add(path);
    }
    if (replace.size) scheduler.enqueue('rm', [...replace]);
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
      scheduler.enqueue(index.get(path)?.kind === 'dir' ? 'mkdir' : 'write', [path]);
  }

  /** Replica: the paths the next batch captures again with its own (ADR-0682 §4) — a program went on
   * past its sync, so no later batch lands without them. Each heals with the ledger's own heal. */
  carried(): PersistOperation[] {
    const lost: PersistOperation[] = [];
    for (const [path, { carried, failure, operationSequence: sequence }] of this.failures)
      if (carried) lost.push({ paths: [path], op: failure.op, sequence });
    return lost;
  }

  /** A failed replica batch: carried if a sync request covered one of its ops or one is carried. */
  recordBatch(operations: readonly PersistOperation[], err: unknown, syncedThrough: number): void {
    let carry = operations.some(({ sequence }) => sequence <= syncedThrough);
    for (const { carried } of this.failures.values()) carry ||= carried === true;
    for (const operation of operations) this.recordOperation(operation, err);
    if (!carry) return;
    for (const { paths } of operations)
      for (const path of paths) {
        const tracked = this.failures.get(path);
        if (tracked) tracked.carried = true;
      }
  }

  record(
    path: string,
    op: PersistFailure['op'],
    err: unknown,
    operationSequence: number,
    provisional = false,
  ): void {
    const message = err instanceof Error ? err.message : String(err);
    const failure: PersistFailure = provisional
      ? { path, op, message, unsettled: true }
      : { path, op, message };
    const current = this.failures.get(path);
    const structural = !provisional && (op === 'rm' || op === 'rename');
    const subtreeSequence = structural
      ? Math.max(operationSequence, current?.subtreeSequence ?? 0)
      : current?.subtreeSequence;
    if (current && current.operationSequence > operationSequence) {
      current.subtreeSequence = subtreeSequence;
      // The newer write waits and would not heal the subtree: what is known of it is this refusal.
      if (structural && current.failure.unsettled) current.failure = failure;
      return;
    }
    // A refused removal stands under a newer write of its path, that waits or lands (`heal`).
    const standing =
      provisional && op !== 'rm' && op !== 'rename' && current?.subtreeSequence !== undefined;
    this.failures.set(path, {
      failure: standing ? current.failure : failure,
      operationSequence,
      subtreeSequence,
      carried: current?.carried,
    });
  }

  heal(path: string, operationSequence: number, entryOnly = false): void {
    const current = this.failures.get(path);
    if (!current || (entryOnly && current.subtreeSequence !== undefined)) return;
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
