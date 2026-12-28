/**
 * A directory's `nlink` on Linux: 2 and one for each subdirectory. The OPFS store counts when an
 * entry comes or goes; the oracle is the real file system under the same operations.
 */
import * as node from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FsSync } from './fs-sync.ts';
import { LayeredFsSync } from './layered-fs-sync.ts';
import type { ReplicaImage } from './opfs-replica-types.ts';
import { OpfsFsSync } from './opfs-sync.ts';
import { MemoryFsSync } from './sync-mirror.ts';

const root = { kind: 'directory', name: '' } as unknown as FileSystemDirectoryHandle;
const bytes = new Uint8Array([1]);
let real: string;

beforeEach(() => {
  vi.spyOn(OpfsFsSync, 'isSupported').mockReturnValue(true);
  real = node.mkdtempSync(join(tmpdir(), 'nlink-'));
});
afterEach(() => {
  vi.restoreAllMocks();
  node.rmSync(real, { recursive: true, force: true });
});

const refuse = () => Promise.reject(new Error('replica only'));
const replica = (initialImage: readonly ReplicaImage[]) =>
  new OpfsFsSync(
    root,
    { readFile: refuse, writeFile: refuse, rm: refuse },
    {
      initialImage,
      replica: {
        assertWritable: () => {},
        commit: async () => ({ base: false }),
        closeAfter: () => {},
      },
    },
  );

/** Every directory below `/` with its count, as the store and as the real one lists them. */
function counts(list: (path: string) => readonly string[], nlink: (path: string) => number | null) {
  const found: Record<string, number> = {};
  const walk = (path: string) => {
    for (const name of [...list(path)].sort()) {
      const child = path === '/' ? `/${name}` : `${path}/${name}`;
      const links = nlink(child);
      if (links === null) continue;
      found[child] = links;
      walk(child);
    }
  };
  walk('/');
  return found;
}
const ofStore = (fs: FsSync) =>
  counts(
    (path) => fs.readdirSync(path).map((entry) => entry.name),
    (path) => {
      const stat = fs.lstatSync(path);
      return stat.isDirectory ? (stat.nlink ?? 0) : null;
    },
  );
const ofReal = () =>
  counts(
    (path) => node.readdirSync(real + path),
    (path) => {
      const stat = node.lstatSync(real + path);
      return stat.isDirectory() ? stat.nlink : null;
    },
  );

/** Mulberry32. */
function random(seed: number) {
  let state = seed;
  return (below: number) => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) % below;
  };
}

describe.runIf(process.platform === 'linux')('as the real file system', () => {
  it.each([1, 2, 3, 4, 5, 6, 7, 8])('random operations, seed %i', (seed) => {
    const next = random(seed);
    const memory = new MemoryFsSync();
    const stores: readonly FsSync[] = [new OpfsFsSync(root), memory];
    const open = memory.openFileSync('/');
    const path = () => {
      const depth = 1 + next(3);
      return Array.from({ length: depth }, () => `/${'abc'[next(3)]}`).join('');
    };
    let done = 0;
    for (let step = 0; step < 250; step++) {
      const a = path();
      const b = path();
      const operations: readonly [string, (fs: FsSync) => void, () => void][] = [
        ['mkdir', (fs) => fs.mkdirSync(a, {}), () => node.mkdirSync(real + a)],
        [
          'mkdir -p',
          (fs) => fs.mkdirSync(a, { recursive: true }),
          () => node.mkdirSync(real + a, { recursive: true }),
        ],
        ['write', (fs) => fs.writeFileSync(a, bytes), () => node.writeFileSync(real + a, bytes)],
        [
          'rm -r',
          (fs) => fs.rmSync(a, { recursive: true }),
          () => node.rmSync(real + a, { recursive: true }),
        ],
        ['rename', (fs) => fs.renameSync(a, b), () => node.renameSync(real + a, real + b)],
        [
          'cp -r to a new name',
          (fs) => fs.cpSync(a, b, { recursive: true }),
          () => node.cpSync(real + a, real + b, { recursive: true }),
        ],
      ];
      const [name, onStore, onReal] = operations[next(operations.length)] as (typeof operations)[0];
      // What a copy does to entries already there is another subject.
      const parent = real + b.slice(0, b.lastIndexOf('/'));
      if (name.startsWith('cp') && (node.existsSync(real + b) || !node.existsSync(parent)))
        continue;
      const throws = (run: () => void) => {
        try {
          run();
          return false;
        } catch {
          return true;
        }
      };
      const refused = throws(onReal);
      const expected = ofReal();
      const rootLinks = node.statSync(real).nlink;
      for (const store of stores) {
        expect(
          throws(() => onStore(store)),
          `${step} ${name} ${a} ${b}`,
        ).toBe(refused);
        expect(ofStore(store), `${step} ${name} ${a} ${b}`).toEqual(expected);
        expect(store.statSync('/').nlink, `${step} ${name} ${a} ${b}`).toBe(rootLinks);
      }
      expect(open.statSync().nlink).toBe(rootLinks);
      if (!refused) done++;
    }
    open.closeSync();
    expect(done).toBeGreaterThan(40);
  });

  it('template entries after eviction, copy, replacement and removal', () => {
    const dirs = new Map([
      ['/', ['a', 'b']],
      ['/a', ['empty', 'link', 'src']],
      ['/a/src', ['sub']],
      ['/a/src/sub', []],
      ['/a/empty', []],
      ['/b', ['dst']],
      ['/b/dst', []],
    ]);
    for (const path of dirs.keys()) node.mkdirSync(real + path, { recursive: true });
    node.symlinkSync('src', `${real}/a/link`);
    const dir = {
      dir: true,
      bytes,
      mode: 0o755,
      mtimeMs: 1,
      atimeMs: 1,
      ctimeMs: 1,
      birthtimeMs: 1,
    };
    const fs = new LayeredFsSync({
      get: (p) =>
        dirs.has(p) ? dir : p === '/a/link' ? { ...dir, dir: false, link: 'src' } : undefined,
      children: (p) => dirs.get(p) ?? [],
    });
    const check = () => {
      expect(fs.lstatSync('/').nlink).toBe(node.lstatSync(real).nlink);
      expect(ofStore(fs)).toEqual(ofReal());
      fs.forgetReads();
    };
    check();
    fs.cpSync('/a/src', '/b/copy', { recursive: true });
    node.cpSync(`${real}/a/src`, `${real}/b/copy`, { recursive: true });
    check();
    for (const [from, to] of [
      ['/a/src', '/a/empty'],
      ['/a/empty', '/b/dst'],
      ['/a/link', '/b/link'],
      ['/b', '/moved'],
    ] as const) {
      fs.renameSync(from, to);
      node.renameSync(real + from, real + to);
      check();
    }
    fs.rmSync('/moved', { recursive: true });
    node.rmSync(`${real}/moved`, { recursive: true });
    check();
  });
});

