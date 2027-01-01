/**
 * Fault class: torn-state at the end of the stack (E07; docs/process/rules/fault-classes.md). A program
 * that recurses deep enough makes any call it reaches throw `RangeError`, a sync fs call included, and may
 * catch it and go on. Each row runs one call at every distance from the end of the stack, frame by frame
 * and in steps of one stack slot (a spread of 0–16 arguments under it), so every call inside it gets to be
 * the one that throws — a sweep, never one guessed depth. Each function runs once at the bottom first: a
 * lazy compile at the end of the stack fails every time and would hide every call after it.
 *
 * Oracle, once an op was offered to the drain and wherever the call threw: a change the program's memory
 * holds is on disk or in the next `flush()` as a failure; replica: after the next write a reopen is the live
 * tree and no failure is left. Not judged, backlog `vfs/opfs-stack-end-memory-ahead`: a throw before the
 * offer.
 * The OPFS native side is the absent browser API (a map of files); the per-file surface a map of paths. The
 * drain's clock is supplied (the OS boundary), an inert one: no row waits on time.
 */
import { createHook } from 'node:async_hooks';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { replicaRetry } from './fs-sync.ts';
import { type DrainTimers, OpfsDrainScheduler } from './opfs-drain-scheduler.ts';
import { OpfsReplicaStore } from './opfs-replica-store.ts';
import { OpfsFsSync, type PairedAsyncSurface } from './opfs-sync.ts';

/** Runs `target` once, `height` frames above the end of the stack (it measures itself, whatever the tier). */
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
/** Heights past the last throw a sweep goes on: the window ends where a call never throws. */
const CLEAR = 4;
const MAX_HEIGHT = 5_000;

interface Trial {
  /** What the call threw, if it did. */
  readonly error: unknown;
}

/** The stacks of the throws a sweep met: the call's own, and what a drain reported (`seen`). */
const seen: string[] = [];
const met = (fragment: string) => seen.some((stack) => stack.includes(fragment));

/**
 * Every distance, twice — on code as compiled so far, then after `warm` calls at the bottom (a frame's size, and so where a throw lands, depends on the tier): `call` once
 * at each height and stack slot, from a fresh `make()`, until {@link CLEAR} heights in a row never
 * throw; `judge` after each, at the bottom. No rejection is left unhandled at any of them.
 */
async function sweep<T>(
  make: () => Promise<T> | T,
  call: (subject: T) => void,
  judge: (subject: T, trial: Trial) => Promise<void> | void,
  warm = 400,
): Promise<void> {
  seen.length = 0;
  const unhandled: unknown[] = [];
  const onUnhandled = (reason: unknown) => void unhandled.push(reason);
  process.on('unhandledRejection', onUnhandled);
  try {
    for (const pass of ['cold', 'warm'])
      for (let index = 0; index < (pass === 'cold' ? 1 : warm); index += 1) {
        call(await make());
        if (pass === 'cold' || index === warm - 1) {
          atHeight(-1, () => {});
          for (const slots of SLOTS) through(() => {}, ...slots);
          await sweepOnce(make, call, judge);
        }
      }
    await new Promise((resolve) => hostSetTimeout(resolve, 0));
  } finally {
    process.off('unhandledRejection', onUnhandled);
  }
  expect(unhandled.map(String)).toEqual([]);
}

async function sweepOnce<T>(
  make: () => Promise<T> | T,
  call: (subject: T) => void,
  judge: (subject: T, trial: Trial) => Promise<void> | void,
): Promise<void> {
  let lastThrow = 0;
  for (let height = 1; height <= lastThrow + CLEAR || lastThrow === 0; height++) {
    if (height > MAX_HEIGHT) throw new Error(`no end of the throws below ${MAX_HEIGHT} frames`);
    for (const slots of SLOTS) {
      const subject = await make();
      const before = seen.length;
      let error: unknown;
      atHeight(height, () =>
        through(
          () => {
            try {
              call(subject);
            } catch (thrown) {
              error = thrown;
            }
          },
          ...slots,
        ),
      );
      if (error !== undefined) seen.push(String((error as Error).stack));
      await judge(subject, { error });
      if (seen.length > before) lastThrow = height; // an async call's throw is its rejection
    }
  }
}

const offered = (fs: OpfsFsSync) =>
  (fs as unknown as { readonly ledger: { readonly offered: number } }).ledger.offered;
const readyAt = new WeakMap<OpfsFsSync, number>();
/** The mount as its call finds it. */
const ready = (fs: OpfsFsSync) => {
  readyAt.set(fs, offered(fs));
  return fs;
};
/** A throw once an op was offered to the drain (the rows' scope; see the header), wherever it came from. */
const inDrain = (fs: OpfsFsSync, { error }: Trial) => {
  const before = readyAt.get(fs);
  if (before === undefined) throw new Error('the row did not mark its mount ready');
  // Either sign: the count alone would not see a throw it failed to count.
  return (
    error instanceof RangeError &&
    (offered(fs) > before || String(error.stack).includes('OpfsDrainScheduler.'))
  );
};

const hostSetTimeout = globalThis.setTimeout;
/** The drain's clock (see the header): it stands, and arms nothing. */
const INERT = {
  now: () => 0,
  setTimeout: () => 0 as unknown as ReturnType<typeof setTimeout>,
  clearTimeout: () => {},
};
/** Settled within `ms` — a hang guard, not a claim about speed. */
async function within<T>(promise: Promise<T>, ms: number): Promise<{ value: T } | 'hang'> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const hang = new Promise<'hang'>((resolve) => {
    timer = hostSetTimeout(() => resolve('hang'), ms);
  });
  try {
    return await Promise.race([promise.then((value) => ({ value })), hang]);
  } finally {
    clearTimeout(timer);
  }
}
/** Settled once the microtasks run out — what an op whose I/O answers in microtasks must do. */
async function inTurn<T>(promise: Promise<T>): Promise<{ value: T } | 'hang'> {
  const turn = new Promise<'hang'>((resolve) => setImmediate(() => resolve('hang')));
  return await Promise.race([promise.then((value) => ({ value })), turn]);
}

