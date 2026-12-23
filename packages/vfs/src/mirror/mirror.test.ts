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
import { ShmMirrorClient } from './client.ts';
import { METADATA, mirrored } from './fixtures/mirrored.ts';
import { VER } from './layout.ts';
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

function step(fs: FsSync, pick: (n: number) => number): void {
  const path = () => DEEP[pick(DEEP.length)] as string;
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

function compare(guest: FsSync, owner: FsSync): void {
  for (const call of METADATA) {
    for (const path of PROBES) {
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

  it('answers inside its root only; a buffer that cannot hold the tree hands every call back', () => {
    const store = make();
    store.mkdirSync('/p/q', { recursive: true });
    store.writeFileSync('/p/q/f', new Uint8Array(3));
    store.mkdirSync('/other', {});
    const inside = mirrored(store, '/p');
    expect(inside.client.lstatSync('/p/q/f')?.size).toBe(3);
    expect(inside.client.lstatSync('/other')).toBeUndefined();
    expect(inside.client.readdirSync('/')).toBeUndefined();
    const small = mirrored(store, '/', { initialBytes: 4096, maxBytes: 4096 });
    for (let i = 0; i < 40; i++)
      store.writeFileSync(`/p/q/${'n'.repeat(60)}${i}`, new Uint8Array(1));
    small.publisher.resync();
    expect(small.client.existsSync('/p')).toBeUndefined();
    small.fs.mkdirSync('/p/r', {});
    expect(small.fs.existsSync('/p/r')).toBe(true);
  });

  it('grows the buffer, rebuilds the table and reuses removed blocks, answering as the store', () => {
    for (const schedule of [(task: () => void) => task(), () => {}]) {
      const store = make();
      store.mkdirSync(`${ROOT}/a`, { recursive: true });
      const { fs, publisher, declined } = mirrored(store, ROOT, { initialBytes: 4096, schedule });
      const pick = random(7);
      for (let i = 0; i < 600; i++) {
        fs.mkdirSync(`${ROOT}/a/d${pick(6)}`, { recursive: true });
        try {
          fs.writeFileSync(`${ROOT}/a/d${pick(6)}/f${pick(40)}`, new Uint8Array(pick(9)));
        } catch {
          // Its directory was removed: a failed call publishes too.
        }
        if (pick(20) === 0) fs.rmSync(`${ROOT}/a/d${pick(6)}`, { recursive: true, force: true });
        if (i % 50 === 0) compare(fs, publisher);
      }
      compare(fs, publisher);
      expect(publisher.buffer.byteLength).toBeGreaterThan(4096);
      expect(strayDeclines(declined)).toEqual([]);
    }
  }, 60_000);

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

  it('a call committed during a read is not read as the old state', () => {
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
