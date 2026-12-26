import { expect, it } from 'vitest';
import { makeGit } from '../src/git.ts';
import { requireSupportedStatusEntries } from '../src/status.ts';
import { gitFsOf, memoryVfs } from './memory-fs.ts';

const AUTHOR = {
  name: 'Test',
  email: 't@example.com',
  timestamp: 1_600_000_000,
  timezoneOffset: 0,
};

it('commit --amend replaces HEAD (log length unchanged, oid changes)', async () => {
  const vfs = memoryVfs();
  await vfs.mkdir('/repo', { recursive: true });
  const g = makeGit({ fs: gitFsOf(vfs), dir: '/repo' });
  await g.init();
  await vfs.writeFile('/repo/a.txt', 'hello\n');
  await g.add('a.txt');
  const first = await g.commit({ message: 'first', author: AUTHOR, committer: AUTHOR });

  const amended = await g.commit({
    message: 'amended',
    author: AUTHOR,
    committer: AUTHOR,
    amend: true,
  });
  const log = await g.log();
  expect(log).toHaveLength(1);
  expect(log[0]?.message.startsWith('amended')).toBe(true);
  expect(amended).not.toBe(first);
});

it('setConfig/getConfig round-trips; unset key → undefined', async () => {
  const vfs = memoryVfs();
  await vfs.mkdir('/r', { recursive: true });
  const g = makeGit({ fs: gitFsOf(vfs), dir: '/r' });
  await g.init();
  await g.setConfig('user.name', 'Ada');
  expect(await g.getConfig('user.name')).toBe('Ada');
  expect(await g.getConfig('no.such')).toBeUndefined();
});

it('a stash is written by the author the config names', async () => {
  const vfs = memoryVfs();
  await vfs.mkdir('/r', { recursive: true });
  const g = makeGit({ fs: gitFsOf(vfs), dir: '/r' });
  await g.init();
  await vfs.writeFile('/r/a.txt', 'one');
  await g.add('a.txt');
  await g.commit({ message: 'first', author: AUTHOR });
  await g.setConfig('user.name', 'CORP\\jo # "x"');
  await g.setConfig('user.email', 'j@x');
  await vfs.writeFile('/r/a.txt', 'two');
  await g.stash('push');
  const [entry] = await g.log({ ref: 'refs/stash', depth: 1 });
  expect(entry?.author).toMatchObject({ name: 'CORP\\jo # "x"', email: 'j@x' });
});

it('unstage moves a staged file back to unstaged', async () => {
  const vfs = memoryVfs();
  await vfs.mkdir('/r', { recursive: true });
  const g = makeGit({ fs: gitFsOf(vfs), dir: '/r' });
  await g.init();
  await vfs.writeFile('/r/x.txt', 'x');
  await g.add('x.txt');
  const staged = requireSupportedStatusEntries(await g.status()).find(
    (e) => e.filepath === 'x.txt',
  );
  await g.unstage('x.txt');
  const unstaged = requireSupportedStatusEntries(await g.status()).find(
    (e) => e.filepath === 'x.txt',
  );
  // The stage digit (3rd code char) must change from staged → unstaged.
  expect(staged?.status).toBeDefined();
  expect(unstaged?.status).toBeDefined();
  expect(unstaged?.status).not.toBe(staged?.status);
});

it('a config git refuses stops a branch command before anything changes', async () => {
  const vfs = memoryVfs();
  await vfs.mkdir('/r', { recursive: true });
  const g = makeGit({ fs: gitFsOf(vfs), dir: '/r' });
  await g.init();
  await vfs.writeFile('/r/a', 'a');
  await g.add('a');
  await g.commit({ author: AUTHOR, message: 'one' });
  await g.branch({ op: 'create', name: 'side' });
  const config = await vfs.readFileText('/r/.git/config');
  await vfs.writeFile('/r/.git/config', `${config}[branch "broken"\n`);
  await expect(g.branch({ op: 'delete', names: ['side'], force: true })).rejects.toThrow('config');
  await expect(g.branch({ op: 'rename', from: 'main', to: 'x' })).rejects.toThrow('config');
  await expect(g.branch({ op: 'create', name: 'x' })).rejects.toThrow('config');
  expect(await g.listBranches()).toEqual(['main', 'side']);
});
