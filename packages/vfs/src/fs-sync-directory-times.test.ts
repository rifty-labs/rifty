/**
 * A directory's mtime, the same over both `FsSync` backends: set by mkdir and by an entry added,
 * removed or renamed in it, not by a write to a file it has (Linux; `find -mtime`, `fs.statSync`).
 * What a reopened store does not know reads as the time of opening: never as an old directory.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FsSync } from './fs-sync.ts';
import type { ReplicaImage, ReplicaRecord } from './opfs-replica-types.ts';
import { OpfsFsSync } from './opfs-sync.ts';
import { OpfsVfs } from './opfs.ts';
import { MemoryFsSync } from './sync-mirror.ts';

const root = { kind: 'directory', name: '' } as unknown as FileSystemDirectoryHandle;
const bytes = new Uint8Array([1]);
// Before the stores load: they keep the clock they find, a program may replace it later.
const START = vi.hoisted(() => {
  const start = 1_700_000_000_000;
  vi.useFakeTimers({ now: start });
  return start;
});

beforeEach(() => {
  vi.spyOn(OpfsFsSync, 'isSupported').mockReturnValue(true);
  vi.setSystemTime(START);
});
afterEach(() => {
  vi.restoreAllMocks();
});
afterAll(() => {
  vi.useRealTimers();
});

const backends: ReadonlyArray<[string, () => FsSync]> = [
  ['MemoryFsSync', () => new MemoryFsSync()],
  ['OpfsFsSync', () => new OpfsFsSync(root)],
];

describe.each(backends)('%s directory mtime', (_name, make) => {
  const CHANGES: ReadonlyArray<readonly [string, (fs: FsSync) => void, readonly string[]]> = [
    ['mkdir', (fs) => fs.mkdirSync('/a/new', {}), ['/a', '/a/new']],
    ['mkdir -p', (fs) => fs.mkdirSync('/a/x/y', { recursive: true }), ['/a', '/a/x', '/a/x/y']],
    ['a file created', (fs) => fs.writeFileSync('/a/new', bytes), ['/a']],
    ['a file written again', (fs) => fs.writeFileSync('/a/f', bytes), []],
    ['a file removed', (fs) => fs.rmSync('/a/f', {}), ['/a']],
    ['a tree removed', (fs) => fs.rmSync('/a/d', { recursive: true }), ['/a']],
    ['a file moved', (fs) => fs.renameSync('/a/f', '/b/f'), ['/a', '/b']],
    ['a directory moved', (fs) => fs.renameSync('/a/d', '/b/d'), ['/a', '/b']],
    ['a file copied', (fs) => fs.copyFileSync('/a/f', '/b/f'), ['/b']],
    [
      'a tree copied',
      (fs) => fs.cpSync('/a', '/b/a', { recursive: true }),
      ['/b', '/b/a', '/b/a/d'],
    ],
  ];
  it.each(CHANGES)('%s', (_change, change, changed) => {
    const fs = make();
    fs.mkdirSync('/a/d', { recursive: true });
    fs.mkdirSync('/b', {});
    fs.writeFileSync('/a/f', bytes);
    fs.writeFileSync('/a/d/g', bytes);
    vi.setSystemTime(START + 5000);
    change(fs);
    const directories = ['/a', '/b', '/a/d', '/b/d', '/a/new', '/a/x', '/a/x/y', '/b/a', '/b/a/d'];
    const times = directories.flatMap((path) => {
      const stat = fs.statSyncOrNull(path);
      return stat?.isDirectory ? [[path, (stat.mtime as number) - START]] : [];
    });
    expect(times).toEqual(
      times.map(([path]) => [path, changed.includes(path as string) ? 5000 : 0]),
    );
    expect(times.length).toBeGreaterThan(1);
  });
});

describe('a reopened store', () => {
  function replica(initialImage: readonly ReplicaImage[], isFull = () => false) {
    const disk = new Map<string, ReplicaImage>(initialImage.map((image) => [image.path, image]));
    const refuse = () => Promise.reject(new Error('replica only'));
    const fs = new OpfsFsSync(
      root,
      { readFile: refuse, writeFile: refuse, rm: refuse },
      {
        initialImage,
        replica: {
          assertWritable: () => {},
          commit: async (_operations: unknown, records: readonly ReplicaRecord[]) => {
            if (isFull()) throw new DOMException('full', 'QuotaExceededError');
            for (const record of records) {
              if (record.kind !== 'delete') disk.set(record.path, record);
              else
                for (const path of [...disk.keys()])
                  if (path === record.path || path.startsWith(`${record.path}/`)) disk.delete(path);
            }
            return { base: false };
          },
          closeAfter: () => {},
        },
      },
    );
    return { fs, images: () => [...disk.values()] };
  }

  it.each([
    ['created', (fs: FsSync) => fs.writeFileSync('/a/d/new', bytes), '/a/d'],
    ['removed', (fs: FsSync) => fs.rmSync('/a/d/f', {}), '/a/d'],
    ['moved out', (fs: FsSync) => fs.renameSync('/a/d/f', '/f'), '/a/d'],
  ] as const)('keeps the time an entry was %s', async (_what, change, directory) => {
    const first = replica([]);
    first.fs.mkdirSync('/a/d', { recursive: true });
    first.fs.writeFileSync('/a/d/f', bytes);
    // Committed by a barrier: the drain runs on the realm's timers, never the faked ones (ADR-0643).
    await first.fs.flush();
    vi.setSystemTime(START + 5000);
    change(first.fs);
    await first.fs.flush();
    vi.setSystemTime(START + 90_000);
    const { fs } = replica(first.images());
    expect(fs.statSync(directory).mtime).toBe(START + 5000);
    expect(fs.statSync('/a').mtime).toBe(START);
  });

  it('a time set beside a change inside goes with it, what else is inside stays saved', async () => {
    const first = replica([]);
    first.fs.mkdirSync('/a/d', { recursive: true });
    first.fs.writeFileSync('/a/d/f', bytes);
    await first.fs.flush();
    vi.setSystemTime(START + 5000);
    first.fs.writeFileSync('/a/d/new', bytes);
    first.fs.utimes('/a/d', 1000, 2000);
    expect(first.fs.isPersistenceClean('/a/d/f')).toBe(true);
    await first.fs.flush();
    expect(replica(first.images()).fs.statSync('/a/d')).toMatchObject({ atime: 1000, mtime: 2000 });
    // Alone it is a change of its own; so it is once the batch of the change inside has started.
    first.fs.utimes('/a/d', 1000, 3000);
    await first.fs.flush();
    expect(replica(first.images()).fs.statSync('/a/d').mtime).toBe(3000);
    first.fs.writeFileSync('/a/d/new', bytes);
    const saved = first.fs.flush();
    await Promise.resolve();
    first.fs.utimes('/a/d', 1000, 4000);
    await saved;
    await first.fs.flush();
    expect(replica(first.images()).fs.statSync('/a/d').mtime).toBe(4000);
  });

  it('the async surface tells that a time beside a change inside was not saved', async () => {
    let isFull = false;
    const { fs } = replica([], () => isFull);
    fs.mkdirSync('/a/d', { recursive: true });
    await fs.flush();
    isFull = true;
    fs.writeFileSync('/a/d/new', bytes);
    await expect(fs.persistMutation(() => fs.utimes('/a/d', 1000, 2000))).rejects.toThrow('full');
  });

  it('a directory stored without a time is as new as the opening', () => {
    const { fs } = replica([
      { kind: 'dir', path: '/', atime: 0, mtime: 0, mode: 0o755 },
      { kind: 'dir', path: '/old', atime: 0, mtime: 0, mode: 0o755 },
      { kind: 'file', path: '/old/f', atime: 0, mtime: 0, mode: 0o644, bytes },
      { kind: 'dir', path: '/set', atime: 1234, mtime: 0, mode: 0o755 },
    ]);
    vi.setSystemTime(START + 5000);
    expect(fs.statSync('/old').mtime).toBe(START);
    // A file's time is always stored: 0 was asked for.
    expect(fs.statSync('/old/f').mtime).toBe(0);
    expect(fs.statSync('/set')).toMatchObject({ atime: 1234, mtime: 0 });
  });

  it('the per-file layout stores no times', async () => {
    const file = { getFile: async () => ({ size: 1 }), kind: 'file' };
    const directory = (entries: unknown[]) => ({
      kind: 'directory',
      async *[Symbol.asyncIterator]() {
        yield* entries;
      },
      getDirectoryHandle: async () => directory([]),
      getFileHandle: async () => {
        throw Object.assign(new Error(), { name: 'TypeMismatchError' });
      },
    });
    const tree = directory([
      ['d', directory([])],
      ['f', file],
    ]) as unknown as FileSystemDirectoryHandle;
    const fs = new OpfsFsSync(tree);
    const vfs = new OpfsVfs(tree);
    await fs.refreshIndex();
    vi.setSystemTime(START + 5000);
    expect([fs.statSync('/d').mtime, fs.statSync('/f').mtime]).toEqual([START, START]);
    expect((await vfs.stat('/d')).mtime).toBe(START);
  });
});
