/**
 * ADR-0628 under concurrency (fault-classes: cache/concurrency): real Worker threads read while the
 * owner rewrites the same entries, moves a directory back and forth, and adds and removes whole
 * subtrees — growing the buffer, rebuilding the table, reusing removed blocks. A read made after
 * the owner's write returned sees it; no reader goes back in time, sees half a call, or throws
 * anything the store would not.
 */
import { Worker } from 'node:worker_threads';
import { describe, expect, it } from 'vitest';
import { VfsError } from '../errors.ts';
import { MemoryFsSync } from '../sync-mirror.ts';
import { ShmMirrorClient } from './client.ts';
import { CAP, ROOT_PATH, ROOT_PATH_LEN, STATE, VER, mirrorBuffer } from './layout.ts';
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
  it.each([
    ['removed subtrees retired at once', true],
    ['removed subtrees retired only before growing', false],
  ])(
    'see every finished write and never a torn state (%s)',
    async (_name, eager) => {
      const store = new MemoryFsSync();
      store.mkdirSync('/r/d', { recursive: true });
      store.writeFileSync('/r/c', new Uint8Array(0));
      store.mkdirSync('/r/s/m/x', { recursive: true });
      const initialBytes = 64 * 1024;
      const publisher = new ShmMirrorPublisher(store, {
        initialBytes,
        schedule: eager ? (task) => task() : () => {},
      });
      publisher.cover('/r');
      const header = () => new Int32Array(publisher.buffer, 0, 8);
      const startCap = header()[CAP] as number;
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
          // A sliding window of names: a listing is one contiguous run, or a call tore.
          publisher.writeFileSync(`/r/d/${i}`, new Uint8Array(0));
          if (i > 5) publisher.rmSync(`/r/d/${i - 5}`, {});
          // A moved directory is in exactly one place in any listing.
          publisher.renameSync(i % 2 ? '/r/s/m' : '/r/s/n', i % 2 ? '/r/s/n' : '/r/s/m');
          // A subtree that comes and goes: growth, table rebuilds, blocks reused.
          if (i % 300 === 0) {
            publisher.mkdirSync('/r/big/a', { recursive: true });
            for (let k = 0; k < 400 + i / 3; k++) {
              publisher.writeFileSync(`/r/big/a/f${k}`, new Uint8Array(1));
            }
            publisher.rmSync('/r/big', { recursive: true });
          }
          if (i % 500 === 0) await new Promise((resolve) => setTimeout(resolve, 1));
        }
        Atomics.store(shared, 1, 1);
        const results = await Promise.all(reports);
        for (const result of results) {
          expect(result.errors).toEqual([]);
          expect(result.local).toBeGreaterThan(0);
          expect(result.listed).toBeGreaterThan(0);
        }
        // The run exercised what it claims to: still on, grown, the table rebuilt.
        expect(header()[STATE]).toBe(1);
        expect(publisher.buffer.byteLength).toBeGreaterThan(initialBytes);
        expect(header()[CAP]).toBeGreaterThan(startCap);
      } finally {
        Atomics.store(shared, 1, 1);
        await Promise.all(workers.map((worker) => worker.terminate()));
      }
    },
    120_000,
  );
});

describe('a reader while the owner rebinds the buffer to another store', () => {
  it('sees one store whole, or asks the owner; never a mix of the two', async () => {
    const names = 200;
    const stores = ['a', 'b'].map((prefix) => {
      const store = new MemoryFsSync();
      store.mkdirSync('/r/d', { recursive: true });
      for (let i = 0; i < names; i++) store.writeFileSync(`/r/d/${prefix}${i}`, new Uint8Array(1));
      return store;
    });
    // The buffer before either store, as at owner start; Workers get it before any bind.
    const buffer = mirrorBuffer();
    const publishers = stores.map((store) => new ShmMirrorPublisher(store, { buffer }));
    const flags = new SharedArrayBuffer(4);
    const url = new URL('./fixtures/rebind-reader.ts', import.meta.url);
    const workers = [0, 1, 2].map(() => new Worker(url, { workerData: { buffer, flags, names } }));
    try {
      await Promise.all(workers.map(started));
      const reports = workers.map(report) as unknown as Promise<{
        a: number;
        b: number;
        declined: number;
        errors: string[];
      }>[];
      const vers: number[] = [];
      for (let i = 0; i < 400; i++) {
        const publisher = publishers[i % 2] as ShmMirrorPublisher;
        publisher.cover('/r');
        // Sections of its own on top of the bind.
        publisher.writeFileSync(`/r/d/${i % 2 ? 'b' : 'a'}0`, new Uint8Array(2));
        vers.push(Atomics.load(new Int32Array(buffer, 0, 8), VER));
        // Each store stays bound for a while now and then, readers on it.
        if (i % 20 < 2) await new Promise((resolve) => setTimeout(resolve, 1));
        publisher.uncover();
      }
      Atomics.store(new Int32Array(flags), 0, 1);
      for (const result of await Promise.all(reports)) {
        expect(result.errors).toEqual([]);
        expect(result.a).toBeGreaterThan(0);
        expect(result.b).toBeGreaterThan(0);
      }
      // One count across every writer the buffer had.
      expect(vers.every((ver, i) => i === 0 || ver > (vers[i - 1] as number))).toBe(true);
    } finally {
      Atomics.store(new Int32Array(flags), 0, 1);
      await Promise.all(workers.map((worker) => worker.terminate()));
    }
  }, 120_000);
});

describe('a reader over bytes no writer produced', () => {
  /** Calls a guest makes; what each may end in: a value, `undefined` (owner), or a store error. */
  function settles(client: ShmMirrorClient, path: string): string | null {
    for (const call of [
      'existsSync',
      'statSync',
      'statSyncOrNull',
      'lstatSync',
      'readdirSync',
      'readlinkSync',
      'realpathSync',
    ] as const) {
      try {
        client[call](path);
      } catch (error) {
        if (!(error instanceof VfsError)) return `${call} ${path}: ${String(error)}`;
      }
    }
    return null;
  }

  it('terminates and throws nothing but a store error, whatever the buffer holds', () => {
    let state = 0x9e3779b9;
    const next = () => {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      return state;
    };
    const buffer = new SharedArrayBuffer(64 * 1024);
    const view = new Int32Array(buffer);
    const problems: string[] = [];
    for (let round = 0; round < 200; round++) {
      // Small words point inside the buffer, large ones outside it: both kinds of garbage.
      for (let i = 0; i < view.length; i++) {
        const word = next();
        view[i] = round % 2 ? word % view.length : word | 0;
      }
      Atomics.store(view, VER, 0);
      Atomics.store(view, STATE, 1);
      Atomics.store(view, ROOT_PATH, 100);
      Atomics.store(view, ROOT_PATH_LEN, 2);
      Atomics.store(view, 100, '/'.charCodeAt(0) | ('r'.charCodeAt(0) << 16));
      const client = new ShmMirrorClient(buffer);
      for (const path of ['/r', '/r/a', '/r/a/b/c', '/r/\u00e9/x', '/elsewhere']) {
        const problem = settles(client, path);
        if (problem) problems.push(problem);
      }
    }
    expect(problems).toEqual([]);
  });
});
