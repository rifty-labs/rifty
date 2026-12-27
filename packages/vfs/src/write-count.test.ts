import { afterEach, describe, expect, it } from 'vitest';
import type { FsSync } from './fs-sync.ts';
import { MemoryFsSync } from './sync-mirror.ts';
import { countWrites, setWriteCount, writeCount } from './write-count.ts';

const bytes = new Uint8Array([1]);
const store = (): FsSync => {
  const fs = new MemoryFsSync();
  fs.mkdirSync('/d', {});
  fs.writeFileSync('/f', bytes);
  countWrites(fs);
  return fs;
};

afterEach(() => setWriteCount(() => null));

const writes: Record<string, (fs: FsSync) => unknown> = {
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

  it('is asked for every call of the store that is no read', () => {
    const reads =
      /^(?:constructor|exists|stat|lstat|readdir|readFile|readlink|realpath|openFile|syncFile|describe)/;
    const names = Object.getOwnPropertyNames(MemoryFsSync.prototype).filter((n) => !reads.test(n));
    expect(names.sort()).toEqual(
      Object.keys(writes)
        .filter((n) => !n.includes(' '))
        .sort(),
    );
  });
});

it('nobody counts: null', () => {
  expect(writeCount()).toBeNull();
});
