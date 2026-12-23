/**
 * ADR-0628 mirror against the store it mirrors: after every operation each metadata call a guest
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
import { CAP, E_FIRST, E_TMPL, ROOT as ROOT_SLOT, STATE, VER, mirrorBuffer } from './layout.ts';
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

/**
 * OPFS's replica layout (the one with links): the native side is the absent browser API, so its
 * commit is a sink that accepts every batch and its per-file surface refuses.
 */
function replicaOpfs(): OpfsFsSync {
  const refuse = () => Promise.reject(new Error('replica writes its image'));
  return new OpfsFsSync(
    stubRoot(),
    { readFile: refuse, writeFile: refuse, rm: refuse },
    {
      replica: {
        assertWritable: () => {},
        commit: () => Promise.resolve({ base: false }),
        closeAfter: () => {},
      },
    },
  );
}

const backends: ReadonlyArray<[string, () => FsSync]> = [
  ['MemoryFsSync', () => new MemoryFsSync()],
  ['OpfsFsSync', () => new OpfsFsSync(stubRoot())],
  ['OpfsFsSync replica', replicaOpfs],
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

/** Every path the store lists under `dir`, `dir` first. */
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

/** Calls the client handed back inside its root on a normalized path (none expected). */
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
      for (let i = 0; i < 200; i++) {
        // Operands: the fixed names and every path the store holds now.
        const held = tree(publisher, ROOT).slice(1);
        step(pick(3) === 0 ? fs : guestView, pick, [...new Set([...DEEP, ...held])]);
        const probes = [...new Set([...PROBES, ...tree(publisher, ROOT)])];
        compare(fs, publisher, probes);
        compare(guestView, ownerView, probes);
      }
      // Every normalized path inside the root was answered locally. OPFS can hold an entry under a
      // file (a failed cp into itself): the client then hands back until the next generation.
      if (_name === 'MemoryFsSync') expect(strayDeclines(declined)).toEqual([]);
    },
    60_000,
  );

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

  // Retirement on the macrotask run before the next call: the next install fits in the blocks the
  // last one left. Never scheduled: one slice once the buffer is full, so it stops growing.
  it.each([
    ['its macrotask', (task: () => void) => task(), 'used'],
    ['the slice before growth', () => {}, 'buffer'],
  ] as const)(
    'a removed subtree gives its blocks to the next one (%s): install, rm -rf, reinstall, no growth',
    (_when, schedule, measure) => {
      const store = make();
      store.mkdirSync(ROOT, { recursive: true });
      const { fs, publisher } = mirrored(store, ROOT, { initialBytes: 4096, schedule });
      const sizes: number[] = [];
      for (let round = 0; round < 8; round++) {
        for (let d = 0; d < 8; d++) {
          fs.mkdirSync(`${ROOT}/m/p${d}`, { recursive: true });
          for (let f = 0; f < 40; f++)
            fs.writeFileSync(`${ROOT}/m/p${d}/file-${f}.js`, new Uint8Array(1));
        }
        sizes.push(measure === 'used' ? publisher.usage.bytes : publisher.buffer.byteLength);
        fs.rmSync(`${ROOT}/m`, { recursive: true });
      }
      // The first reinstalls rebuild the table (tombs count); later ones grow nothing (without reuse
      // each round adds its ~330 entries' blocks).
      expect(sizes.slice(2)).toEqual(sizes.slice(2).map(() => sizes[2]));
    },
  );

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
    // OpfsFsSync keeps links only in its replica layout (the third backend).
    if (_name !== 'OpfsFsSync') fs.symlinkSync('b', `${ROOT}/d/_l`);
    else fs.writeFileSync(`${ROOT}/d/_l`, new Uint8Array(0));
    fs.rmSync(`${ROOT}/d/9`, {});
    expect(outcome(() => fs.readdirSync(`${ROOT}/d`))).toEqual(
      outcome(() => publisher.readdirSync(`${ROOT}/d`)),
    );
    expect((fs.readdirSync(`${ROOT}/d`) as VfsDirent[]).length).toBe(11);
  });

  it('a miss inside the root is ENOENT; through a link, ELINK; outside the root, not local', () => {
    const store = make();
    store.mkdirSync(`${ROOT}/d`, { recursive: true });
    store.mkdirSync('/out', {});
    if (_name !== 'OpfsFsSync') store.symlinkSync('/out', `${ROOT}/d/l`);
    const { client } = mirrored(store, ROOT);
    expect(() => client.lstatSync(`${ROOT}/d/x`)).toThrow(
      expect.objectContaining({ code: 'ENOENT' }),
    );
    expect(client.existsSync(`${ROOT}/d/x/y`)).toBe(false);
    // The store does not walk through a link: ELINK names it, the caller resolves it.
    if (_name !== 'OpfsFsSync') {
      expect(() => client.lstatSync(`${ROOT}/d/l/f`)).toThrow(
        expect.objectContaining({ code: 'ELINK', path: `${ROOT}/d/l` }),
      );
    }
    expect(client.lstatSync('/out')).toBeUndefined();
    // Right under the root too: the store's subtree is all published.
    expect(() => client.lstatSync(`${ROOT}/x`)).toThrow(
      expect.objectContaining({ code: 'ENOENT', path: `${ROOT}/x` }),
    );
  });

  it('a read after uncover asks the owner; a new cover starts a new generation', () => {
    const store = make();
    store.mkdirSync('/p/d', { recursive: true });
    const { publisher, client } = mirrored(store, '/p');
    expect(client.existsSync('/p/d/x')).toBe(false);
    expect(client.readdirSync('/p')?.map((entry) => entry.name)).toEqual(['d']);
    expect(client.existsSync('/p/x')).toBe(false);
    publisher.uncover();
    expect(client.existsSync('/p/d/x')).toBeUndefined();
    store.mkdirSync('/p/d/x', {});
    store.mkdirSync('/q', {});
    publisher.cover('/q');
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
    publisher.cover(ROOT);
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

  it('a template read torn by a section is not kept for the next read', () => {
    const store = new MemoryFsSync();
    store.mkdirSync(ROOT, {});
    store.writeFileSync(`${ROOT}/f`, new Uint8Array(10));
    const publisher = new ShmMirrorPublisher(store);
    publisher.cover(ROOT);
    const client = new ShmMirrorClient(publisher.buffer);
    const load = Atomics.load;
    const view = new Int32Array(publisher.buffer, 0, publisher.buffer.byteLength >> 2);
    const template = load(view, load(view, load(view, ROOT_SLOT) + E_FIRST) + E_TMPL);
    let armed = true;
    vi.spyOn(Atomics, 'load').mockImplementation(((array: Int32Array, index: number) => {
      if (armed && array.buffer === publisher.buffer && index === template) {
        // The template's first word as a reader overlapping a section might see it.
        armed = false;
        publisher.writeFileSync(`${ROOT}/f`, new Uint8Array(20));
        return 0x00210021;
      }
      return load(array, index);
    }) as typeof Atomics.load);
    client.lstatSync(`${ROOT}/f`);
    vi.restoreAllMocks();
    expect(client.lstatSync(`${ROOT}/f`)?.size).toBe(20);
  });

  it('statSyncOrNull answers from one look: a removal between its parts is before or after', () => {
    const store = new MemoryFsSync();
    store.mkdirSync(`${ROOT}/d`, { recursive: true });
    store.writeFileSync(`${ROOT}/d/f`, new Uint8Array(1));
    const publisher = new ShmMirrorPublisher(store);
    publisher.cover(ROOT);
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
  publisher.cover(ROOT);
  for (const inner of [publisher, store]) {
    const fs = mirrorReads<FsSync>(inner, publisher.buffer);
    fs.writeFileSync(`${ROOT}/f`, new Uint8Array([7]));
    expect([...fs.readFileBytesSync(`${ROOT}/f`)]).toEqual([7]);
    expect(fs.lstatSync(`${ROOT}/f`).size).toBe(1);
    expect(fs).toBeInstanceOf(inner.constructor);
  }
  // A plain-object store keeps its own enumerable members.
  const plain = {
    lstatSync: (path: string) => store.lstatSync(path),
    writeFileSync: (path: string, data: Uint8Array) => store.writeFileSync(path, data),
    label: 'plain',
  } as unknown as FsSync;
  expect(Object.keys(mirrorReads(plain, publisher.buffer)).sort()).toEqual(
    Object.keys(plain).sort(),
  );
});

it('a path with NUL or not well-formed UTF-16 is the owner’s, for every call; a pair stays local', () => {
  const store = new MemoryFsSync();
  store.mkdirSync(`${ROOT}/d`, { recursive: true });
  // What a binary request makes of a lone surrogate (UTF-8): U+FFFD.
  store.writeFileSync(`${ROOT}/d/\uFFFD`, new Uint8Array(1));
  store.writeFileSync(`${ROOT}/d/\u{1F600}`, new Uint8Array(2));
  const { client } = mirrored(store, ROOT);
  for (const path of [
    `${ROOT}/d/\uD800`,
    `${ROOT}/d/\uDC00x`,
    `${ROOT}/d/a\uD83D`,
    `${ROOT}/d/a\0b`,
  ]) {
    for (const call of METADATA) expect(client[call](path), `${call} ${path}`).toBeUndefined();
  }
  expect(client.lstatSync(`${ROOT}/d/\u{1F600}`)?.size).toBe(2);
});

describe('a buffer made before its store', () => {
  const ver = (buffer: SharedArrayBuffer) => Atomics.load(new Int32Array(buffer, 0, 8), VER);
  function store(size: number, extra: string): MemoryFsSync {
    const fs = new MemoryFsSync();
    fs.mkdirSync(`${ROOT}/d`, { recursive: true });
    fs.writeFileSync(`${ROOT}/d/f`, new Uint8Array(size));
    fs.writeFileSync(`${ROOT}/d/${extra}`, new Uint8Array(0));
    return fs;
  }

  it('reads as off until a store is covered in it, and again after uncover', () => {
    const buffer = mirrorBuffer();
    const client = new ShmMirrorClient(buffer);
    for (const call of METADATA) expect(client[call](`${ROOT}/d/f`), call).toBeUndefined();
    const publisher = new ShmMirrorPublisher(store(3, 'x'), { buffer });
    expect(client.lstatSync(`${ROOT}/d/f`)).toBeUndefined();
    publisher.cover(ROOT);
    expect(client.lstatSync(`${ROOT}/d/f`)?.size).toBe(3);
    publisher.uncover();
    expect(client.lstatSync(`${ROOT}/d/f`)).toBeUndefined();
  });

  it("a second store bound after uncover: its answers, none of the first's; one growing count", () => {
    const buffer = mirrorBuffer();
    const client = new ShmMirrorClient(buffer);
    const first = new ShmMirrorPublisher(store(3, 'x'), { buffer });
    first.cover(ROOT);
    first.writeFileSync(`${ROOT}/d/f`, new Uint8Array(4));
    first.uncover();
    const before = ver(buffer);
    const second = new ShmMirrorPublisher(store(7, 'y'), { buffer });
    second.cover(ROOT);
    expect(ver(buffer)).toBeGreaterThan(before);
    expect(client.lstatSync(`${ROOT}/d/f`)?.size).toBe(7);
    expect(client.existsSync(`${ROOT}/d/x`)).toBe(false);
    expect(client.readdirSync(`${ROOT}/d`)?.map((entry) => entry.name)).toEqual(['f', 'y']);
    second.writeFileSync(`${ROOT}/d/f`, new Uint8Array(8));
    expect(client.lstatSync(`${ROOT}/d/f`)?.size).toBe(8);
    // The first one, uncovered, writes no more: its calls reach its store only.
    first.writeFileSync(`${ROOT}/d/f`, new Uint8Array(9));
    first.uncover();
    expect(client.lstatSync(`${ROOT}/d/f`)?.size).toBe(8);
  });

  it("retirement queued before uncover leaves the next store's index alone", () => {
    const tasks: Array<() => void> = [];
    const buffer = mirrorBuffer();
    const wide = (fs: MemoryFsSync) => {
      for (let i = 0; i < 20; i++) fs.writeFileSync(`${ROOT}/d/n${i}`, new Uint8Array(i));
      return fs;
    };
    const first = new ShmMirrorPublisher(wide(store(3, 'x')), {
      buffer,
      schedule: (t) => tasks.push(t),
    });
    first.cover(ROOT);
    first.rmSync(`${ROOT}/d`, { recursive: true });
    first.uncover();
    const next = wide(store(7, 'y'));
    new ShmMirrorPublisher(next, { buffer }).cover(ROOT);
    for (const task of tasks.splice(0)) task();
    const client = new ShmMirrorClient(buffer);
    for (const entry of next.readdirSync(`${ROOT}/d`)) {
      const path = `${ROOT}/d/${entry.name}`;
      expect(client.lstatSync(path)?.size, path).toBe(next.lstatSync(path).size);
    }
  });

  it('a publisher made before another grew the buffer writes past its first size', () => {
    const buffer = mirrorBuffer(4096);
    const big = store(3, 'x');
    for (let i = 0; i < 400; i++) big.writeFileSync(`${ROOT}/d/b${i}`, new Uint8Array(1));
    const first = new ShmMirrorPublisher(big, { buffer });
    const late = store(7, 'y');
    for (let i = 0; i < 400; i++) late.writeFileSync(`${ROOT}/d/c${i}`, new Uint8Array(2));
    const second = new ShmMirrorPublisher(late, { buffer });
    first.cover(ROOT);
    first.uncover();
    second.cover(ROOT);
    expect(new ShmMirrorClient(buffer).lstatSync(`${ROOT}/d/c399`)?.size).toBe(2);
  });

  it('a stat template read before a rebind is not reused for the next store', () => {
    // Same insert order in both stores: the link's template lands where the file's was.
    const buffer = mirrorBuffer();
    const client = new ShmMirrorClient(buffer);
    const a = new MemoryFsSync();
    a.mkdirSync(`${ROOT}/d`, { recursive: true });
    a.writeFileSync(`${ROOT}/d/f`, new Uint8Array(1));
    const first = new ShmMirrorPublisher(a, { buffer });
    first.cover(ROOT);
    expect(client.lstatSync(`${ROOT}/d/f`)?.isFile).toBe(true);
    first.uncover();
    const b = new MemoryFsSync();
    b.mkdirSync(`${ROOT}/d`, { recursive: true });
    b.symlinkSync('t', `${ROOT}/d/f`);
    new ShmMirrorPublisher(b, { buffer }).cover(ROOT);
    expect(client.lstatSync(`${ROOT}/d/f`)?.isSymbolicLink).toBe(true);
  });

  it('a root cover refuses leaves the buffer free', () => {
    const buffer = mirrorBuffer();
    const first = new ShmMirrorPublisher(store(3, 'x'), { buffer });
    expect(() => first.cover('r')).toThrow();
    new ShmMirrorPublisher(store(7, 'y'), { buffer }).cover(ROOT);
    expect(new ShmMirrorClient(buffer).lstatSync(`${ROOT}/d/f`)?.size).toBe(7);
  });

  it('one publisher at a time: a second cover waits for the first uncover', () => {
    const buffer = mirrorBuffer();
    const first = new ShmMirrorPublisher(store(3, 'x'), { buffer });
    const second = new ShmMirrorPublisher(store(7, 'y'), { buffer });
    first.cover(ROOT);
    expect(() => second.cover(ROOT)).toThrow(/uncover that one first/);
    expect(new ShmMirrorClient(buffer).lstatSync(`${ROOT}/d/f`)?.size).toBe(3);
  });
});

it('a directory renamed from outside the root onto an empty one inside: its subtree published', () => {
  const store = new MemoryFsSync();
  store.mkdirSync('/out/d', { recursive: true });
  store.writeFileSync('/out/d/f', new Uint8Array(5));
  store.mkdirSync(`${ROOT}/e`, { recursive: true });
  const { fs, client } = mirrored(store, ROOT);
  fs.renameSync('/out/d', `${ROOT}/e`);
  expect(client.lstatSync(`${ROOT}/e/f`)?.size).toBe(5);
});

it('a wide removed directory is retired in bounded slices, every entry at last', () => {
  const store = new MemoryFsSync();
  store.mkdirSync(`${ROOT}/w`, { recursive: true });
  for (let i = 0; i < 10_000; i++) store.writeFileSync(`${ROOT}/w/f${i}`, new Uint8Array(1));
  const tasks: Array<() => void> = [];
  const { fs, publisher } = mirrored(store, ROOT, { schedule: (t) => tasks.push(t) });
  fs.rmSync(`${ROOT}/w`, { recursive: true });
  const live = [publisher.usage.entries];
  for (let task = tasks.shift(); task !== undefined; task = tasks.shift()) {
    task();
    live.push(publisher.usage.entries);
  }
  const drops = live.slice(1).map((n, i) => (live[i] as number) - n);
  expect(Math.max(...drops)).toBeLessThanOrEqual(4096);
  expect(live.at(-1)).toBe(0);
});

it('a rename whose source lstat fails before the call still runs, the mirror as the store', () => {
  class Flaky extends MemoryFsSync {
    failNext = false;
    override lstatSync(path: string) {
      if (this.failNext) {
        this.failNext = false;
        throw new VfsError('EIO', path);
      }
      return super.lstatSync(path);
    }
  }
  const store = new Flaky();
  store.mkdirSync(`${ROOT}/a`, { recursive: true });
  store.writeFileSync(`${ROOT}/a/f`, new Uint8Array(3));
  const { fs, client } = mirrored(store, ROOT);
  store.failNext = true;
  fs.renameSync(`${ROOT}/a`, `${ROOT}/b`);
  expect(store.existsSync(`${ROOT}/b/f`)).toBe(true);
  expect(client.lstatSync(`${ROOT}/b/f`)?.size).toBe(3);
  expect(client.existsSync(`${ROOT}/a`)).toBe(false);
});

it("a stat with more numbers than an entry holds is the owner's; the rest of the tree stays local", () => {
  class Wide extends MemoryFsSync {
    override lstatSync(path: string) {
      const stat = super.lstatSync(path);
      if (!path.endsWith('/w')) return stat;
      return {
        ...stat,
        extra: Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`n${i}`, i + 0.5])),
      };
    }
  }
  const store = new Wide();
  store.mkdirSync(`${ROOT}/d`, { recursive: true });
  for (const name of ['a', 'w', 'z']) store.writeFileSync(`${ROOT}/d/${name}`, new Uint8Array(4));
  const { client } = mirrored(store, ROOT);
  expect(client.lstatSync(`${ROOT}/d/w`)).toBeUndefined();
  expect(client.existsSync(`${ROOT}/d/w`)).toBe(true);
  for (const name of ['a', 'z']) {
    expect(JSON.parse(JSON.stringify(client.lstatSync(`${ROOT}/d/${name}`)))).toEqual(
      JSON.parse(JSON.stringify(store.lstatSync(`${ROOT}/d/${name}`))),
    );
  }
});

