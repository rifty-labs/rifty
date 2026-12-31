/**
 * Fault class: torn-state at the end of the stack (E07; docs/process/rules/fault-classes.md). A program
 * that recurses deep enough makes any call it reaches throw `RangeError`, a sync fs call included, and may
 * catch it and go on. Each row runs one call at every distance from the end of the stack, frame by frame
 * and in steps of one stack slot (a spread of 0–16 arguments under it), so every call inside it gets to be
 * the one that throws — a sweep, never one guessed depth. Each function runs once at the bottom first: a
 * lazy compile at the end of the stack fails every time and would hide every call after it.
 *
 * Oracle, wherever the call threw: no op is left half-queued (every barrier settles, the drain goes idle),
 * an op the drain took has its task or batch called or its failure reported, and a change the program's memory holds is on disk or in the next
 * `flush()` as a failure; after the next write, a reopen is the live tree. Rows over `OpfsFsSync` judge the
 * throws once an op was offered to the drain: a throw between a mutation's memory
 * change and its hand-off to the drain is backlog `vfs/opfs-stack-end-memory-ahead`. The OPFS native side is
 * the absent browser API (a map of files); the per-file surface a map of paths. The drain's clock is
 * supplied (the OS boundary), an inert one — no row waits on time; the drain rows run on the realm's too.
 */
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { replicaRetry } from './fs-sync.ts';
import { OpfsDrainScheduler, type PersistOperation } from './opfs-drain-scheduler.ts';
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
): Promise<OpfsFsSync> {
  const { store, images } = await OpfsReplicaStore.open(nativeOpfs(files, landing));
  const fs = new OpfsFsSync(nativeOpfs(files), replicaSurface, {
    replica: store,
    initialImage: images,
    timers: INERT,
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
      timeout: 300_000,
    },
    async () => {
      const wrong: string[] = [];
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
          const at = String((trial.error as Error).stack)
            .split('\n')[1]
            ?.trim();
          const first = await within(fs.flush(), 5_000);
          if (first === 'hang') return void wrong.push(`flush never settles; threw ${at}`);
          const live = walk(fs);
          const disk = walk(await mount(new Map(files)));
          if (first.value.total === 0 && JSON.stringify([...disk]) !== JSON.stringify([...live]))
            wrong.push(`flush answers 0 failures, the disk is not memory; threw ${at}`);
          fs.writeFileSync('/later', bytes);
          const next = await within(fs.flush(), 5_000);
          if (next === 'hang') return void wrong.push(`the next flush never settles; threw ${at}`);
          if (next.value.total > 0) wrong.push(`a failure outlives the next write; threw ${at}`);
          const reopened = walk(await mount(new Map(files)));
          if (JSON.stringify([...reopened]) !== JSON.stringify([...walk(fs)]))
            wrong.push(`after the next write a reopen is not memory; threw ${at}`);
        },
      );
      expect(met('OpfsDrainScheduler.enqueue')).toBe(true);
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
      timeout: 300_000,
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
      timeout: 300_000,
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
    timeout: 300_000,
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

const FS_BARRIERS: Record<string, (fs: OpfsFsSync) => Promise<unknown>> = {
  flush: (fs) => fs.flush(),
  fence: (fs) => fs.fence(),
};
for (const [name, barrier] of Object.entries(FS_BARRIERS))
  it(
    `replica ${name} at every distance from the end of the stack: the write before it is saved or reported`,
    {
      timeout: 300_000,
    },
    async () => {
      const wrong: string[] = [];
      let files = new Map<string, Uint8Array<ArrayBuffer>>();
      await sweep(
        async () => {
          files = new Map();
          const fs = await mount(files);
          fs.writeFileSync('/x', new Uint8Array([0]));
          await fs.flush();
          fs.writeFileSync('/x', bytes);
          return fs;
        },
        (fs) => void barrier(fs).catch((error) => seen.push(String(error.stack))),
        async (fs, trial) => {
          const flushed = await within(fs.flush(), 5_000);
          if (flushed === 'hang')
            return void wrong.push(`flush never settles; threw ${site(trial)}`);
          if (flushed.value.total === 0 && !same(fs, await mount(new Map(files))))
            wrong.push(`flush answers 0 failures, the disk is not memory; threw ${site(trial)}`);
        },
      );
      expect(met('OpfsDrainScheduler.admitBatch')).toBe(true);
      expect([...new Set(wrong)]).toEqual([]);
    },
  );

/** Per-file: a disk of paths, and a mount over it. */
function perFile() {
  const disk = new Map<string, string>();
  const surface: PairedAsyncSurface = {
    readFile: () => Promise.reject(new Error('not read here')),
    writeFile: async (path, data) => {
      disk.set(path, Array.from(data).join(','));
    },
    rm: async (path) => {
      for (const key of [...disk.keys()])
        if (key === path || key.startsWith(`${path}/`)) disk.delete(key);
    },
  };
  const fs = new OpfsFsSync(nativeOpfs(new Map()), surface, { timers: INERT });
  mounted.push(fs);
  return { fs, disk };
}

it(
  'per-file writeFileSync at every distance from the end of the stack: the next write of its directory goes with no barrier',
  {
    timeout: 120_000,
  },
  async () => {
    const wrong: string[] = [];
    await sweep(
      async () => {
        const subject = perFile();
        subject.fs.mkdirSync('/d');
        await subject.fs.flush();
        ready(subject.fs);
        return subject;
      },
      ({ fs }) => fs.writeFileSync('/d/x', bytes),
      async ({ fs, disk }, trial) => {
        if (!inDrain(fs, trial)) return;
        fs.writeFileSync('/d/later', bytes);
        await new Promise((resolve) => setImmediate(resolve));
        if (!disk.has('/d/later'))
          wrong.push(`the next write waits for a barrier; threw ${site(trial)}`);
      },
    );
    expect(met('OpfsDrainScheduler.activate')).toBe(true);
    expect([...new Set(wrong)]).toEqual([]);
  },
);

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

it(
  'per-file writeFileSync of two files, each caught, at every distance from the end of the stack: each is on the disk or a failure answers for it',
  {
    timeout: 120_000,
  },
  async () => {
    const wrong: string[] = [];
    let whole = 0;
    await sweep(
      () => {
        const subject = perFile();
        ready(subject.fs);
        return subject;
      },
      ({ fs }) => {
        let thrown: unknown;
        for (const path of ['/x', '/y'])
          try {
            fs.writeFileSync(path, bytes);
          } catch (error) {
            thrown = error;
          }
        if (thrown) throw thrown;
      },
      async ({ fs, disk }, trial) => {
        if (!inDrain(fs, trial)) return;
        const report = await fs.flush();
        const offeredAll = offered(fs) - (readyAt.get(fs) ?? 0) === 2;
        if (report.failures[0]?.path === '/') whole += 1;
        for (const path of ['/x', '/y'])
          if (offeredAll && !disk.has(path) && !report.anyFailure?.((failed) => failed === path))
            wrong.push(`${path} is lost and no failure answers for it; threw ${site(trial)}`);
      },
    );
    expect(whole).toBeGreaterThan(0); // two lost in a row: which ones is not known
    expect([...new Set(wrong)]).toEqual([]);
  },
);

it(
  'per-file renameSync of a directory at every distance from the end of the stack: moved on disk or reported, never both',
  {
    timeout: 120_000,
  },
  async () => {
    const wrong: string[] = [];
    await sweep(
      async () => {
        const subject = perFile();
        subject.fs.mkdirSync('/d');
        subject.fs.writeFileSync('/d/f', bytes);
        await subject.fs.flush();
        ready(subject.fs);
        return subject;
      },
      ({ fs }) => fs.renameSync('/d', '/e'),
      async ({ fs, disk }, trial) => {
        if (!inDrain(fs, trial)) return;
        const { total } = await fs.flush();
        const moved = disk.has('/e/f') && !disk.has('/d/f');
        if (moved === total > 0)
          wrong.push(`moved on disk: ${moved}, failures: ${total}; threw ${site(trial)}`);
      },
    );
    expect(met('OpfsDrainScheduler.activate')).toBe(true);
    expect([...new Set(wrong)]).toEqual([]);
  },
);

it(
  'per-file writeFileSync at every distance from the end of the stack: memory is written or reported, flush settles',
  {
    timeout: 300_000,
  },
  async () => {
    const wrong: string[] = [];
    let disk = new Map<string, string>();
    const surface: PairedAsyncSurface = {
      readFile: () => Promise.reject(new Error('not read here')),
      writeFile: async (path, data) => {
        disk.set(path, Array.from(data).join(','));
      },
      rm: async (path) => {
        disk.delete(path);
      },
    };
    await sweep(
      () => {
        disk = new Map();
        const fs = new OpfsFsSync(nativeOpfs(new Map()), surface, { timers: INERT });
        mounted.push(fs);
        return ready(fs);
      },
      (fs) => fs.writeFileSync('/x', bytes),
      async (fs, trial) => {
        if (!inDrain(fs, trial)) return;
        const at = String((trial.error as Error).stack)
          .split('\n')[1]
          ?.trim();
        const flushed = await inTurn(fs.flush());
        if (flushed === 'hang') return void wrong.push(`flush never settles; threw ${at}`);
        const live = fs.existsSync('/x')
          ? Array.from(fs.readFileBytesSync('/x')).join(',')
          : undefined;
        if (flushed.value.total === 0 && disk.get('/x') !== live)
          wrong.push(`flush answers 0 failures, the disk is not memory; threw ${at}`);
        fs.writeFileSync('/x', bytes);
        if ((await fs.flush()).total > 0)
          wrong.push(`a failure outlives the next write of its path; threw ${at}`);
      },
    );
    for (const site of ['OpfsDrainScheduler.enqueue', 'OpfsDrainScheduler.activate'])
      expect(met(site), site).toBe(true);
    expect([...new Set(wrong)]).toEqual([]);
  },
);

/** `call` from an async function with a wide frame of its own (256 locals): wider than the drain's
 * calls before it, so a sweep reaches the call of the task or batch itself (each has its own frame).
 * Its first act a push to `began` (a built-in, no frame of its own): it was called. */
function wide<A>(call: (arg: A) => Promise<void>, began: A[]): (arg: A) => Promise<void> {
  const locals = Array.from({ length: 256 }, (_, index) => `v${index}`);
  const body = `let ${locals.map((v, index) => `${v} = ${index}`).join(', ')}; began.push(arg); await call(arg); return ${locals.join(' + ')};`;
  return new Function('call', 'began', `return async function wide(arg) { ${body} }`)(call, began);
}

interface DrainOptions {
  readonly wide?: boolean;
  /** The realm's clock, not the inert one. */
  readonly realClock?: boolean;
  /** Ops queued before the call (replica, held): the queue's own stores grow. */
  readonly queued?: number;
}

/** A drain whose op answers at once; `called` the paths each task or batch was called with, `reported`
 * those of each failure-settle its hook got. A task's own failure inside is its own to record. */
function drain(
  mode: 'replica' | 'per-file',
  { wide: isWide, realClock, queued = 0 }: DrainOptions = {},
) {
  const tasks: PersistOperation[] = [];
  const failed: PersistOperation[] = [];
  const batches: (readonly PersistOperation[])[] = [];
  const write = async (operation: PersistOperation) => {
    tasks.push(operation);
  };
  const batch = async (operations: readonly PersistOperation[]) => {
    batches.push(operations);
  };
  const scheduler = new OpfsDrainScheduler(
    {
      onTimeout: () => {},
      onFailure: (operations, error) => {
        failed.push(...operations);
        seen.push(String((error as Error)?.stack));
      },
    },
    undefined,
    mode === 'replica' ? (isWide ? wide(batch, batches) : batch) : undefined,
    realClock ? undefined : INERT,
  );
  const task = isWide ? wide(write, tasks) : write;
  const enqueue = (path: string) =>
    mode === 'replica'
      ? scheduler.enqueue('write', [path])
      : scheduler.enqueue('write', [path], task);
  if (queued > 0) scheduler.hold(); // no batch starts by itself: they stay queued
  for (let index = 0; index < queued; index += 1) enqueue(`/q/${index}`);
  const called = () => [...tasks, ...batches.flat()].flatMap(({ paths }) => paths);
  const reported = () => failed.flatMap(({ paths }) => paths);
  return { scheduler, called, reported, enqueue };
}

/** Each row's sites a sweep must meet (a frame in a throw's stack): else it checked nothing there. */
const SCHEDULER_ROWS: [string, 'replica' | 'per-file', DrainOptions, string[]][] = [
  ['replica', 'replica', {}, ['OpfsDrainScheduler.enqueue']],
  ['per-file', 'per-file', {}, ['OpfsDrainScheduler.enqueue', 'OpfsDrainScheduler.activate']],
  ['replica, on the realm clock,', 'replica', { realClock: true }, ['OpfsDrainScheduler.enqueue']],
  [
    'per-file, on the realm clock,',
    'per-file',
    { realClock: true },
    ['OpfsDrainScheduler.enqueue', 'OpfsDrainScheduler.activate'],
  ],
  ['replica, 16 ops queued,', 'replica', { queued: 16 }, ['OpfsDrainScheduler.enqueue']],
  ['replica, 17 ops queued,', 'replica', { queued: 17 }, ['OpfsDrainScheduler.enqueue']],
  ['per-file, a wide task', 'per-file', { wide: true }, ['OpfsDrainScheduler.activate', 'wide']],
];

for (const [label, mode, options, reach] of SCHEDULER_ROWS)
  it(
    `${label} drain: an enqueue at every distance from the end of the stack queues the op whole or not at all`,
    {
      timeout: 120_000,
    },
    async () => {
      const wrong: string[] = [];
      await sweep(
        () => drain(mode, options),
        ({ enqueue }) => enqueue('/d/x'),
        async ({ scheduler, called, reported, enqueue }, trial) => {
          const at = trial.error
            ? String((trial.error as Error).stack)
                .split('\n')[1]
                ?.trim()
            : 'nothing';
          if ((await inTurn(scheduler.reportingBarrier())) === 'hang')
            return void wrong.push(`reporting barrier never settles; threw ${at}`);
          const real = await inTurn(
            scheduler.settledBarrier().then(
              () => 'ok',
              () => 'rejected',
            ),
          );
          if (real === 'hang' || real.value !== 'ok')
            return void wrong.push(
              `settled barrier ${real === 'hang' ? 'never settles' : 'rejects'}; threw ${at}`,
            );
          if (!scheduler.idle) wrong.push(`an op left queued; threw ${at}`);
          if (trial.error === undefined && ![...called(), ...reported()].includes('/d/x'))
            wrong.push('enqueue returned, its task neither called nor its failure reported');
          enqueue('/d/later');
          if (
            (await inTurn(scheduler.settledBarrier())) === 'hang' ||
            !called().includes('/d/later')
          )
            wrong.push(`the next op is never called; threw ${at}`);
        },
      );
      for (const site of reach) expect(met(site), site).toBe(true);
      expect([...new Set(wrong)]).toEqual([]);
    },
  );

const BARRIERS: Record<string, (scheduler: OpfsDrainScheduler) => void> = {
  reportingBarrier: (scheduler) => void scheduler.reportingBarrier(),
  settledBarrier: (scheduler) => void scheduler.settledBarrier(),
};

const BATCHES: [string, DrainOptions][] = [
  ['', {}],
  [', a wide batch', { wide: true }],
];

for (const [name, barrier] of Object.entries(BARRIERS))
  for (const [label, options] of BATCHES)
    it(
      `replica drain${label}: ${name} at every distance from the end of the stack leaves the queued ops whole`,
      {
        timeout: 120_000,
      },
      async () => {
        const wrong: string[] = [];
        await sweep(
          () => {
            const subject = drain('replica', options);
            subject.scheduler.hold(); // no batch starts by itself: the barrier admits it
            subject.enqueue('/d/x');
            return subject;
          },
          ({ scheduler }) => barrier(scheduler),
          async ({ scheduler, called, reported }, trial) => {
            const at = trial.error
              ? String((trial.error as Error).stack)
                  .split('\n')[1]
                  ?.trim()
              : 'nothing';
            if ((await inTurn(scheduler.settledBarrier())) === 'hang')
              return void wrong.push(`settled barrier never settles; threw ${at}`);
            if (!scheduler.idle || ![...called(), ...reported()].includes('/d/x'))
              wrong.push(
                `the queued op's batch neither called nor its failure reported; threw ${at}`,
              );
          },
        );
        for (const site of ['OpfsDrainScheduler.admitBatch', ...(options.wide ? ['wide'] : [])])
          expect(met(site), site).toBe(true);
        expect([...new Set(wrong)]).toEqual([]);
      },
    );
