/** {@link OpfsFsSync}'s public types and its failure ledger's record (split from `opfs-sync.ts`). */
import type { FlushProgressSnapshot } from './opfs-drain-scheduler.ts';

/**
 * Minimal structural view of the paired async OPFS surface
 * ({@link OpfsVfs}) that the sync mirror needs for content write-through and
 * the boot-time content preload (ADR-0072). Declared structurally — and NOT
 * by importing `OpfsVfs` — so `opfs-sync.ts` stays free of a cycle through
 * `opfs.ts` and the layering rule (no reverse import into the async backend
 * inside the sync class) holds. `OpfsVfs` already satisfies this shape.
 */
export interface PairedAsyncSurface {
  readFile(path: string): Promise<Uint8Array>;
  writeFile(path: string, data: Uint8Array): Promise<void>;
  rm(path: string, options?: { recursive?: boolean; force?: boolean }): Promise<void>;
}

/** One path whose LAST OPFS persist attempt failed — disk lags the mirror. */
export interface PersistFailure {
  readonly path: string;
  readonly op: 'write' | 'mkdir' | 'rm' | 'rename';
  readonly message: string;
}

/** Which failed save a path waits from ({@link PersistFailureReport.anyFailure}). */
export interface PersistLoss {
  /** Another each time a save of the path fails or times out; the same in two reports: none has. */
  readonly attempt: number;
  /** One for the paths of a refused replica batch, and of every refused batch that has a path in
   * common with it or removes a directory above one. The disk took none of them: written again
   * apart, a removal can land without the copy it was made with. */
  readonly group: number;
}

/** {@link OpfsFsSync.flush} result (ADR-0358, carried from ADR-0187): the still-unhealed
 * persist failures. `failures` is a SAMPLE (first {@link
 * PERSIST_REPORT_SAMPLE} by ledger order); `total` is the full count —
 * `total === 0` ⇔ everything drained IS durable. Every counted path stays
 * individually healable (the ledger itself is never truncated). */
export interface PersistFailureReport {
  readonly failures: ReadonlyArray<PersistFailure>;
  readonly total: number;
  /**
   * FULL-ledger predicate query. `failures` is a SAMPLE (first {@link
   * PERSIST_REPORT_SAMPLE}), so a durability gate that scans it can MISS damage
   * beyond the sample — e.g. 20 foreign failures fill the sample while a
   * `node_modules` failure sits outside it. Callers that gate on "is any path
   * matching X still unhealed?" MUST ask the whole ledger via this. Present on
   * the OpfsFsSync backend; absent on report literals / the memory backend
   * (there the sample IS the full set), where callers fall back to `failures`.
   */
  readonly anyFailure?: (
    predicate: (path: string, failure?: PersistFailure, loss?: PersistLoss) => boolean,
  ) => boolean;
}

/** {@link OpfsFsSync.flush} options (ADR-0359): `onProgress` observes REAL
 * settled counts over the flush-time watermark — `total` = ops pending at the
 * call, `persisted` = the subset since settled successfully. Events-out only;
 * never changes the drain. */
export interface FlushOptions {
  readonly onProgress?: (snapshot: FlushProgressSnapshot) => void;
}

/** Report-sample size: consumers read `failures[0]` + `total`; shipping the
 * whole ledger on every flush is waste, truncating the LEDGER (not just the
 * report) would make over-cap failures unhealable — `total` could then never
 * return to 0 after a big quota event. */
export const PERSIST_REPORT_SAMPLE = 20;

export interface TrackedPersistFailure {
  readonly failure: PersistFailure;
  readonly operationSequence: number;
  /** {@link PersistLoss}. */
  readonly attempt: number;
  group: number;
  /** Settled structural failure; timeouts instead retain the scheduler's real-operation fence. */
  subtreeSequence?: number;
  /** Replica: lost by a batch a sync request covered, or one after it (ADR-0682 §4); every next
   * batch captures the path again until a heal. */
  carried?: true | undefined;
}
