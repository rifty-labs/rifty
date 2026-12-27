import { link } from '@riftydev/npm-client';
import { syncMirror } from '@riftydev/vfs';
import { resetSyncMirror, setSyncMirror } from '@riftydev/vfs/internal';
import { describe, expect, it } from 'vitest';
import { InstallMirrorVfs } from './install-mirror-vfs.ts';
import { SyncMirrorVfs } from './sync-mirror-vfs.ts';

describe('SyncMirrorVfs.writeFile — Node fs parity (sibling-drift contract vs MemoryVfs)', () => {
  it('rejects ENOENT on a missing parent — never auto-creates directories', async () => {
    // Review round 4: this vfs auto-mkdir'ed every write parent, so the
    // deferred no-mkdir trusted-stamp write (npm-shell-command) was only
    // proven on the strict MemoryVfs — in production a `rm -rf node_modules`
    // completing inside the check→write window was silently RESURRECTED as a
    // dir holding one trusted stamp. Real `fs.writeFile` ENOENTs; so must
    // every Vfs sibling.
    resetSyncMirror();
    const vfs = new SyncMirrorVfs();
    await expect(vfs.writeFile('/no-such-dir/file.txt', 'x')).rejects.toMatchObject({
      code: 'ENOENT',
    });
    expect(await vfs.exists('/no-such-dir')).toBe(false); // nothing resurrected
  });

  it('writes normally when the parent exists (mkdir is the caller’s explicit step)', async () => {
    resetSyncMirror();
    const vfs = new SyncMirrorVfs();
    await vfs.mkdir('/proj/sub', { recursive: true });
    await vfs.writeFile('/proj/sub/file.txt', 'ok');
    expect(await vfs.readFileText('/proj/sub/file.txt')).toBe('ok');
  });
});

describe('SyncMirrorVfs.openReadable', () => {
  it('streams bytes from the sync mirror in highWaterMark-sized chunks', async () => {
    resetSyncMirror();
    syncMirror().writeFileSync('/anything', new TextEncoder().encode('abcdef'));
    const vfs = new SyncMirrorVfs();
    const stream = await vfs.openReadable('/anything', { chunkSize: 2, start: 1, end: 5 });
    const reader = stream.getReader();

    const chunks: string[] = [];
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(new TextDecoder().decode(value));
    }
    expect(chunks).toEqual(['bc', 'de']);
  });
});

describe('SyncMirrorVfs.openReadable by range (ADR-0576)', () => {
  const pattern = (size: number) => Uint8Array.from({ length: size }, (_, i) => (i * 11) % 251);

  async function drain(stream: ReadableStream<Uint8Array>): Promise<Uint8Array[]> {
    const chunks: Uint8Array[] = [];
    const reader = stream.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return chunks;
      chunks.push(value);
    }
  }

  // createReadStream({ end: MAX_SAFE_INTEGER }) passes the exclusive end 2^53.
  it('an exclusive end of 2^53 reads the whole file, as Node createReadStream', async () => {
    resetSyncMirror();
    syncMirror().writeFileSync('/f.bin', pattern(1000));
    const stream = await new SyncMirrorVfs().openReadable('/f.bin', {
      end: Number.MAX_SAFE_INTEGER + 1,
    });
    expect(Buffer.concat(await drain(stream))).toEqual(Buffer.from(pattern(1000)));
  });

  it('only its window leaves the mirror, once, and is streamed without a copy of its own', async () => {
    resetSyncMirror();
    const inner = syncMirror();
    inner.writeFileSync('/big.bin', pattern(1 << 20));
    const returned: Uint8Array[] = [];
    setSyncMirror(
      new Proxy(inner, {
        get(target, key) {
          const value = Reflect.get(target, key, target);
          if (typeof value !== 'function') return value;
          return (...args: unknown[]) => {
            const result = value.apply(target, args);
            if (result instanceof Uint8Array) returned.push(result);
            return result;
          };
        },
      }),
    );
    const start = 100;
    const end = start + 300 * 1024;
    const stream = await new SyncMirrorVfs().openReadable('/big.bin', {
      start,
      end,
      chunkSize: 64 * 1024,
    });
    const chunks = await drain(stream);
    expect(Buffer.concat(chunks)).toEqual(Buffer.from(pattern(1 << 20).subarray(start, end)));
    expect(returned.map((bytes) => bytes.byteLength)).toEqual([end - start]);
    for (const chunk of chunks) expect(chunk.buffer).toBe(returned[0]?.buffer);
  });

  // A stream reads the snapshot taken at open, as on main (live reads: unit 9r,
  // `fs-read-stream-reads-snapshot-not-open-file`).
  it.each([
    ['unlink', () => syncMirror().rmSync('/s.bin', {})],
    [
      'rename over',
      () => {
        syncMirror().writeFileSync('/other.bin', new Uint8Array(200 * 1024).fill(9));
        syncMirror().renameSync('/other.bin', '/s.bin');
      },
    ],
    [
      'same-size rewrite',
      () => syncMirror().writeFileSync('/s.bin', new Uint8Array(200 * 1024).fill(7)),
    ],
  ])('%s mid-stream: the whole old file, as on main', async (_name, mutate) => {
    resetSyncMirror();
    const original = pattern(200 * 1024);
    syncMirror().writeFileSync('/s.bin', original);
    const stream = await new SyncMirrorVfs().openReadable('/s.bin', { chunkSize: 64 * 1024 });
    const reader = stream.getReader();
    const first = await reader.read();
    mutate();
    const chunks = [first.value as Uint8Array];
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
    }
    expect(Buffer.concat(chunks)).toEqual(Buffer.from(original));
  });

  it('validates its window as MemoryVfs/OpfsVfs do', async () => {
    resetSyncMirror();
    syncMirror().writeFileSync('/w.bin', pattern(10));
    const vfs = new SyncMirrorVfs();
    await expect(vfs.openReadable('/w.bin', { chunkSize: 0 })).rejects.toThrow(RangeError);
    await expect(vfs.openReadable('/w.bin', { start: 5, end: 2 })).rejects.toThrow(RangeError);
    await expect(vfs.openReadable('/w.bin', { start: -1 })).rejects.toThrow(RangeError);
    await expect(vfs.openReadable('/w.bin', { start: 1.5 })).rejects.toThrow(RangeError);
  });

  it('a missing file fails at open', async () => {
    resetSyncMirror();
    await expect(new SyncMirrorVfs().openReadable('/missing.bin')).rejects.toMatchObject({
      code: 'ENOENT',
    });
  });
});