it('a mkdir -p that throws after creating parents publishes the parents it left', () => {
  class FailsMidway extends MemoryFsSync {
    override mkdirSync(path: string, options: { recursive?: boolean; mode?: number }) {
      super.mkdirSync(path.slice(0, path.lastIndexOf('/')), options);
      throw new VfsError('EIO', path);
    }
  }
  const store = new FailsMidway();
  MemoryFsSync.prototype.mkdirSync.call(store, ROOT, { recursive: true });
  const { fs, client } = mirrored(store, ROOT);
  expect(() => fs.mkdirSync(`${ROOT}/a/b/c`, { recursive: true })).toThrow('EIO');
  expect(store.existsSync(`${ROOT}/a/b`)).toBe(true);
  expect(client.existsSync(`${ROOT}/a/b`)).toBe(true);
  expect(client.readdirSync(`${ROOT}/a`)?.map((entry) => entry.name)).toEqual(['b']);
  expect(client.existsSync(`${ROOT}/a/b/c`)).toBe(false);
});

it('rm -rf of the root itself: the mirror answers as the store', () => {
  const store = new MemoryFsSync();
  store.mkdirSync('/d/e', { recursive: true });
  const { fs, client } = mirrored(store, '/');
  fs.rmSync('/', { recursive: true });
  expect(store.existsSync('/d')).toBe(false);
  expect(client.existsSync('/d') ?? false).toBe(false);
  expect(client.readdirSync('/') ?? store.readdirSync('/')).toEqual(store.readdirSync('/'));
});