let stackTraceLimit: number;
beforeAll(() => {
  stackTraceLimit = Error.stackTraceLimit;
  Error.stackTraceLimit = 50; // the drain's frame within reach of a throw in a deep callee
});
afterAll(() => {
  Error.stackTraceLimit = stackTraceLimit;
});

/** The disk: one directory of files, each replaced on `close`. */
function nativeOpfs(
  files: Map<string, Uint8Array<ArrayBuffer>>,
  landing: () => Promise<void> = async () => {},
): FileSystemDirectoryHandle {
  class NativeFile {
    constructor(readonly name: string) {}
    async getFile() {
      return new File([files.get(this.name) ?? new Uint8Array()], this.name);
    }
    async createSyncAccessHandle() {
      return { close() {} };
    }
    async createWritable() {
      let next = new Uint8Array();
      return {
        write: async (bytes: Uint8Array<ArrayBuffer>) => {
          next = new Uint8Array(bytes);
        },
        close: async () => {
          await landing();
          files.set(this.name, next as Uint8Array<ArrayBuffer>);
        },
        abort: async () => {},
      };
    }
  }
  vi.stubGlobal('FileSystemFileHandle', NativeFile);
  const directory = {
    getDirectoryHandle: async () => directory,
    async *[Symbol.asyncIterator]() {
      yield ['.rifty-replica-v1', directory];
    },
    async getFileHandle(name: string, options?: { create?: boolean }) {
      if (!files.has(name) && !options?.create) throw new DOMException('missing', 'NotFoundError');
      return new NativeFile(name);
    },
    removeEntry: async (name: string) => files.delete(name),
  };
  return directory as unknown as FileSystemDirectoryHandle;
}

const replicaSurface: PairedAsyncSurface = {
  readFile: () => Promise.reject(new Error('replica reads its image')),
  writeFile: () => Promise.reject(new Error('replica writes its image')),
  rm: () => Promise.reject(new Error('replica writes its image')),
};

const mounted: OpfsFsSync[] = [];
async function mount(
  files: Map<string, Uint8Array<ArrayBuffer>>,
  landing?: () => Promise<void>,
  timers: DrainTimers = INERT,
  { Fs, Store } = { Fs: OpfsFsSync, Store: OpfsReplicaStore },
): Promise<OpfsFsSync> {
  const { store, images } = await Store.open(nativeOpfs(files, landing));
  const fs = new Fs(nativeOpfs(files), replicaSurface, {
    replica: store,
    initialImage: images,
    timers,
  });
  mounted.push(fs);
  return fs;
}

/** The tree as a program sees it: kind, mode, mtime, bytes or target per path. */
function walk(fs: OpfsFsSync): Map<string, string> {
  const out = new Map<string, string>();
  const visit = (path: string) => {
    const st = fs.lstatSync(path);
    if (st.isSymbolicLink) out.set(path, `link ${fs.readlinkSync(path)}`);
    else if (st.isDirectory) {
      out.set(path, `dir ${st.mode} ${st.mtime}`);
      for (const d of fs.readdirSync(path))
        visit(path === '/' ? `/${d.name}` : `${path}/${d.name}`);
    } else
      out.set(
        path,
        `file ${st.mode} ${st.mtime} ${Array.from(fs.readFileBytesSync(path)).join(',')}`,
      );
  };
  visit('/');
  return out;
}

