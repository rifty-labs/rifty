/**
 * Fault classes: torn-state × quota-perm-fail, observable-order (docs/process/rules/fault-classes.md).
 * A rename costs what it moves, and what it moves, and in which order, is what the walk over the whole
 * tree found: that order is the order of the tree, so of the paths a segment lists and of its records.
 * Seeded random scripts over the real `OpfsFsSync` + `OpfsReplicaStore` (codec, segments, HEAD) on a
 * disk that at times refuses writes, closed and opened again on the way. The walk is kept here as the
 * reference: at each rename the moved paths and the index after it; at rest the store's answers and the
 * tree a new owner opens, against the segments HEAD lists replayed by a walk.
 *
 * `RIFTY_VFS_OTHER=<checkout>/packages/vfs/src` runs each script on that checkout's code too and
 * compares everything each wrote and answered, byte for byte (`RIFTY_VFS_SCRIPTS=<count>` for more).
 *
 * The native OPFS is the absent browser API (a map of files); the clock is supplied (the OS boundary).
 * Cost is counted, never timed ({@link collectionWork}).
 */
import { expect, it, vi } from 'vitest';
import { collectionWork, collectionWorkUntil, seeded } from './replica-cost.fixture.ts';

/** The realm's clock, there before any module takes it. The `deep`-th reading from now takes 1 000
 * frames of the stack. */
const clock = vi.hoisted(() => {
  const at = { now: 1_000_000, deep: 0 };
  const read = (frames: number): number => (frames === 0 ? at.now : read(frames - 1));
  Date.now = () => read(at.deep > 0 && --at.deep === 0 ? 1000 : 0);
  return at;
});

import type { ReplicaImage } from './opfs-replica-types.ts';
import type { OpfsFsSync as FsSync } from './opfs-sync.ts';

type Files = Map<string, Uint8Array<ArrayBuffer>>;
interface Code {
  readonly OpfsFsSync: typeof import('./opfs-sync.ts').OpfsFsSync;
  readonly OpfsReplicaStore: typeof import('./opfs-replica-store.ts').OpfsReplicaStore;
  readonly decodeSegment: typeof import('./opfs-replica-codec.ts').decodeSegment;
}
async function codeAt(directory: string): Promise<Code> {
  const [sync, store, codec] = await Promise.all([
    import(/* @vite-ignore */ `${directory}/opfs-sync.ts`),
    import(/* @vite-ignore */ `${directory}/opfs-replica-store.ts`),
    import(/* @vite-ignore */ `${directory}/opfs-replica-codec.ts`),
  ]);
  return { ...sync, ...store, ...codec } as Code;
}

const hostSetTimeout = globalThis.setTimeout;
const turn = () => new Promise<void>((resolve) => hostSetTimeout(resolve, 0));
const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

/** One directory of files, each replaced on `close`; the next `refusals` writes are refused. */
class Disk {
  readonly files: Files = new Map();
  readonly written: string[] = [];
  refusals = 0;
  native(): FileSystemDirectoryHandle {
    const disk = this;
    class NativeFile {
      constructor(readonly name: string) {}
      async getFile() {
        return new File([disk.files.get(this.name) ?? new Uint8Array()], this.name);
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
            const refused = disk.refusals > 0;
            if (refused) disk.refusals--;
            // A segment is named by the digest of its bytes.
            disk.written.push(
              `${refused ? 'refused ' : ''}${this.name}${this.name === 'HEAD' ? text(next) : ''}`,
            );
            if (refused) throw new DOMException('refused', 'QuotaExceededError');
            disk.files.set(this.name, next);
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
        if (!disk.files.has(name) && !options?.create)
          throw new DOMException('missing', 'NotFoundError');
        return new NativeFile(name);
      },
      removeEntry: async (name: string) => disk.files.delete(name),
    };
    return directory as unknown as FileSystemDirectoryHandle;
  }
}

const refuse = () => Promise.reject(new Error('the replica has no per-file surface'));

interface Inner {
  readonly index: Map<string, { readonly kind: string }>;
  readonly scheduler: {
    readonly idle: boolean;
    enqueue(op: string, paths: readonly string[], run?: unknown): void;
  };
}
const inner = (fs: FsSync) => fs as unknown as Inner;