it('a sibling of the root sharing its prefix is outside it, for reads and writes', () => {
  const store = new MemoryFsSync();
  // `/r/b` is what `/r-b` would name if the boundary were a bare prefix.
  store.mkdirSync(`${ROOT}/b`, { recursive: true });
  store.mkdirSync(`${ROOT}-b`, { recursive: true });
  store.writeFileSync(`${ROOT}-b/f`, new Uint8Array(9));
  const { fs, client } = mirrored(store, ROOT);
  expect(client.existsSync(`${ROOT}-b`)).toBeUndefined();
  expect(client.lstatSync(`${ROOT}-b/f`)).toBeUndefined();
  fs.writeFileSync(`${ROOT}-b/x`, new Uint8Array(1));
  fs.rmSync(`${ROOT}-b`, { recursive: true });
  expect(client.readdirSync(ROOT)?.map((entry) => entry.name)).toEqual(['b']);
});

it.each([
  ['a raw store', () => new MemoryFsSync()],
  ['a store that follows links', () => new LinkResolvingFsSync(new MemoryFsSync())],
] as const)('a root that is a link is not covered (%s): readers ask the owner', (_kind, make) => {
  const store = make();
  store.mkdirSync('/t/d', { recursive: true });
  store.symlinkSync('/t', '/l');
  const { client } = mirrored(store, '/l');
  for (const call of METADATA) expect(client[call]('/l/d'), call).toBeUndefined();
});

