/**
 * ADR-0628 under concurrency (fault-classes: cache/concurrency): real Worker threads read while the
 * owner changes the store and publishes it again (`resync`), over and over: the same entries
 * rewritten, a directory moved back and forth, whole subtrees added and removed — growing the buffer
 * and the table. A read made after a resync returned sees it; no reader goes back in time, sees half
 * a snapshot, or throws anything the store would not.
 */
import { Worker } from 'node:worker_threads';
import { describe, expect, it } from 'vitest';
import { VfsError } from '../errors.ts';
import { MemoryFsSync } from '../sync-mirror.ts';
import { ShmMirrorClient } from './client.ts';
import {
  CAP,
  E_DATA,
  E_FIRST,
  type GrowableSharedArrayBuffer,
  ROOT,
  ROOT_PATH,
  ROOT_PATH_LEN,
  STATE,
  VER,
  mirrorBuffer,
} from './layout.ts';
import { ShmMirrorPublisher } from './publisher.ts';
import { MirrorWriter } from './writer.ts';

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
  it('see every finished resync and never a torn snapshot', async () => {
    const store = new MemoryFsSync();
    store.mkdirSync('/r/d', { recursive: true });
    store.writeFileSync('/r/c', new Uint8Array(0));
    store.mkdirSync('/r/s/m/x', { recursive: true });
    const initialBytes = 64 * 1024;
    const publisher = new ShmMirrorPublisher(store, { buffer: mirrorBuffer(initialBytes) });
    publisher.cover('/r');
    const header = () => new Int32Array(publisher.buffer, 0, 8);
    let maxCap = header()[CAP] as number;
    const startCap = maxCap;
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
        store.writeFileSync('/r/c', new Uint8Array(i));
        // A sliding window of names: a listing is one contiguous run, or a snapshot tore.
        store.writeFileSync(`/r/d/${i}`, new Uint8Array(0));
        if (i > 5) store.rmSync(`/r/d/${i - 5}`, {});
        // A moved directory is in exactly one place in any listing.
        store.renameSync(i % 2 ? '/r/s/m' : '/r/s/n', i % 2 ? '/r/s/n' : '/r/s/m');
        // A subtree that comes and goes: growth, a bigger table.
        if (i % 300 === 0) {
          store.mkdirSync('/r/big/a', { recursive: true });
          for (let k = 0; k < 400 + i / 3; k++) {
            store.writeFileSync(`/r/big/a/f${k}`, new Uint8Array(1));
          }
        }
        publisher.resync();
        Atomics.store(shared, 0, i);
        maxCap = Math.max(maxCap, header()[CAP] as number);
        if (i % 300 === 0) store.rmSync('/r/big', { recursive: true });
        if (i % 500 === 0) await new Promise((resolve) => setTimeout(resolve, 1));
      }
      Atomics.store(shared, 1, 1);
      const results = await Promise.all(reports);
      for (const result of results) {
        expect(result.errors).toEqual([]);
        expect(result.local).toBeGreaterThan(0);
        expect(result.listed).toBeGreaterThan(0);
      }
      // The run exercised what it claims to: still on, grown, a bigger table at times.
      expect(header()[STATE]).toBe(1);
      expect(publisher.buffer.byteLength).toBeGreaterThan(initialBytes);
      expect(maxCap).toBeGreaterThan(startCap);
    } finally {
      Atomics.store(shared, 1, 1);
      await Promise.all(workers.map((worker) => worker.terminate()));
    }
  }, 120_000);
});

/** Copied in many machine reads, odd: a tail after the last whole word. */
const FILE_BYTES = 100_001;

describe('a reader while the owner rebinds the buffer to another store', () => {
  it('sees one store whole, or asks the owner; never a mix of the two', async () => {
    const names = 200;
    const stores = ['a', 'b'].map((prefix) => {
      const store = new MemoryFsSync();
      store.mkdirSync('/r/d', { recursive: true });
      for (let i = 0; i < names; i++) store.writeFileSync(`/r/d/${prefix}${i}`, new Uint8Array(1));
      // The same path and length in both, every byte the store's own letter.
      store.writeFileSync('/r/c', new Uint8Array(FILE_BYTES).fill(prefix.charCodeAt(0)));
      return store;
    });
    // The buffer before either store, as at owner start; Workers get it before any bind.
    const buffer = mirrorBuffer();
    const publishers = stores.map((store) => new ShmMirrorPublisher(store, { buffer }));
    const flags = new SharedArrayBuffer(8);
    const url = new URL('./fixtures/rebind-reader.ts', import.meta.url);
    const workers = [0, 1, 2].map(
      () => new Worker(url, { workerData: { buffer, flags, names, size: FILE_BYTES } }),
    );
    try {
      await Promise.all(workers.map(started));
      const reports = workers.map(report) as unknown as Promise<{
        a: number;
        b: number;
        files: { a: number; b: number };
        declined: number;
        errors: string[];
      }>[];
      const vers: number[] = [];
      for (let i = 0; i < 400; i++) {
        const publisher = publishers[i % 2] as ShmMirrorPublisher;
        publisher.cover('/r');
        // A resync of its own on top of the bind.
        stores[i % 2]?.writeFileSync(`/r/d/${i % 2 ? 'b' : 'a'}0`, new Uint8Array(2));
        publisher.resync();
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
        expect(result.files.a).toBeGreaterThan(0);
        expect(result.files.b).toBeGreaterThan(0);
      }
      // One count across every writer the buffer had.
      expect(vers.every((ver, i) => i === 0 || ver > (vers[i - 1] as number))).toBe(true);
      // Every turn of the writer and nothing else: a cover and a resync are two each, an uncover one.
      // The readers' `+0` after each copy lost none and added none.
      expect(Atomics.load(new Int32Array(buffer, 0, 8), VER)).toBe(400 * 5);
    } finally {
      Atomics.store(new Int32Array(flags), 0, 1);
      await Promise.all(workers.map((worker) => worker.terminate()));
    }
  }, 120_000);
});

