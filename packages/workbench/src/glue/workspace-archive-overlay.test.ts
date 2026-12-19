/**
 * Snapshot overlay outcomes (the link view over a memory store, as a realm installs it) and its
 * entry progress (ADR-0486 §4): native counts, the final one delivered, none past a failed write.
 */
import { type FsSync, VfsError } from '@riftydev/vfs';
import { LinkResolvingFsSync, MemoryFsSync } from '@riftydev/vfs/internal';
import { describe, expect, it } from 'vitest';
import { SnapshotApplicationConflictError } from '../workbench/errors.ts';
import { prepareWorkspaceArchiveOverlay } from './workspace-archive-overlay.ts';
import type { DecodedWorkspaceArchive } from './workspace-archive.ts';

const enc = new TextEncoder();
const dec = new TextDecoder();

function view(): LinkResolvingFsSync {
  const fs = new LinkResolvingFsSync(new MemoryFsSync());
  fs.mkdirSync('/p', { recursive: true });
  return fs;
}

function put(fs: FsSync, path: string, text: string): void {
  fs.mkdirSync(path.slice(0, path.lastIndexOf('/')), { recursive: true });
  fs.writeFileSync(path, enc.encode(text));
}

/** `count` packages of two files each under `/p/node_modules`, plus a link. */
function snapshot(count = 2): DecodedWorkspaceArchive {
  const files = [];
  const directories = [{ target: '/p/node_modules' }];
  for (let index = 0; index < count; index++) {
    directories.push({ target: `/p/node_modules/m${index}` });
    files.push(
      { target: `/p/node_modules/m${index}/index.js`, content: enc.encode(`m${index}`) },
      { target: `/p/node_modules/m${index}/lib/x.js`, content: enc.encode('x') },
    );
  }
  return {
    root: '/p',
    files,
    directories,
    links: [{ target: '/p/node_modules/.bin/m0', link: '../m0/index.js' }],
  };
}

function conflictOf(run: () => unknown): readonly string[] {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(SnapshotApplicationConflictError);
    return (error as SnapshotApplicationConflictError).conflictingPaths;
  }
  throw new Error('no conflict');
}

const read = (fs: FsSync, path: string) => dec.decode(fs.readFileBytesSync(path));

describe('workspace archive overlay outcomes', () => {
  it('an existing file, directory or link at a target is a typed snapshot conflict; nothing is written', () => {
    const fs = view();
    put(fs, '/p/node_modules/m0/index.js', 'mine');
    put(fs, '/p/node_modules/m1/index.js/keep', 'k');
    fs.mkdirSync('/p/node_modules/.bin', { recursive: true });
    fs.symlinkSync('../elsewhere', '/p/node_modules/.bin/m0');
    expect(
      conflictOf(() => prepareWorkspaceArchiveOverlay(fs, snapshot(), { conflict: 'error' })),
    ).toEqual(
      expect.arrayContaining([
        '/node_modules/m0/index.js',
        '/node_modules/m1/index.js',
        '/node_modules/.bin/m0',
      ]),
    );
    expect(read(fs, '/p/node_modules/m0/index.js')).toBe('mine');
    expect(fs.existsSync('/p/node_modules/m0/lib')).toBe(false);
  });

  it('same bytes at a target are no conflict and no write', () => {
    const fs = view();
    put(fs, '/p/node_modules/m0/index.js', 'm0');
    // An old mtime: a rewrite would move it to now.
    fs.utimes('/p/node_modules/m0/index.js', 1000, 1000);
    const counts: [number, number][] = [];
    const overlay = prepareWorkspaceArchiveOverlay(fs, snapshot(), {
      conflict: 'error',
      onProgress: (written, total) => counts.push([written, total]),
    });
    expect(overlay.intents).not.toContainEqual(
      expect.objectContaining({ path: '/p/node_modules/m0/index.js' }),
    );
    overlay.apply();
    expect(fs.lstatSync('/p/node_modules/m0/index.js').mtime).toBe(1000);
    // m0/lib, m0/lib/x.js, m1, m1/index.js, m1/lib, m1/lib/x.js, .bin, .bin/m0
    expect(counts.at(-1)).toEqual([8, 8]);
  });

  it('force replaces conflicts and keeps every untargeted entry', () => {
    const fs = view();
    put(fs, '/p/node_modules/m0/index.js', 'mine');
    put(fs, '/p/node_modules/m0/own.js', 'own');
    put(fs, '/p/node_modules/other/index.js', 'other');
    put(fs, '/p/src/main.ts', 'main');
    prepareWorkspaceArchiveOverlay(fs, snapshot(), { conflict: 'overwrite' }).apply();
    expect(read(fs, '/p/node_modules/m0/index.js')).toBe('m0');
    expect(read(fs, '/p/node_modules/m0/own.js')).toBe('own');
    expect(read(fs, '/p/node_modules/other/index.js')).toBe('other');
    expect(read(fs, '/p/src/main.ts')).toBe('main');
    expect(fs.readlinkSync('/p/node_modules/.bin/m0')).toBe('../m0/index.js');
  });

  it('a target directory that is a link to a directory: a conflict; force replaces the link, never writes through it', () => {
    const fs = view();
    put(fs, '/real/m0/index.js', 'real');
    fs.mkdirSync('/p/node_modules', { recursive: true });
    fs.symlinkSync('/real/m0', '/p/node_modules/m0');
    expect(
      conflictOf(() => prepareWorkspaceArchiveOverlay(fs, snapshot(), { conflict: 'error' })),
    ).toEqual(['/node_modules/m0']);
    prepareWorkspaceArchiveOverlay(fs, snapshot(), { conflict: 'overwrite' }).apply();
    expect(fs.lstatSync('/p/node_modules/m0').isSymbolicLink).toBe(false);
    expect(read(fs, '/p/node_modules/m0/index.js')).toBe('m0');
    expect(read(fs, '/real/m0/index.js')).toBe('real');
    expect(fs.existsSync('/real/m0/lib')).toBe(false);
  });

  it('an existing directory reached through a linked root is inspected and written there', () => {
    const fs = new LinkResolvingFsSync(new MemoryFsSync());
    put(fs, '/real/p/node_modules/m0/index.js', 'm0');
    put(fs, '/real/p/node_modules/m1/index.js', 'mine');
    fs.symlinkSync('/real/p', '/p');
    expect(
      conflictOf(() => prepareWorkspaceArchiveOverlay(fs, snapshot(), { conflict: 'error' })),
    ).toEqual(['/node_modules/m1/index.js']);
    prepareWorkspaceArchiveOverlay(fs, snapshot(), { conflict: 'overwrite' }).apply();
    expect(read(fs, '/real/p/node_modules/m1/index.js')).toBe('m1');
    expect(read(fs, '/real/p/node_modules/m0/lib/x.js')).toBe('x');
    expect(fs.lstatSync('/p').isSymbolicLink).toBe(true);
  });

  it('an entry whose parent is a file: the file is the conflict; force makes it a directory', () => {
    const fs = view();
    put(fs, '/p/node_modules/m0', 'a file');
    expect(
      conflictOf(() => prepareWorkspaceArchiveOverlay(fs, snapshot(), { conflict: 'error' })),
    ).toEqual(['/node_modules/m0']);
    prepareWorkspaceArchiveOverlay(fs, snapshot(), { conflict: 'overwrite' }).apply();
    expect(read(fs, '/p/node_modules/m0/index.js')).toBe('m0');
    expect(read(fs, '/p/node_modules/m0/lib/x.js')).toBe('x');
  });

  it('an empty tree is applied with no lstat miss per entry', () => {
    const misses = (count: number) => {
      const fs = view();
      let missed = 0;
      const lstatSync = fs.lstatSync.bind(fs);
      fs.lstatSync = (path) => {
        try {
          return lstatSync(path);
        } catch (error) {
          if (error instanceof VfsError) missed++;
          throw error;
        }
      };
      prepareWorkspaceArchiveOverlay(fs, snapshot(count), { conflict: 'error' }).apply();
      expect(read(fs, `/p/node_modules/m${count - 1}/lib/x.js`)).toBe('x');
      return missed;
    };
    expect(misses(200)).toBe(misses(1));
  });
});