it('a reopened store counts directories, not files and links', () => {
  const times = { atime: 1, mtime: 1 };
  const dir = (path: string): ReplicaImage => ({ kind: 'dir', path, ...times, mode: 0o755 });
  // A child may come before its parent.
  const fs = replica([
    dir('/a/d'),
    { kind: 'file', path: '/a/f', ...times, mode: 0o644, bytes },
    { kind: 'link', path: '/a/l', ...times, target: 'd' },
    dir('/a'),
  ]);
  expect(ofStore(fs)).toEqual({ '/a': 3, '/a/d': 2 });
  fs.symlinkSync('d', '/a/m');
  fs.rmSync('/a/l', {});
  expect(ofStore(fs)).toEqual({ '/a': 3, '/a/d': 2 });
});

it('a store read from native files counts directories', async () => {
  type Tree = { readonly [name: string]: Tree | null };
  const handle = (name: string, tree: Tree | null): unknown =>
    tree === null
      ? { kind: 'file', name, getFile: async () => ({ size: 1 }) }
      : {
          kind: 'directory',
          name,
          async *[Symbol.asyncIterator]() {
            for (const [child, below] of Object.entries(tree)) yield [child, handle(child, below)];
          },
        };
  const native = handle('', { a: { b: {}, c: { d: {} }, f: null } }) as FileSystemDirectoryHandle;
  const fs = await OpfsFsSync.init(undefined, native);
  const expected = { '/a': 4, '/a/b': 2, '/a/c': 3, '/a/c/d': 2 };
  expect(ofStore(fs)).toEqual(expected);
  await fs.refreshIndex();
  expect(ofStore(fs)).toEqual(expected);
});

it('after the root was emptied it counts from there', () => {
  const fs = new OpfsFsSync(root);
  fs.mkdirSync('/a/b', { recursive: true });
  fs.writeFileSync('/g', bytes);
  fs.rmSync('/', { recursive: true });
  expect(fs.lstatSync('/').nlink).toBe(2);
  fs.mkdirSync('/a', {});
  expect(fs.lstatSync('/').nlink).toBe(3);
});

it('a removal that failed half way leaves the count of what is left', () => {
  // Too deep for the recursion: `/a` is gone by then, `/b` stays.
  const deep = Array.from({ length: 8500 }, (_, depth) => '/b'.repeat(depth + 1));
  const fs = new OpfsFsSync(root, undefined, {
    initialImage: ['/a', ...deep].map((path) => ({
      kind: 'dir' as const,
      path,
      atime: 1,
      mtime: 1,
      mode: 0o755,
    })),
  });
  expect(() => fs.rmSync('/', { recursive: true })).toThrow(RangeError);
  expect(() => fs.lstatSync('/a')).toThrow();
  expect(fs.lstatSync('/b').isDirectory).toBe(true);
  expect(fs.lstatSync('/').nlink).toBe(3);
  // By name: the root stops listing `/b` before the recursion fails, once.
  for (let i = 0; i < 2; i++) {
    expect(() => fs.rmSync('/b', { recursive: true })).toThrow(RangeError);
    expect(fs.lstatSync('/').nlink).toBe(2);
  }
});

it('lstat of a directory does not look at its entries', () => {
  const fs = new OpfsFsSync(root);
  const lookups = (entries: number) => {
    fs.mkdirSync(`/${entries}`, {});
    for (let i = 0; i < entries; i++) fs.mkdirSync(`/${entries}/${i}`, {});
    const get = vi.spyOn(Map.prototype, 'get');
    const { nlink } = fs.lstatSync(`/${entries}`);
    const calls = get.mock.calls.length;
    get.mockRestore();
    expect(nlink).toBe(2 + entries);
    return calls;
  };
  expect(lookups(1000)).toBe(lookups(1));
});