describe('a reader while the owner writes over the bytes it copies', () => {
  it.each([64, 4096])(
    '%i bytes of one turn, whole, or the owner is asked',
    async (size) => {
      const store = new MemoryFsSync();
      store.mkdirSync('/r', {});
      store.writeFileSync('/r/c', new Uint8Array(size));
      const buffer = mirrorBuffer();
      new ShmMirrorPublisher(store, { buffer }).cover('/r');
      const view = new Int32Array(buffer, 0, buffer.byteLength >> 2);
      const entry = Atomics.load(view, Atomics.load(view, ROOT) + E_FIRST);
      const bytes = new Uint8Array(buffer, Atomics.load(view, entry + E_DATA) * 4, size);
      const flags = new SharedArrayBuffer(12);
      const shared = new Int32Array(flags);
      const url = new URL('./fixtures/bytes-reader.ts', import.meta.url);
      const workers = [0, 1].map(
        (slot) => new Worker(url, { workerData: { buffer, flags, slot } }),
      );
      try {
        await Promise.all(workers.map(started));
        const reports = workers.map(report) as unknown as Promise<{ mixed: number }>[];
        const writer = new MirrorWriter(buffer as GrowableSharedArrayBuffer);
        // A publish writes its whole index before a file's bytes; here they come right after the off
        // turn, so a copy that ends late meets them.
        // Until each reader has copied under it, however late a busy machine runs one; the loop holds
        // this thread, so it carries its own limit.
        Atomics.store(shared, 1, 0);
        Atomics.store(shared, 2, 0);
        const least = () => Math.min(Atomics.load(shared, 1), Atomics.load(shared, 2));
        const limit = performance.now() + 40_000;
        for (let turn = 0; turn < 300_000 || least() < 1000; turn++) {
          if (turn % 1024 === 0 && performance.now() > limit) break;
          writer.setState(false);
          bytes.fill(turn);
          writer.setState(true);
          for (let spin = turn % 64; spin > 0; spin--) Atomics.load(view, VER);
        }
        Atomics.store(shared, 0, 1);
        for (const { mixed } of await Promise.all(reports)) expect(mixed).toBe(0);
        expect(least(), 'whole copies of the slower reader').toBeGreaterThanOrEqual(1000);
      } finally {
        Atomics.store(shared, 0, 1);
        await Promise.all(workers.map((worker) => worker.terminate()));
      }
    },
    60_000,
  );
});

describe('many readers of one snapshot', () => {
  it.each([2, 8])(
    '%i Workers copying at once: every read local, the count unmoved',
    async (n) => {
      const names = 200;
      const store = new MemoryFsSync();
      store.mkdirSync('/r/d', { recursive: true });
      for (let i = 0; i < names; i++) store.writeFileSync(`/r/d/a${i}`, new Uint8Array(1));
      store.writeFileSync('/r/c', new Uint8Array(FILE_BYTES).fill(97));
      const buffer = mirrorBuffer();
      new ShmMirrorPublisher(store, { buffer }).cover('/r');
      const flags = new SharedArrayBuffer(8);
      const shared = new Int32Array(flags);
      const url = new URL('./fixtures/rebind-reader.ts', import.meta.url);
      const workers = Array.from(
        { length: n },
        () => new Worker(url, { workerData: { buffer, flags, names, size: FILE_BYTES } }),
      );
      try {
        await Promise.all(workers.map(started));
        const reports = workers.map(report) as unknown as Promise<{
          files: { a: number };
          declined: number;
          errors: string[];
        }>[];
        // [1]: files read by all of them. A reader that met errors reports early: its errors, not a hang.
        let ended = false;
        const early = () => {
          ended = true;
        };
        Promise.race(reports).then(early, early);
        // Nor when every read goes to the owner: `declined` says so.
        const limit = performance.now() + 30_000;
        while (!ended && Atomics.load(shared, 1) < 200 * n && performance.now() < limit)
          await new Promise((r) => setTimeout(r, 1));
        Atomics.store(shared, 0, 1);
        for (const result of await Promise.all(reports)) {
          expect(result).toMatchObject({ errors: [], declined: 0 });
          expect(result.files.a).toBeGreaterThan(0);
        }
        expect(Atomics.load(new Int32Array(buffer, 0, 8), VER)).toBe(2);
      } finally {
        Atomics.store(shared, 0, 1);
        await Promise.all(workers.map((worker) => worker.terminate()));
      }
    },
    60_000,
  );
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
      'readFileBytesSync',
      'readFileRangeSync',
    ] as const) {
      try {
        client[call](path, 1, 100);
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
