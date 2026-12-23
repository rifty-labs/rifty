/**
 * ADR-0628 mirror against the owner's own answers: after every operation each metadata call a guest
 * Worker makes answers as the RPC path does (its value through JSON, or the same error), on both
 * stores, bare and under the link view `node:fs` reads through. Random operations over a small
 * tree: links, loops, files on the way, trailing slashes, `..`, renames over dirs.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { VfsError } from '../errors.ts';
import type { FsSync } from '../fs-sync.ts';
import { LinkResolvingFsSync } from '../links.ts';
import { OpfsFsSync } from '../opfs-sync.ts';
import { normalizePath } from '../path.ts';
import { MemoryFsSync } from '../sync-mirror.ts';
import type { VfsDirent } from '../types.ts';
import { ShmMirrorClient, mirrorReads } from './client.ts';
import { METADATA, mirrored } from './fixtures/mirrored.ts';
import { overlay } from './fixtures/overlay.ts';
import { CAP, STATE, VER } from './layout.ts';
import { ShmMirrorPublisher } from './publisher.ts';

function stubRoot(): FileSystemDirectoryHandle {
  const reject = () => Promise.reject(new Error('stub'));
  return {
    kind: 'directory',
    name: '',
    getFileHandle: reject,
    getDirectoryHandle: reject,
    removeEntry: reject,
  } as unknown as FileSystemDirectoryHandle;
}

const backends: ReadonlyArray<[string, () => FsSync]> = [
  ['MemoryFsSync', () => new MemoryFsSync()],
  ['OpfsFsSync', () => new OpfsFsSync(stubRoot())],
];

/** What a caller sees: a JSON-carried value, or the error's identity. */
function outcome(call: () => unknown): unknown {
  try {
    const value = call();
    return { value: value === undefined ? undefined : JSON.parse(JSON.stringify(value)) };
  } catch (error) {
    if (!(error instanceof Error)) return { thrown: String(error) };
    const { name, message } = error;
    return error instanceof VfsError
      ? { name, message, code: error.code, path: error.path }
      : { name, message };
  }
}

const ROOT = '/r';
const NAMES = ['a', 'b', 'f', 'l', 'n'];
/** Mutation targets: the mirrored root itself only in its own test. */
const DEEP = ['/a', '/a/b', '/a/b/f', '/a/f', '/a/l', '/b', '/f', '/l', '/n', '/a/b/l'].map(
  (path) => ROOT + path,
);
const ODD = ['/a/', '/a//b', '/a/./b', '/a/b/..', '/f/', '/l/', '/l/f', '/f/x', '/a\0b'].map(
  (path) => ROOT + path,
);
const PROBES = [
  '/',
  '/x',
  'r/a',
  ROOT,
  ...DEEP,
  ...[ROOT, ...DEEP].flatMap((dir) => NAMES.map((name) => `${dir}/${name}`)),
  ...ODD,
];
const TARGETS = ['a', '/r/a', 'l', '../f', 'ghost', '/r/a/b', '.', '/'];

/** An image beneath the store at `G` (the npm image's shape): `u`, `u/b`, `u/m` are its until written. */
const G = `${ROOT}/g`;
const IMAGE_PARENTS = [G, `${G}/u`, `${G}/u/b`, `${G}/u/m`];
const IMAGE_ROOTS = [`${G}/u/b/npm`, `${G}/u/m/npm`];
const OVER = [
  `${G}/t`,
  `${G}/u/t`,
  `${G}/u/b/t`,
  `${G}/u/b/t/f`,
  `${G}/u/m/x`,
  `${G}/u/m/x/f`,
  `${G}/u/b/npm`,
  `${ROOT}/a`,
  `${ROOT}/a/f`,
];
/** Store paths the view hides (answers ENOENT for, leaves out of listings). */
const HIDDEN = [`${ROOT}/.h`, `${G}/.h`, `${G}/u/b/.h`];
/** Operands: store paths and the view's own (image parents and children, hidden names). */
const OVER_OPS = [
  ...OVER,
  `${G}/u`,
  `${G}/u/b`,
  `${G}/u/m`,
  `${G}/u/m/npm`,
  `${G}/u/m/npm/p`,
  `${G}/s`,
  `${G}/s/f`,
  ...HIDDEN,
  `${G}/u/b/.h/f`,
];
const OVER_PROBES = [
  ROOT,
  ...OVER_OPS,
  ...[...IMAGE_PARENTS, ...OVER].flatMap((dir) => ['f', 't', 'x', 'npm'].map((n) => `${dir}/${n}`)),
];