/** One owner of the disk after another, on `code`. */
class Owner {
  fs!: FsSync;
  store!: Awaited<ReturnType<Code['OpfsReplicaStore']['open']>>['store'];
  private timers: { readonly at: number; run(): void }[] = [];
  private commits = 0;
  constructor(
    readonly code: Code,
    readonly disk: Disk,
  ) {}

  async open(): Promise<void> {
    const native = this.disk.native();
    const { store, images } = await this.code.OpfsReplicaStore.open(native);
    const commit = store.commit.bind(store);
    store.commit = (...args) => {
      this.commits++;
      return commit(...args).finally(() => this.commits--);
    };
    this.store = store;
    this.fs = new this.code.OpfsFsSync(
      native,
      { readFile: refuse, writeFile: refuse, rm: refuse },
      {
        replica: store,
        initialImage: images,
        timers: {
          now: () => clock.now,
          setTimeout: (run, ms) => {
            const timer = { at: clock.now + ms, run };
            this.timers.push(timer);
            return timer as never;
          },
          clearTimeout: (id) => {
            this.timers = this.timers.filter((timer) => timer !== (id as unknown));
          },
        },
      },
    );
  }

  /** No commit under way; what is not due stays gathered. */
  async rest(): Promise<void> {
    do await turn();
    while (this.commits > 0);
  }

  async pass(ms: number): Promise<void> {
    clock.now += ms;
    const due = this.timers.filter((timer) => timer.at <= clock.now);
    this.timers = this.timers.filter((timer) => !due.includes(timer));
    for (const timer of due) timer.run();
    await this.rest();
  }
}

/** The live tree, all a program can read of it. */
function tree(fs: FsSync): string[] {
  const out: string[] = [];
  const visit = (path: string) => {
    const { isDirectory, isSymbolicLink, mode, mtime, atime, size } = fs.lstatSync(path);
    out.push(
      JSON.stringify([
        path,
        isDirectory
          ? 'dir'
          : isSymbolicLink
            ? fs.readlinkSync(path)
            : text(fs.readFileBytesSync(path)),
        [mode, mtime, atime, size],
      ]),
    );
    if (!isDirectory) return;
    for (const { name } of fs.readdirSync(path)) {
      const at = path === '/' ? `/${name}` : `${path}/${name}`;
      // An emptied root lists the names it had.
      if (inner(fs).index.has(at)) visit(at);
      else out.push(`${at} listed only`);
    }
  };
  visit('/');
  return out;
}

/** The store's own answers, by its records. */
async function stored(store: Owner['store']): Promise<string[]> {
  const out: string[] = [];
  const visit = async (path: string): Promise<void> => {
    for (const child of await store.readdir(path)) {
      const at = path === '/' ? `/${child.name}` : `${path}/${child.name}`;
      const what = child.isDirectory
        ? 'dir'
        : child.isSymbolicLink
          ? await store.readlink(at)
          : text(await store.readFile(at));
      out.push(JSON.stringify([at, what]));
      if (child.isDirectory) await visit(at);
    }
  };
  await visit('/');
  return out.sort();
}

/** What HEAD lists, replayed by the walk over every entry. */
async function replayed(code: Code, disk: Disk): Promise<string[]> {
  const images = new Map<string, ReplicaImage>();
  const head = disk.files.get('HEAD');
  const { segments } = head ? (JSON.parse(text(head)) as { segments: string[] }) : { segments: [] };
  for (const digest of segments) {
    const bytes = disk.files.get(`segment-${digest}.bin`);
    if (!bytes) throw new Error(`HEAD lists a missing segment ${digest}`);
    for (const { record } of await code.decodeSegment(bytes, digest)) {
      if (record.kind !== 'delete') images.set(record.path, record);
      else
        for (const path of images.keys())
          if (path === record.path || path.startsWith(`${record.path}/`)) images.delete(path);
    }
  }
  images.delete('/');
  return [...images.values()]
    .map((image) =>
      JSON.stringify([
        image.path,
        image.kind === 'dir' ? 'dir' : image.kind === 'link' ? image.target : text(image.bytes),
      ]),
    )
    .sort();
}

/** The order a rename moved paths in before it knew its subtree. */
const walked = (index: ReadonlyMap<string, unknown>, root: string) => {
  const depth = (path: string) => path.split('/').length;
  return [...index.keys()]
    .filter((path) => path === root || path.startsWith(`${root}/`))
    .sort((a, b) => depth(a) - depth(b) || a.localeCompare(b));
};

