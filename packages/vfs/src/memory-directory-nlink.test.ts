import { expect, it } from 'vitest';
import { LayeredFsSync } from './layered-fs-sync.ts';
import { MemoryFsSync, createMemoryFs } from './sync-mirror.ts';

it('stat, lstat and fstat of a directory read no child kinds, even after a mutation', () => {
  const { fsSync: fs, backend } = createMemoryFs();
  const root = fs.openFileSync('/');
  for (let i = 0; i < 1024; i++) fs.mkdirSync(`/p${i}`, {});
  let reads = 0;
  for (const child of backend.root.children.values()) {
    const { kind } = child;
    Object.defineProperty(child, 'kind', {
      get() {
        reads++;
        return kind;
      },
    });
  }
  expect(fs.statSync('/').nlink).toBe(1026);
  fs.mkdirSync('/extra', {});
  expect(fs.lstatSync('/').nlink).toBe(1027);
  fs.rmSync('/extra', {});
  expect(root.statSync().nlink).toBe(1026);
  root.closeSync();
  expect(reads).toBe(0);
});

it('clearing the root resets its live count and detaches open descendants', () => {
  const { fsSync: fs } = createMemoryFs();
  fs.mkdirSync('/a/b', { recursive: true });
  const root = fs.openFileSync('/');
  const a = fs.openFileSync('/a');
  expect(a.statSync().nlink).toBe(3);
  fs.rmSync('/', { recursive: true });
  expect(root.statSync().nlink).toBe(2);
  fs.mkdirSync('/a', {});
  expect(root.statSync().nlink).toBe(3);
  expect(a.statSync().nlink).toBe(0);
  a.closeSync();
  root.closeSync();
  fs.rmSync('/', { recursive: true });
  expect(fs.statSync('/').nlink).toBe(2);
});

it('lazy template directories count once across eviction, restore and mutation', () => {
  const times = { mtimeMs: 1, atimeMs: 1, ctimeMs: 1, birthtimeMs: 1 };
  const dir = { ...times, dir: true, mode: 0o755, bytes: new Uint8Array() };
  const entries = new Map([
    ['/', dir],
    ['/a', dir],
    ['/a/b', dir],
    ['/a/file', { ...dir, dir: false }],
  ]);
  const lower = {
    get: (path: string) => entries.get(path),
    children: (path: string) => (path === '/' ? ['a'] : path === '/a' ? ['b', 'file'] : []),
  };
  const fs = new LayeredFsSync(lower);
  expect(fs.statSync('/a').nlink).toBe(3);
  fs.forgetReads();
  expect(fs.lstatSync('/a').nlink).toBe(3);
  const restored = LayeredFsSync.fromWire(lower, new MemoryFsSync(), [
    { kind: 'lazy', path: '/moved', origin: '/a', times },
  ]);
  if (!restored) throw Error('restore failed');
  expect(restored.statSync('/').nlink).toBe(3);
  const moved = restored.openFileSync('/moved');
  expect(moved.statSync().nlink).toBe(3);
  restored.renameSync('/moved/b', '/b');
  expect(moved.statSync().nlink).toBe(2);
  expect(restored.statSync('/').nlink).toBe(4);
  moved.closeSync();
});

it('counts the entry actually replaced when a guest reenters during creation', () => {
  const fs = new MemoryFsSync();
  const { now } = Date;
  try {
    Date.now = () => {
      Date.now = now;
      fs.mkdirSync('/x', {});
      return now();
    };
    fs.writeFileSync('/x', new Uint8Array());
  } finally {
    Date.now = now;
  }
  expect(fs.statSync('/').nlink).toBe(fs.statSync('/x').isDirectory ? 3 : 2);
});

it('directory updates use the original Map methods after guest replacement', () => {
  const fs = new MemoryFsSync();
  const { get, set, delete: del, clear, forEach } = Map.prototype;
  const replaced = (): never => {
    throw new Error('guest Map method called');
  };
  const links = [];
  try {
    Object.assign(Map.prototype, {
      get: replaced,
      set: replaced,
      delete: replaced,
      clear: replaced,
      forEach: replaced,
    });
    fs.mkdirSync('/a', {});
    fs.mkdirSync('/b', {});
    fs.renameSync('/a', '/b');
    links.push(fs.statSync('/').nlink);
    fs.rmSync('/', { recursive: true });
    links.push(fs.statSync('/').nlink);
  } finally {
    Object.assign(Map.prototype, { get, set, delete: del, clear, forEach });
  }
  expect(links).toEqual([3, 2]);
});
