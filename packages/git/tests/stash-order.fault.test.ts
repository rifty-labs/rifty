import { VfsError } from '@riftydev/vfs';
import { MemoryFsSync, linkView } from '@riftydev/vfs/internal';
import { expect, it, onTestFinished, vi } from 'vitest';
import { makeGit, vfsToGitFs } from '../src/index.ts';

it('[fault: torn-state] a failed first worktree reset leaves a published, recoverable stash', async () => {
  const disk = linkView(new MemoryFsSync());
  disk.mkdirSync('/r', {});
  const fs = vfsToGitFs(disk);
  const g = makeGit({ fs, dir: '/r' });
  await g.init();
  await g.setConfig('user.name', 'T');
  await g.setConfig('user.email', 't@example.com');
  disk.writeFileSync('/r/tool', Buffer.from('base'), 0o755);
  await g.add('tool');
  await g.commit({
    author: { name: 'T', email: 't@example.com', timestamp: 1600000000, timezoneOffset: 0 },
    message: 'seed',
  });
  disk.writeFileSync('/r/tool', Buffer.from('only copy'));
  const error = new VfsError('EIO', '/r/tool', 'reset failed');
  const write = fs.promises.writeFile;
  const trap = vi.spyOn(fs.promises, 'writeFile').mockImplementation(async (path, data, opts) => {
    if (path === error.path) {
      const reader = makeGit({ fs, dir: '/r' });
      const published = await reader.resolveRef('refs/stash');
      expect(await reader.show(`${published}:tool`)).toMatchObject({
        type: 'blob',
        content: new TextEncoder().encode('only copy'),
      });
      throw error;
    }
    await write(path, data, opts);
  });
  await expect(g.stash('push', 'rescue')).rejects.toBe(error);
  trap.mockRestore();
  expect(Buffer.from(disk.readFileBytesSync('/r/tool')).toString()).toBe('only copy');
  const saved = await g.resolveRef('refs/stash');
  expect(await g.stash('list')).toHaveLength(1);
  expect(await g.show(`${saved}:tool`)).toMatchObject({
    type: 'blob',
    content: new TextEncoder().encode('only copy'),
  });
  disk.writeFileSync('/r/tool', Buffer.from('base'));
  await g.stash('pop');
  expect(Buffer.from(disk.readFileBytesSync('/r/tool')).toString()).toBe('only copy');
  expect(disk.lstatSync('/r/tool').mode).toBe(0o755);
});

const text = (s: string) => new TextEncoder().encode(s);
const log = '/r/.git/logs/refs/stash';
const ref = '/r/.git/refs/stash';

async function seeded() {
  const disk = linkView(new MemoryFsSync());
  disk.mkdirSync('/r', {});
  const fs = vfsToGitFs(disk);
  const g = makeGit({ fs, dir: '/r' });
  const author = { name: 'Test', email: 't@example.com', timestamp: 1600000000, timezoneOffset: 0 };
  await g.init();
  await g.setConfig('user.name', author.name);
  await g.setConfig('user.email', author.email);
  for (const path of ['a', 'b']) {
    disk.writeFileSync(`/r/${path}`, text('base'));
    await g.add(path);
  }
  await g.commit({ author, message: 'seed' });
  disk.writeFileSync('/r/a', text('personal'));
  await g.stash('push', 'personal');
  const original = disk.readFileBytesSync(log).slice();
  disk.writeFileSync('/r/a', text('staged'));
  await g.add('a');
  disk.writeFileSync('/r/a', text('work'));
  disk.writeFileSync('/r/b', text('other'));
  return { g, disk, fs, original };
}