/** `renameSync`, its moved paths and the index after it held against the walk's. */
function rename(fs: FsSync, from: string, to: string): void {
  const { index, scheduler } = inner(fs);
  const before = [...index.keys()];
  const kinds = new Map([...index].map(([path, entry]) => [path, entry.kind]));
  const moved = walked(index, from);
  const enqueue = scheduler.enqueue;
  let listed: readonly string[] | undefined;
  scheduler.enqueue = function (op, paths, run) {
    listed = paths;
    enqueue.call(this, op, paths, run);
  };
  try {
    fs.renameSync(from, to);
  } finally {
    scheduler.enqueue = enqueue;
  }
  if (from === to) {
    expect(listed).toBeUndefined();
    return;
  }
  const at = (path: string) => to + path.slice(from.length);
  const of = (kind: string) => moved.filter((path) => kinds.get(path) === kind).map(at);
  expect(listed).toEqual([from, ...of('dir'), ...of('file'), ...of('link')]);
  const gone = new Set([...moved, to]);
  expect([...index.keys()]).toEqual([
    ...before.filter((path) => !gone.has(path)),
    ...moved.map(at),
  ]);
}

/** Prefixes of one another, one letter in two spellings and two cases, a character without weight. */
const NAMES = ['a', 'a.txt', 'ab', 'a b', 'a-', 'A', '\u00e9', 'e\u0301', 'a\u0001', 'b', '深'];

const seen = {
  renamed: 0,
  directories: 0,
  replaced: 0,
  alike: 0,
  failed: 0,
  refused: 0,
  opened: 0,
};

/** One script on `code`: everything it wrote and answered. */
async function script(code: Code, seed: number, checked: boolean): Promise<unknown[]> {
  clock.now = 1_000_000 + seed;
  const r = seeded(seed);
  const disk = new Disk();
  const owner = new Owner(code, disk);
  await owner.open();
  const trace: unknown[] = [];
  const refusing = seed % 4 === 0;
  let last: (() => void) | undefined;
  const steps = seed % 25 === 0 ? 400 : 60;
  for (let step = 0; step < steps; step++) {
    const { fs } = owner;
    const paths = [...inner(fs).index.keys()];
    const below = () => {
      const parent = r.pick(paths);
      return `${parent === '/' ? '' : parent}/${r.pick(NAMES)}`;
    };
    const some = () => (r.next() < 0.8 ? r.pick(paths) : below());
    const bytes = new TextEncoder().encode('x'.repeat(r.int(5)) + step);
    const a = some();
    const b = below();
    const c = some();
    const roll = r.next();
    const op: () => void =
      last && roll < 0.05
        ? last
        : roll < 0.2
          ? () => fs.writeFileSync(b, bytes)
          : roll < 0.25
            ? () => void fs.writeFileRangeSync(a, bytes, null)
            : roll < 0.29
              ? () => fs.writeFileSync(a, fs.readFileBytesSync(a).slice(0, 2))
              : roll < 0.42
                ? () => fs.mkdirSync(b, { recursive: step % 2 === 0 })
                : roll < 0.46
                  ? () => fs.symlinkSync(c, b)
                  : roll < 0.52
                    ? () => fs.rmSync(a, { force: step % 2 === 0 })
                    : roll < 0.58
                      ? () => fs.rmSync(a === '/' && step % 5 ? b : a, { recursive: true })
                      : roll < 0.62
                        ? () => {
                            // Another kind at the name, in one batch.
                            const { isDirectory } = fs.lstatSync(a);
                            fs.rmSync(a, { recursive: true });
                            if (isDirectory) fs.writeFileSync(a, bytes);
                            else fs.mkdirSync(a);
                          }
                        : roll < 0.64
                          ? () => fs.cpSync(a, b, { recursive: true })
                          : roll < 0.66
                            ? () => fs.utimes(a, step, step + 1)
                            : roll < 0.68
                              ? () => fs.chmodSync(a, 0o700)
                              : () => {
                                  const to = roll < 0.8 ? c : b;
                                  const there = inner(fs).index.has(to);
                                  const kind = inner(fs).index.get(a)?.kind;
                                  if (checked) rename(fs, a, to);
                                  else fs.renameSync(a, to);
                                  if (a === to) return;
                                  seen.renamed++;
                                  if (kind === 'dir') seen.directories++;
                                  if (there) seen.replaced++;
                                };
    last = op;
    // A copy of a tree into itself, again and again, is of no use.
    if (paths.length > 400) fs.rmSync('/', { recursive: true });
    try {
      op();
      trace.push('done');
    } catch (error) {
      if ((error as { code?: string }).code === undefined) throw error; // not the store's: a failed check
      seen.failed++;
      trace.push(`${(error as { code?: string }).code} ${(error as Error).message}`);
    }
    if (r.next() < 0.3) clock.now += r.int(40);
    const next = r.next();
    if (refusing && r.next() < 0.1) disk.refusals = 1 + r.int(2);
    if (next < 0.1) await owner.pass(100);
    else if (next < 0.14) {
      // Two batches: the second gathers what comes while the first is on its way.
      const flushed = fs.flush();
      trace.push(thrown(() => fs.mkdirSync(`/${r.pick(NAMES)}/late`, { recursive: true })));
      const { failures, total } = await flushed;
      if (total > 0) seen.refused++;
      trace.push(failures, total);
      await owner.rest();
    } else if (next < 0.17) {
      disk.refusals = 0;
      fs.closeAll();
      await owner.rest();
      await fs.fence();
      await turn();
      await owner.open();
      seen.opened++;
    }
    if (next < 0.17) {
      trace.push(tree(owner.fs), await stored(owner.store), [...inner(owner.fs).index.keys()]);
      const collated = new Set(paths.map((path) => path.normalize('NFC')));
      if (collated.size < paths.length) seen.alike++;
      if (checked) {
        const answers = await stored(owner.store);
        expect(answers, `seed ${seed} step ${step}`).toEqual(await replayed(code, disk));
      }
    }
  }
  disk.refusals = 0;
  // What a refused commit lost is carried by the next that lands, or was never synced: a compaction has it.
  await owner.fs.fence();
  await owner.rest();
  trace.push(disk.written, tree(owner.fs), await stored(owner.store));
  owner.fs.closeAll();
  await turn();
  return trace;
}