/** Every path the view lists under `dir`, `dir` first. */
function tree(fs: FsSync, dir: string, out: string[] = []): string[] {
  out.push(dir);
  let entries: readonly VfsDirent[] = [];
  try {
    entries = fs.readdirSync(dir);
  } catch {
    return out;
  }
  for (const entry of entries) {
    const path = `${dir}/${entry.name}`;
    if (entry.isDirectory) tree(fs, path, out);
    else out.push(path);
  }
  return out;
}

function image(): FsSync {
  const fs = new MemoryFsSync();
  fs.mkdirSync(`${G}/u/b`, { recursive: true });
  fs.mkdirSync(`${G}/u/m/npm`, { recursive: true });
  fs.writeFileSync(`${G}/u/b/npm`, new Uint8Array(3));
  fs.writeFileSync(`${G}/u/m/npm/p`, new Uint8Array(2));
  return fs;
}

/** The client hands a call back only off its normalized root (non-normalized paths, outside). */
function strayDeclines(declined: readonly string[]): string[] {
  return declined.filter((call) => {
    const path = call.slice(call.indexOf(' ') + 1);
    return path.startsWith(`${ROOT}/`) && !path.includes('\0') && normalizePath(path) === path;
  });
}

function random(seed: number): (n: number) => number {
  let state = seed >>> 0;
  return (n) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state % n;
  };
}

function step(fs: FsSync, pick: (n: number) => number, paths: readonly string[] = DEEP): void {
  const path = () => paths[pick(paths.length)] as string;
  const bytes = new TextEncoder().encode('x'.repeat(pick(5)));
  const ops: Array<() => void> = [
    () => fs.mkdirSync(path(), { recursive: pick(2) === 0 }),
    () => fs.writeFileSync(path(), bytes),
    () => fs.writeFileRangeSync(path(), bytes, pick(2) === 0 ? null : pick(4)),
    () => fs.rmSync(path(), { recursive: pick(2) === 0, force: pick(2) === 0 }),
    () => fs.renameSync(path(), path()),
    () => fs.symlinkSync(TARGETS[pick(TARGETS.length)] as string, path()),
    () => fs.copyFileSync(path(), path()),
    () => fs.cpSync(path(), path(), { recursive: true }),
    () => fs.chmodSync(path(), pick(2) === 0 ? 0o755 : 0o600),
    () => fs.utimes(path(), pick(1000), pick(1000)),
    () => fs.lutimesSync(path(), pick(1000), pick(1000)),
  ];
  try {
    (ops[pick(ops.length)] as () => void)();
  } catch {
    // Failed calls publish too; the comparison below covers them.
  }
}

function compare(guest: FsSync, owner: FsSync, probes: readonly string[] = PROBES): void {
  for (const call of METADATA) {
    for (const path of probes) {
      const read = (fs: FsSync) => () => (fs[call] as (path: string) => unknown)(path);
      expect(outcome(read(guest)), `${call} ${JSON.stringify(path)}`).toEqual(outcome(read(owner)));
    }
  }
}