for (const op of ['push', 'store', 'apply', 'pop', 'drop'] as const)
  it(`[fault: EIO] every write of ${op}, including a failed index or reflog after file writes`, async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: 1600000000000 });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    let count = 0;
    for (let k = 0; k <= count; k++) {
      const { g, disk, fs, original } = await seeded();
      const id = op === 'store' ? await g.stash('create') : undefined;
      const restoring = ['apply', 'pop', 'drop'].includes(op);
      if (restoring) await g.stash('push', 'backup');
      const before = await g.stash('list');
      const bytes = disk.readFileBytesSync(log).slice();
      const top = await g.resolveRef('refs/stash');
      const write = fs.promises.writeFile;
      const paths: string[] = [];
      fs.promises.writeFile = async (p, ...rest) => {
        paths.push(p);
        if (paths.length === k) throw new VfsError('EIO', p, 'write refused');
        return write(p, ...rest);
      };
      const run = () =>
        g.stash(
          op,
          'backup',
          typeof id === 'string' ? id : undefined,
          undefined,
          op === 'apply' || op === 'pop',
        );
      if (!k) {
        await run();
        count = paths.length;
        expect(count).toBeGreaterThan(0);
        if (op === 'drop' || op === 'pop') expect(disk.readFileBytesSync(log)).toEqual(original);
        continue;
      }
      await expect(run()).rejects.toMatchObject({ code: 'EIO' });
      fs.promises.writeFile = write;
      const path = paths[k - 1]!;
      if (op === 'push' && !path.startsWith('/r/.git/objects/') && path !== ref && path !== log) {
        expect(await g.stash('list')).toHaveLength(2);
      } else {
        expect(await g.stash('list')).toEqual(before);
        expect(disk.readFileBytesSync(log)).toEqual(bytes);
        expect(await g.resolveRef('refs/stash')).toBe(top);
      }
      if (restoring) {
        expect(await g.show(`${top}:a`)).toMatchObject({ content: text('work') });
        expect(await g.show(`${top}^2:a`)).toMatchObject({ content: text('staged') });
        if (op !== 'drop') {
          await g
            .stash('apply', undefined, 0, undefined, true)
            .catch((error) => expect(error.message).toContain('overwritten by merge'));
          expect(await g.stash('list')).toEqual(before);
        }
      } else if (
        op === 'store' ||
        path === ref ||
        path === log ||
        path.startsWith('/r/.git/objects/')
      ) {
        expect(disk.readFileBytesSync('/r/a')).toEqual(text('work'));
        expect(await g.show(':a')).toMatchObject({ content: text('staged') });
      }
    }
  });

for (const op of ['pop', 'drop'] as const)
  it(`[fault: EIO] ${op} cannot retire the backup past a failed async save`, async () => {
    const { g, fs, disk } = await seeded();
    await g.stash('push');
    if (op === 'drop') await g.stash('apply', undefined, 0, undefined, true);
    const before = disk.readFileBytesSync(log).slice();
    for (const path of ['/r/a', '/r/.git/index', ref, log]) {
      const error = new VfsError('EIO', path, 'save failed');
      fs.promises.sync = async (p) => {
        if (p === path) throw error;
      };
      await expect(g.stash(op, undefined, 0, undefined, op === 'pop')).rejects.toBe(error);
      expect(disk.readFileBytesSync(log)).toEqual(before);
      fs.promises.sync = (p) => disk.syncFile(p);
      if (op === 'pop') await g.reset({ target: 'HEAD', mode: 'hard' });
    }
  });

for (const op of ['store', 'pop', 'drop'] as const)
  it(`[fault: EIO] ${op}: a failed repair keeps the first error and still puts both files back`, async () => {
    const { g, fs, disk } = await seeded();
    const id = op === 'store' ? await g.stash('create') : undefined;
    if (op !== 'store') await g.stash('push');
    const before = disk.readFileBytesSync(log).slice();
    const top = await g.resolveRef('refs/stash');
    let n = 0;
    fs.promises.sync = async (p) => {
      if (p === log) throw new VfsError('EIO', p, `failure ${++n}`);
    };
    await expect(
      g.stash(op, 'x', typeof id === 'string' ? id : 0, undefined, op === 'pop'),
    ).rejects.toThrow('failure 1');
    expect(n).toBe(2);
    expect(disk.readFileBytesSync(log)).toEqual(before);
    expect(await g.resolveRef('refs/stash')).toBe(top);
  });

it('[fault: concurrent-write] pop and drop take only the entry they were asked for', async () => {
  for (const op of ['pop', 'drop'] as const) {
    const { g, fs, disk } = await seeded();
    const id = await g.stash('create');
    if (typeof id !== 'string') throw new Error('missing stash');
    await g.reset({ mode: 'hard', target: 'HEAD' });
    const other = makeGit({ fs: vfsToGitFs(disk), dir: '/r' });
    // Another instance stores while this one syncs the restored files.
    fs.promises.sync = async (p) => {
      if (p !== '/r/a') return;
      fs.promises.sync = async () => {};
      await other.stash('store', 'new', id);
    };
    await expect(g.stash(op, undefined, 0)).rejects.toThrow('the list of stashes has changed');
    expect(await g.stash('list')).toMatchObject([{ oid: id }, { message: 'On main: personal' }]);
  }
});