function thrown(run: () => void): string | null {
  try {
    run();
    return null;
  } catch (error) {
    return (error as Error).message;
  }
}

const scripts = Number(process.env.RIFTY_VFS_SCRIPTS ?? 200);
const other = process.env.RIFTY_VFS_OTHER;

it(`[fault: torn-state] ${scripts} seeded scripts: a rename moves what the walk over the tree found, in its order`, async () => {
  const code = await codeAt(import.meta.dirname);
  const reference = other === undefined ? undefined : await codeAt(other);
  for (let seed = 1; seed <= scripts; seed++) {
    const trace = await script(code, seed, true);
    if (reference) expect(await script(reference, seed, false), `seed ${seed}`).toEqual(trace);
  }
  // Each was met, not only allowed for.
  for (const [what, count] of Object.entries(seen))
    expect(count, what).toBeGreaterThan(scripts / 10);
  if (other) console.log(scripts, 'scripts', JSON.stringify(seen));
}, 600_000);

it('[fault: quota-perm-fail] a removal the disk refused is not forgotten by the one that lands', async () => {
  const disk = new Disk();
  const owner = new Owner(await codeAt(import.meta.dirname), disk);
  await owner.open();
  const { fs, store } = owner;
  fs.mkdirSync('/d/e', { recursive: true });
  fs.writeFileSync('/d/e/x', new Uint8Array([1]));
  expect((await fs.flush()).total).toBe(0);
  disk.refusals = 1;
  fs.rmSync('/d/e', { recursive: true });
  expect((await fs.flush()).total).toBe(1);
  expect(await stored(store)).toEqual(await replayed(owner.code, disk));
  // Its record names `/d` alone: `/d/e` is still in the store, and goes with it.
  fs.rmSync('/d', { recursive: true });
  expect((await fs.flush()).total).toBe(0);
  for (const path of ['/d', '/d/e', '/d/e/x'])
    await expect(store.stat(path)).rejects.toMatchObject({ code: 'ENOENT' });
  fs.mkdirSync('/d');
  expect((await fs.flush()).total).toBe(0);
  expect(await stored(store)).toEqual([JSON.stringify(['/d', 'dir'])]);
  expect(await replayed(owner.code, disk)).toEqual([JSON.stringify(['/d', 'dir'])]);
  fs.closeAll();
});

