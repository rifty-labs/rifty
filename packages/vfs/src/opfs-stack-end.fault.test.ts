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
 * tree and no failure is left. Each row counts the trials it judged.
 * Left as on `main`, counted here and not judged (numbers: backlog `vfs/opfs-stack-end-memory-ahead`): a throw
 * before the offer; a drain that stopped, its op stored and the rest of the call thrown; the rejection of a
 * promise whose executor did not fit, {@link leftByMain}. Any other rejection is a fault.
 * The OPFS native side is the absent browser API (a map of files); the per-file surface a map of paths. The
 * drain's clock is supplied (the OS boundary), an inert one: no row waits on time.
 */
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
/** The rejections nobody handled: those left as on `main` ({@link leftByMain}), and the faults. */
let left = 0;
/** Trials whose drain stopped: `flush()` never settles. Left as on `main`, not judged (see the header). */
let stops = 0;
/** Where the calls that stopped one threw. */
const stoppedAt = new Set<string>();
const stopped = (at?: string) => {
  stops += 1;
  if (at !== undefined) stoppedAt.add(at);
};
const unhandled: unknown[] = [];
/** In a row whose call is a barrier: one that stopped the drain leaves the batch it had started, and its refusal, to nobody. */
let barrierRow = false;
const onUnhandled = (reason: unknown) => {
  if (leftByMain(reason) || (barrierRow && reason instanceof RangeError)) left += 1;
  else if (reason !== MARK) unhandled.push(reason);
};
const met = (fragment: string) => seen.some((stack) => stack.includes(fragment));

const describe = (reason: unknown) => String((reason as Error | undefined)?.stack ?? reason);
/** The engine's rejection of a promise the drain makes whose executor did not fit. The op it was for is never stored,
 * a loss like any other. The drain handles it at once, but Node may have no room there to note that it did. */
const leftByMain = (reason: unknown) => {
  const [message = '', ...frames] = describe(reason).split('\n');
  const top = frames.slice(0, 3).join('\n'); // the executor, the constructor, who made the promise
  return (
    message === 'RangeError: Maximum call stack size exceeded' &&
    /new Promise[\s\S]*(OpfsDrainScheduler\.enqueue|resetReporting)/.test(top)
  );
};

const MARK = new Error('a rejection of the row itself');
/** Hears every rejection so far. Node may note one at the end of the stack and have no room to note that there
 * is one to report: it then comes with the next, whichever row that is in. */
async function heard(): Promise<void> {
  void Promise.reject(MARK);
  await new Promise((resolve) => setImmediate(resolve));
}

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
  for (const pass of ['cold', 'warm'])
    for (let index = 0; index < (pass === 'cold' ? 1 : warm); index += 1) {
      call(await make());
      if (pass === 'cold' || index === warm - 1) {
        atHeight(-1, () => {});
        for (const slots of SLOTS) through(() => {}, ...slots);
        await sweepOnce(make, call, judge);
      }
    }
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
/** Settled within a few turns of the loop — what ops whose I/O answers in microtasks must do; no time in it. */
async function inTurns<T>(promise: Promise<T>): Promise<{ value: T } | 'hang'> {
  let settled: { value: T } | 'hang' = 'hang';
  const done = promise.then((value) => {
    settled = { value };
  });
  for (let turn = 0; turn < 20 && settled === 'hang'; turn += 1)
    await Promise.race([done, new Promise((resolve) => setImmediate(resolve))]);
  return settled;
}

