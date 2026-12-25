/**
 * The link view's own calls that `node:fs` does not reach (it has its own walk for `mkdir -p` and
 * `cp`): the async view, the sync-RPC `fs.mkdir`/`fs.cp`, Workbench mounts. Answers: Linux (Node 24
 * `fs.mkdirSync`, GNU `cp -R`).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { VfsError } from './errors.ts';
import { socketTarget } from './socket-file.ts';
import {
  asyncVfs,
  createMemoryFs,
  resetSyncMirror,
  setSyncMirror,
  syncMirror,
} from './sync-mirror.ts';

const text = (s: string) => new TextEncoder().encode(s);
const code = (call: () => unknown): string | undefined => {
  try {
    call();
    return undefined;
  } catch (error) {
    return error instanceof VfsError ? error.code : String(error);
  }
};

describe('LinkResolvingFsSync / LinkResolvingVfs', () => {
  beforeEach(() => {
    const { vfs, fsSync } = createMemoryFs();
    setSyncMirror(fsSync, { async: vfs });
    const fs = syncMirror();
    fs.mkdirSync('/p/real', { recursive: true });
    fs.symlinkSync('ghost', '/p/dang');
    fs.symlinkSync('nowhere/x', '/p/deep');
  });
  afterEach(() => resetSyncMirror());

  it('mkdir -p through a dangling link is ENOENT; its target is never made', async () => {
    const fs = syncMirror();
    expect(code(() => fs.mkdirSync('/p/dang/x/y', { recursive: true }))).toBe('ENOENT');
    expect(code(() => fs.mkdirSync('/p/dang', { recursive: true }))).toBe('ENOENT');
    expect(code(() => fs.mkdirSync('/p/deep/x', { recursive: true }))).toBe('ENOENT');
    await expect(asyncVfs()?.mkdir('/p/dang/z', { recursive: true })).rejects.toMatchObject({
      code: 'ENOENT',
    });
    expect(fs.existsSync('/p/ghost')).toBe(false);
    expect(fs.existsSync('/p/nowhere')).toBe(false);
  });

  it('cp -R into a tree holding a link writes through it, as a copy onto a link does', () => {
    const fs = syncMirror();
    fs.mkdirSync('/p/src/sub', { recursive: true });
    fs.writeFileSync('/p/src/f', text('NEW'));
    fs.writeFileSync('/p/src/sub/g', text('G'));
    fs.mkdirSync('/p/dst', { recursive: true });
    fs.writeFileSync('/p/real/t', text('OLD'));
    fs.symlinkSync('/p/real/t', '/p/dst/f');
    fs.symlinkSync('/p/real', '/p/dst/sub');
    fs.cpSync('/p/src', '/p/dst', { recursive: true });
    expect(fs.lstatSync('/p/dst/f').isSymbolicLink).toBe(true);
    expect(new TextDecoder().decode(fs.readFileBytesSync('/p/real/t'))).toBe('NEW');
    expect(new TextDecoder().decode(fs.readFileBytesSync('/p/real/g'))).toBe('G');
  });
});

describe('a path socket (ADR-0660)', () => {
  beforeEach(() => {
    const { vfs, fsSync } = createMemoryFs();
    setSyncMirror(fsSync, { async: vfs });
    const fs = syncMirror();
    fs.mkdirSync('/p', {});
    fs.symlinkSync(socketTarget('realm.1', 0o755), '/p/s');
    fs.symlinkSync('s', '/p/link');
  });
  afterEach(() => resetSyncMirror());

  it('is there, itself or through a link, and is neither file nor link', async () => {
    const fs = syncMirror();
    const socket = { isFile: false, isDirectory: false, isSymbolicLink: false, socket: 'realm.1' };
    for (const stat of [fs.statSync('/p/s'), fs.lstatSync('/p/s'), fs.statSync('/p/link')])
      expect(stat).toMatchObject({ ...socket, mode: 0o755, size: 0 });
    expect(fs.statSyncOrNull('/p/link')?.socket).toBe('realm.1');
    expect(fs.lstatSync('/p/link')).toMatchObject({ isSymbolicLink: true });
    expect([fs.existsSync('/p/s'), await asyncVfs()?.exists('/p/link')]).toEqual([true, true]);
    expect(await asyncVfs()?.stat('/p/s')).toMatchObject({ isFile: false, mode: 0o755 });
    expect(fs.realpathSync('/p/link')).toBe('/p/s');
  });

  it('gives no bytes and takes none', async () => {
    const fs = syncMirror();
    for (const path of ['/p/s', '/p/link']) {
      expect(code(() => fs.readFileBytesSync(path))).toBe('ENXIO');
      expect(code(() => fs.writeFileSync(path, text('x')))).toBe('ENXIO');
      expect(code(() => fs.copyFileSync(path, '/p/copy'))).toBe('ENXIO');
      expect(code(() => fs.statSync(`${path}/x`))).toBe('ENOTDIR');
      expect(code(() => fs.readdirSync(path))).toBe('ENOTDIR');
    }
    await expect(asyncVfs()?.readFile('/p/s')).rejects.toMatchObject({ code: 'ENXIO' });
    expect(fs.readdirSync('/p').map(({ name }) => name)).toEqual(['s', 'link'].sort());
  });

  it('keeps its socket under a new mode and a new name; a second bind is refused', () => {
    const fs = syncMirror();
    fs.chmodSync('/p/link', 0o600);
    expect(fs.statSync('/p/s')).toMatchObject({ mode: 0o600, socket: 'realm.1' });
    fs.utimes('/p/s', 1000, 2000);
    expect(fs.statSync('/p/s').mtime).toBe(2000);
    expect(code(() => fs.symlinkSync(socketTarget('realm.2', 0o755), '/p/s'))).toBe('EEXIST');
    fs.renameSync('/p/s', '/p/moved');
    expect(fs.statSync('/p/moved').socket).toBe('realm.1');
    fs.rmSync('/p/moved', {});
    expect(fs.existsSync('/p/moved')).toBe(false);
  });
});