const image = (path: string, kind: 'dir' | 'file'): ReplicaImage => ({
  path,
  atime: 1,
  mtime: 1,
  ...(kind === 'dir' ? { kind, mode: 0o755 } : { kind, mode: 0o644, bytes: new Uint8Array([1]) }),
});

/** A new owner whose restored tree is `images`. */
async function restored(images: readonly ReplicaImage[]): Promise<FsSync> {
  const { OpfsFsSync, OpfsReplicaStore } = await codeAt(import.meta.dirname);
  const native = new Disk().native();
  const { store } = await OpfsReplicaStore.open(native);
  return new OpfsFsSync(
    native,
    { readFile: refuse, writeFile: refuse, rm: refuse },
    { replica: store, initialImage: images },
  );
}

/** `n` files, a hundred to a directory, and as many in one. */
const big = (n: number): ReplicaImage[] => [
  image('/n', 'dir'),
  image('/flat', 'dir'),
  ...Array.from({ length: n / 100 }, (_, d) => [
    image(`/n/${d}`, 'dir'),
    ...Array.from({ length: 100 }, (_, f) => image(`/n/${d}/${f}`, 'file')),
  ]).flat(),
  ...Array.from({ length: n }, (_, f) => image(`/flat/${f}`, 'file')),
];

it.each<[string, number, (fs: FsSync) => void]>([
  ['a file', 1, (fs) => fs.renameSync('/n/3/7', '/n/4/new')],
  ['a file of a large directory', 1, (fs) => fs.renameSync('/flat/7', '/flat/new')],
  ['a file onto another', 1, (fs) => fs.renameSync('/flat/7', '/n/4/7')],
  ['a directory of 100 files', 101, (fs) => fs.renameSync('/n/3', '/n/new')],
  // What lists the tree stays trusted after each kind of change that went through.
  [
    'a file after a creation, a rename and a removal',
    12, // six calls, a path each
    (fs) => {
      fs.mkdirSync('/n/4/made');
      fs.writeFileSync('/n/4/written', new Uint8Array(1));
      fs.symlinkSync('/n', '/n/4/link');
      fs.renameSync('/flat/8', '/flat/9');
      fs.rmSync('/n/5/1');
      fs.renameSync('/n/3/7', '/n/4/new');
    },
  ],
  ['nothing: a missing path', 0, (fs) => expect(() => fs.renameSync('/n/x', '/n/y')).toThrow()],
  ['a file removed', 1, (fs) => fs.rmSync('/n/3/7')],
  ['a directory of 100 files removed', 101, (fs) => fs.rmSync('/n/3', { recursive: true })],
])('%s costs the same in a tree of 2 × 1 000 files and of 2 × 100 000', async (_, moved, op) => {
  const small = await restored(big(1000));
  const large = await restored(big(100_000));
  const work = collectionWork(() => op(small));
  expect(collectionWork(() => op(large))).toBe(work);
  // Map and Set steps: some for the call, some for each path.
  expect(work).toBeLessThan(40 + 25 * moved);
});

it('a commit that lands hands its directories on: the next removes one without reading them all', async () => {
  const owner = new Owner(await codeAt(import.meta.dirname), new Disk());
  await owner.open();
  const { fs } = owner;
  for (let d = 0; d < 100; d++) {
    fs.mkdirSync(`/n/${d}`, { recursive: true });
    for (let f = 0; f < 100; f++) fs.writeFileSync(`/n/${d}/${f}`, new Uint8Array(1));
  }
  expect((await fs.flush()).total).toBe(0);
  const saving = (path: string) =>
    collectionWorkUntil(async () => {
      fs.rmSync(path, { recursive: true });
      expect((await fs.flush()).total).toBe(0);
    });
  // Each copies the entries once, whatever it removes; reading 10 000 paths anew is over 30 000 steps.
  const file = await saving('/n/3/7');
  expect((await saving('/n/4')) - file).toBeLessThan(5000);
  expect((await saving('/n/5')) - file).toBeLessThan(5000);
  fs.closeAll();
});