describe.each(backends)('%s under the mirror', (_name, make) => {
  beforeEach(() => {
    vi.spyOn(OpfsFsSync, 'isSupported').mockReturnValue(true);
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each([1, 2, 3, 4, 5])(
    'answers as the store, seed %i',
    (seed) => {
      const store = make();
      store.mkdirSync(ROOT, {});
      // Odd seeds retire removed subtrees at once, even ones only when an allocation needs room.
      const schedule = seed % 2 ? (task: () => void) => task() : () => {};
      const { fs, publisher, declined } = mirrored(store, ROOT, { initialBytes: 4096, schedule });
      const pick = random(seed);
      const guestView = new LinkResolvingFsSync(fs);
      const ownerView = new LinkResolvingFsSync(publisher);
      for (let i = 0; i < 120; i++) {
        step(pick(3) === 0 ? fs : guestView, pick);
        compare(fs, publisher);
        compare(guestView, ownerView);
      }
      // Every normalized path inside the root was answered locally. OPFS can hold an entry under a
      // file (a failed cp into itself): the client then hands back until the next generation.
      if (_name === 'MemoryFsSync') expect(strayDeclines(declined)).toEqual([]);
    },
    60_000,
  );

  it.each([1, 2, 3, 4, 5])(
    'answers as a view that shows an image beneath the store, seed %i',
    (seed) => {
      const store = make();
      store.mkdirSync(G, { recursive: true });
      const schedule = seed % 2 ? (task: () => void) => task() : () => {};
      const { fs, view, publisher, declined } = mirrored(
        store,
        ROOT,
        { initialBytes: 4096, schedule },
        (publisher) => overlay(publisher, image(), IMAGE_PARENTS, IMAGE_ROOTS, HIDDEN),
      );
      const pick = random(seed);
      const guestView = new LinkResolvingFsSync(fs);
      const ownerView = new LinkResolvingFsSync(view);
      for (let i = 0; i < 200; i++) {
        // Through the view (it refuses to remove or replace the image's), or the owner's own call
        // straight to the publisher (it does not).
        step([fs, guestView, publisher][pick(3)] as FsSync, pick, OVER_OPS);
        // The whole tree after each call, and the probes around it.
        const probes = [...new Set([...tree(view, ROOT), ...OVER_PROBES])];
        compare(fs, view, probes);
        compare(guestView, ownerView, probes);
      }
      if (_name === 'MemoryFsSync') expect(strayDeclines(declined)).toEqual([]);
    },
    60_000,
  );

  it('a write that turns image directories into store ones republishes every ancestor', () => {
    const store = make();
    store.mkdirSync(G, { recursive: true });
    const { fs, view, client } = mirrored(store, ROOT, {}, (publisher) =>
      overlay(publisher, image(), IMAGE_PARENTS, IMAGE_ROOTS),
    );
    const before = client.lstatSync(`${G}/u`)?.metadata?.ino;
    expect(before).toBe(view.lstatSync(`${G}/u`).metadata?.ino);
    fs.writeFileSync(`${G}/u/b/tool`, new Uint8Array(1));
    expect(view.lstatSync(`${G}/u`).metadata?.ino).not.toBe(before);
    for (const path of [ROOT, G, `${G}/u`, `${G}/u/b`, `${G}/u/b/tool`, `${G}/u/m`]) {
      expect(client.lstatSync(path), path).toEqual(
        JSON.parse(JSON.stringify(view.lstatSync(path))),
      );
    }
  });

  it('answers inside its root only', () => {
    const store = make();
    store.mkdirSync('/p/q', { recursive: true });
    store.writeFileSync('/p/q/f', new Uint8Array(3));
    store.mkdirSync('/other', {});
    const inside = mirrored(store, '/p');
    expect(inside.client.lstatSync('/p/q/f')?.size).toBe(3);
    expect(inside.client.lstatSync('/other')).toBeUndefined();
    expect(inside.client.readdirSync('/')).toBeUndefined();
  });

  it('a tree that outgrows the buffer hands every call back, and comes back once it fits', () => {
    const store = make();
    store.mkdirSync('/p/q', { recursive: true });
    const { fs, publisher, client } = mirrored(store, '/', {
      initialBytes: 16384,
      maxBytes: 32768,
    });
    const state = () => Atomics.load(new Int32Array(publisher.buffer, 0, 8), STATE);
    const name = (i: number) => `${'n'.repeat(60)}${i}`;
    expect(client.existsSync('/p/q')).toBe(true);
    let n = 0;
    while (state() === 1) fs.writeFileSync(`/p/q/${name(n++)}`, new Uint8Array(1));
    expect(publisher.buffer.byteLength).toBe(32768);
    expect(client.existsSync('/p/q')).toBeUndefined();
    fs.mkdirSync('/p/r', {});
    expect(fs.existsSync('/p/r')).toBe(true);
    // Back on at the next resync of a tree that fits, in the buffer it grew to.
    fs.rmSync('/p/q', { recursive: true });
    publisher.resync();
    expect(state()).toBe(1);
    for (let i = 0; i < n - 1; i++) fs.writeFileSync(`/p/r/${name(i)}`, new Uint8Array(1));
    expect(state()).toBe(1);
    expect(client.lstatSync(`/p/r/${name(n - 2)}`)?.size).toBe(1);
  });

  it('one allocation past the reservation leaves the buffer as it was; back on once the tree fits', () => {
    const store = make();
    store.mkdirSync(`${ROOT}/d`, { recursive: true });
    const { fs, publisher, client } = mirrored(store, ROOT, {
      initialBytes: 16384,
      maxBytes: 32768,
    });
    // A name larger than the whole reservation: refused before any grow.
    const huge = `${ROOT}/d/${'x'.repeat(16384)}`;
    fs.writeFileSync(huge, new Uint8Array(1));
    expect(publisher.buffer.byteLength).toBe(16384);
    expect(client.existsSync(`${ROOT}/d`)).toBeUndefined();
    fs.rmSync(huge, {});
    publisher.resync();
    // Past the initial size: the grow the next calls need is still possible.
    for (let i = 0; i < 70; i++) fs.writeFileSync(`${ROOT}/d/${i}`, new Uint8Array(1));
    expect(publisher.buffer.byteLength).toBe(32768);
    expect(client.existsSync(`${ROOT}/d/69`)).toBe(true);
  });

  it('a buffer that starts empty grows on its first section', () => {
    const store = make();
    store.mkdirSync(`${ROOT}/d`, { recursive: true });
    const { client } = mirrored(store, ROOT, { initialBytes: 0 });
    expect(client.existsSync(`${ROOT}/d`)).toBe(true);
  });

  it('grows the buffer, rebuilds the table and reuses removed blocks, answering as the store', () => {
    for (const schedule of [(task: () => void) => task(), () => {}]) {
      const store = make();
      store.mkdirSync(`${ROOT}/a`, { recursive: true });
      const { fs, publisher, declined } = mirrored(store, ROOT, { initialBytes: 4096, schedule });
      const cap = () => Atomics.load(new Int32Array(publisher.buffer, 0, 8), CAP);
      const first = cap();
      const pick = random(7);
      const dirs = [0, 1, 2, 3, 4, 5].map((d) => `${ROOT}/a/d${d}`);
      const probes = [
        ...PROBES,
        ...dirs,
        ...dirs.flatMap((dir) => [0, 1, 199].map((f) => `${dir}/f${f}`)),
      ];
      for (let i = 0; i < 1500; i++) {
        fs.mkdirSync(`${ROOT}/a/d${pick(6)}`, { recursive: true });
        try {
          fs.writeFileSync(`${ROOT}/a/d${pick(6)}/f${pick(200)}`, new Uint8Array(pick(9)));
        } catch {
          // Its directory was removed: a failed call publishes too.
        }
        if (pick(60) === 0) fs.rmSync(`${ROOT}/a/d${pick(6)}`, { recursive: true, force: true });
        if (i % 100 === 0) compare(fs, publisher, probes);
      }
      compare(fs, publisher, probes);
      expect(publisher.buffer.byteLength).toBeGreaterThan(4096);
      expect(cap()).toBeGreaterThan(first);
      expect(strayDeclines(declined)).toEqual([]);
    }
  }, 60_000);

  it('a removed subtree gives its blocks to the next one: install, rm -rf, reinstall, no growth', () => {
    const store = make();
    store.mkdirSync(ROOT, { recursive: true });
    // Retirement on the macrotask, run before the next call.
    const { fs, publisher } = mirrored(store, ROOT, { initialBytes: 4096, schedule: (t) => t() });
    const sizes: number[] = [];
    for (let round = 0; round < 8; round++) {
      for (let d = 0; d < 8; d++) {
        fs.mkdirSync(`${ROOT}/m/p${d}`, { recursive: true });
        for (let f = 0; f < 40; f++)
          fs.writeFileSync(`${ROOT}/m/p${d}/file-${f}.js`, new Uint8Array(1));
      }
      sizes.push(publisher.usage.bytes);
      fs.rmSync(`${ROOT}/m`, { recursive: true });
    }
    // The first reinstall rebuilds the table once (tombs count); every later one fits in the
    // blocks the last one left (without reuse each round adds its ~330 entries' blocks).
    expect(sizes.slice(1)).toEqual(sizes.slice(1).map(() => sizes[1]));
  });

  it("lists a directory in the store's order, whatever the names", () => {
    const store = make();
    store.mkdirSync(`${ROOT}/d`, { recursive: true });
    const { fs, publisher } = mirrored(store, ROOT);
    for (const name of [
      'b',
      'a',
      'Z',
      '\u00e9',
      '\u{1F600}',
      '\uE000',
      'a\uFFFF',
      '10',
      '9',
      ' x',
    ]) {
      fs.writeFileSync(`${ROOT}/d/${name}`, new Uint8Array(0));
    }
    fs.mkdirSync(`${ROOT}/d/\u00c9`, {});
    // OpfsFsSync keeps links only in its replica layout.
    if (_name === 'MemoryFsSync') fs.symlinkSync('b', `${ROOT}/d/_l`);
    else fs.writeFileSync(`${ROOT}/d/_l`, new Uint8Array(0));
    fs.rmSync(`${ROOT}/d/9`, {});
    expect(outcome(() => fs.readdirSync(`${ROOT}/d`))).toEqual(
      outcome(() => publisher.readdirSync(`${ROOT}/d`)),
    );
    expect((fs.readdirSync(`${ROOT}/d`) as VfsDirent[]).length).toBe(11);
  });

  it('a miss below a published directory is ENOENT; through a link or outside the root, not local', () => {
    const store = make();
    store.mkdirSync(`${ROOT}/d`, { recursive: true });
    store.mkdirSync('/out', {});
    if (_name === 'MemoryFsSync') store.symlinkSync('/out', `${ROOT}/d/l`);
    const { client } = mirrored(store, ROOT);
    expect(() => client.lstatSync(`${ROOT}/d/x`)).toThrow(
      expect.objectContaining({ code: 'ENOENT' }),
    );
    expect(client.existsSync(`${ROOT}/d/x/y`)).toBe(false);
    // The store does not walk through a link: ELINK names it, the caller resolves it.
    if (_name === 'MemoryFsSync') {
      expect(() => client.lstatSync(`${ROOT}/d/l/f`)).toThrow(
        expect.objectContaining({ code: 'ELINK', path: `${ROOT}/d/l` }),
      );
    }
    expect(client.lstatSync('/out')).toBeUndefined();
    expect(client.lstatSync(`${ROOT}/x`)).toBeUndefined();
  });

  it('a read after uncover asks the owner; a new cover starts a new generation', () => {
    const store = make();
    store.mkdirSync('/p/d', { recursive: true });
    const { publisher, client } = mirrored(store, '/p');
    expect(client.existsSync('/p/d/x')).toBe(false);
    // The root's own listing, and a miss with nothing published below the root, are the owner's.
    expect(client.readdirSync('/p')).toBeUndefined();
    expect(client.existsSync('/p/x')).toBeUndefined();
    expect(client.existsSync('/p/x/y')).toBeUndefined();
    publisher.uncover();
    expect(client.existsSync('/p/d/x')).toBeUndefined();
    store.mkdirSync('/p/d/x', {});
    store.mkdirSync('/q', {});
    publisher.cover('/q', publisher);
    expect(client.existsSync('/p/d/x')).toBeUndefined();
    expect(client.lstatSync('/q')?.isDirectory).toBe(true);
  });

  it('a call that creates parents publishes them before their children', () => {
    const store = make();
    store.mkdirSync(`${ROOT}/src/x`, { recursive: true });
    store.writeFileSync(`${ROOT}/src/x/f`, new Uint8Array(2));
    store.mkdirSync(`${ROOT}/d`, {});
    const { fs, client, declined } = mirrored(store, ROOT);
    fs.cpSync(`${ROOT}/src`, `${ROOT}/d/a/b`, { recursive: true });
    expect(client.lstatSync(`${ROOT}/d/a/b/x/f`)?.size).toBe(2);
    expect(client.readdirSync(`${ROOT}/d/a`)?.map((entry) => entry.name)).toEqual(['b']);
    expect(strayDeclines(declined)).toEqual([]);
  });

  it('removing or replacing the root turns the mirror off', () => {
    const store = make();
    store.mkdirSync('/p/q', { recursive: true });
    const { fs, client } = mirrored(store, '/p/q');
    expect(client.existsSync('/p/q')).toBe(true);
    fs.rmSync('/p', { recursive: true });
    expect(client.existsSync('/p/q')).toBeUndefined();
  });
});

it('reserves 64 MiB by default, committing only the initial 1 MiB', () => {
  const publisher = new ShmMirrorPublisher(new MemoryFsSync());
  expect(publisher.buffer.byteLength).toBe(1 << 20);
  expect((publisher.buffer as SharedArrayBuffer & { maxByteLength: number }).maxByteLength).toBe(
    64 * 2 ** 20,
  );
});

it('a client reads only the buffer it is handed, nothing off a global', () => {
  // The client is constructed from a buffer argument alone; nothing is read off a global.
  const before = Object.getOwnPropertyNames(globalThis).length;
  const store = new MemoryFsSync();
  const { client } = mirrored(store);
  expect(client).toBeInstanceOf(ShmMirrorClient);
  expect(Object.getOwnPropertyNames(globalThis).length).toBe(before);
});

describe('one reader racing the owner inside a single call', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  /** Run `between` once, right after the reader's first load of header slot `slot`. */
  function interleave(buffer: SharedArrayBuffer, slot: number, between: () => void): void {
    const load = Atomics.load;
    let armed = true;
    vi.spyOn(Atomics, 'load').mockImplementation(((array: Int32Array, index: number) => {
      const value = load(array, index);
      if (armed && array.buffer === buffer && index === slot) {
        armed = false;
        between();
      }
      return value;
    }) as typeof Atomics.load);
  }

  it('a link target keeps a leading U+FEFF', () => {
    const store = new MemoryFsSync();
    store.mkdirSync(ROOT, {});
    store.symlinkSync('\uFEFFfile', `${ROOT}/l`);
    const { client } = mirrored(store, ROOT);
    expect(client.readlinkSync(`${ROOT}/l`)).toBe('\uFEFFfile');
  });

  it("a call committed right after a reader's first version load: the new state or the owner", () => {
    const store = new MemoryFsSync();
    store.mkdirSync(`${ROOT}/d`, { recursive: true });
    store.writeFileSync(`${ROOT}/d/c`, new Uint8Array(10));
    const publisher = new ShmMirrorPublisher(store);
    publisher.cover(ROOT, publisher);
    const client = new ShmMirrorClient(publisher.buffer);
    expect(client.lstatSync(`${ROOT}/d/c`)?.size).toBe(10);
    interleave(publisher.buffer, VER, () => {
      publisher.writeFileSync(`${ROOT}/d/c`, new Uint8Array(30));
      publisher.resync();
    });
    const size = client.lstatSync(`${ROOT}/d/c`)?.size;
    expect(size === undefined || size === 30, `read size ${size} after a write of 30`).toBe(true);
  });

  it('a section a call overlapped is read once more, then answered locally', () => {
    const store = new MemoryFsSync();
    store.mkdirSync(`${ROOT}/d`, { recursive: true });
    const { publisher, client } = mirrored(store, ROOT);
    interleave(publisher.buffer, VER, () => {
      publisher.writeFileSync(`${ROOT}/d/a`, new Uint8Array(1));
    });
    expect(client.existsSync(`${ROOT}/d/a`)).toBe(true);
  });

  it('statSyncOrNull answers from one look: a removal between its parts is before or after', () => {
    const store = new MemoryFsSync();
    store.mkdirSync(`${ROOT}/d`, { recursive: true });
    store.writeFileSync(`${ROOT}/d/f`, new Uint8Array(1));
    const publisher = new ShmMirrorPublisher(store);
    publisher.cover(ROOT, publisher);
    const client = new ShmMirrorClient(publisher.buffer);
    expect(client.existsSync(`${ROOT}/d/f`)).toBe(true);
    interleave(publisher.buffer, VER, () => publisher.rmSync(`${ROOT}/d/f`, {}));
    expect(outcome(() => client.statSyncOrNull(`${ROOT}/d/f`))).not.toHaveProperty('code');
  });
});

describe('hosts without growable shared memory', () => {
  const saved = globalThis.SharedArrayBuffer;
  afterEach(() => {
    (globalThis as { SharedArrayBuffer?: unknown }).SharedArrayBuffer = saved;
    vi.resetModules();
  });

  it('no SharedArrayBuffer (no-COI): the internal entry loads, no mirror, no throw', async () => {
    // biome-ignore lint/performance/noDelete: absent, not undefined: a bare read must throw as on such a host.
    delete (globalThis as { SharedArrayBuffer?: unknown }).SharedArrayBuffer;
    vi.resetModules();
    const internal = await import('../internal/index.ts');
    expect(internal.mirrorSupported()).toBe(false);
  });

  it('a fixed-length SharedArrayBuffer (maxByteLength ignored): no mirror, no throw', async () => {
    (globalThis as { SharedArrayBuffer?: unknown }).SharedArrayBuffer = function Fixed(
      bytes: number,
    ) {
      return new saved(bytes);
    };
    vi.resetModules();
    const internal = await import('../internal/index.ts');
    expect(internal.mirrorSupported()).toBe(false);
  });

  it('a publisher asked for anyway refuses, naming the check', () => {
    // biome-ignore lint/performance/noDelete: absent, not undefined, as on a no-COI host.
    delete (globalThis as { SharedArrayBuffer?: unknown }).SharedArrayBuffer;
    expect(() => new ShmMirrorPublisher(new MemoryFsSync())).toThrow(/mirrorSupported\(\)/);
  });

  it('this host has it', async () => {
    const internal = await import('../internal/index.ts');
    expect(internal.mirrorSupported()).toBe(true);
  });
});

it('every call the mirror does not answer runs on the inner store itself (its #private state)', () => {
  const store = new MemoryFsSync();
  store.mkdirSync(ROOT, {});
  const publisher = new ShmMirrorPublisher(store);
  publisher.cover(ROOT, publisher);
  for (const inner of [publisher, store]) {
    const fs = mirrorReads<FsSync>(inner, publisher.buffer);
    fs.writeFileSync(`${ROOT}/f`, new Uint8Array([7]));
    expect([...fs.readFileBytesSync(`${ROOT}/f`)]).toEqual([7]);
    expect(fs.lstatSync(`${ROOT}/f`).size).toBe(1);
    expect(fs).toBeInstanceOf(inner.constructor);
  }
  // A plain-object store keeps its own enumerable members.
  const plain = overlay(publisher, new MemoryFsSync(), [], []);
  expect(Object.keys(mirrorReads(plain, publisher.buffer)).sort()).toEqual(
    Object.keys(plain).sort(),
  );
});

it('a path that is not well-formed UTF-16 is the owner’s, for every call; a pair stays local', () => {
  const store = new MemoryFsSync();
  store.mkdirSync(`${ROOT}/d`, { recursive: true });
  // What a binary request makes of a lone surrogate (UTF-8): U+FFFD.
  store.writeFileSync(`${ROOT}/d/\uFFFD`, new Uint8Array(1));
  store.writeFileSync(`${ROOT}/d/\u{1F600}`, new Uint8Array(2));
  const { client } = mirrored(store, ROOT);
  for (const path of [`${ROOT}/d/\uD800`, `${ROOT}/d/\uDC00x`, `${ROOT}/d/a\uD83D`]) {
    for (const call of METADATA) expect(client[call](path), `${call} ${path}`).toBeUndefined();
  }
  expect(client.lstatSync(`${ROOT}/d/\u{1F600}`)?.size).toBe(2);
});

it('a view that refuses the source path does not stop the rename', () => {
  const store = new MemoryFsSync();
  store.mkdirSync(`${ROOT}/d`, { recursive: true });
  store.writeFileSync('/out\0a', new Uint8Array(1));
  const publisher = new ShmMirrorPublisher(store);
  // As the Workbench project view: a path with NUL is a TypeError there, the store takes it.
  let once = '';
  const refuse = (path: string) => {
    if (path.includes('\0')) throw new TypeError('VFS path must be an absolute POSIX path');
    if (path === once) {
      once = '';
      throw new VfsError('EIO', path);
    }
  };
  const view = {
    lstatSync(path: string) {
      refuse(path);
      return publisher.lstatSync(path);
    },
    readdirSync: (path: string) => publisher.readdirSync(path),
    readlinkSync(path: string) {
      refuse(path);
      return publisher.readlinkSync(path);
    },
  } as unknown as FsSync;
  publisher.cover(ROOT, view);
  const client = new ShmMirrorClient(publisher.buffer);
  // From outside the root: the view is not asked; the mirror stays on.
  publisher.renameSync('/out\0a', `${ROOT}/d/a`);
  expect(store.existsSync(`${ROOT}/d/a`)).toBe(true);
  expect(client.existsSync(`${ROOT}/d/a`)).toBe(true);
  // Inside it, the mirror on: the view refuses the source once, before the call; the rename still
  // happens and is published.
  once = `${ROOT}/d/a`;
  publisher.renameSync(`${ROOT}/d/a`, `${ROOT}/d/b`);
  expect(once).toBe('');
  expect(store.existsSync(`${ROOT}/d/b`)).toBe(true);
  expect(client.existsSync(`${ROOT}/d/b`)).toBe(true);
  expect(client.existsSync(`${ROOT}/d/a`)).toBe(false);
});

it('a view that writes while it is read back turns the mirror off, never shows a half section', () => {
  const store = new MemoryFsSync();
  store.mkdirSync(`${ROOT}/d`, { recursive: true });
  const publisher = new ShmMirrorPublisher(store);
  const header = () => new Int32Array(publisher.buffer, 0, 8);
  const seen: number[] = [];
  let armed = false;
  const view = {
    lstatSync(path: string) {
      if (armed && path === `${ROOT}/d/x`) {
        armed = false;
        try {
          publisher.mkdirSync(`${ROOT}/d/private`, { recursive: true });
        } finally {
          seen.push(Atomics.load(header(), VER));
        }
      }
      return publisher.lstatSync(path);
    },
    readdirSync: (path: string) => publisher.readdirSync(path),
    readlinkSync: (path: string) => publisher.readlinkSync(path),
  } as unknown as FsSync;
  publisher.cover(ROOT, view);
  armed = true;
  publisher.writeFileSync(`${ROOT}/d/x`, new Uint8Array(1));
  expect(seen).toHaveLength(1);
  expect((seen[0] as number) % 2).toBe(1);
  expect(Atomics.load(header(), STATE)).toBe(0);
  expect(store.existsSync(`${ROOT}/d/x`)).toBe(true);
});

/** A view that, once armed, writes `write` through the publisher when asked about `at`. */
function writingView(publisher: ShmMirrorPublisher, at: string, write: () => void) {
  const view = {
    armed: false,
    lstatSync(path: string) {
      if (view.armed && path === at) {
        view.armed = false;
        try {
          write();
        } catch {
          // Swallowed: the view's own business.
        }
      }
      return publisher.lstatSync(path);
    },
    readdirSync: (path: string) => publisher.readdirSync(path),
    readlinkSync: (path: string) => publisher.readlinkSync(path),
  };
  return view;
}

it('a view that writes while read back and swallows what that throws: off all the same', () => {
  const store = new MemoryFsSync();
  store.mkdirSync(`${ROOT}/d`, { recursive: true });
  const publisher = new ShmMirrorPublisher(store);
  const view = writingView(publisher, `${ROOT}/d/x`, () =>
    publisher.mkdirSync(`${ROOT}/d/private`, { recursive: true }),
  );
  publisher.cover(ROOT, view as unknown as FsSync);
  const client = new ShmMirrorClient(publisher.buffer);
  view.armed = true;
  publisher.writeFileSync(`${ROOT}/d/x`, new Uint8Array(1));
  expect(store.existsSync(`${ROOT}/d/private`)).toBe(true);
  expect(Atomics.load(new Int32Array(publisher.buffer, 0, 8), STATE)).toBe(0);
  expect(client.existsSync(`${ROOT}/d/private`)).toBeUndefined();
});

it('a view that writes into a walked directory during cover or resync: off until the next one', () => {
  const store = new MemoryFsSync();
  store.mkdirSync(`${ROOT}/a`, { recursive: true });
  store.mkdirSync(`${ROOT}/z`, { recursive: true });
  const publisher = new ShmMirrorPublisher(store);
  const view = writingView(publisher, `${ROOT}/z`, () =>
    publisher.writeFileSync(`${ROOT}/a/late`, new Uint8Array(1)),
  );
  const client = new ShmMirrorClient(publisher.buffer);
  view.armed = true;
  publisher.cover(ROOT, view as unknown as FsSync);
  expect(store.existsSync(`${ROOT}/a/late`)).toBe(true);
  expect(client.existsSync(`${ROOT}/a/late`)).toBeUndefined();
  publisher.resync();
  expect(client.existsSync(`${ROOT}/a/late`)).toBe(true);
  view.armed = true;
  publisher.resync();
  expect(client.existsSync(`${ROOT}/a/late`)).toBeUndefined();
});

it('a name the root lists without: its creation still restamps the root as the view shows it', () => {
  const store = new MemoryFsSync();
  store.mkdirSync(ROOT, {});
  const publisher = new ShmMirrorPublisher(store);
  // As an overlay's virtual parent: `lstat` shows it, the root's listing leaves it out.
  const view = {
    lstatSync: (path: string) => publisher.lstatSync(path),
    readdirSync: (path: string) =>
      publisher.readdirSync(path).filter((entry) => path !== ROOT || entry.name !== 'v'),
    readlinkSync: (path: string) => publisher.readlinkSync(path),
  } as unknown as FsSync;
  publisher.cover(ROOT, view);
  const client = new ShmMirrorClient(publisher.buffer);
  publisher.mkdirSync(`${ROOT}/v`, {});
  expect(client.lstatSync(ROOT)).toEqual(JSON.parse(JSON.stringify(view.lstatSync(ROOT))));
  expect(client.lstatSync(`${ROOT}/v`)).toBeUndefined();
});