it('a stat number JSON writes as null (non-finite) reads back as null', () => {
  class Odd extends MemoryFsSync {
    override lstatSync(path: string) {
      return { ...super.lstatSync(path), odd: Number.POSITIVE_INFINITY };
    }
  }
  const store = new Odd();
  store.mkdirSync(`${ROOT}/d`, { recursive: true });
  const { client } = mirrored(store, ROOT);
  expect(JSON.parse(JSON.stringify(client.lstatSync(`${ROOT}/d`) ?? null))).toEqual(
    JSON.parse(JSON.stringify(store.lstatSync(`${ROOT}/d`))),
  );
});

it('a buffer shorter than the header is read as off', () => {
  const store = new MemoryFsSync();
  store.mkdirSync(ROOT, {});
  const fs = mirrorReads(store, new SharedArrayBuffer(4));
  expect(fs.existsSync(ROOT)).toBe(true);
});

it('nothing reachable from the object mirrorReads returns is shared memory', () => {
  const store = new MemoryFsSync();
  store.mkdirSync(ROOT, {});
  const { publisher } = mirrored(store, ROOT);
  const seen = new Set<unknown>();
  const shared: string[] = [];
  const scan = (value: unknown, at: string): void => {
    if (value === null || (typeof value !== 'object' && typeof value !== 'function')) return;
    if (seen.has(value)) return;
    seen.add(value);
    if (value instanceof SharedArrayBuffer) shared.push(at);
    if (ArrayBuffer.isView(value) && value.buffer instanceof SharedArrayBuffer) shared.push(at);
    for (const key of Reflect.ownKeys(value)) {
      const member = Object.getOwnPropertyDescriptor(value, key) as PropertyDescriptor;
      scan(member.value, `${at}.${String(key)}`);
      scan(member.get, `${at}.get ${String(key)}`);
    }
    scan(Object.getPrototypeOf(value), `${at}.__proto__`);
  };
  scan(mirrorReads(store, publisher.buffer), 'view');
  expect(shared).toEqual([]);
});

it('a call outside the root opens no section: readers of the root are not sent to the owner', () => {
  const store = new MemoryFsSync();
  store.mkdirSync(`${ROOT}/d`, { recursive: true });
  store.mkdirSync('/tmp', {});
  const { fs, publisher } = mirrored(store, ROOT);
  const ver = () => Atomics.load(new Int32Array(publisher.buffer, 0, 8), VER);
  const before = ver();
  fs.writeFileSync('/tmp/x', new Uint8Array(1));
  fs.renameSync('/tmp/x', '/tmp/y');
  fs.writeFileSync('/tmp/../tmp/z', new Uint8Array(1));
  expect(ver()).toBe(before);
});

it('a root covered before the store holds it is mirrored once a call creates it', () => {
  const store = new MemoryFsSync();
  const { fs, client } = mirrored(store, `${ROOT}/p`);
  expect(client.existsSync(`${ROOT}/p`)).toBeUndefined();
  fs.mkdirSync(`${ROOT}/p`, { recursive: true });
  fs.writeFileSync(`${ROOT}/p/f`, new Uint8Array(3));
  expect(client.lstatSync(`${ROOT}/p/f`)?.size).toBe(3);
});
