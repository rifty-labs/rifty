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
import { ShmMirrorClient } from './client.ts';
import { METADATA, mirrored } from './fixtures/mirrored.ts';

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
      const { fs, publisher, declined } = mirrored(store, ROOT);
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

  it('answers inside its root only; a log too small for the tree hands every call back', () => {
    const store = make();
    store.mkdirSync('/p/q', { recursive: true });
    store.writeFileSync('/p/q/f', new Uint8Array(3));
    store.mkdirSync('/other', {});
    const inside = mirrored(store, '/p');
    expect(inside.client.lstatSync('/p/q/f')?.size).toBe(3);
    expect(inside.client.lstatSync('/other')).toBeUndefined();
    expect(inside.client.readdirSync('/')).toBeUndefined();
    const small = mirrored(store, '/', 64);
    expect(small.client.existsSync('/p')).toBeUndefined();
    small.fs.mkdirSync('/p/r', {});
    expect(small.fs.existsSync('/p/r')).toBe(true);
  });

  it('compacts a full log and keeps answering as the store (4 KiB and 8 KiB)', () => {
    for (const bytes of [4096, 8192]) {
      const store = make();
      store.mkdirSync(`${ROOT}/a`, { recursive: true });
      const { fs, publisher, declined } = mirrored(store, ROOT, bytes);
      const pick = random(bytes);
      for (let i = 0; i < 300; i++) {
        fs.writeFileSync(`${ROOT}/a/f${pick(8)}`, new Uint8Array(pick(9)));
        if (pick(4) === 0) fs.rmSync(`${ROOT}/a/f${pick(8)}`, { force: true });
        if (i % 10 === 0) compare(fs, publisher);
      }
      compare(fs, publisher);
      expect(strayDeclines(declined)).toEqual([]);
    }
  }, 60_000);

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

  it('removing or replacing the root turns the mirror off', () => {
    const store = make();
    store.mkdirSync('/p/q', { recursive: true });
    const { fs, client } = mirrored(store, '/p/q');
    expect(client.existsSync('/p/q')).toBe(true);
    fs.rmSync('/p', { recursive: true });
    expect(client.existsSync('/p/q')).toBeUndefined();
  });
});

it('a guest-crafted log never reaches a client: the client takes only a buffer it is handed', () => {
  // The client is constructed from a buffer argument alone; nothing is read off a global.
  const before = Object.getOwnPropertyNames(globalThis).length;
  const store = new MemoryFsSync();
  const { client } = mirrored(store);
  expect(client).toBeInstanceOf(ShmMirrorClient);
  expect(Object.getOwnPropertyNames(globalThis).length).toBe(before);
});
