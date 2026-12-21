/**
 * Per-turn async fs write batcher: coalesces 2+ concurrent async fs mutations queued in the same
 * event-loop turn into ONE binary `fs.batch` sync-RPC round trip, preserving exact `ioTurn`
 * turn order (`setImmediate` -> `queueIoCompletion`), `inFlightIo` exit draining, and error shapes.
 */
import type { VfsErrorCode } from '@riftydev/vfs';
import { VfsError } from '@riftydev/vfs/internal';
import type { FsBatchOp } from '../ipc/fs-rpc-batch.ts';
import { toNodeFsError } from './fs-errors.ts';
import { fastMirrorOf } from './fs-fast-mirror.ts';
import { inFlightIo } from './fs-io-submitted.ts';
import { apply, ioTurn } from './fs-io-turn.ts';
import { syncMirror } from './fs-sync-mirror.ts';
import { sameRealmCallbacks } from './process-bootstrap-identity.ts';
import { clearImmediate, queueIoCompletion, setImmediate } from './timers.ts';

const PromisePrimordial = Promise;
const { add: setAdd, delete: setDelete } = Set.prototype;
const MAX_BATCH_BYTES = 640 * 1024;
const MAX_BATCH_OPS = 256;

export interface BatchSpec<T> {
  readonly op: FsBatchOp;
  readonly byteSize: number;
  readonly syscall: string;
  readonly path: string;
  readonly dest?: string;
  readonly mapResult: (value: unknown) => T;
}

interface QueuedEntry {
  readonly spec: BatchSpec<unknown>;
  readonly fallback: () => unknown;
  readonly owner: ReturnType<typeof sameRealmCallbacks>;
  readonly inFlight: Set<() => void>;
  readonly resolve: (value: unknown) => void;
  readonly reject: (error: unknown) => void;
  submitted: boolean;
  cancelCompletion: (() => void) | null;
  readonly end: () => void;
}

let queue: QueuedEntry[] = [];
let scheduledTurn: ReturnType<typeof setImmediate> | null = null;

function flushBatch(atEnd = false): void {
  if (scheduledTurn !== null) {
    clearImmediate(scheduledTurn);
    scheduledTurn = null;
  }
  const items = queue;
  queue = [];
  if (items.length === 0) return;

  for (const item of items) item.submitted = false;
  const mirror = syncMirror();
  const fast = fastMirrorOf(mirror);

  const settleOne = (item: QueuedEntry, ok: boolean, payload: unknown): void => {
    if (atEnd || item.owner?.retired()) return;
    item.cancelCompletion = queueIoCompletion(() => {
      apply(setDelete, item.inFlight, [item.end]);
      if (item.owner?.retired()) return;
      item.owner?.wake();
      const deliver = () => {
        if (ok) item.resolve(payload);
        else item.reject(payload);
      };
      if (item.owner) item.owner.run(deliver);
      else deliver();
    });
  };

  const runFallback = (item: QueuedEntry): void => {
    try {
      const val = item.owner ? item.owner.run(item.fallback) : item.fallback();
      settleOne(item, true, val);
    } catch (error) {
      settleOne(item, false, error);
    }
  };

  // Single-op turn or non-RPC store: skip batch framing overhead.
  if (fast === null || items.length === 1) {
    for (const item of items) runFallback(item);
    return;
  }

  let start = 0;
  while (start < items.length) {
    let end = start;
    let bytes = 0;
    while (
      end < items.length &&
      end - start < MAX_BATCH_OPS &&
      (end === start || bytes + (items[end] as QueuedEntry).spec.byteSize <= MAX_BATCH_BYTES)
    ) {
      bytes += (items[end] as QueuedEntry).spec.byteSize;
      end += 1;
    }
    const slice = items.slice(start, end);
    start = end;
    if (slice.length === 1) {
      runFallback(slice[0] as QueuedEntry);
      continue;
    }
    let replies: ReturnType<typeof fast.execBatchSync>;
    try {
      replies = fast.execBatchSync(slice.map((entry) => entry.spec.op));
    } catch {
      for (const entry of slice) runFallback(entry);
      continue;
    }
    for (let i = 0; i < slice.length; i++) {
      const entry = slice[i] as QueuedEntry;
      const reply = replies[i];
      if (!reply) {
        runFallback(entry);
        continue;
      }
      if (reply.ok) {
        try {
          const mapped = entry.owner
            ? entry.owner.run(() => entry.spec.mapResult(reply.value))
            : entry.spec.mapResult(reply.value);
          settleOne(entry, true, mapped);
        } catch (error) {
          settleOne(entry, false, error);
        }
      } else if (reply.code === 'ELINK') {
        runFallback(entry);
      } else {
        const vfsErr = new VfsError(reply.code as VfsErrorCode, reply.path, reply.message);
        settleOne(
          entry,
          false,
          toNodeFsError(vfsErr, entry.spec.syscall, entry.spec.path, entry.spec.dest),
        );
      }
    }
  }
}

export function ioTurnBatched<T>(spec: BatchSpec<T> | null, fallback: () => T): Promise<T> {
  if (spec === null || fastMirrorOf(syncMirror()) === null) return ioTurn(fallback);
  return new PromisePrimordial<T>((resolve, reject) => {
    const owner = sameRealmCallbacks();
    if (owner?.retired()) return;
    const inFlight = inFlightIo(owner);
    const entry: QueuedEntry = {
      spec: spec as BatchSpec<unknown>,
      fallback,
      owner,
      inFlight,
      resolve: resolve as (value: unknown) => void,
      reject,
      submitted: true,
      cancelCompletion: null,
      end: () => {
        apply(setDelete, inFlight, [entry.end]);
        entry.cancelCompletion?.();
        if (entry.submitted && !owner?.retired()) {
          // Process exit: flush the queued batch synchronously (no callbacks).
          flushBatch(true);
        }
      },
    };
    queue.push(entry);
    apply(setAdd, inFlight, [entry.end]);
    if (scheduledTurn === null) {
      scheduledTurn = setImmediate(() => flushBatch(false));
    }
  });
}
