/**
 * Declared, not fixed (backlog `vfs/opfs-stack-end-memory-ahead`, 2): the disk is stuck and what holds it is past its
 * report bound. A change near the end of the stack is then stored, and the record that it is blocked does not fit: its
 * call throws, and `flush()` waits until the disk answers. Counted and printed, one call at each of 61 heights × 17
 * one-slot steps (1 037), on code run 100, 200 and 400 times more, in this order. Red: a gross stop (the bounds below),
 * a `flush()` that still waits once the disk has answered, or no such position at all: the gap is closed, take this
 * file away and the case off the backlog.
 *
 * Measured 2027-01-01, Node v24.16.0, this file in vitest, two runs, at 100 / 200 / 400 (the build and the code's tier move
 * them: with plain Node the replica has more of them than `main`, see the backlog):
 * | | `main` 30df356868 | with the accounting |
 * |---|---|---|
 * | per-file `renameSync` of a file | 47 / 26 / 27 | 5–7 / 19–20 / 18 |
 * | per-file `renameSync` of a directory | 26 / 27 / 37 | 19 / 18 / 29 |
 * | replica `rmSync` of a file | 103 / 104 / 104 | 15 / 13 / 17 |
 * | replica `rmSync` of a directory | 93 / 97 / 94–97 | 22–77 / 21–79 / 21–86 |
 * | replica `renameSync` of a file | 94–96 / 94–97 / 94–97 | 21–86 / 21–86 / 21–86 |
 * Once the disk answered: 28 / 0 / 0 for the first on `main`, 0 elsewhere.
 */
import { afterEach, expect, it, vi } from 'vitest';
import type { DrainTimers } from './opfs-drain-scheduler.ts';
import { OpfsReplicaStore } from './opfs-replica-store.ts';
import { OpfsFsSync } from './opfs-sync.ts';

/** Runs `target` once, `height` frames above the end of the stack. */
function atHeight(height: number, target: () => void): void {
  const down = (): number => {
    let below: number;
    try {
      below = down() + 1;
    } catch (error) {
      if (!(error instanceof RangeError)) throw error;
      return 0;
    }
    if (below === height) target();
    return below;
  };
  down();
}
const SLOTS = Array.from({ length: 17 }, (_, n) => new Array<number>(n).fill(0));
const through = (call: () => void, ..._slots: number[]) => call();
const turn = () => new Promise<void>((resolve) => setImmediate(resolve));
const bytes = new Uint8Array([7]);

/** The OPFS native side, the absent browser API: answers at once, or once `free` was called. */
function stuckDisk() {
  let held: Promise<void> | undefined;
  let answer = () => {};
  return {
    io: async () => held,
    hold: () => {
      held = new Promise((resolve) => {
        answer = resolve;
      });
    },
    free: async () => {
      held = undefined;
      answer();
      for (let n = 0; n < 4; n += 1) await turn();
    },
  };
}

/** The drain's clock (the OS boundary): it stands; `expire` runs what is armed. */
function clock() {
  const armed = new Map<number, () => void>();
  let last = 0;
  const timers: DrainTimers = {
    now: () => 0,
    setTimeout: (run) => {
      last += 1;
      armed.set(last, run);
      return last as unknown as ReturnType<typeof setTimeout>;
    },
    clearTimeout: (id) => void armed.delete(id as unknown as number),
  };
  return {
    timers,
    expire: () => {
      for (const run of [...armed.values()]) run();
    },
  };
}

interface Subject {
  readonly fs: OpfsFsSync;
  readonly free: () => Promise<void>;
}

/** Sixteen writes hold every lane, all past the bound; one op behind them. */
async function perFile(): Promise<Subject> {
  const disk = stuckDisk();
  const { timers, expire } = clock();
  const directory = {
    getDirectoryHandle: async () => {
      await disk.io();
      return directory;
    },
    removeEntry: disk.io,
  };
  const fs = new OpfsFsSync(
    directory as unknown as FileSystemDirectoryHandle,
    { readFile: async () => bytes, writeFile: disk.io, rm: disk.io },
    { timers },
  );
  fs.mkdirSync('/d');
  fs.writeFileSync('/d/f', bytes);
  await fs.flush();
  disk.hold();
  for (let lane = 0; lane < 16; lane += 1) fs.writeFileSync(`/lane${lane}`, bytes);
  expire();
  fs.writeFileSync('/d/f', bytes);
  return { fs, free: disk.free };
}