let stackTraceLimit: number;
beforeAll(() => {
  stackTraceLimit = Error.stackTraceLimit;
  Error.stackTraceLimit = 50; // the drain's frame within reach of a throw in a deep callee
  process.on('unhandledRejection', onUnhandled);
});
afterAll(() => {
  Error.stackTraceLimit = stackTraceLimit;
  process.off('unhandledRejection', onUnhandled);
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
afterEach(async () => {
  for (const fs of mounted.splice(0)) fs.closeAll();
  await heard();
  if (left + stops > 0)
    console.log(
      `left as on main: ${left} rejections of an executor, ${stops} stopped drains ${[...stoppedAt].join('; ')}`,
    );
  stoppedAt.clear();
  left = 0;
  stops = 0;
  barrierRow = false;
  expect(unhandled.splice(0).map(describe)).toEqual([]);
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
          if (first === 'hang') return stopped(at);
          reported += first.value.total;
          const live = walk(fs);
          const disk = walk(await mount(new Map(files)));
          if (first.value.total === 0 && JSON.stringify([...disk]) !== JSON.stringify([...live]))
            wrong.push(`flush answers 0 failures, the disk is not memory; threw ${at}`);
          fs.writeFileSync('/later', bytes);
          const next = await within(fs.flush(), 5_000);
          if (next === 'hang') return stopped(at);
          if (next.value.total > 0) wrong.push(`a failure outlives the next write; threw ${at}`);
          const reopened = walk(await mount(new Map(files)));
          if (JSON.stringify([...reopened]) !== JSON.stringify([...walk(fs)]))
            wrong.push(`after the next write a reopen is not memory; threw ${at}`);
        },
      );
      expect(met('OpfsDrainScheduler.enqueue')).toBe(true);
      expect(reported).toBeGreaterThan(0); // a throw past the offer is loud
      expect(stops).toBeLessThan(20); // observed 0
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
          const flushed = await within(fs.flush(), 5_000);
          if (flushed === 'hang') return stopped(site(trial));
          if (!inDrain(fs, trial)) return;
          const first = flushed.value.total;
          // The batch still queued captures the change, and so ends its failure itself.
          if (first > 0 && before === 'queued')
            wrong.push(`saved, yet a failure; threw ${site(trial)}`);
          if (first === 0 && !same(fs, await mount(new Map(files))))
            wrong.push(`flush answers 0 failures, the disk is not memory; threw ${site(trial)}`);
          fs.writeFileSync('/later', bytes);
          const next = await within(fs.flush(), 5_000);
          if (next === 'hang') return stopped(site(trial));
          if (next.value.total > 0)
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
        if ((await fs.flush()).total > 0)
          wrong.push(`a failure outlives the next write; threw ${site(trial)}`);
        if (!same(fs, await mount(new Map(files))))
          wrong.push(`after the next write a reopen is not memory; threw ${site(trial)}`);
      },
      20,
    );
    expect(met('OpfsDrainScheduler.enqueue')).toBe(true);
    expect([...new Set(wrong)]).toEqual([]);
  },
);

it('replica: a refused rm of a directory made again, then a refused synced chmod of it: the landing keeps every entry under it', async () => {
  const files = new Map<string, Uint8Array<ArrayBuffer>>();
  let full = false;
  const fs = await mount(files, async () => {
    if (full) throw new DOMException('full', 'QuotaExceededError');
  });
  fs.mkdirSync('/g');
  fs.writeFileSync('/g/old', bytes);
  await fs.flush();
  full = true;
  fs.rmSync('/g', { recursive: true });
  await fs.flush();
  full = false;
  fs.mkdirSync('/g');
  fs.writeFileSync('/g/new', bytes);
  await fs.flush();
  full = true;
  fs.chmodSync('/g', 0o700);
  fs.syncFile('/later', true);
  await fs.flush();
  full = false;
  fs.writeFileSync('/later', bytes);
  expect((await fs.flush()).total).toBe(0);
  expect(walk(await mount(new Map(files)))).toEqual(walk(fs));
});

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

