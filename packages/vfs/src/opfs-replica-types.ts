import type { PersistOperation } from './opfs-drain-scheduler.ts';

export interface OpfsLayoutIssue {
  readonly kind: 'legacy' | 'corrupt';
  readonly summary: string;
}

interface ReplicaMetadata {
  readonly path: string;
  readonly atime: number;
  readonly mtime: number;
}

/** `mode`: permission bits; a record stored before modes (`mode: null`) reads as 0o644/0o755. */
export type ReplicaImage =
  | (ReplicaMetadata & { readonly kind: 'dir'; readonly mode: number })
  | (ReplicaMetadata & {
      readonly kind: 'file';
      readonly mode: number;
      readonly bytes: Uint8Array<ArrayBuffer>;
    })
  | (ReplicaMetadata & { readonly kind: 'link'; readonly target: string });

export type ReplicaRecord = ReplicaImage | { readonly kind: 'delete'; readonly path: string };

/** Physical sink only; OpfsFsSync owns the live bytes, ledger and drain. */
export interface ReplicaPersistence {
  readonly layoutIssue?: OpfsLayoutIssue;
  assertWritable(): void;
  commit(
    mutations: readonly PersistOperation[],
    records: readonly ReplicaRecord[],
    /** Paths of earlier commits may still not be on the disk. */
    unsaved: boolean,
    /** The sequence the latest sync request covered, read when the commit failed (ADR-0682 §4). */
    synced: () => number,
    /** The whole tree; what `records` hold of it is not copied again. */
    capture: (held: ReadonlyMap<string, ReplicaImage>) => readonly ReplicaImage[],
  ): Promise<{ readonly base: boolean }>;
  closeAfter(settled: Promise<void>): void;
}

/** Native admission only; hydration follows the admitted notification. */
export type ReplicaAdmissionEvent =
  | {
      readonly phase: 'waiting-for-storage-writer';
      readonly cause: { readonly name: string; readonly message: string };
    }
  | { readonly phase: 'storage-admitted' };