/** A batch in flight, past the bound; one op behind it. */
async function replica(): Promise<Subject> {
  const disk = stuckDisk();
  const { timers, expire } = clock();
  const files = new Map<string, Uint8Array<ArrayBuffer>>();
  const file = (name: string) => ({
    getFile: async () => new File([files.get(name) ?? new Uint8Array()], name),
    createSyncAccessHandle: async () => ({ close() {} }),
    createWritable: async () => {
      let next = new Uint8Array();
      return {
        write: async (data: Uint8Array<ArrayBuffer>) => {
          next = new Uint8Array(data);
        },
        close: async () => {
          await disk.io();
          files.set(name, next);
        },
        abort: async () => {},
      };
    },
  });
  const directory = {
    getDirectoryHandle: async () => directory,
    async *[Symbol.asyncIterator]() {
      yield ['.rifty-replica-v1', directory];
    },
    getFileHandle: async (name: string, options?: { create?: boolean }) => {
      if (!files.has(name) && !options?.create) throw new DOMException('missing', 'NotFoundError');
      return file(name);
    },
    removeEntry: async (name: string) => files.delete(name),
  };
  const root = directory as unknown as FileSystemDirectoryHandle;
  const no = () => Promise.reject(new Error('the replica has its image'));
  const { store, images } = await OpfsReplicaStore.open(root);
  const fs = new OpfsFsSync(
    root,
    { readFile: no, writeFile: no, rm: no },
    { replica: store, initialImage: images, timers },
  );
  fs.mkdirSync('/d');
  fs.writeFileSync('/d/f', bytes);
  await fs.flush();
  disk.hold();
  fs.writeFileSync('/first', bytes);
  void fs.flush();
  await turn();
  expire();
  fs.writeFileSync('/behind', bytes);
  return { fs, free: disk.free };
}

/** Whether `flush()` answers: at once while the disk is stuck, for it has nothing to wait for but the disk; within a
 * second of the host's (a hang guard) once the disk answers, whose commit takes digests of the host's threads. */
async function answers(fs: OpfsFsSync, guard: number): Promise<boolean> {
  let done = false;
  const flushed = fs.flush().then(() => {
    done = true;
  });
  for (let n = 0; n < 20 && !done; n += 1) await turn();
  if (!done && guard > 0)
    await Promise.race([flushed, new Promise((resolve) => setTimeout(resolve, guard))]);
  return done;
}

async function sweep(make: () => Promise<Subject>, call: (fs: OpfsFsSync) => void, warm: number) {
  for (let n = 0; n < warm; n += 1) {
    const { fs, free } = await make();
    call(fs);
    await free();
  }
  atHeight(-1, () => {});
  for (const slots of SLOTS) through(() => {}, ...slots);
  let stuck = 0;
  let after = 0;
  for (let height = 1; height < 62; height += 1)
    for (const slots of SLOTS) {
      const { fs, free } = await make();
      atHeight(height, () =>
        through(
          () => {
            try {
              call(fs);
            } catch (error) {
              if (!(error instanceof RangeError)) throw error;
            }
          },
          ...slots,
        ),
      );
      if (!(await answers(fs, 0))) stuck += 1;
      await free();
      if (!(await answers(fs, 1_000))) after += 1;
    }
  return { stuck, after };
}

vi.stubGlobal(
  'FileSystemFileHandle',
  class {
    createSyncAccessHandle() {}
    createWritable() {}
  },
);
afterEach(() => void vi.restoreAllMocks());

const CASES: readonly [string, () => Promise<Subject>, (fs: OpfsFsSync) => void][] = [
  ['per-file renameSync of a file', perFile, (fs) => fs.renameSync('/d/f', '/d/g')],
  ['per-file renameSync of a directory', perFile, (fs) => fs.renameSync('/d', '/e')],
  ['replica rmSync of a file', replica, (fs) => fs.rmSync('/d/f')],
  ['replica rmSync of a directory', replica, (fs) => fs.rmSync('/d', { recursive: true })],
  ['replica renameSync of a file', replica, (fs) => fs.renameSync('/d/f', '/d/g')],
];
for (const [name, make, call] of CASES)
  it(`declared: ${name} near the end of the stack, the disk stuck past the bound: flush() waits for the disk`, async () => {
    const counts: { stuck: number; after: number }[] = [];
    for (const warm of [100, 200, 400]) counts.push(await sweep(make, call, warm));
    console.log(
      `declared: ${name}: ${counts.map(({ stuck }) => stuck).join(' / ')} of 1037 at 100 / 200 / 400; once the disk answered ${counts.map(({ after }) => after).join(' / ')}`,
    );
    const most = Math.max(...counts.map(({ stuck }) => stuck));
    expect(most).toBeGreaterThan(0);
    expect(most).toBeLessThan(200); // a gross stop
    expect(Math.max(...counts.map(({ after }) => after))).toBeLessThan(20); // observed 0
  }, 120_000);
