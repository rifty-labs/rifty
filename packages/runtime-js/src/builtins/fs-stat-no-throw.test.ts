import * as nodeFs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  LayeredFsSync,
  installMemoryFs,
  resetSyncMirror,
  setSyncMirror,
} from '@riftydev/vfs/internal';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Buffer } from './buffer.ts';
import { lstatSync, mkdirSync, statSync, symlinkSync, writeFileSync } from './fs.ts';

function observe(run: () => unknown): string {
  try {
    const res = run() as
      | undefined
      | {
          isSymbolicLink(): boolean;
          isDirectory(): boolean;
          isFile(): boolean;
          size: number | bigint;
        };
    if (res === undefined) return 'undefined';
    const kind = res.isSymbolicLink() ? 'symlink' : res.isDirectory() ? 'dir' : 'file';
    return `${kind}:${typeof res.size}`;
  } catch (err) {
    const e = err as { code?: string; syscall?: string };
    return `THROW:${e.code ?? ''}:${e.syscall ?? ''}`;
  }
}

/**
 * Count Error objects whose `code` or `name` is written on `Error.prototype` (catches both
 * `VfsError` and `fsError` without mocking any rifty package).
 */
function countErrorMutations(run: () => void): number {
  let count = 0;
  const origCode = Object.getOwnPropertyDescriptor(Error.prototype, 'code');
  const origName = Object.getOwnPropertyDescriptor(Error.prototype, 'name');
  for (const key of ['code', 'name'] as const) {
    Object.defineProperty(Error.prototype, key, {
      configurable: true,
      get() {
        return key === 'name' ? 'Error' : undefined;
      },
      set(v) {
        count++;
        Object.defineProperty(this, key, {
          value: v,
          writable: true,
          enumerable: key === 'code',
          configurable: true,
        });
      },
    });
  }
  try {
    run();
  } finally {
    if (origCode) Object.defineProperty(Error.prototype, 'code', origCode);
    else Reflect.deleteProperty(Error.prototype, 'code');
    if (origName) Object.defineProperty(Error.prototype, 'name', origName);
    else Reflect.deleteProperty(Error.prototype, 'name');
  }
  return count;
}