it('paths that collate alike move in the order the tree has them', async () => {
  // `/p/é` in its two spellings: one directory made first, what is in the other made first.
  const [composed, split] = ['/p/\u00e9', '/p/e\u0301'];
  expect(composed.localeCompare(split)).toBe(0);
  const fs = await restored([
    image('/p', 'dir'),
    image(composed, 'dir'),
    image(split, 'dir'),
    image(`${split}/x`, 'file'),
    image(`${composed}/x`, 'file'),
  ]);
  rename(fs, '/p', '/q');
  expect([...inner(fs).index.keys()].slice(-2)).toEqual(['/q/e\u0301/x', '/q/\u00e9/x']);
});

/** `run` with `frames` of the stack taken: a program may call from as deep. */
const below = (frames: number, run: () => void): void =>
  frames === 0 ? run() : below(frames - 1, run);

it.each([
  ['/p/b', []],
  ['/', ['b']],
])(
  '[fault: torn-state] after a removal of %s too deep to finish a rename moves what is left',
  async (gone, listed) => {
    const deep = Array.from({ length: 1000 }, (_, depth) => `/p${'/b'.repeat(depth + 1)}`);
    let fs: FsSync | undefined;
    // The first depth it fails at: inside the removal, which takes far more than a step of this loop.
    for (let frames = 0; fs === undefined; frames += 200) {
      const tried = await restored(['/p', '/z', ...deep].map((path) => image(path, 'dir')));
      try {
        below(frames, () => tried.rmSync(gone, { recursive: true }));
      } catch (error) {
        expect(error).toBeInstanceOf(RangeError);
        fs = tried;
      }
    }
    fs.rmSync('/z');
    expect(fs.readdirSync('/p').map(({ name }) => name)).toEqual(listed);
    expect(fs.existsSync('/p/b/b')).toBe(true);
    rename(fs, '/p', '/q');
    expect(fs.existsSync('/q/b/b')).toBe(true);
    expect([...inner(fs).index.keys()].filter((path) => path.startsWith('/p'))).toEqual([]);
  },
);

it('[fault: torn-state] a creation out of stack by itself: the next rename moves what the walk finds', async () => {
  const creations = [
    (fs: FsSync) => fs.writeFileSync('/d/x', new Uint8Array(1)),
    (fs: FsSync) => fs.symlinkSync('/z', '/d/x'),
    (fs: FsSync) => fs.mkdirSync('/d/x'),
  ];
  // The queue of saves may run out too: its promise then rejects, and only the process hears it
  // (vfs/opfs-drain-enqueue-out-of-stack-never-settles). Heard here; anything else fails the row.
  const heard: unknown[] = [];
  const hear = (error: unknown) => void heard.push(error);
  const others = process.listeners('unhandledRejection');
  process.removeAllListeners('unhandledRejection').on('unhandledRejection', hear);
  // No depth is known to end between the index and the parent's list: each near the last is tried, and
  // again as the engine warms up and its frames change. Until `writeFileSync` is met: it reads no clock
  // there, so unlike the other two it has no exact row below.
  const cut = creations.map(() => 0);
  try {
    for (let round = 0; round < 40 && cut[0] === 0; round++)
      for (const [at, create] of creations.entries()) {
        let frames = 1000;
        while (thrown(() => below(frames, () => {})) === null) frames += 50;
        for (let done = false; !done; frames--) {
          const fs = await restored([image('/d', 'dir')]);
          fs.holdSaving(); // gathered, never sent
          const failed = thrown(() => below(frames, () => create(fs)));
          // Any other error comes at each depth: no end to this loop.
          if (failed !== null) expect(failed).toContain('call stack');
          done = failed === null;
          const listed = fs.readdirSync('/d').length > 0;
          if (listed || !inner(fs).index.has('/d/x')) continue;
          (cut[at] as number)++;
          rename(fs, '/d', '/q');
        }
      }
    await turn();
  } finally {
    process.removeListener('unhandledRejection', hear);
    for (const other of others) process.on('unhandledRejection', other);
  }
  for (const error of heard) expect(String(error)).toContain('call stack');
  expect(cut[0]).toBeGreaterThan(0);
});

