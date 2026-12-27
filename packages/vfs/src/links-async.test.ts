/**
 * The realm's async view walks links as its sync view does (ADR-0596): the store names the link,
 * only that link is replaced, `..` after a link is physical, a final link is followed only where
 * the call follows it. Answers: Linux (Node 24 `fs`, probed 2026-12-09).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  asyncVfs,
  createMemoryFs,
  resetSyncMirror,
  setSyncMirror,
  syncMirror,
} from './sync-mirror.ts';

describe('LinkResolvingVfs', () => {
  beforeEach(() => {
    const { vfs, fsSync } = createMemoryFs();
    setSyncMirror(fsSync, { async: vfs });
    const fs = syncMirror();
    fs.mkdirSync('/p/real/sub', { recursive: true });
    fs.writeFileSync('/p/x', new TextEncoder().encode('TOP'));
    fs.writeFileSync('/p/real/x', new TextEncoder().encode('REAL'));
    fs.writeFileSync('/p/real/sub/f', new TextEncoder().encode('F'));
    fs.symlinkSync('real/sub', '/p/ln');
    fs.symlinkSync('f', '/p/real/sub/fl');
  });
  afterEach(() => resetSyncMirror());
  const vfs = () => asyncVfs() ?? expect.unreachable('async view');

  it('takes `..` after a link physically (read, stream)', async () => {
    expect(await vfs().readFileText('/p/ln/../x')).toBe('REAL');
    const chunks = await new Response(await vfs().openReadable('/p/ln/../x')).text();
    expect(chunks).toBe('REAL');
  });

  it('rm of a link reached through a link removes the link, never its target', async () => {
    await vfs().rm('/p/ln/fl');
    expect(syncMirror().existsSync('/p/real/sub/f')).toBe(true);
    expect(() => syncMirror().lstatSync('/p/real/sub/fl')).toThrow(/ENOENT/);
  });

  it('mkdir -p through a link creates under the target', async () => {
    await vfs().mkdir('/p/ln/a/b', { recursive: true });
    expect(syncMirror().statSync('/p/real/sub/a/b').isDirectory).toBe(true);
  });

  it('follows a final link where the call does (read, chmod)', async () => {
    expect(await vfs().readFileText('/p/ln/fl')).toBe('F');
    await vfs().chmod('/p/ln/fl', 0o600);
    expect((syncMirror().statSync('/p/real/sub/f').mode ?? 0) & 0o777).toBe(0o600);
  });

  it('answers `exists` false through a loop, as `existsSync` (Node: `fs.existsSync` false)', async () => {
    syncMirror().symlinkSync('b', '/p/a');
    syncMirror().symlinkSync('a', '/p/b');
    expect(await vfs().exists('/p/a')).toBe(false);
    expect(await vfs().exists('/p/a/x')).toBe(false);
    expect(syncMirror().existsSync('/p/a')).toBe(false);
  });
});

it('creates and reads the last link, walking its parents as node:fs does', async () => {
  const host = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const root = await host.mkdtemp(`${tmpdir()}/async-link-`);
  const { vfs: store, fsSync } = createMemoryFs();
  setSyncMirror(fsSync, { async: store });
  const vfs = asyncVfs() ?? expect.unreachable();
  const probe = async (fs: Pick<typeof vfs, 'symlink' | 'readlink'>, dir: string) => {
    const answer = async (operation: Promise<unknown>) =>
      operation.catch((error: NodeJS.ErrnoException) => error.code);
    await fs.symlink('real/sub', `${dir}/alias`);
    await fs.symlink('./sub/../cli', `${dir}/alias/../bin`);
    await fs.symlink('../missing', `${dir}/alias/broken`);
    await fs.symlink('cycle', `${dir}/cycle`);
    return [
      await fs.readlink(`${dir}/real/bin`),
      await fs.readlink(`${dir}/alias/../bin`),
      await fs.readlink(`${dir}/alias/broken`),
      await fs.readlink(`${dir}/cycle`),
      await answer(fs.symlink('x', `${dir}/alias/broken`)),
      await answer(fs.symlink('x', `${dir}/alias`)),
      await answer(fs.symlink('x', `${dir}/missing/bin`)),
      await answer(fs.symlink('x', `${dir}/cycle/bin`)),
      await answer(fs.readlink(`${dir}/cycle/bin`)),
      await answer(fs.readlink(`${dir}/missing`)),
      await answer(fs.readlink(`${dir}/real/cli`)),
      await answer(fs.readlink(`${dir}/real/cli/bin`)),
      await answer(fs.symlink('', `${dir}/empty`)),
      await answer(fs.symlink('x\0y', `${dir}/nul`)),
    ];
  };
  try {
    await host.mkdir(`${root}/real/sub`, { recursive: true });
    await host.writeFile(`${root}/real/cli`, 'cli');
    await vfs.mkdir('/p/real/sub', { recursive: true });
    await vfs.writeFile('/p/real/cli', 'cli');
    const expected = await probe(host, root);
    expect(await probe(vfs, '/p')).toEqual(expected);
    expect(fsSync.lstatSync('/p/real/bin').isSymbolicLink).toBe(true);
    expect(await vfs.readFileText('/p/real/bin')).toBe('cli');
    expect(await vfs.exists('/p/alias/broken')).toBe(false);
    await expect(store.readlink('/p/alias/broken')).rejects.toMatchObject({ code: 'ELINK' });
    await expect(store.symlink('x', '/p/alias/b')).rejects.toMatchObject({ code: 'ELINK' });
    await vfs.rm('/p/alias/../bin');
    expect(await vfs.readFileText('/p/real/cli')).toBe('cli');
    await expect(vfs.readlink('/p/real/bin')).rejects.toMatchObject({ code: 'ENOENT' });
  } finally {
    resetSyncMirror();
    await host.rm(root, { recursive: true });
  }
});

it('rejects a relative link path before walking .. (ADR-0199)', async () => {
  const { vfs, fsSync } = createMemoryFs();
  setSyncMirror(fsSync, { async: vfs });
  try {
    const fs = asyncVfs() ?? expect.unreachable();
    await fs.mkdir('/d');
    await fs.symlink('first', '/a');
    const both = await Promise.allSettled([fs.readlink('d/../a'), fs.symlink('second', 'd/../b')]);
    const refusal = {
      status: 'rejected',
      reason: expect.objectContaining({ message: expect.stringMatching(/absolute/) }),
    };
    expect(both).toEqual([refusal, refusal]);
    expect((await fs.readdir('/')).map(({ name }) => name)).toEqual(['a', 'd']);
  } finally {
    resetSyncMirror();
  }
});