describe('fs.statSync / fs.lstatSync with { throwIfNoEntry: false } — Node parity & 0 Error allocations', () => {
  let realDir: string;

  beforeEach(() => {
    installMemoryFs();
    realDir = nodeFs.mkdtempSync(join(tmpdir(), 'rifty-stat-nothrow-'));

    // Mirror identical fixture tree in real OS and rifty VFS
    mkdirSync('/fixture/sub', { recursive: true });
    writeFileSync('/fixture/file.txt', 'hello');
    symlinkSync('file.txt', '/fixture/link-file');
    symlinkSync('sub', '/fixture/link-dir');
    symlinkSync('missing', '/fixture/dangling');
    symlinkSync('loop-b', '/fixture/loop-a');
    symlinkSync('loop-a', '/fixture/loop-b');

    nodeFs.mkdirSync(join(realDir, 'sub'), { recursive: true });
    nodeFs.writeFileSync(join(realDir, 'file.txt'), 'hello');
    nodeFs.symlinkSync('file.txt', join(realDir, 'link-file'));
    nodeFs.symlinkSync('sub', join(realDir, 'link-dir'));
    nodeFs.symlinkSync('missing', join(realDir, 'dangling'));
    nodeFs.symlinkSync('loop-b', join(realDir, 'loop-a'));
    nodeFs.symlinkSync('loop-a', join(realDir, 'loop-b'));
  });

  afterEach(() => {
    resetSyncMirror();
    nodeFs.rmSync(realDir, { recursive: true, force: true });
  });

  const pathCases: readonly [string, (root: string) => unknown][] = [
    ['missing', (r) => `${r}/nope`],
    ['missing-parent', (r) => `${r}/nope/child`],
    ['empty-string', () => ''],
    ['empty-buffer', () => Buffer.from('')],
    ['file-as-parent', (r) => `${r}/file.txt/child`],
    ['file-slashed', (r) => `${r}/file.txt/`],
    ['file-as-parent-slashed', (r) => `${r}/file.txt/child/`],
    ['file-dot', (r) => `${r}/file.txt/.`],
    ['file-dotdot', (r) => `${r}/file.txt/../x`],
    ['missing-slashed', (r) => `${r}/nope/`],
    ['missing-dot', (r) => `${r}/nope/.`],
    ['missing-dotdot', (r) => `${r}/nope/../x`],
    ['dir-slashed', (r) => `${r}/sub/`],
    ['link-file', (r) => `${r}/link-file`],
    ['link-file-slashed', (r) => `${r}/link-file/`],
    ['link-dir', (r) => `${r}/link-dir`],
    ['link-dir-slashed', (r) => `${r}/link-dir/`],
    ['dangling', (r) => `${r}/dangling`],
    ['dangling-slashed', (r) => `${r}/dangling/`],
    ['dangling-child', (r) => `${r}/dangling/child`],
    ['loop', (r) => `${r}/loop-a`],
    ['loop-slashed', (r) => `${r}/loop-a/`],
    ['loop-child', (r) => `${r}/loop-a/child`],
    ['null-byte', (r) => `${r}/a\0b`],
    ['invalid-type', () => 123],
  ];

  it.each(pathCases)('matches real Node for %s (statSync & lstatSync)', (_label, makePath) => {
    const riftyRaw = makePath('/fixture');
    const nodePath = makePath(realDir) as nodeFs.PathLike;
    // Empty Buffer needs real Node Buffer for nodeFs
    const realArg = riftyRaw instanceof Uint8Array ? globalThis.Buffer.from(riftyRaw) : nodePath;
    const riftyPath = riftyRaw as string;

    expect(observe(() => statSync(riftyPath, { throwIfNoEntry: false }))).toBe(
      observe(() => nodeFs.statSync(realArg, { throwIfNoEntry: false })),
    );
    expect(observe(() => lstatSync(riftyPath, { throwIfNoEntry: false }))).toBe(
      observe(() => nodeFs.lstatSync(realArg, { throwIfNoEntry: false })),
    );
  });

  it('honors bigint: true on hits and returns undefined on misses', () => {
    const st = statSync('/fixture/file.txt', { throwIfNoEntry: false, bigint: true });
    expect(st?.size).toBe(5n);
    const ls = lstatSync('/fixture/dangling', { throwIfNoEntry: false, bigint: true });
    expect(ls?.isSymbolicLink()).toBe(true);
    expect(typeof ls?.size).toBe('bigint');
    expect(statSync('/fixture/nope', { throwIfNoEntry: false, bigint: true })).toBeUndefined();
    expect(lstatSync('/fixture/nope', { throwIfNoEntry: false, bigint: true })).toBeUndefined();
  });

  it('constructs 0 Error objects on missing paths in MemoryFsSync and LayeredFsSync', () => {
    // Prove the probe is live: throwing statSync constructs Error objects with `.code`
    const throwingCount = countErrorMutations(() => {
      try {
        statSync('/fixture/nope');
      } catch {
        // expected
      }
    });
    expect(throwingCount).toBeGreaterThanOrEqual(2);

    // Non-throwing misses must construct 0 Error objects
    const memoryMissErrors = countErrorMutations(() => {
      for (let i = 0; i < 50; i++) {
        expect(statSync('/fixture/nope', { throwIfNoEntry: false })).toBeUndefined();
        expect(statSync('/fixture/nope/deep/file.js', { throwIfNoEntry: false })).toBeUndefined();
        expect(statSync('/fixture/file.txt/child', { throwIfNoEntry: false })).toBeUndefined();
        expect(statSync('/fixture/file.txt/', { throwIfNoEntry: false })).toBeUndefined();
        expect(statSync('', { throwIfNoEntry: false })).toBeUndefined();
        expect(lstatSync('/fixture/nope', { throwIfNoEntry: false })).toBeUndefined();
        expect(lstatSync('/fixture/nope/deep/file.js', { throwIfNoEntry: false })).toBeUndefined();
        expect(lstatSync('/fixture/nope/', { throwIfNoEntry: false })).toBeUndefined();
        expect(lstatSync('', { throwIfNoEntry: false })).toBeUndefined();
      }
    });
    expect(memoryMissErrors).toBe(0);

    // Same 0-Error guarantee over LayeredFsSync (untouched lazy template tree)
    const now = 1_700_000_000_000;
    const empty = new Uint8Array(0);
    const layered = new LayeredFsSync({
      get: (p) =>
        p === '/' || p === '/tpl'
          ? {
              dir: true,
              bytes: empty,
              mode: 0o755,
              mtimeMs: now,
              atimeMs: now,
              ctimeMs: now,
              birthtimeMs: now,
            }
          : undefined,
      children: (p) => (p === '/' ? ['tpl'] : []),
    });
    setSyncMirror(layered);
    const layeredMissErrors = countErrorMutations(() => {
      for (let i = 0; i < 50; i++) {
        expect(statSync('/tpl/missing.js', { throwIfNoEntry: false })).toBeUndefined();
        expect(lstatSync('/tpl/missing.js', { throwIfNoEntry: false })).toBeUndefined();
        expect(statSync('/tpl', { throwIfNoEntry: false })?.isDirectory()).toBe(true);
      }
    });
    expect(layeredMissErrors).toBe(0);
  });
});
