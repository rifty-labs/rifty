import { afterEach, describe, expect, it } from 'vitest';
import { type FsSync, type OpenFile, retryReplicaFailures } from './fs-sync.ts';
import type { OpfsFsSync } from './opfs-sync.ts';
import { MemoryFsSync } from './sync-mirror.ts';
import { countMount, countWrites, setWriteCount, writeCount } from './write-count.ts';

const bytes = new Uint8Array([1]);
const store = (): FsSync => {
  const fs = new MemoryFsSync();
  fs.mkdirSync('/d', {});
  fs.writeFileSync('/f', bytes);
  countWrites(fs);
  return fs;
};

afterEach(() => setWriteCount(() => null));

/**
 * Every member of the stores an owner has, by what it does to the tree: a new one does not compile
 * until it is placed here, and a `write` until {@link writes} runs it.
 */
const STORE = {
  openFileSync: 'read',
  existsSync: 'read',
  readFileBytesSync: 'read',
  readFileRangeSync: 'read',
  syncFile: 'read',
  readdirSync: 'read',
  statSync: 'read',
  statSyncOrNull: 'read',
  lstatSync: 'read',
  lstatSyncOrNull: 'read',
  readlinkSync: 'read',
  realpathSync: 'read',
  describe: 'read',
  writeFileSync: 'write',
  writeFileRangeSync: 'write',
  mkdirSync: 'write',
  rmSync: 'write',
  renameSync: 'write',
  copyFileSync: 'write',
  cpSync: 'write',
  symlinkSync: 'write',
  chmodSync: 'write',
  utimes: 'write',
  lutimesSync: 'write',
  loadFixture: 'write',
  restoreStatSync: 'write',
  // OPFS: when bytes reach the disk; `persistMutation` runs one of the writes above.
  flush: 'read',
  fence: 'read',
  release: 'read',
  holdSaving: 'read',
  hasPendingInside: 'read',
  readBarrier: 'read',
  isPersistenceClean: 'read',
  closeAll: 'read',
  persistMutation: 'read',
  // OPFS: saves again what the tree already shows.
  [retryReplicaFailures]: 'read',
  // OPFS: takes over what another realm wrote; no product code calls them.
  preloadContent: 'read',
  refreshIndex: 'read',
  openSync: 'read',
} as const satisfies Record<keyof MemoryFsSync | keyof OpfsFsSync, 'read' | 'write'>;
const OPEN_FILE = {
  ino: 'read',
  pathSync: 'read',
  readRangeSync: 'read',
  statSync: 'read',
  syncFile: 'read',
  closeSync: 'read',
  writeRangeSync: 'write',
  truncateSync: 'write',
  utimes: 'write',
  chmodSync: 'write',
} as const satisfies Record<keyof OpenFile, 'read' | 'write'>;
type WritesOf<T> = { [K in keyof T]: T[K] extends 'write' ? K : never }[keyof T] & string;

const writes: Record<
  WritesOf<typeof STORE> | `handle ${WritesOf<typeof OPEN_FILE>}`,
  (fs: FsSync) => unknown
> = {
  writeFileSync: (fs) => fs.writeFileSync('/n', bytes),
  writeFileRangeSync: (fs) => fs.writeFileRangeSync('/f', bytes, null),
  mkdirSync: (fs) => fs.mkdirSync('/m', {}),
  rmSync: (fs) => fs.rmSync('/f', {}),
  renameSync: (fs) => fs.renameSync('/f', '/g'),
  copyFileSync: (fs) => fs.copyFileSync('/f', '/g'),
  cpSync: (fs) => fs.cpSync('/d', '/e', { recursive: true }),
  symlinkSync: (fs) => fs.symlinkSync('/f', '/l'),
  chmodSync: (fs) => fs.chmodSync('/f', 0o600),
  utimes: (fs) => fs.utimes('/f', 1, 1),
  lutimesSync: (fs) => fs.lutimesSync('/f', 1, 1),
  loadFixture: (fs) => (fs as MemoryFsSync).loadFixture({ '/n': 'n' }),
  restoreStatSync: (fs) =>
    (fs as MemoryFsSync).restoreStatSync('/f', {
      mtimeMs: 1,
      atimeMs: 1,
      ctimeMs: 1,
      birthtimeMs: 1,
    }),
  'handle writeRangeSync': (fs) => fs.openFileSync('/f').writeRangeSync(bytes, 0),
  'handle truncateSync': (fs) => fs.openFileSync('/f').truncateSync(0),
  'handle utimes': (fs) => fs.openFileSync('/f').utimes(1, 1),
  'handle chmodSync': (fs) => fs.openFileSync('/f').chmodSync(0o600),
};

describe('the count of a store', () => {
  it.each(Object.entries(writes))('moves with %s', (_name, write) => {
    const fs = store();
    const before = writeCount();
    write(fs);
    expect(writeCount()).not.toBe(before);
  });

  it('moves with a write that throws: it may have changed a part', () => {
    const fs = store();
    const before = writeCount();
    expect(() => fs.rmSync('/absent', {})).toThrow('ENOENT');
    expect(writeCount()).not.toBe(before);
  });

  it('stays with every read', () => {
    const fs = store();
    const before = writeCount();
    fs.existsSync('/f');
    fs.statSync('/f');
    fs.lstatSync('/f');
    fs.lstatSyncOrNull?.('/x');
    fs.statSyncOrNull('/x');
    fs.readdirSync('/');
    fs.readFileBytesSync('/f');
    fs.readFileRangeSync('/f', 0, 1);
    fs.realpathSync('/f');
    const file = fs.openFileSync('/f');
    file.statSync();
    file.readRangeSync(0, 1);
    file.closeSync();
    expect(writeCount()).toBe(before);
  });

  it('moves with a mount: another tree is shown, nothing is written', () => {
    store();
    const before = writeCount();
    countMount();
    expect(writeCount()).not.toBe(before);
  });
});

it('nobody counts: null', () => {
  countMount();
  expect(writeCount()).toBeNull();
});
