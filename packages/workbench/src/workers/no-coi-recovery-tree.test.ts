import { MemoryFsSync, linkView } from '@riftydev/vfs/internal';
import { describe, expect, it } from 'vitest';
import {
  applyRecoveryLinksAndModes,
  applyRecoveryTimes,
  readRecoveryTree,
} from './no-coi-recovery-tree.ts';

const enc = new TextEncoder();

describe('no-COI toolchain recovery tree (ADR-0596)', () => {
  it('records links unfollowed and non-default modes; a restore recreates both', () => {
    const store = new MemoryFsSync();
    store.mkdirSync('/p/node_modules/x', { recursive: true });
    store.writeFileSync('/p/node_modules/x/cli.js', enc.encode('cli'), 0o755);
    store.mkdirSync('/p/node_modules/.pnpm/y@1/node_modules/y', { recursive: true });
    store.writeFileSync('/p/node_modules/.pnpm/y@1/node_modules/y/i.js', enc.encode('y'));
    store.mkdirSync('/p/node_modules/.bin', {});
    store.symlinkSync('../x/cli.js', '/p/node_modules/.bin/x');
    store.symlinkSync('.pnpm/y@1/node_modules/y', '/p/node_modules/y');
    store.symlinkSync('/p', '/p/node_modules/loop');
    store.mkdirSync('/p/private', { mode: 0o700 });
    // The realm's view, as `syncMirror()` hands it out.
    const fs = linkView(store);
    const tree = readRecoveryTree(fs, (path) => fs.readFileBytesSync(path));
    expect(tree.links).toEqual([
      { path: '/p/node_modules/.bin/x', target: '../x/cli.js' },
      { path: '/p/node_modules/loop', target: '/p' },
      { path: '/p/node_modules/y', target: '.pnpm/y@1/node_modules/y' },
    ]);
    // `.bin/x` is not copied as cli.js bytes; the pnpm dir link is not an EISDIR read.
    expect(tree.files.map((file) => file.path)).toEqual([
      '/p/node_modules/.pnpm/y@1/node_modules/y/i.js',
      '/p/node_modules/x/cli.js',
    ]);
    expect(tree.modes).toEqual({ '/p/node_modules/x/cli.js': 0o755, '/p/private': 0o700 });

    const restored = linkView(new MemoryFsSync());
    for (const dir of tree.directories) restored.mkdirSync(dir, { recursive: true });
    for (const file of tree.files) restored.writeFileSync(file.path, file.data);
    applyRecoveryLinksAndModes(restored, tree);
    applyRecoveryTimes(restored, Object.entries(tree.times));
    expect(readRecoveryTree(restored, (path) => restored.readFileBytesSync(path))).toEqual(tree);
    expect(restored.readFileBytesSync('/p/node_modules/.bin/x')).toEqual(enc.encode('cli'));
  });

  // `tsc -b` and `make` compare them: a replaced Worker is not a rebuilt project.
  it('keeps the times of files, directories and links', () => {
    const fs = linkView(new MemoryFsSync());
    fs.mkdirSync('/p/src', { recursive: true });
    fs.writeFileSync('/p/src/a.ts', enc.encode('a'));
    fs.writeFileSync('/p/.tsbuildinfo', enc.encode('{}'));
    fs.symlinkSync('src/a.ts', '/p/link.ts');
    fs.utimes('/p/src/a.ts', 1_000, 2_000);
    fs.utimes('/p/.tsbuildinfo', 3_000, 4_000);
    fs.lutimesSync('/p/link.ts', 5_000, 6_000);
    fs.utimes('/p/src', 7_000, 8_000);
    fs.utimes('/p', 9_000, 10_000);
    const tree = readRecoveryTree(fs, (path) => fs.readFileBytesSync(path));

    const restored = linkView(new MemoryFsSync());
    for (const dir of tree.directories) restored.mkdirSync(dir, { recursive: true });
    for (const file of tree.files) restored.writeFileSync(file.path, file.data);
    applyRecoveryLinksAndModes(restored, tree);
    applyRecoveryTimes(restored, Object.entries(tree.times));
    const times = (path: string) => {
      const { atime, mtime } = restored.lstatSync(path);
      return [atime, mtime];
    };
    expect({
      a: times('/p/src/a.ts'),
      info: times('/p/.tsbuildinfo'),
      link: times('/p/link.ts'),
      src: times('/p/src'),
      p: times('/p'),
    }).toEqual({
      a: [1_000, 2_000],
      info: [3_000, 4_000],
      link: [5_000, 6_000],
      src: [7_000, 8_000],
      p: [9_000, 10_000],
    });
  });
});
