/**
 * ADR-0628 mirror against the store it mirrors: after each cover or resync every metadata call
 * and file read a guest Worker makes answers as the RPC path does (its value through JSON, or the same error), on
 * every store, bare and under the link view `node:fs` reads through. Random operations over a small
 * tree between snapshots: links, loops, files on the way, trailing slashes, `..`, renames over dirs.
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
import { PATH_CALLS, mirrored } from './fixtures/mirrored.ts';
import {
  CAP,
  E_DATA_LEN,
  E_FIRST,
  E_NUMS,
  E_TMPL,
  GEN,
  ROOT as ROOT_SLOT,
  STATE,
  VER,
  mirrorBuffer,
} from './layout.ts';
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

/** A buffer of `initialBytes`, reserving `maxBytes`. */
const sized = (initialBytes: number, maxBytes?: number) => ({
  buffer: mirrorBuffer(initialBytes, maxBytes),
});

/** What a caller sees: a JSON-carried value, or the error's identity. */
function outcome(call: () => unknown): unknown {
  // A walk through a link loop makes 40 errors a call: their stacks were half of a seed's time.
  const limit = Error.stackTraceLimit;
  Error.stackTraceLimit = 0;
  try {
    const value = call();
    return { value: value === undefined ? undefined : JSON.parse(JSON.stringify(value)) };
  } catch (error) {
    if (!(error instanceof Error)) return { thrown: String(error) };
    const { name, message } = error;
    return error instanceof VfsError
      ? { name, message, code: error.code, path: error.path }
      : { name, message };
  } finally {
    Error.stackTraceLimit = limit;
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
/** `[position, length]` of range reads: empty, inside, across EOF, past it. */
const RANGES: ReadonlyArray<[number, number]> = [
  [0, 0],
  [0, 2],
  [1, 2],
  [1, 9],
  [9, 1],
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
    // A failed call leaves the store as it left it; the snapshot below covers that too.
  }
}

/** The guest's answer is the owner's. Thousands per row: `expect` runs only where their texts differ. */
function same(guest: unknown, owner: unknown, label: () => string): void {
  if (JSON.stringify(guest) !== JSON.stringify(owner)) expect(guest, label()).toEqual(owner);
}

let turn = 0;
/** Every call on every probe; of the ranges one per probe, the next one at the next comparison. */
function compare(guest: FsSync, owner: FsSync, probes: readonly string[] = PROBES): void {
  for (const call of PATH_CALLS) {
    for (const path of probes) {
      const read = (fs: FsSync) => () => (fs[call] as (path: string) => unknown)(path);
      same(outcome(read(guest)), outcome(read(owner)), () => `${call} ${JSON.stringify(path)}`);
    }
  }
  turn++;
  for (const [i, path] of probes.entries()) {
    const [position, length] = RANGES[(i + turn) % RANGES.length] as [number, number];
    const read = (fs: FsSync) => () => fs.readFileRangeSync(path, position, length);
    same(
      outcome(read(guest)),
      outcome(read(owner)),
      () => `readFileRangeSync ${JSON.stringify(path)} ${position} ${length}`,
    );
  }
}

const state = (buffer: SharedArrayBuffer) => Atomics.load(new Int32Array(buffer, 0, 8), STATE);

describe.each(backends)('%s under the mirror', (_name, make) => {
  beforeEach(() => {
    vi.spyOn(OpfsFsSync, 'isSupported').mockReturnValue(true);
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each([1, 2, 3, 4, 5])(
    'answers as the store after every resync, seed %i',
    (seed) => {
      const store = make();
      store.mkdirSync(ROOT, {});
      const { fs, publisher, declined } = mirrored(store, ROOT, sized(4096));
      const pick = random(seed);
      const guestView = new LinkResolvingFsSync(fs);
      const ownerView = new LinkResolvingFsSync(store);
      for (let i = 0; i < 200; i++) {
        // Operands: the fixed names and every path the store holds now.
        const held = tree(store, ROOT).slice(1);
        step(pick(3) === 0 ? store : ownerView, pick, [...new Set([...DEEP, ...held])]);
        publisher.resync();
        const probes = [...new Set([...PROBES, ...tree(store, ROOT)])];
        compare(fs, store, probes);
        compare(guestView, ownerView, probes);
      }
      // Every normalized path inside the root was answered locally.
      expect(strayDeclines(declined)).toEqual([]);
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
    const { publisher, client } = mirrored(store, '/', sized(16384, 32768));
    const name = (i: number) => `${'n'.repeat(60)}${i}`;
    expect(client.existsSync('/p/q')).toBe(true);
    let n = 0;
    while (state(publisher.buffer) === 1) {
      store.writeFileSync(`/p/q/${name(n++)}`, new Uint8Array(1));
      publisher.resync();
    }
    expect(publisher.buffer.byteLength).toBe(32768);
    expect(client.existsSync('/p/q')).toBeUndefined();
    // Back on at the next resync of a tree that fits, in the buffer it grew to.
    store.rmSync('/p/q', { recursive: true });
    for (let i = 0; i < n - 1; i++) store.writeFileSync(`/p/${name(i)}`, new Uint8Array(1));
    publisher.resync();
    expect(state(publisher.buffer)).toBe(1);
    expect(client.lstatSync(`/p/${name(n - 2)}`)?.size).toBe(1);
  });

  it('one allocation past the reservation leaves the buffer as it was; back on once the tree fits', () => {
    const store = make();
    store.mkdirSync(`${ROOT}/d`, { recursive: true });
    // A name larger than the whole reservation: refused before any grow.
    const huge = `${ROOT}/d/${'x'.repeat(16384)}`;
    store.writeFileSync(huge, new Uint8Array(1));
    const { publisher, client } = mirrored(store, ROOT, sized(16384, 32768));
    expect(publisher.buffer.byteLength).toBe(16384);
    expect(client.existsSync(`${ROOT}/d`)).toBeUndefined();
    store.rmSync(huge, {});
    // Past the initial size: the grow the snapshot needs is still possible.
    for (let i = 0; i < 70; i++) store.writeFileSync(`${ROOT}/d/${i}`, new Uint8Array(1));
    publisher.resync();
    expect(publisher.buffer.byteLength).toBe(32768);
    expect(client.existsSync(`${ROOT}/d/69`)).toBe(true);
  });

  it('a buffer that starts empty grows on its first snapshot', () => {
    const store = make();
    store.mkdirSync(`${ROOT}/d`, { recursive: true });
    const { client } = mirrored(store, ROOT, sized(0));
    expect(client.existsSync(`${ROOT}/d`)).toBe(true);
  });

  it('grows the buffer and rebuilds the table on insert, answering as the store', () => {
    const store = make();
    for (let d = 0; d < 6; d++) {
      store.mkdirSync(`${ROOT}/a/d${d}`, { recursive: true });
      for (let f = 0; f < 200; f++) store.writeFileSync(`${ROOT}/a/d${d}/f${f}`, new Uint8Array(f));
    }
    const { fs, publisher, declined } = mirrored(store, ROOT, sized(4096));
    const dirs = [0, 1, 2, 3, 4, 5].map((d) => `${ROOT}/a/d${d}`);
    compare(fs, store, [
      ...PROBES,
      ...dirs,
      ...dirs.flatMap((dir) => [0, 1, 199, 200].map((f) => `${dir}/f${f}`)),
    ]);
    expect(publisher.buffer.byteLength).toBeGreaterThan(4096);
    // 1 207 entries: past ½ of the first 1 024 slots.
    expect(Atomics.load(new Int32Array(publisher.buffer, 0, 8), CAP)).toBeGreaterThan(1024);
    expect(strayDeclines(declined)).toEqual([]);
  });

  it("lists a directory in the store's order, whatever the names", () => {
    const store = make();
    store.mkdirSync(`${ROOT}/d`, { recursive: true });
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
      store.writeFileSync(`${ROOT}/d/${name}`, new Uint8Array(0));
    }
    store.mkdirSync(`${ROOT}/d/\u00c9`, {});
    // OpfsFsSync keeps links only in its replica layout (the third backend).
    if (_name !== 'OpfsFsSync') store.symlinkSync('b', `${ROOT}/d/_l`);
    else store.writeFileSync(`${ROOT}/d/_l`, new Uint8Array(0));
    store.rmSync(`${ROOT}/d/9`, {});
    const { fs } = mirrored(store, ROOT);
    expect(outcome(() => fs.readdirSync(`${ROOT}/d`))).toEqual(
      outcome(() => store.readdirSync(`${ROOT}/d`)),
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

  it('a root that is gone at resync, or never was at cover, is off; on once a resync finds it', () => {
    const store = make();
    store.mkdirSync('/p/q', { recursive: true });
    const { publisher, client } = mirrored(store, '/p/q');
    expect(client.existsSync('/p/q')).toBe(true);
    store.rmSync('/p', { recursive: true });
    publisher.resync();
    expect(client.existsSync('/p/q')).toBeUndefined();
    store.writeFileSync('/p', new Uint8Array(1));
    publisher.resync();
    expect(client.existsSync('/p/q')).toBeUndefined();
    store.rmSync('/p', {});
    store.mkdirSync('/p/q/s', { recursive: true });
    publisher.resync();
    expect(client.readdirSync('/p/q')?.map((entry) => entry.name)).toEqual(['s']);
  });
});

it('reserves 64 MiB by default, committing only the initial 1 MiB', () => {
  const publisher = new ShmMirrorPublisher(new MemoryFsSync());
  expect(publisher.buffer.byteLength).toBe(1 << 20);
  expect((publisher.buffer as SharedArrayBuffer & { maxByteLength: number }).maxByteLength).toBe(
    64 * 2 ** 20,
  );
});

it('refuses a reservation past 64 MiB', () => {
  expect(mirrorBuffer(4096, 64 * 2 ** 20).maxByteLength).toBe(64 * 2 ** 20);
  expect(() => mirrorBuffer(4096, 64 * 2 ** 20 + 4)).toThrow(RangeError);
});

it('a store that lists a name its lstat misses stays off', () => {
  // OPFS after `rm -r /` over a root whose removals resolve: the orphan stays listed
  // (backlog vfs/opfs-sync-rm-root-leaves-listed-orphans).
  vi.spyOn(OpfsFsSync, 'isSupported').mockReturnValue(true);
  const store = new OpfsFsSync({
    ...stubRoot(),
    removeEntry: () => Promise.resolve(),
  } as unknown as FileSystemDirectoryHandle);
  store.writeFileSync('/a', new Uint8Array(1));
  store.rmSync('/', { recursive: true });
  expect(store.readdirSync('/').map((entry) => entry.name)).toEqual(['a']);
  expect(() => store.lstatSync('/a')).toThrow();
  const { client } = mirrored(store, '/');
  expect(client.readdirSync('/')).toBeUndefined();
  vi.restoreAllMocks();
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

  /** Run `between` once, right after the reader's `nth` load of header slot `slot`. */
  function interleave(buffer: SharedArrayBuffer, slot: number, between: () => void, nth = 1): void {
    const load = Atomics.load;
    let armed = true;
    let reads = 0;
    vi.spyOn(Atomics, 'load').mockImplementation(((array: Int32Array, index: number) => {
      const value = load(array, index);
      if (armed && array.buffer === buffer && index === slot && ++reads === nth) {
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

  it('a look that begins once a resync moved the version asks the owner until the snapshot is built', () => {
    const store = new MemoryFsSync();
    store.mkdirSync(`${ROOT}/d`, { recursive: true });
    store.writeFileSync(`${ROOT}/d/c`, new Uint8Array(10));
    const { publisher, client } = mirrored(store, ROOT);
    const add = Atomics.add;
    const seen: Array<number | undefined> = [];
    vi.spyOn(Atomics, 'add').mockImplementation(((
      array: Int32Array,
      index: number,
      value: number,
    ) => {
      const before = add(array, index, value);
      // The owner's turns; a reader's look closes by adding 0.
      if (array.buffer === publisher.buffer && index === VER && value !== 0) {
        seen.push(client.lstatSync(`${ROOT}/d/c`)?.size);
      }
      return before;
    }) as typeof Atomics.add);
    store.writeFileSync(`${ROOT}/d/c`, new Uint8Array(30));
    publisher.resync();
    vi.restoreAllMocks();
    expect(seen).toEqual([undefined, 30]);
  });

  it("a resync right after a reader's first version load: the new snapshot or the owner", () => {
    const store = new MemoryFsSync();
    store.mkdirSync(`${ROOT}/d`, { recursive: true });
    store.writeFileSync(`${ROOT}/d/c`, new Uint8Array(10));
    const { publisher, client } = mirrored(store, ROOT);
    expect(client.lstatSync(`${ROOT}/d/c`)?.size).toBe(10);
    interleave(publisher.buffer, VER, () => {
      store.writeFileSync(`${ROOT}/d/c`, new Uint8Array(30));
      publisher.resync();
    });
    const size = client.lstatSync(`${ROOT}/d/c`)?.size;
    expect(size === undefined || size === 30, `read size ${size} after a write of 30`).toBe(true);
  });

  it('a read a resync overlapped is made once more, then answered locally', () => {
    const store = new MemoryFsSync();
    store.mkdirSync(`${ROOT}/d`, { recursive: true });
    const { publisher, client } = mirrored(store, ROOT);
    interleave(publisher.buffer, VER, () => {
      store.writeFileSync(`${ROOT}/d/a`, new Uint8Array(1));
      publisher.resync();
    });
    expect(client.existsSync(`${ROOT}/d/a`)).toBe(true);
  });

  it('a version that moves in every look: two looks, then the owner, for every call; no wait', () => {
    const store = new MemoryFsSync();
    store.mkdirSync(`${ROOT}/d`, { recursive: true });
    store.writeFileSync(`${ROOT}/d/f`, new Uint8Array(9));
    const { publisher, client } = mirrored(store, ROOT);
    const wait = vi.spyOn(Atomics, 'wait');
    const reads: ReadonlyArray<[string, () => unknown]> = [
      ...PATH_CALLS.map(
        (call) => [call, () => client[call](`${ROOT}/d/f`)] as [string, () => unknown],
      ),
      ['readFileRangeSync', () => client.readFileRangeSync(`${ROOT}/d/f`, 1, 3)],
    ];
    const load = Atomics.load;
    for (const [call, read] of reads) {
      let loads = 0;
      const spy = vi.spyOn(Atomics, 'load').mockImplementation(((
        array: Int32Array,
        index: number,
      ) => {
        const value = load(array, index);
        if (array.buffer !== publisher.buffer || index !== VER) return value;
        // Outside the look's own catch: a reader that keeps looking ends here, not never.
        if (++loads > 2) throw new Error(`${call}: a third look`);
        // A look opens with its one load of the version: a turn of the owner inside every look.
        publisher.resync();
        return value;
      }) as typeof Atomics.load);
      expect(read(), call).toBeUndefined();
      expect(loads, `${call}: two looks`).toBe(2);
      spy.mockRestore();
    }
    expect(wait).not.toHaveBeenCalled();
    expect(client.lstatSync(`${ROOT}/d/f`)?.size, 'a quiet version: local again').toBe(9);
  });

  it('a template read torn by a resync is not kept for the next read', () => {
    const store = new MemoryFsSync();
    store.mkdirSync(ROOT, {});
    store.writeFileSync(`${ROOT}/f`, new Uint8Array(10));
    const { publisher, client } = mirrored(store, ROOT);
    const load = Atomics.load;
    const view = new Int32Array(publisher.buffer, 0, publisher.buffer.byteLength >> 2);
    const template = load(view, load(view, load(view, ROOT_SLOT) + E_FIRST) + E_TMPL);
    let armed = true;
    vi.spyOn(Atomics, 'load').mockImplementation(((array: Int32Array, index: number) => {
      if (armed && array.buffer === publisher.buffer && index === template) {
        // The template's first word as a reader overlapping a resync might see it.
        armed = false;
        store.writeFileSync(`${ROOT}/f`, new Uint8Array(20));
        publisher.resync();
        return 0x00210021;
      }
      return load(array, index);
    }) as typeof Atomics.load);
    client.lstatSync(`${ROOT}/f`);
    vi.restoreAllMocks();
    expect(client.lstatSync(`${ROOT}/f`)?.size).toBe(20);
  });

  it("a template read under a resync's new generation, before its text landed, is not kept", () => {
    // Same insert order: the link's template lands where the file's was.
    const store = new MemoryFsSync();
    store.mkdirSync(ROOT, {});
    store.writeFileSync(`${ROOT}/f`, new Uint8Array(10));
    const { publisher, client } = mirrored(store, ROOT);
    const load = Atomics.load;
    const view = new Int32Array(publisher.buffer, 0, publisher.buffer.byteLength >> 2);
    const entry = load(view, load(view, ROOT_SLOT) + E_FIRST);
    let gen = true;
    let nums = true;
    vi.spyOn(Atomics, 'load').mockImplementation(((array: Int32Array, index: number) => {
      const value = load(array, index);
      if (array.buffer !== publisher.buffer) return value;
      // The resync's generation bump seen, the old template text still at its place.
      if (gen && index === GEN) {
        gen = false;
        return value + 1;
      }
      if (nums && index === entry + E_NUMS) {
        nums = false;
        store.rmSync(`${ROOT}/f`, {});
        store.symlinkSync('t', `${ROOT}/f`);
        publisher.resync();
      }
      return value;
    }) as typeof Atomics.load);
    client.lstatSync(`${ROOT}/f`);
    vi.restoreAllMocks();
    expect(client.lstatSync(`${ROOT}/f`)?.isSymbolicLink).toBe(true);
  });

  it('statSyncOrNull answers from one look: a removal between its parts is before or after', () => {
    const store = new MemoryFsSync();
    store.mkdirSync(`${ROOT}/d`, { recursive: true });
    store.writeFileSync(`${ROOT}/d/f`, new Uint8Array(1));
    const { publisher, client } = mirrored(store, ROOT);
    expect(client.existsSync(`${ROOT}/d/f`)).toBe(true);
    // At a second look's opening `VER` load: two looks would see the file, then a miss.
    interleave(
      publisher.buffer,
      VER,
      () => {
        store.rmSync(`${ROOT}/d/f`, {});
        publisher.resync();
      },
      2,
    );
    expect(outcome(() => client.statSyncOrNull(`${ROOT}/d/f`))).not.toHaveProperty('code');
  });
});

describe('file bytes', () => {
  const FILE = `${ROOT}/d/f`;
  /** `size` bytes, no two neighbours equal; another `seed`, another byte at every position. */
  const pattern = (size: number, seed = 0) =>
    Uint8Array.from({ length: size }, (_, i) => (i * 7 + seed) % 251);
  function holding(bytes: Uint8Array): MemoryFsSync {
    const store = new MemoryFsSync();
    store.mkdirSync(`${ROOT}/d`, { recursive: true });
    store.writeFileSync(FILE, bytes);
    return store;
  }
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('are the store’s at every length around a word, whole and by range, the owner not asked', () => {
    const store = new MemoryFsSync();
    store.mkdirSync(ROOT, {});
    const sizes = [0, 1, 2, 3, 4, 5, 7, 8, 9, 70_001];
    for (const size of sizes) store.writeFileSync(`${ROOT}/${size}`, pattern(size, size));
    const { fs, declined } = mirrored(store, ROOT, sized(4096));
    for (const size of sizes) {
      const path = `${ROOT}/${size}`;
      const bytes = pattern(size, size);
      expect(Buffer.compare(fs.readFileBytesSync(path), bytes), path).toBe(0);
      const tail = fs.readFileRangeSync(path, 3, size);
      expect(Buffer.compare(tail, bytes.subarray(3)), `${path} from 3`).toBe(0);
    }
    expect(declined).toEqual([]);
  });

  it('of a range that is no range: refused as the RPC client refuses it, before the path is looked at', () => {
    const { fs, declined } = mirrored(holding(pattern(9)), ROOT);
    for (const [position, length] of [
      [-1, 1],
      [0, 1.5],
    ] as const) {
      for (const path of [FILE, ROOT, `${FILE}.missing`])
        expect(() => fs.readFileRangeSync(path, position, length), path).toThrow(TypeError);
    }
    expect(declined).toEqual([]);
  });

  it('are the caller’s own: not shared memory, a write into them reaches no other read', () => {
    const { fs } = mirrored(holding(pattern(9)), ROOT);
    for (const read of [() => fs.readFileBytesSync(FILE), () => fs.readFileRangeSync(FILE, 0, 9)]) {
      const bytes = read();
      expect(bytes.buffer).toBeInstanceOf(ArrayBuffer);
      bytes.fill(255);
      expect([...read()]).toEqual([...pattern(9)]);
    }
  });

  it('of the store bound now: the owner’s between two stores, never the first one’s after it', () => {
    const buffer = mirrorBuffer();
    const client = new ShmMirrorClient(buffer);
    const read = () => client.readFileBytesSync(FILE)?.[0];
    const first = new ShmMirrorPublisher(holding(pattern(9, 1)), { buffer });
    const second = new ShmMirrorPublisher(holding(pattern(9, 2)), { buffer });
    expect(read()).toBeUndefined();
    first.cover(ROOT);
    expect(read()).toBe(1);
    first.uncover();
    expect(read()).toBeUndefined();
    second.cover(ROOT);
    expect(read()).toBe(2);
  });

  it('are the owner’s to answer until the whole tree is published', () => {
    const store = holding(pattern(9));
    store.writeFileSync(`${ROOT}/d/g`, pattern(5));
    const buffer = mirrorBuffer();
    const client = new ShmMirrorClient(buffer);
    const during: unknown[] = [];
    const publisher = new ShmMirrorPublisher(
      {
        lstatSync: (path) => store.lstatSync(path),
        readdirSync: (path) => store.readdirSync(path),
        readlinkSync: (path) => store.readlinkSync(path),
        readFileBytesSync: (path) => {
          for (const file of [FILE, `${ROOT}/d/g`]) during.push(client.readFileBytesSync(file));
          return store.readFileBytesSync(path);
        },
      },
      { buffer },
    );
    publisher.cover(ROOT);
    expect(during).toEqual([undefined, undefined, undefined, undefined]);
    expect([...(client.readFileBytesSync(FILE) ?? [])]).toEqual([...pattern(9)]);
  });

  it('of a read the owner rebinds under: one store’s whole, never the old place of the new bytes', () => {
    const buffer = mirrorBuffer();
    const client = new ShmMirrorClient(buffer);
    const first = new ShmMirrorPublisher(holding(pattern(64, 1)), { buffer });
    // Longer names before it: the second store's file lies elsewhere.
    const moved = holding(pattern(64, 2));
    for (let i = 0; i < 9; i++) moved.writeFileSync(`${ROOT}/d/a${i}`, pattern(400, 3));
    const second = new ShmMirrorPublisher(moved, { buffer });
    first.cover(ROOT);
    const load = Atomics.load;
    const view = new Int32Array(buffer, 0, buffer.byteLength >> 2);
    const entry = load(view, load(view, load(view, ROOT_SLOT) + E_FIRST) + E_FIRST);
    let armed = true;
    vi.spyOn(Atomics, 'load').mockImplementation(((array: Int32Array, index: number) => {
      const value = load(array, index);
      if (armed && array.buffer === buffer && index === entry + E_DATA_LEN) {
        armed = false;
        first.uncover();
        second.cover(ROOT);
      }
      return value;
    }) as typeof Atomics.load);
    const bytes = client.readFileBytesSync(FILE);
    expect(armed, 'the rebind ran inside the read').toBe(false);
    expect([...(bytes ?? [])]).toEqual([...pattern(64, 2)]);
  });

  it('a read-modify-write of the version closes every look, a file’s copy before it', () => {
    // A read may complete after a later `Atomics.load` (ARM64), never after a later
    // read-modify-write: no run on x86 shows the difference, so the order itself is the assertion.
    const { client, publisher } = mirrored(holding(pattern(9)), ROOT);
    const ops: string[] = [];
    const { load, add } = Atomics;
    const { set } = Uint8Array.prototype;
    const version = load(new Int32Array(publisher.buffer, 0, 8), VER);
    vi.spyOn(Uint8Array.prototype, 'set').mockImplementation(function (
      this: Uint8Array,
      ...args: Parameters<typeof set>
    ) {
      ops.push('copy');
      set.apply(this, args);
    });
    vi.spyOn(Atomics, 'load').mockImplementation(((array: Int32Array, index: number) => {
      const op = index === VER ? 'open' : 'read';
      if (op !== ops.at(-1)) ops.push(op);
      return load(array, index);
    }) as typeof Atomics.load);
    vi.spyOn(Atomics, 'add').mockImplementation(((array: Int32Array, index: number, n: number) => {
      ops.push(`add ${n}`);
      return add(array, index, n);
    }) as typeof Atomics.add);
    const seen = PATH_CALLS.map((call) => {
      ops.length = 0;
      outcome(() => client[call](FILE));
      return [call, ops.join(', ')];
    });
    vi.restoreAllMocks();
    expect(seen).toEqual(
      PATH_CALLS.map((call) => [
        call,
        call === 'readFileBytesSync' ? 'open, read, copy, add 0' : 'open, read, add 0',
      ]),
    );
    expect(load(new Int32Array(publisher.buffer, 0, 8), VER)).toBe(version);
  });

  it('that do not fit the reservation, or that the store cannot read: off, the owner answers', () => {
    const big = mirrored(holding(pattern(40_000)), ROOT, sized(16384, 32768));
    expect(big.publisher.buffer.byteLength).toBe(16384);
    expect(Buffer.compare(big.fs.readFileBytesSync(FILE), pattern(40_000))).toBe(0);
    expect(big.declined).toEqual([`readFileBytesSync ${FILE}`]);
    class Failing extends MemoryFsSync {
      override readFileBytesSync(path: string): Uint8Array {
        throw new VfsError('EIO', path);
      }
    }
    const store = new Failing();
    store.mkdirSync(`${ROOT}/d`, { recursive: true });
    store.writeFileSync(FILE, pattern(3));
    const failing = mirrored(store, ROOT);
    expect(outcome(() => failing.fs.readFileBytesSync(FILE))).toMatchObject({ code: 'EIO' });
    expect(failing.fs.lstatSync(FILE).size).toBe(3);
    expect(failing.declined).toEqual([`readFileBytesSync ${FILE}`, `lstatSync ${FILE}`]);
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
  const fs = mirrorReads<FsSync>(store, publisher.buffer);
  fs.writeFileSync(`${ROOT}/f`, new Uint8Array([7]));
  publisher.cover(ROOT);
  expect([...fs.readFileBytesSync(`${ROOT}/f`)]).toEqual([7]);
  expect(fs.lstatSync(`${ROOT}/f`).size).toBe(1);
  expect(fs).toBeInstanceOf(MemoryFsSync);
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
    for (const call of PATH_CALLS) expect(client[call](path), `${call} ${path}`).toBeUndefined();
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
    for (const call of PATH_CALLS) expect(client[call](`${ROOT}/d/f`), call).toBeUndefined();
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
    const a = store(3, 'x');
    const first = new ShmMirrorPublisher(a, { buffer });
    first.cover(ROOT);
    a.writeFileSync(`${ROOT}/d/f`, new Uint8Array(4));
    first.resync();
    first.uncover();
    const before = ver(buffer);
    const b = store(7, 'y');
    const second = new ShmMirrorPublisher(b, { buffer });
    second.cover(ROOT);
    expect(ver(buffer)).toBeGreaterThan(before);
    expect(client.lstatSync(`${ROOT}/d/f`)?.size).toBe(7);
    expect(client.existsSync(`${ROOT}/d/x`)).toBe(false);
    expect(client.readdirSync(`${ROOT}/d`)?.map((entry) => entry.name)).toEqual(['f', 'y']);
    b.writeFileSync(`${ROOT}/d/f`, new Uint8Array(8));
    second.resync();
    expect(client.lstatSync(`${ROOT}/d/f`)?.size).toBe(8);
    // The first one, uncovered, writes no more.
    a.writeFileSync(`${ROOT}/d/f`, new Uint8Array(9));
    first.resync();
    first.uncover();
    expect(client.lstatSync(`${ROOT}/d/f`)?.size).toBe(8);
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

it('a sibling of the root sharing its prefix is outside it', () => {
  const store = new MemoryFsSync();
  store.mkdirSync(`${ROOT}/b`, { recursive: true });
  store.mkdirSync(`${ROOT}-b`, { recursive: true });
  store.writeFileSync(`${ROOT}-b/f`, new Uint8Array(9));
  const { client } = mirrored(store, ROOT);
  expect(client.existsSync(`${ROOT}-b`)).toBeUndefined();
  expect(client.lstatSync(`${ROOT}-b/f`)).toBeUndefined();
  expect(client.readdirSync(ROOT)?.map((entry) => entry.name)).toEqual(['b']);
});

it.each([
  ['a raw store', () => new MemoryFsSync()],
  ['a store that follows links', () => new LinkResolvingFsSync(new MemoryFsSync())],
] as const)(
  'a root that is or sits under a link is not covered (%s): readers ask the owner',
  (_kind, make) => {
    const store = make();
    store.mkdirSync('/t/d', { recursive: true });
    store.writeFileSync('/t/d/f', new Uint8Array(1));
    store.symlinkSync('/t', '/l');
    for (const root of ['/l', '/l/d']) {
      const { client } = mirrored(store, root);
      for (const call of PATH_CALLS)
        expect(client[call]('/l/d/f'), `${root} ${call}`).toBeUndefined();
    }
  },
);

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

it('nothing reachable from the object mirrorReads returns is shared memory, getters called', () => {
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
      if (member.get === undefined) continue;
      // On its holder and on the view (a prototype's getter runs for the view).
      for (const receiver of [value, view]) {
        let got: unknown;
        try {
          got = Reflect.apply(member.get, receiver, []);
        } catch {
          // A getter for another receiver: nothing it returns here.
        }
        scan(got, `${at}.${String(key)}()`);
      }
    }
    scan(Object.getPrototypeOf(value), `${at}.__proto__`);
  };
  const view = mirrorReads(store, publisher.buffer);
  scan(view, 'view');
  expect(shared).toEqual([]);
});