it.each<[string, number, readonly string[], (fs: FsSync) => void]>([
  // Its first reading is the new entry's own.
  ['mkdirSync', 2, [], (fs) => fs.mkdirSync('/d/x')],
  ['symlinkSync', 2, [], (fs) => fs.symlinkSync('/z', '/d/x')],
  ['renameSync', 1, ['/d/x'], (fs) => fs.renameSync('/d/x', '/y')],
  ['renameSync onto another', 1, ['/d/x', '/y'], (fs) => fs.renameSync('/y', '/d/x')],
  ['rmSync', 1, ['/d/x'], (fs) => fs.rmSync('/d/x')],
])(
  '[fault: torn-state] %s cut short: the next rename moves what the walk finds, and all is saved',
  async (_, reading, made, op) => {
    for (const saved of [false, true]) {
      const owner = new Owner(await codeAt(import.meta.dirname), new Disk());
      await owner.open();
      const { fs, disk } = owner;
      fs.mkdirSync('/d');
      fs.writeFileSync('/d/f', new Uint8Array([1]));
      for (const path of made) fs.mkdirSync(path);
      if (saved) expect((await fs.flush()).total).toBe(0);
      // As deep as the clock can just not be read: out of stack where the call reads it, `/d/x` indexed
      // and not listed by `/d`.
      let frames = 0;
      const read = () => {
        clock.deep = 1;
        Date.now();
      };
      while (thrown(() => below(frames, read)) === null) frames += 100;
      clock.deep = reading;
      expect(thrown(() => below(frames, () => op(fs)))).toContain('call stack');
      expect(clock.deep).toBe(0);
      expect(inner(fs).index.has('/d/x')).toBe(true);
      expect(fs.readdirSync('/d').map(({ name }) => name)).toEqual(['f']);

      rename(fs, '/d', '/q');
      expect((await fs.flush()).total).toBe(0);
      // Garbage enough for the whole tree to be written anew, `/q/x` with it.
      let whole = 0;
      for (let i = 0; i < 4; i++) {
        fs.writeFileSync('/later', new Uint8Array(3 * 1024 * 1024).fill(i));
        expect((await fs.flush()).total).toBe(0);
        const head = text(disk.files.get('HEAD') as Uint8Array);
        if ((JSON.parse(head) as { segments: string[] }).segments.length === 1) whole++;
      }
      expect(whole).toBeGreaterThan(0);
      const live = [...inner(fs).index.keys()].sort();
      expect(live).toContain('/q/x');
      fs.closeAll();
      await owner.rest();
      await owner.open();
      expect([...inner(owner.fs).index.keys()].sort()).toEqual(live);
      owner.fs.closeAll();
    }
  },
);

it('a tree opened without a directory on the way moves what is below it', async () => {
  const fs = await restored([image('/p/made/x', 'dir')]);
  fs.mkdirSync('/p/made', { recursive: true });
  rename(fs, '/p', '/q');
  expect((await fs.flush()).total).toBe(0);
  expect(fs.existsSync('/q/made/x')).toBe(true);
});

it.each<[string, (code: Code, native: FileSystemDirectoryHandle) => Promise<FsSync>]>([
  ['constructed', async ({ OpfsFsSync }, native) => new OpfsFsSync(native)],
  ['read from the disk', ({ OpfsFsSync }, native) => OpfsFsSync.init(undefined, native)],
  [
    'read again',
    async ({ OpfsFsSync }, native) => {
      const fs = new OpfsFsSync(native);
      await fs.refreshIndex();
      return fs;
    },
  ],
])('the per-file layout, %s, moves a file whose directory it does not index', async (_, open) => {
  let opened = 0;
  const file = {
    createSyncAccessHandle: async () => {
      opened++;
      return { getSize: () => 0, close() {} };
    },
  };
  const native = {
    getDirectoryHandle: async () => native,
    getFileHandle: async () => file,
    removeEntry: async () => {},
    async *[Symbol.asyncIterator]() {},
  };
  new Disk().native(); // the realm has sync access handles
  const fs = await open(
    await codeAt(import.meta.dirname),
    native as unknown as FileSystemDirectoryHandle,
  );
  fs.mkdirSync('/d');
  // `/d/made` is another realm's.
  await fs.openSync('/d/made/f', true);
  fs.renameSync('/d', '/m');
  expect([...inner(fs).index.keys()]).toEqual(['/', '/m', '/m/made/f']);
  // The handle was of the file as it was: the name opened again gets its own.
  await fs.openSync('/d/made/f', true);
  expect(opened).toBe(2);
});