describe('workspace archive overlay entry progress (ADR-0486 §4)', () => {
  /** A realm's view counting the entries it really made; `other` = another realm on the store. */
  function counted() {
    const store = new MemoryFsSync();
    const fs = new LinkResolvingFsSync(store);
    fs.mkdirSync('/p', { recursive: true });
    const made = { count: 0 };
    for (const method of ['mkdirSync', 'writeFileSync', 'symlinkSync'] as const) {
      const real = fs[method].bind(fs) as (...args: unknown[]) => void;
      Object.assign(fs, {
        [method]: (...args: unknown[]) => {
          real(...args);
          made.count++;
        },
      });
    }
    return { fs, other: new LinkResolvingFsSync(store), made };
  }
  // node_modules, .bin, per package its dir, lib and two files, the link.
  const entries = (packages: number) => 3 + packages * 4;

  it('counts are native, at most one per 1% plus the first, and the final one arrives', () => {
    const { fs, made } = counted();
    const counts: [number, number, number][] = [];
    prepareWorkspaceArchiveOverlay(fs, snapshot(250), {
      conflict: 'error',
      onProgress: (written, total) => counts.push([written, total, made.count]),
    }).apply();
    const total = entries(250);
    expect(counts[0]).toEqual([0, total, 0]);
    expect(counts.at(-1)).toEqual([total, total, total]);
    for (const [written, , real] of counts) expect(written).toBe(real);
    expect(counts.length).toBeLessThanOrEqual(102);
    expect(counts.length).toBeGreaterThan(90);
  });

  it('the final count arrives when it is no 1% step', () => {
    const total = entries(300);
    expect(total % Math.ceil(total / 100)).not.toBe(0);
    const { fs } = counted();
    const counts: number[] = [];
    prepareWorkspaceArchiveOverlay(fs, snapshot(300), {
      conflict: 'error',
      onProgress: (written) => counts.push(written),
    }).apply();
    expect(counts.at(-1)).toBe(total);
  });

  it('a write failing mid-way: no count past what was written, no final count', () => {
    const { fs, other, made } = counted();
    const counts: [number, number][] = [];
    let broke = false;
    const overlay = prepareWorkspaceArchiveOverlay(fs, snapshot(250), {
      conflict: 'error',
      onProgress: (written, total) => {
        counts.push([written, made.count]);
        // Another realm turns a made directory into a file: the write under it fails.
        if (!broke && written > total / 2) {
          broke = true;
          other.rmSync('/p/node_modules/m249', { recursive: true, force: true });
          other.writeFileSync('/p/node_modules/m249', enc.encode('file'));
        }
      },
    });
    expect(() => overlay.apply()).toThrow(VfsError);
    expect(broke).toBe(true);
    for (const [written, real] of counts) expect(written).toBe(real);
    expect(counts.at(-1)?.[0]).toBeLessThanOrEqual(made.count);
    expect(made.count).toBeLessThan(entries(250));
  });
});