beforeEach(() => {
  vi.spyOn(OpfsFsSync, 'isSupported').mockReturnValue(true);
});
afterEach(() => {
  for (const fs of mounted.splice(0)) fs.closeAll();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const bytes = new Uint8Array([7]);
const REPLICA_CALLS: Record<string, (fs: OpfsFsSync) => void> = {
  writeFileSync: (fs) => fs.writeFileSync('/d/x', bytes),
  mkdirSync: (fs) => fs.mkdirSync('/d/m'),
  rmSync: (fs) => fs.rmSync('/d/f'),
  renameSync: (fs) => fs.renameSync('/d/f', '/d/g'),
  chmodSync: (fs) => fs.chmodSync('/d/f', 0o600),
  utimes: (fs) => fs.utimes('/d/f', 1_000, 2_000),
  symlinkSync: (fs) => fs.symlinkSync('/d/f', '/d/l'),
  'writeFileSync, rmSync and chmodSync, each caught,': (fs) => {
    let thrown: unknown;
    for (const change of [
      () => fs.writeFileSync('/d/x', bytes),
      () => fs.rmSync('/d/f'),
      () => fs.chmodSync('/d', 0o700),
    ])
      try {
        change();
      } catch (error) {
        thrown = error;
      }
    if (thrown) throw thrown;
  },
};

for (const [name, call] of Object.entries(REPLICA_CALLS))
  it(
    `replica ${name} at every distance from the end of the stack: what memory holds is saved or reported, and saved after the next write`,
    {
      timeout: 120_000,
    },
    async () => {
      const wrong: string[] = [];
      let reported = 0;
      let files = new Map<string, Uint8Array<ArrayBuffer>>();
      await sweep(
        async () => {
          files = new Map();
          const fs = await mount(files);
          fs.mkdirSync('/d');
          fs.writeFileSync('/d/f', bytes);
          await fs.flush();
          return ready(fs);
        },
        call,
        async (fs, trial) => {
          if (!inDrain(fs, trial)) return;
          // Several changes: one that threw before its offer is not judged, so its trial is not.
          if (name.includes(',') && offered(fs) - (readyAt.get(fs) ?? 0) < 3) return;
          const at = String((trial.error as Error).stack)
            .split('\n')[1]
            ?.trim();
          const first = await within(fs.flush(), 5_000);
          if (first === 'hang') throw new Error(`flush never settles; threw ${at}`);
          reported += first.value.total;
          const live = walk(fs);
          const disk = walk(await mount(new Map(files)));
          if (first.value.total === 0 && JSON.stringify([...disk]) !== JSON.stringify([...live]))
            wrong.push(`flush answers 0 failures, the disk is not memory; threw ${at}`);
          fs.writeFileSync('/later', bytes);
          const next = await within(fs.flush(), 5_000);
          if (next === 'hang') throw new Error(`the next flush never settles; threw ${at}`);
          if (next.value.total > 0) wrong.push(`a failure outlives the next write; threw ${at}`);
          const reopened = walk(await mount(new Map(files)));
          if (JSON.stringify([...reopened]) !== JSON.stringify([...walk(fs)]))
            wrong.push(`after the next write a reopen is not memory; threw ${at}`);
        },
      );
      expect(met('OpfsDrainScheduler.enqueue')).toBe(true);
      expect(reported).toBeGreaterThan(0); // a throw past the offer is loud
      expect([...new Set(wrong)]).toEqual([]);
    },
  );

/** The first line of a trial's throw: where it was. */
const site = ({ error }: Trial) =>
  error instanceof Error ? String(error.stack).split('\n')[1]?.trim() : 'nothing';

const same = (a: OpfsFsSync, b: OpfsFsSync) =>
  JSON.stringify([...walk(a)]) === JSON.stringify([...walk(b)]);

for (const before of ['queued', 'in flight'])
  it(
    `replica writeFileSync with a batch ${before} at every distance from the end of the stack: the next write saves it and ends its failure`,
    {
      timeout: 120_000,
    },
    async () => {
      const wrong: string[] = [];
      let files = new Map<string, Uint8Array<ArrayBuffer>>();
      let land = () => {};
      let landing = Promise.resolve();
      await sweep(
        async () => {
          files = new Map();
          landing = Promise.resolve();
          const fs = await mount(files, () => landing);
          fs.writeFileSync('/x', new Uint8Array([0]));
          await fs.flush();
          if (before === 'in flight')
            landing = new Promise((resolve) => {
              land = resolve;
            });
          fs.writeFileSync(before === 'in flight' ? '/x' : '/other', new Uint8Array([1]));
          if (before === 'in flight') void fs.flush();
          return ready(fs);
        },
        (fs) => fs.writeFileSync('/x', new Uint8Array([2])),
        async (fs, trial) => {
          land();
          if (!inDrain(fs, trial)) return void (await fs.flush());
          const first = (await fs.flush()).total;
          // The batch still queued captures the change, and so ends its failure itself.
          if (first > 0 && before === 'queued')
            wrong.push(`saved, yet a failure; threw ${site(trial)}`);
          if (first === 0 && !same(fs, await mount(new Map(files))))
            wrong.push(`flush answers 0 failures, the disk is not memory; threw ${site(trial)}`);
          fs.writeFileSync('/later', bytes);
          if ((await fs.flush()).total > 0)
            wrong.push(`a failure outlives the next write; threw ${site(trial)}`);
          if (!same(fs, await mount(new Map(files))))
            wrong.push(`after the next write a reopen is not memory; threw ${site(trial)}`);
        },
      );
      expect(met('OpfsDrainScheduler.enqueue')).toBe(true);
      expect([...new Set(wrong)]).toEqual([]);
    },
  );

const READS: Record<string, (fs: OpfsFsSync) => unknown> = {
  syncFile: (fs) => fs.syncFile('/x'),
  isPersistenceClean: (fs) => fs.isPersistenceClean('/x'),
};
for (const [name, read] of Object.entries(READS))
  it(
    `replica ${name} at every distance from the end of the stack keeps the failure of a write the drain never got`,
    {
      timeout: 120_000,
    },
    async () => {
      const wrong: string[] = [];
      let files = new Map<string, Uint8Array<ArrayBuffer>>();
      let height = 1;
      let marked = 0;
      await sweep(
        async () => {
          for (; ; height += 1) {
            if (height > MAX_HEIGHT) throw new Error('no write threw inside the drain');
            files = new Map();
            const fs = await mount(files);
            fs.writeFileSync('/x', new Uint8Array([0]));
            await fs.flush();
            ready(fs);
            let error: unknown;
            atHeight(height, () => {
              try {
                fs.writeFileSync('/x', bytes);
              } catch (thrown) {
                error = thrown;
              }
            });
            if (inDrain(fs, { error })) return fs;
            if (error === undefined) height = 0; // past the window (a tier change): from its start
          }
        },
        (fs) => void Promise.resolve(read(fs)).catch(() => {}), // EIO is its answer
        async (fs, trial) => {
          marked += 1;
          const { total } = await fs.flush();
          if (total === 0 && !same(fs, await mount(new Map(files))))
            wrong.push(`flush answers 0 failures, the disk is not memory; threw ${site(trial)}`);
        },
        20,
      );
      expect(marked).toBeGreaterThan(0);
      expect(met('PersistLedger')).toBe(true);
      expect([...new Set(wrong)]).toEqual([]);
    },
  );

/** `/p/old` is on the disk, its move to `/g` refused by a full one. */
async function refusedRename(files: Map<string, Uint8Array<ArrayBuffer>>) {
  let full = false;
  const fs = await mount(files, async () => {
    if (full) throw new DOMException('full', 'QuotaExceededError');
  });
  fs.mkdirSync('/p');
  fs.writeFileSync('/p/old', bytes);
  await fs.flush();
  full = true;
  fs.renameSync('/p', '/g');
  await fs.flush();
  return {
    fs,
    freed: () => {
      full = false;
    },
  };
}

it(
  'replica retry of a refused rename at every distance from the end of the stack: what was saved under its target stays',
  {
    timeout: 120_000,
  },
  async () => {
    const wrong: string[] = [];
    let files = new Map<string, Uint8Array<ArrayBuffer>>();
    await sweep(
      async () => {
        files = new Map();
        const { fs, freed } = await refusedRename(files);
        freed();
        fs.writeFileSync('/g/a', bytes);
        fs.writeFileSync('/g/b', bytes);
        await fs.flush();
        return ready(fs);
      },
      (fs) => {
        const retry = replicaRetry(fs);
        if (!retry) throw new Error('no retry');
        retry(() => true);
      },
      async (fs, trial) => {
        if (!inDrain(fs, trial)) return;
        fs.writeFileSync('/later', bytes);
        if ((await fs.flush()).total === 0 && !same(fs, await mount(new Map(files))))
          wrong.push(`flush answers 0 failures, the disk is not memory; threw ${site(trial)}`);
      },
      20,
    );
    expect(met('OpfsDrainScheduler.enqueue')).toBe(true);
    expect([...new Set(wrong)]).toEqual([]);
  },
);

it('replica: a refused rename, then a refused synced chmod of its target: the landing keeps every entry under it', async () => {
  const files = new Map<string, Uint8Array<ArrayBuffer>>();
  const { fs, freed } = await refusedRename(files);
  fs.chmodSync('/g', 0o700);
  fs.syncFile('/later', true);
  await fs.flush();
  freed();
  fs.writeFileSync('/later', bytes);
  await fs.flush();
  expect((await mount(new Map(files))).existsSync('/g/old')).toBe(true);
});

/** Per-file: a disk of paths (a directory's value is `dir`), and a mount over it. `landing`: what a write waits for. */
function perFile(
  timers?: DrainTimers,
  landing: () => Promise<void> = async () => {},
  { Fs } = { Fs: OpfsFsSync },
) {
  const disk = new Map<string, string>();
  const remove = async (path: string) => {
    for (const key of [...disk.keys()])
      if (key === path || key.startsWith(`${path}/`)) disk.delete(key);
  };
  const surface: PairedAsyncSurface = {
    readFile: () => Promise.reject(new Error('not read here')),
    writeFile: async (path, data) => {
      const written = Array.from(data).join(',');
      await landing();
      disk.set(path, written);
    },
    rm: remove,
  };
  const directory = (at: string): unknown => ({
    getDirectoryHandle: async (name: string, options?: { create?: boolean }) => {
      const path = `${at}/${name}`;
      if (!disk.has(path) && !options?.create) throw new DOMException('missing', 'NotFoundError');
      if (!disk.has(path)) disk.set(path, 'dir');
      return directory(path);
    },
    removeEntry: async (name: string) => remove(`${at}/${name}`),
  });
  const root = directory('') as FileSystemDirectoryHandle;
  const fs = new Fs(root, surface, timers ? { timers } : {});
  mounted.push(fs);
  return { fs, disk };
}

/** The disk holds what a program sees. */
const saved = ({ fs, disk }: ReturnType<typeof perFile>) => {
  const seenPaths = [...walk(fs)].filter(([path]) => path !== '/');
  return (
    seenPaths.length === disk.size &&
    seenPaths.every(([path, entry]) =>
      entry.startsWith('dir') ? disk.get(path) === 'dir' : entry.endsWith(` ${disk.get(path)}`),
    )
  );
};

it('per-file renameSync of a directory queued behind a timed-out write is no lost op: it lands and leaves no failure', async () => {
  let expire = () => {};
  let answer = () => {};
  const hanging = new Promise<void>((resolve) => {
    answer = resolve;
  });
  const fs = new OpfsFsSync(
    nativeOpfs(new Map()),
    {
      readFile: () => Promise.reject(new Error('not read here')),
      writeFile: (path) => (path === '/d/f' ? hanging : Promise.resolve()),
      rm: async () => {},
    },
    {
      timers: {
        ...INERT,
        setTimeout: (run) => {
          expire = run;
          return INERT.setTimeout();
        },
      },
    },
  );
  mounted.push(fs);
  fs.mkdirSync('/d');
  await fs.flush();
  fs.writeFileSync('/d/f', bytes);
  expire(); // the write's own watchdog, the last armed
  fs.renameSync('/d', '/e'); // reported blocked from inside its hand-off
  expect((await fs.flush()).total).toBeGreaterThan(0);
  answer();
  await fs.fence();
  expect((await fs.flush()).failures).toEqual([]);
});

const seeded = async (fs: OpfsFsSync) => {
  fs.mkdirSync('/d');
  fs.writeFileSync('/d/f', bytes);
  await fs.flush();
};

const PER_FILE_CALLS: Record<string, (fs: OpfsFsSync) => void> = {
  mkdirSync: (fs) => fs.mkdirSync('/d/m'),
  writeFileSync: (fs) => fs.writeFileSync('/d/x', bytes),
  rmSync: (fs) => fs.rmSync('/d/f'),
  'rmSync of a directory': (fs) => fs.rmSync('/d', { recursive: true }),
  renameSync: (fs) => fs.renameSync('/d/f', '/d/g'),
  'renameSync of a directory': (fs) => fs.renameSync('/d', '/e'),
};
/** The realm's own clock arms a timer in more stack than a supplied one: another place to throw. */
const PER_FILE_DRAINS = {
  'an idle drain': { timers: INERT, ahead: 0 },
  'an idle drain on its own clock': { timers: undefined, ahead: 0 },
  'every lane taken': { timers: INERT, ahead: 16 },
};
for (const [state, { timers, ahead }] of Object.entries(PER_FILE_DRAINS))
  for (const [name, call] of Object.entries(PER_FILE_CALLS))
    it(
      `per-file ${name}, ${state}, at every distance from the end of the stack, thrown or not: saved or reported, never both, and flush settles`,
      {
        timeout: 120_000,
      },
      async () => {
        const wrong: string[] = [];
        let judged = 0;
        let reported = 0;
        await sweep(
          async () => {
            let land = () => {};
            let landing = Promise.resolve();
            const subject = perFile(timers, () => landing);
            subject.fs.mkdirSync('/d');
            subject.fs.writeFileSync('/d/f', bytes);
            await subject.fs.flush();
            if (ahead > 0)
              landing = new Promise((resolve) => {
                land = resolve;
              });
            for (let index = 0; index < ahead; index += 1)
              subject.fs.writeFileSync(`/ahead${index}`, bytes);
            ready(subject.fs);
            return { ...subject, land };
          },
          ({ fs }) => call(fs),
          async (subject, trial) => {
            subject.land();
            // Its bound is time, not a turn: `flush()` settles or the drain has stopped for good.
            const flushed = await within(subject.fs.flush(), 1_000);
            if (flushed === 'hang') throw new Error(`flush never settles; threw ${site(trial)}`);
            // A throw before the offer: backlog vfs/opfs-stack-end-memory-ahead.
            if (trial.error !== undefined && !inDrain(subject.fs, trial)) return;
            judged += 1;
            const { total } = flushed.value;
            if (total > 0) reported += 1;
            // Its failure is not the call's: the sweep goes on past it as past a throw.
            if (total > 0 && trial.error === undefined) seen.push('');
            if (saved(subject) === total > 0)
              wrong.push(
                `saved: ${total === 0 ? 'no' : 'yes'}, failures: ${total}; threw ${site(trial)}`,
              );
          },
        );
        expect(met('OpfsDrainScheduler.enqueue')).toBe(true);
        expect(judged).toBeGreaterThan(reported);
        expect(reported).toBeGreaterThan(0);
        expect([...new Set(wrong)]).toEqual([]);
      },
    );

it(
  'per-file writeFileSync at every distance from the end of the stack: the next write of the path ends its failure',
  {
    timeout: 120_000,
  },
  async () => {
    const wrong: string[] = [];
    let reported = 0;
    await sweep(
      () => {
        const subject = perFile(INERT);
        ready(subject.fs);
        return subject;
      },
      ({ fs }) => fs.writeFileSync('/x', bytes),
      async ({ fs }, trial) => {
        if (!inDrain(fs, trial)) return;
        const flushed = await inTurn(fs.flush());
        if (flushed === 'hang') throw new Error(`flush never settles; threw ${site(trial)}`);
        reported += flushed.value.total;
        fs.writeFileSync('/x', bytes);
        if ((await fs.flush()).total > 0)
          wrong.push(`a failure outlives the next write of its path; threw ${site(trial)}`);
      },
    );
    expect(reported).toBeGreaterThan(0);
    expect([...new Set(wrong)]).toEqual([]);
  },
);

it('per-file: a write whose surface throws in the call is one failure of its path, and the next write ends it', async () => {
  let full = true;
  const fs = new OpfsFsSync(
    nativeOpfs(new Map()),
    {
      readFile: () => Promise.reject(new Error('not read here')),
      writeFile: () => {
        if (full) throw new RangeError('Maximum call stack size exceeded');
        return Promise.resolve();
      },
      rm: async () => {},
    },
    { timers: INERT },
  );
  mounted.push(fs);
  fs.writeFileSync('/x', bytes);
  expect((await fs.flush()).failures.map(({ path }) => path)).toEqual(['/x']);
  full = false;
  fs.writeFileSync('/x', bytes);
  expect((await fs.flush()).failures).toEqual([]);
});

for (const layout of ['per-file', 'replica'])
  it(
    `${layout} writeFileSync behind an op that timed out, at every distance from the end of the stack: flush answers while that op still hangs`,
    {
      timeout: 120_000,
    },
    async () => {
      let judged = 0;
      await sweep(
        async () => {
          let hangs = false;
          let land = () => {};
          const landing = new Promise<void>((resolve) => {
            land = resolve;
          });
          const wait = async () => (hangs ? landing : undefined);
          let expire = () => {};
          const timers = {
            ...INERT,
            setTimeout: (run: () => void) => {
              expire = run;
              return INERT.setTimeout();
            },
          };
          const fs =
            layout === 'replica' ? await mount(new Map(), wait, timers) : perFile(timers, wait).fs;
          await seeded(fs);
          hangs = true;
          fs.writeFileSync('/d/f', new Uint8Array([8]));
          const first = fs.flush();
          expire(); // its own watchdog, the last armed
          await first;
          return { fs, land };
        },
        ({ fs }) => fs.writeFileSync('/d/f', new Uint8Array([9])),
        async ({ fs, land }, trial) => {
          const flushed = await within(fs.flush(), 1_000);
          if (flushed === 'hang') throw new Error(`flush never settles; threw ${site(trial)}`);
          expect(flushed.value.total).toBeGreaterThan(0);
          judged += 1;
          land();
          await fs.fence();
        },
      );
      expect(judged).toBeGreaterThan(0);
      expect(met('OpfsDrainScheduler.enqueue')).toBe(true);
    },
  );

const BARRIERS: Record<string, (fs: OpfsFsSync) => Promise<unknown>> = {
  flush: (fs) => fs.flush(),
  fence: (fs) => fs.fence(),
};
for (const [name, barrier] of Object.entries(BARRIERS))
  it(
    `replica ${name} at every distance from the end of the stack: it refuses no batch, and the next flush has saved all`,
    {
      timeout: 120_000,
    },
    async () => {
      const wrong: string[] = [];
      let cutShort = 0;
      let files = new Map<string, Uint8Array<ArrayBuffer>>();
      await sweep(
        async () => {
          files = new Map();
          const fs = await mount(files);
          fs.writeFileSync('/x', new Uint8Array([0]));
          await fs.flush();
          fs.writeFileSync('/x', bytes);
          return { fs, asked: Promise.resolve() as Promise<unknown> };
        },
        (subject) => {
          subject.asked = barrier(subject.fs);
        },
        async ({ fs, asked }, trial) => {
          const before = seen.length;
          // An async barrier's throw is its rejection: the sweep goes on past it.
          const answer = asked.catch(() => seen.push(''));
          if ((await within(answer, 5_000)) === 'hang')
            throw new Error('the barrier never settles');
          if (seen.length > before || trial.error !== undefined) cutShort += 1;
          const next = await within(fs.flush(), 5_000);
          if (next === 'hang') throw new Error('the next flush never settles');
          if (next.value.total > 0) wrong.push('a batch was refused');
          if (!same(fs, await mount(new Map(files)))) wrong.push('the disk is not memory');
        },
        20,
      );
      expect(cutShort).toBeGreaterThan(0);
      expect([...new Set(wrong)]).toEqual([]);
    },
  );

it(
  'a replica barrier at every distance from the end of the stack, over ops a timed-out batch let go: they land at the next one',
  {
    timeout: 120_000,
  },
  async () => {
    const wrong: string[] = [];
    await sweep(
      async () => {
        const saved = new Set<string>();
        let expire = () => {};
        let land = () => {};
        const landing = new Promise<void>((resolve) => {
          land = resolve;
        });
        const drain = new OpfsDrainScheduler(
          { onTimeout: () => {} },
          undefined,
          async (operations) => {
            if (operations[0]?.paths[0] === '/first') await landing;
            for (const { paths } of operations) for (const path of paths) saved.add(path);
          },
          {
            ...INERT,
            setTimeout: (run) => {
              expire = run;
              return INERT.setTimeout();
            },
          },
        );
        drain.enqueue('write', ['/first']);
        const first = drain.settledBarrier();
        expire(); // the batch's own watchdog
        drain.enqueue('write', ['/x']); // let go at once: behind a timed-out batch
        land();
        await first;
        return { drain, saved, asked: Promise.resolve() };
      },
      (subject) => {
        subject.asked = subject.drain.reportingBarrier();
      },
      async ({ drain, saved, asked }, trial) => {
        void asked.catch(() => {}); // a barrier may answer the end of the stack itself
        if (trial.error === undefined) return;
        if ((await inTurn(drain.settledBarrier())) === 'hang' || !saved.has('/x'))
          wrong.push(`the drain stopped; threw ${site(trial)}`);
      },
    );
    expect(met('OpfsDrainScheduler')).toBe(true);
    expect([...new Set(wrong)]).toEqual([]);
  },
);

/** Runs `call` once, with less than `kb` KB of stack left and more than it less a frame. */
function near(kb: number, call: () => void): void {
  const left = new Array<number>(kb * 128).fill(0);
  const take = () => {};
  const fits = () => {
    try {
      Reflect.apply(take, undefined, left);
      return true;
    } catch {
      return false;
    }
  };
  const down = (): void => (fits() ? down() : call());
  fits();
  down();
}

/** The promises and timers made while `call` runs. */
function madeBy(call: () => void): string[] {
  const made: string[] = [];
  const hook = createHook({ init: (_id, type) => void made.push(type) });
  hook.enable();
  try {
    call();
  } finally {
    hook.disable();
  }
  return made.filter((type) => type === 'PROMISE' || type === 'Timeout');
}

/**
 * Why no rejection of the drain's is left unhandled at the end of the stack, whatever the frames measure
 * there: a handler attached where a promise was just rejected may not fit, nor may Node's note that it
 * was attached, and the sweeps meet that in some runs only. So there the drain makes no promise at all.
 * Counted by Node's own hook, which only watches; the same call unwatched must end the same.
 */
for (const warm of [0, 300])
  it(`near the end of the stack no mutation makes a promise or a timer, after ${warm} calls with room: a microtask runs what it asks for, and saves it`, async () => {
    for (const [name, call] of Object.entries(REPLICA_CALLS)) {
      for (let index = 0; index < warm / 10; index += 1) {
        const fs = await mount(new Map());
        await seeded(fs);
        call(fs);
        await fs.flush();
      }
      for (const watched of [true, false]) {
        const files = new Map<string, Uint8Array<ArrayBuffer>>();
        const fs = await mount(files);
        await seeded(fs);
        let made: string[] = ['not called'];
        near(64, () => {
          made = [];
          if (watched) made = madeBy(() => call(fs));
          else call(fs);
        });
        expect(made, `replica ${name}`).toEqual([]);
        expect((await fs.flush()).total).toBe(0);
        expect(same(fs, await mount(new Map(files))), `replica ${name}`).toBe(true);
      }
    }
    for (const [name, call] of Object.entries(PER_FILE_CALLS)) {
      const roomy = perFile();
      await seeded(roomy.fs);
      expect(
        madeBy(() => call(roomy.fs)),
        `per-file ${name}, with room`,
      ).toContain('Timeout');
      for (let index = 0; index < warm; index += 1) {
        const { fs } = perFile(INERT);
        await seeded(fs);
        call(fs);
        await fs.flush();
      }
      for (const watched of [true, false]) {
        const subject = perFile();
        await seeded(subject.fs);
        let made: string[] = ['not called'];
        near(64, () => {
          made = [];
          if (watched) made = madeBy(() => call(subject.fs));
          else call(subject.fs);
        });
        expect(made, `per-file ${name}`).toEqual([]);
        expect((await subject.fs.flush()).total).toBe(0);
        expect(saved(subject), `per-file ${name}`).toBe(true);
      }
    }
  });

it('near the end of the stack a barrier starts nothing there: its batch is a microtask later; a fence and an fsync make promises that nothing can reject there, no timer', async () => {
  const files = new Map<string, Uint8Array<ArrayBuffer>>();
  const fs = await mount(files);
  fs.writeFileSync('/x', bytes);
  let made: string[] = [];
  let answer: Promise<void> | undefined;
  near(64, () => {
    made = madeBy(() => {
      answer = fs.fence();
    });
  });
  expect(made).toEqual(new Array(2).fill('PROMISE')); // each a `then`: no combinator, no executor
  await answer;
  expect(same(fs, await mount(new Map(files)))).toBe(true);
  // An fsync that waits for the drain: nothing in it can be rejected there.
  const { fs: other } = perFile(INERT);
  other.writeFileSync('/x', bytes);
  near(64, () => {
    made = madeBy(() => {
      answer = other.syncFile('/x');
    });
  });
  expect(made).toEqual(new Array(7).fill('PROMISE'));
  await answer;
});

/**
 * A branch of the drain's that only a call near the end takes would be compiled there, and does not fit
 * (40 KB). Every call, in a module of its own, runs with room first; then near the end it must neither throw
 * nor lose anything, whatever branch it takes there.
 */
const EVERY_CALL: Record<
  string,
  { layout: 'replica' | 'per-file'; call: (fs: OpfsFsSync) => unknown }
> = {
  ...Object.fromEntries(
    Object.entries(REPLICA_CALLS).map(([name, call]) => [
      `replica ${name}`,
      { layout: 'replica' as const, call },
    ]),
  ),
  ...Object.fromEntries(
    Object.entries(PER_FILE_CALLS).map(([name, call]) => [
      `per-file ${name}`,
      { layout: 'per-file' as const, call },
    ]),
  ),
  ...Object.fromEntries(
    (['replica', 'per-file'] as const).flatMap((layout) =>
      [
        ...Object.entries(BARRIERS),
        ['syncFile', (fs: OpfsFsSync) => fs.syncFile('/d/f')] as const,
        ['readBarrier', (fs: OpfsFsSync) => fs.readBarrier('/d/f', false)] as const,
      ].map(([name, barrier]) => [
        `${layout} ${name} after a write`,
        {
          layout,
          call: (fs: OpfsFsSync) => {
            fs.writeFileSync('/d/f', bytes);
            return barrier(fs);
          },
        },
      ]),
    ),
  ),
};
for (const [name, { layout, call }] of Object.entries(EVERY_CALL))
  it(`${name}: after calls with room, one 12 KB from the end of the stack runs no code for the first time there`, async () => {
    vi.resetModules();
    const { OpfsFsSync: Fresh } = await import('./opfs-sync.ts');
    const { OpfsReplicaStore: Store } = await import('./opfs-replica-store.ts');
    vi.spyOn(Fresh, 'isSupported').mockReturnValue(true);
    const modules = { Fs: Fresh as typeof OpfsFsSync, Store: Store as typeof OpfsReplicaStore };
    const make = async () => {
      const files = new Map<string, Uint8Array<ArrayBuffer>>();
      const subject =
        layout === 'replica'
          ? { fs: await mount(files, undefined, INERT, modules), disk: undefined }
          : perFile(INERT, undefined, modules);
      // One op at a time: an op that waits for another would take the deferred branch, and compile it.
      subject.fs.mkdirSync('/d');
      await subject.fs.flush();
      subject.fs.writeFileSync('/d/f', bytes);
      await subject.fs.flush();
      return { ...subject, files };
    };
    let thrown: unknown;
    let answer: unknown;
    let subject = await make();
    // One function for all: what is new near the end is the drain's own, or nothing.
    const attempt = () => {
      try {
        answer = call(subject.fs);
      } catch (error) {
        thrown = error;
      }
    };
    for (let index = 0; index < 60; index += 1) {
      subject = await make();
      attempt();
      await answer;
      await subject.fs.flush();
    }
    expect(thrown).toBeUndefined();
    subject = await make();
    near(12, attempt);
    expect(String(thrown)).toBe('undefined');
    const { fs, files, disk } = subject;
    await answer;
    expect((await fs.flush()).total).toBe(0);
    if (disk) expect(saved({ fs, disk })).toBe(true);
    else expect(same(fs, await mount(new Map(files)))).toBe(true);
  });

/** The compiler alone takes some 40 KB: a drain that started them here would end them as failures. */
it('32 KB from the end of the stack a task and a batch that never ran before are not started there, and succeed', async () => {
  const ran: string[] = [];
  const failed: unknown[] = [];
  const hooks = {
    onTimeout: () => {},
    onFailure: (_operations: unknown, error: unknown) => void failed.push(error),
  };
  const drains = (task: () => Promise<void>, batch: () => Promise<void>) => {
    const files = new OpfsDrainScheduler(hooks, undefined, undefined, INERT);
    const replica = new OpfsDrainScheduler(hooks, undefined, batch, INERT);
    replica.enqueue('write', ['/x']);
    let barrier: Promise<void> | undefined;
    return {
      hand: () => {
        files.enqueue('write', ['/x'], task);
        barrier = replica.settledBarrier();
      },
      landed: () => Promise.all([barrier, files.settledBarrier()]),
    };
  };
  // Every function of the drain's runs before, on another task and batch.
  const other = drains(
    async () => {},
    async () => {},
  );
  near(200, other.hand);
  await other.landed();
  const first = drains(
    async () => void ran.push('task'),
    async () => void ran.push('batch'),
  );
  near(32, first.hand);
  expect(ran).toEqual([]);
  await first.landed();
  expect(failed).toEqual([]);
  expect(ran.sort()).toEqual(['batch', 'task']);
});

/** Armed by `armed.at(-1)`: the watchdog of the op or batch started last. */
function manualClock() {
  const armed: (() => void)[] = [];
  const timers: DrainTimers = {
    ...INERT,
    setTimeout: (run) => {
      armed.push(run);
      return INERT.setTimeout();
    },
  };
  return { armed, timers };
}

it('replica: with room, a write behind a timed-out batch is a failure at once: a sync fsync in the same turn is EIO', async () => {
  const { armed, timers } = manualClock();
  let hangs = false;
  let land = () => {};
  const landing = new Promise<void>((resolve) => {
    land = resolve;
  });
  const files = new Map<string, Uint8Array<ArrayBuffer>>();
  const fs = await mount(files, async () => (hangs ? landing : undefined), timers);
  await seeded(fs);
  hangs = true;
  fs.writeFileSync('/a', bytes);
  const first = fs.flush();
  armed.at(-1)?.();
  await first;
  fs.writeFileSync('/b', bytes);
  expect(() => fs.syncFile('/b', true)).toThrow('EIO');
  // Near the end of the stack the report waits for the microtask, and is there in the next turn.
  near(64, () => fs.writeFileSync('/c', bytes));
  await Promise.resolve();
  expect(() => fs.syncFile('/c', true)).toThrow('EIO');
  land();
  await fs.fence();
  expect((await fs.flush()).total).toBe(0);
  expect(same(fs, await mount(new Map(files)))).toBe(true);
});

it('per-file: with room, an op behind a blocked one is a failure at once, the timed-out op having landed in between', async () => {
  const failed: string[] = [];
  const armed: (() => void)[] = [];
  const land: (() => void)[] = [];
  const drain = new OpfsDrainScheduler(
    { onTimeout: ({ paths }, { message }) => void failed.push(`${paths[0]} ${message}`) },
    undefined,
    undefined,
    {
      ...INERT,
      setTimeout: (run) => {
        armed.push(run);
        return INERT.setTimeout();
      },
    },
  );
  const hangs = () => new Promise<void>((resolve) => void land.push(resolve));
  drain.enqueue('mkdir', ['/a'], hangs);
  drain.enqueue('mkdir', ['/b'], hangs);
  armed[0]?.(); // `/a` is past its watchdog
  drain.enqueue('rename', ['/a', '/b'], hangs); // behind both
  land[0]?.();
  await new Promise((resolve) => setImmediate(resolve));
  failed.length = 0;
  drain.enqueue('write', ['/b'], hangs);
  expect(failed).toEqual(['/b OPFS write blocked behind timed out mkdir /a']);
});

it('per-file: ops reported blocked from inside their hand-off, two of them near the end of the stack, leave no failure once they land', async () => {
  const { armed, timers } = manualClock();
  let hangs = false;
  let land = () => {};
  const landing = new Promise<void>((resolve) => {
    land = resolve;
  });
  const subject = perFile(timers, async () => (hangs ? landing : undefined));
  await seeded(subject.fs);
  hangs = true;
  for (let index = 0; index < 16; index += 1) subject.fs.writeFileSync(`/lane${index}`, bytes);
  armed.at(-1)?.(); // one lane past its watchdog, all of them taken
  near(64, () => {
    subject.fs.writeFileSync('/one', bytes);
    subject.fs.writeFileSync('/two', bytes);
  });
  subject.fs.writeFileSync('/three', bytes);
  for (const expire of armed.slice(-16, -1)) expire(); // the other lanes: flush waits for no more
  expect((await subject.fs.flush()).failures.map(({ path }) => path)).toEqual(
    expect.arrayContaining(['/one', '/two', '/three']),
  );
  land();
  await subject.fs.fence();
  expect((await subject.fs.flush()).failures).toEqual([]);
  expect(saved(subject)).toBe(true);
});

it('a sync request under a hold, past the spacing: its ops go by a timer, with room and near the end of the stack', async () => {
  for (const room of [true, false]) {
    const { armed, timers } = manualClock();
    let now = 0;
    const batches: string[][] = [];
    const drain = new OpfsDrainScheduler(
      { onTimeout: () => {} },
      undefined,
      async (operations) => void batches.push(operations.flatMap(({ paths }) => paths)),
      { ...timers, now: () => now },
    );
    drain.enqueue('write', ['/first']);
    await drain.settledBarrier();
    now = 1_000; // past the spacing
    const release = drain.hold();
    const sync = () => {
      drain.enqueue('write', ['/x']);
      drain.requestSync();
    };
    armed.length = 0;
    if (room) sync();
    else near(64, sync);
    await new Promise((resolve) => setImmediate(resolve));
    expect(batches, `room: ${room}`).toEqual([['/first']]);
    expect(armed).toHaveLength(1);
    armed[0]?.();
    expect(batches).toEqual([['/first'], ['/x']]);
    release();
    await drain.settledBarrier();
  }
});

it("replica on the realm's own clock: near the end of the stack an fsync arms no timer, with room it does; both are saved", async () => {
  const own: DrainTimers = {
    now: performance.now.bind(performance),
    setTimeout: hostSetTimeout,
    clearTimeout,
  };
  for (const room of [true, false]) {
    const files = new Map<string, Uint8Array<ArrayBuffer>>();
    const fs = await mount(files, undefined, own);
    await seeded(fs);
    fs.writeFileSync('/x', bytes);
    let made: string[] = ['not called'];
    const sync = () => {
      made = madeBy(() => void fs.syncFile('/x'));
    };
    if (room) sync();
    else near(64, sync);
    expect(made).toEqual(room ? ['Timeout'] : []);
    await fs.flush();
    expect(same(fs, await mount(new Map(files)))).toBe(true);
  }
});

/** ADR-0358: an op whose start waits for the microtask keeps its place before what comes after it. */
it('per-file: calls near the end of the stack, then calls with room in the same turn, reach the disk in the order with room', async () => {
  const run = async (first: (call: () => void) => void) => {
    const calls: string[] = [];
    const surface: PairedAsyncSurface = {
      readFile: () => Promise.reject(new Error('not read here')),
      writeFile: async (path, data) => void calls.push(`write ${path} ${data[0]}`),
      rm: async (path) => void calls.push(`rm ${path}`),
    };
    const directory = (at: string): unknown => ({
      getDirectoryHandle: async (name: string, options?: { create?: boolean }) => {
        if (options?.create) calls.push(`mkdir ${at}/${name}`);
        return directory(`${at}/${name}`);
      },
      removeEntry: async (name: string) => void calls.push(`rm ${at}/${name}`),
    });
    const fs = new OpfsFsSync(directory('') as FileSystemDirectoryHandle, surface, {
      timers: INERT,
    });
    mounted.push(fs);
    first(() => {
      fs.mkdirSync('/d');
      fs.writeFileSync('/d/x', new Uint8Array([1]));
      fs.writeFileSync('/y', new Uint8Array([1]));
    });
    fs.writeFileSync('/d/x', new Uint8Array([2]));
    fs.writeFileSync('/y', new Uint8Array([2]));
    fs.rmSync('/d', { recursive: true });
    let landed: string[] = [];
    const fence = fs.fence().then(() => {
      landed = [...calls];
    });
    fs.mkdirSync('/d');
    await fence;
    await fs.flush();
    return { landed, calls };
  };
  const roomy = await run((call) => call());
  const deferred = await run((call) => near(64, call));
  /** The order of the ops of one path and of those above it; unrelated ones drain side by side. */
  const under = (calls: readonly string[], root: string) =>
    calls.filter((call) => call.split(' ')[1]?.startsWith(root));
  for (const root of ['/d', '/y'])
    expect(under(deferred.calls, root)).toEqual(under(roomy.calls, root));
  expect(under(deferred.calls, '/y')).toEqual(['write /y 1', 'write /y 2']);
  expect(under(deferred.calls, '/d')).toEqual([
    'mkdir /d',
    'write /d/x 1',
    'write /d/x 2',
    'rm /d',
    'mkdir /d',
  ]);
  // The fence covers every op before it, the ones that waited for the microtask included.
  for (const call of ['write /y 2', 'rm /d']) expect(deferred.landed).toContain(call);
});

it('replica: a write near the end of the stack, then one with room of the same path and a barrier in the same turn: one batch, the later bytes', async () => {
  const files = new Map<string, Uint8Array<ArrayBuffer>>();
  const fs = await mount(files);
  await seeded(fs);
  near(64, () => fs.writeFileSync('/x', new Uint8Array([1])));
  fs.writeFileSync('/x', new Uint8Array([2]));
  await fs.fence();
  expect((await mount(new Map(files))).readFileBytesSync('/x')).toEqual(new Uint8Array([2]));
  // The barrier near the end: what is written after it in the turn is saved too, never out of order.
  let fence: Promise<void> | undefined;
  fs.writeFileSync('/x', new Uint8Array([3]));
  near(64, () => {
    fence = fs.fence();
  });
  await fence;
  expect((await mount(new Map(files))).readFileBytesSync('/x')).toEqual(new Uint8Array([3]));
});