describe('npm-client over a tree real npm wrote', () => {
  it('replaces the link in .bin and leaves the file it named', async () => {
    resetSyncMirror();
    const fs = syncMirror();
    const text = (path: string) => new TextDecoder().decode(fs.readFileBytesSync(path));
    fs.mkdirSync('/p/node_modules/.bin', { recursive: true });
    fs.mkdirSync('/p/node_modules/old', { recursive: true });
    fs.writeFileSync('/p/node_modules/old/cli.js', new TextEncoder().encode('old'));
    fs.symlinkSync('../old/cli.js', '/p/node_modules/.bin/x');
    const files = { 'cli.js': new TextEncoder().encode('new') };
    await link(new SyncMirrorVfs(), '/p', [
      {
        name: 'new',
        version: '1.0.0',
        installPath: 'node_modules/new',
        dependencies: {},
        bin: { x: 'cli.js' },
        files,
      },
    ]);
    expect(text('/p/node_modules/old/cli.js')).toBe('old');
    expect(fs.readlinkSync('/p/node_modules/.bin/x')).toBe('../new/cli.js');
    expect(text('/p/node_modules/.bin/x')).toBe('new');
  });
});

it('exports and restores links made by the async installer, including a dangling link', async () => {
  const { exportWorkspaceArchive, importWorkspaceArchive } = await import('./workspace-archive.ts');
  resetSyncMirror();
  const fs = new SyncMirrorVfs();
  await link(fs, '/p', [
    {
      name: 'cli',
      version: '1.0.0',
      dependencies: {},
      bin: { tool: 'main' },
      files: { main: new TextEncoder().encode('text') },
    },
  ]);
  await fs.symlink('node_modules/.bin', '/p/commands');
  await fs.symlink('../gone', '/p/commands/missing');
  const archive = exportWorkspaceArchive(syncMirror(), '/p', { exclude: [] });
  resetSyncMirror();
  expect(() => importWorkspaceArchive(syncMirror(), archive)).toThrow(/derived node_modules/);
  // Dependency snapshots opt in to restoring the derived tree (ADR-0165).
  importWorkspaceArchive(syncMirror(), archive, { rebase: true });
  expect(await fs.readlink('/p/commands/tool')).toBe('../cli/main');
  expect(await fs.readlink('/p/commands/missing')).toBe('../gone');
  expect(await fs.readFileText('/p/commands/tool')).toBe('text');
  expect((await fs.stat('/p/commands/tool')).mode).toBe(0o755);
  await fs.rm('/p/commands/tool');
  expect(await fs.readFileText('/p/node_modules/cli/main')).toBe('text');
});