it('replica: a refused save is a failure in the turn it is refused, not in the one its op ends: a sync fsync in between is EIO', async () => {
  let held = false;
  let refuse: (() => void) | undefined;
  const fs = await mount(new Map(), async () => {
    if (held)
      await new Promise<void>((_, reject) => {
        refuse = () => reject(new DOMException('full', 'QuotaExceededError'));
      });
  });
  fs.writeFileSync('/x', bytes);
  await fs.flush();
  held = true;
  fs.writeFileSync('/x', new Uint8Array([8]));
  void fs.flush();
  await vi.waitFor(() => expect(refuse).toBeDefined());
  refuse?.();
  let code: unknown;
  for (let turn = 0; turn < 100 && code === undefined; turn += 1) {
    await null;
    try {
      fs.syncFile('/x', true);
    } catch (error) {
      code = (error as { code?: unknown }).code;
    }
  }
  expect(code).toBe('EIO');
  expect(fs.hasPendingInside('/x')).toBe(true); // as on `main`: the drain has not let the op go yet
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

const PER_FILE_CALLS: Record<string, (fs: OpfsFsSync) => void> = {
  mkdirSync: (fs) => fs.mkdirSync('/d/m'),
  writeFileSync: (fs) => fs.writeFileSync('/d/x', bytes),
  rmSync: (fs) => fs.rmSync('/d/f'),
  'rmSync of a directory': (fs) => fs.rmSync('/d', { recursive: true }),
  renameSync: (fs) => fs.renameSync('/d/f', '/d/g'),
  'renameSync of a directory': (fs) => fs.renameSync('/d', '/e'),
};
/** The realm's own clock is the Chromium row's (`tests/browser-unit/opfs-stack-end.spec.ts`): Node's `setTimeout`
 * that runs out of stack inside may leave the timers of the whole process broken. */
const PER_FILE_DRAINS = { 'an idle drain': 0, 'every lane taken': 16 };
for (const [state, ahead] of Object.entries(PER_FILE_DRAINS))
  for (const [name, call] of Object.entries(PER_FILE_CALLS))
    it(
      `per-file ${name}, ${state}, at every distance from the end of the stack, thrown or not: saved or reported, never both`,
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
            const subject = perFile(INERT, () => landing);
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
            const flushed = await inTurns(subject.fs.flush());
            if (flushed === 'hang') return stopped();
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
        // Observed 0–3; with the op stored before its dependencies are known, as on `main`, 90.
        expect(stops).toBeLessThan(20);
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
        const flushed = await inTurns(fs.flush());
        if (flushed === 'hang') return stopped();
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

it('an op behind a timed-out one is let go before its report: out of stack in the report, a barrier still answers', async () => {
  for (const layout of ['per-file', 'replica']) {
    let expire = () => {};
    const hangs = () => new Promise<void>(() => {});
    const drain = new OpfsDrainScheduler(
      {
        onTimeout: ({ sequence }) => {
          if (sequence === 2) throw new RangeError('Maximum call stack size exceeded');
        },
      },
      undefined,
      layout === 'replica' ? hangs : undefined,
      {
        ...INERT,
        setTimeout: (run) => {
          expire = run;
          return INERT.setTimeout();
        },
      },
    );
    const run = layout === 'replica' ? undefined : hangs;
    drain.enqueue('write', ['/x'], run);
    const first = drain.reportingBarrier();
    expire();
    await first;
    expect(() => drain.enqueue('write', ['/x'], run)).toThrow(RangeError);
    expect(await inTurns(drain.reportingBarrier()), layout).not.toBe('hang');
  }
});

/** Runs `call` once, `height` frames and `slots` above the end of the stack; what it threw. */
function near(height: number, slots: readonly number[], call: () => void): unknown {
  let error: unknown;
  atHeight(height, () =>
    through(
      () => {
        try {
          call();
        } catch (thrown) {
          error = thrown;
        }
      },
      ...slots,
    ),
  );
  return error;
}

it(
  'per-file, every lane taken and a holder timed out: flush() does not answer clean while a write is neither on the disk nor a failure',
  { timeout: 120_000 },
  async () => {
    vi.stubGlobal(
      'FileSystemFileHandle',
      class {
        createSyncAccessHandle() {}
        createWritable() {}
      },
    );
    const turns = async (count: number) => {
      for (let turn = 0; turn < count; turn += 1)
        await new Promise((resolve) => setImmediate(resolve));
    };
    // The calls themselves run at the bottom first: what is compiled at the end of the stack is the drain's own.
    let current: Pick<OpfsFsSync, 'mkdirSync' | 'writeFileSync'> = {
      mkdirSync: () => {},
      writeFileSync: () => {},
    };
    const makeParent = () => current.mkdirSync('/p');
    const writeOther = () => current.writeFileSync('/y', bytes);
    makeParent();
    writeOther();
    const wrong: string[] = [];
    let reached = 0;
    for (let height = 1; height < 45; height += 1)
      for (const slots of SLOTS.filter(({ length }) => length % 2 === 0)) {
        vi.resetModules(); // cold code: the first report of a blocked op has to be compiled
        const { OpfsFsSync: Cold } = await import('./opfs-sync.ts');
        const armed = new Map<number, () => void>();
        let timer = 0;
        const timers = {
          now: () => 0,
          setTimeout: (run: () => void) => {
            timer += 1;
            armed.set(timer, run);
            return timer as unknown as ReturnType<typeof setTimeout>;
          },
          clearTimeout: (id: unknown) => void armed.delete(id as number),
        };
        const expire = () => {
          for (const run of [...armed.values()]) run();
        };
        const disk = new Set<string>();
        let waiting: { readonly path: string; readonly land: () => void }[] = [];
        const io = (path: string) =>
          new Promise<never>((resolve) => {
            waiting.push({
              path,
              land: () => {
                disk.add(path);
                resolve({} as never);
              },
            });
          });
        const land = async (...held: string[]) => {
          for (let turn = 0; turn < 6; turn += 1) {
            const now = waiting.filter(({ path }) => !held.includes(path));
            waiting = waiting.filter(({ path }) => held.includes(path));
            for (const write of now) write.land();
            await turns(1);
          }
        };
        const fs = new Cold(
          {
            getDirectoryHandle: (name: string) => io(`/${name}`),
          } as unknown as FileSystemDirectoryHandle,
          { readFile: io, writeFile: io, rm: io },
          { timers },
        );
        mounted.push(fs);
        fs.isPersistenceClean('/'); // a first read of the ledger, at the bottom
        fs.mkdirSync('/first'); // compiles all of the call but the report
        for (let lane = 0; lane < 15; lane += 1) fs.writeFileSync(`/lane${lane}`, bytes);
        expire();
        current = fs;
        // Thrown once it was ready, before it was marked as blocked; then the ledger is read.
        if (!(near(60, [], makeParent) instanceof RangeError) || !fs.hasPendingInside('/p'))
          continue;
        fs.isPersistenceClean('/');
        fs.writeFileSync('/p/f', bytes); // behind it: returns
        fs.writeFileSync('/lane0', bytes); // a report at the bottom: compiled
        const error = near(height, slots, writeOther);
        if (!/reportBlocked/.test(String((error as Error | undefined)?.stack))) continue;
        reached += 1;
        await land('/p', '/p/f'); // the disk answers again, but for the directory and the write in it
        const flushed = fs.flush();
        await turns(2);
        await land('/p/f');
        let report: Awaited<typeof flushed> | undefined;
        void flushed.then((answer) => {
          report = answer;
        });
        await turns(4);
        if (
          report &&
          !disk.has('/p/f') &&
          !report.anyFailure?.((path) => path === '/p/f' || path === '/')
        )
          wrong.push(`height ${height}, slots ${slots.length}: ${report.total} failures`);
        await land();
      }
    expect(reached).toBeGreaterThan(0);
    expect(wrong).toEqual([]);
  },
);

const BARRIERS: Record<string, (fs: OpfsFsSync) => Promise<unknown>> = {
  flush: (fs) => fs.flush(),
  fence: (fs) => fs.fence(),
};
for (const [name, barrier] of Object.entries(BARRIERS))
  it(
    `replica ${name} at every distance from the end of the stack: a batch refused there is a failure of the next flush`,
    {
      timeout: 120_000,
    },
    async () => {
      barrierRow = true;
      const wrong: string[] = [];
      let refused = 0;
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
        async ({ fs, asked }) => {
          // An async barrier's throw is its rejection: the sweep goes on past it.
          const answer = asked.catch(() => seen.push(''));
          if ((await within(answer, 1_000)) === 'hang') return stopped();
          const next = await within(fs.flush(), 1_000);
          if (next === 'hang') return stopped();
          if (next.value.total > 0) {
            refused += 1;
            seen.push('');
          } else if (!same(fs, await mount(new Map(files))))
            wrong.push('flush answers 0 failures, the disk is not memory');
        },
        20,
      );
      expect(refused).toBeGreaterThan(0);
      expect([...new Set(wrong)]).toEqual([]);
    },
  );
