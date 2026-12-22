/**
 * ADR-0628 under concurrency (fault-classes: cache/concurrency): real Worker threads read while the
 * owner writes, compacting every few writes (8 KiB log) or turning the mirror off mid-run (4 KiB).
 * A read made after the owner's write returned sees it; no reader goes back in time or sees half an
 * operation.
 */
import { Worker } from 'node:worker_threads';
import { describe, expect, it } from 'vitest';
import { MemoryFsSync } from '../sync-mirror.ts';
import { STATE } from './log.ts';
import { ShmMirrorPublisher } from './publisher.ts';

interface ReaderReport {
  readonly local: number;
  readonly declined: number;
  readonly listed: number;
  readonly errors: readonly string[];
}

function started(worker: Worker): Promise<void> {
  return new Promise((resolve, reject) => {
    worker.once('message', () => resolve());
    worker.once('error', reject);
  });
}

function report(worker: Worker): Promise<ReaderReport> {
  return new Promise((resolve, reject) => {
    worker.once('message', resolve);
    worker.once('error', reject);
  });
}

describe('mirror readers in Worker threads', () => {
  // 8 KiB: the tree (≤ 2.8 KB) stays under half the log, compacting every few writes. 4 KiB: it
  // outgrows half the log once /r/d holds its window, so the mirror turns off under the readers.
  it.each([
    [8192, true],
    [4096, false],
  ])(
    'see every finished write and never a torn state (%i-byte log, stays on: %s)',
    async (bytes, staysOn) => {
      const store = new MemoryFsSync();
      store.mkdirSync('/r/d', { recursive: true });
      store.writeFileSync('/r/c', new Uint8Array(0));
      store.mkdirSync('/r/s/m/x', { recursive: true });
      const publisher = new ShmMirrorPublisher(store, bytes);
      publisher.cover('/r', publisher);
      const flags = new SharedArrayBuffer(8);
      const shared = new Int32Array(flags);
      const url = new URL('./fixtures/reader.ts', import.meta.url);
      const workers = [0, 1, 2].map(
        () => new Worker(url, { workerData: { buffer: publisher.buffer, flags } }),
      );
      try {
        await Promise.all(workers.map(started));
        const reports = workers.map(report);
        for (let i = 1; i <= 3000; i++) {
          publisher.writeFileSync('/r/c', new Uint8Array(i));
          Atomics.store(shared, 0, i);
          // A sliding window of names: a listing is one contiguous run, or the log tore an op.
          publisher.writeFileSync(`/r/d/${i}`, new Uint8Array(0));
          if (i > 5) publisher.rmSync(`/r/d/${i - 5}`, {});
          // A moved directory is in exactly one place in any listing.
          publisher.renameSync(i % 2 ? '/r/s/m' : '/r/s/n', i % 2 ? '/r/s/n' : '/r/s/m');
          if (i % 500 === 0) await new Promise((resolve) => setTimeout(resolve, 1));
        }
        Atomics.store(shared, 1, 1);
        const results = await Promise.all(reports);
        for (const result of results) {
          expect(result.errors).toEqual([]);
          expect(result.local).toBeGreaterThan(0);
          if (staysOn) expect(result.listed).toBeGreaterThan(0);
        }
        expect(new Int32Array(publisher.buffer, 0, 4)[STATE]).toBe(staysOn ? 1 : 0);
      } finally {
        Atomics.store(shared, 1, 1);
        await Promise.all(workers.map((worker) => worker.terminate()));
      }
    },
    60_000,
  );
});