it('rejects relative link paths before the mirror walks ..', async () => {
  resetSyncMirror();
  const fs = new SyncMirrorVfs();
  await fs.mkdir('/d');
  await fs.symlink('first', '/a');
  const both = await Promise.allSettled([fs.readlink('d/../a'), fs.symlink('second', 'd/../b')]);
  const refusal = {
    status: 'rejected',
    reason: expect.objectContaining({ message: expect.stringMatching(/absolute/) }),
  };
  expect(both).toEqual([refusal, refusal]);
  expect((await fs.readdir('/')).map(({ name }) => name)).toEqual(['a', 'd']);
});

it('takes .. after a link as Node in every call: the same name beside the link stays', async () => {
  const host = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const root = await host.mkdtemp(`${tmpdir()}/mirror-walk-`);
  resetSyncMirror();
  // `second`: a Vfs takes milliseconds, Node seconds.
  const replace = async (fs: typeof host | SyncMirrorVfs, dir: string, second: number) => {
    await fs.mkdir(`${dir}/real/sub`, { recursive: true });
    await fs.symlink('real/sub', `${dir}/alias`);
    await fs.symlink('beside', `${dir}/tool`);
    await fs.symlink('old', `${dir}/alias/../tool`);
    await fs.rm(`${dir}/alias/../tool`);
    await fs.symlink('new', `${dir}/alias/../tool`);
    await fs.writeFile(`${dir}/alias/../new`, 'text');
    await fs.chmod(`${dir}/alias/../new`, 0o755);
    await fs.utimes(`${dir}/alias/../new`, second, second);
    await fs.mkdir(`${dir}/alias/../made`);
    return [
      await fs.readlink(`${dir}/tool`),
      await fs.readlink(`${dir}/real/tool`),
      await fs.readlink(`${dir}/alias/../tool`),
      Number((await fs.stat(`${dir}/real/new`)).mtime),
      ((await fs.stat(`${dir}/alias/../tool`)).mode ?? 0) & 0o777,
      new TextDecoder().decode(await fs.readFile(`${dir}/alias/../tool`)),
      (await fs.readdir(`${dir}/alias/..`)).map((entry) =>
        typeof entry === 'string' ? entry : entry.name,
      ),
    ];
  };
  try {
    const expected = await replace(host, root, 1);
    expect(expected.slice(0, 4)).toEqual(['beside', 'new', 'new', 1000]);
    const fs = new SyncMirrorVfs();
    expect(await replace(fs, '/p', 1000)).toEqual(expected);
    expect(await fs.exists('/p/alias/../made')).toBe(true);
    expect(await fs.readFileText('/p/alias/../new')).toBe('text');
    expect(await new Response(await fs.openReadable('/p/alias/../new')).text()).toBe('text');
  } finally {
    await host.rm(root, { recursive: true });
  }
});

it('refuses an empty or NUL target and takes no name', async () => {
  resetSyncMirror();
  const fs = new SyncMirrorVfs();
  await expect(fs.symlink('', '/empty')).rejects.toMatchObject({ code: 'ENOENT' });
  await expect(fs.symlink('a\0', '/nul')).rejects.toMatchObject({ code: 'ERR_INVALID_ARG_VALUE' });
  expect(await fs.readdir('/')).toEqual([]);
});

it.each(['mkdir', 'writeFile'])('InstallMirrorVfs.%s walks links before ..', async (method) => {
  resetSyncMirror();
  const asked: string[] = [];
  const raw = { isPersistenceClean: (path: string) => asked.push(path) > 0 };
  const fs = new InstallMirrorVfs(raw, new SyncMirrorVfs());
  await fs.mkdir('/p/real/sub', { recursive: true });
  await fs.symlink('real/sub', '/p/alias');
  await fs.writeFile('/p/name', 'beside');
  if (method === 'mkdir') {
    await fs.mkdir('/p/alias/../name', { recursive: true });
    expect((await fs.stat('/p/real/name')).isDirectory).toBe(true);
  } else {
    await fs.writeFile('/p/alias/../name', 'new');
    expect(await fs.readFileText('/p/real/name')).toBe('new');
  }
  expect(await fs.readFileText('/p/name')).toBe('beside');
  // The store takes .. out of the name first, so it would answer for /p/name.
  expect(asked).toContain('/p/name');
  expect(asked.filter((path) => path.includes('..'))).toEqual([]);
});
