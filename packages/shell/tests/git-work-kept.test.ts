/** Commands that write files or the index over uncommitted work, beside the host's git. */
import { existsSync, readFileSync, readdirSync, rmdirSync, symlinkSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { resetSyncMirror } from '@riftydev/vfs/internal';
import { afterEach, expect, it } from 'vitest';
import { git } from '../src/commands/git.ts';
import { makeCtx } from './_ctx.ts';
import { type Repo, indexOf, pair } from './_git-pair.ts';

afterEach(() => resetSyncMirror());

it.each(['merge', 'cherry-pick'])('a conflict stops %s before it starts', async (verb) => {
  const { both, write, remove, rifty, state } = await pair();
  await both('checkout', '-b', 'side');
  write('a', 'theirs\n');
  write('b', 'theirs\n');
  remove('c');
  write('n', 'theirs alone\n');
  await both('add', '-A');
  await both('commit', '-m', 'side');
  await both('checkout', 'main');
  write('a', 'ours\n');
  write('c', 'ours\n');
  await both('commit', '-a', '-m', 'main');
  const before = state();
  expect(await rifty(verb, 'side')).toEqual({
    status: 128,
    stdout: '',
    stderr: `fatal: Not implemented: git.${verb}.conflict (the ${verb} was not started and your files are as they were: rifty cannot stop at a conflict. Conflicts: a, c)\n`,
  });
  expect(state()).toEqual(before);
});

it('a merge of what is already there leaves files and index alone', async () => {
  const { both, write, state } = await pair();
  await both('checkout', '-b', 'topic');
  write('a', 'staged\n');
  write('n', 'new\n');
  await both('add', '.');
  write('b', 'local\n');
  const before = state();
  await both('merge', 'main');
  expect(state()).toEqual(before);
});

const WORK: Record<string, (repo: Repo) => Promise<void> | void> = {
  none: () => {},
  'another file edited': (r) => r.write('b', 'mine\n'),
  'another file staged': async (r) => {
    r.write('b', 'mine\n');
    await r.both('add', 'b');
  },
  'a new file staged': async (r) => {
    r.write('n', 'mine\n');
    await r.both('add', 'n');
  },
  'an untracked file aside': (r) => r.write('d/n', 'mine\n'),
  'another file deleted': (r) => r.remove('b'),
  'the same file edited': (r) => r.write('a', 'mine\n'),
  'the same file staged': async (r) => {
    r.write('a', 'mine\n');
    await r.both('add', 'a');
  },
  'the same file and another, staged and edited on': async (r) => {
    r.write('a', 'mine\n');
    r.write('b', 'mine\n');
    await r.both('add', '.');
    r.write('a', 'mine, later\n');
  },
  'a file edited that goes away': (r) => r.write('d/e', 'mine\n'),
  'an untracked file in the place of a new one': (r) => r.write('s', 'mine\n'),
  'untracked and edited files in the way': (r) => {
    r.write('s', 'mine\n');
    r.write('a', 'mine\n');
    r.write('d/e', 'mine\n');
  },
  'an untracked file in the place of a new directory': (r) => r.write('t', 'mine\n'),
  'a directory with an untracked file in the place of a new file': (r) => r.write('s/x', 'mine\n'),
};

it.each(
  Object.keys(WORK).flatMap((work) =>
    [
      ['merge', 'a fast-forward'],
      ['merge', 'a merge commit'],
      ['cherry-pick', 'a pick'],
    ].map(([verb, kind]) => [work, verb as string, kind as string] as const),
  ),
)('%s: git %s, %s', async (work, verb, kind) => {
  const repo = await pair();
  const { both, write, remove, rifty, oracle, files, hostFiles, state } = repo;
  await both('checkout', '-b', 'side');
  write('a', 'theirs\n');
  write('s', 'theirs\n');
  write('t/f', 'theirs\n');
  remove('d/e');
  await both('add', '-A');
  await both('commit', '-m', 'side');
  await both('checkout', 'main');
  if (kind !== 'a fast-forward') {
    write('c', 'ours\n');
    await both('commit', '-a', '-m', 'main');
  }
  await WORK[work]?.(repo);
  const before = state();
  const real = oracle(verb, 'side');
  const mine = await rifty(verb, 'side');
  expect({ ...mine, stdout: '' }).toEqual({ ...real, stdout: '' });
  expect(files()).toEqual(hostFiles());
  const lines = (status: { stdout: string }) => status.stdout.split('\n').sort();
  const status = ['status', '--porcelain', '-uall'];
  expect(lines(await rifty(...status))).toEqual(lines(oracle(...status)));
  if (real.status !== 0) expect(state()).toEqual(before);
});

it.each(['a fast-forward', 'a merge commit'])('an annotated tag is merged: %s', async (kind) => {
  const { both, write, files, hostFiles } = await pair();
  await both('checkout', '-b', 'side');
  write('n', 'theirs\n');
  await both('add', '.');
  await both('commit', '-m', 'side');
  await both('tag', '-a', 'v1', '-m', 'one');
  await both('checkout', 'main');
  if (kind === 'a merge commit') {
    write('c', 'ours\n');
    await both('commit', '-a', '-m', 'main');
  }
  await both('merge', 'v1');
  expect(files()).toEqual(hostFiles());
  expect(files()).toMatchObject({ n: 'theirs\n' });
});

it('a merged change that was undone does not come back with an older branch', async () => {
  const { both, write, remove, files, hostFiles, state } = await pair();
  const commit = async (branch: string, name: string) => {
    await both('checkout', branch);
    write(name, `${name}\n`);
    await both('add', '.');
    await both('commit', '-m', name);
  };
  await both('branch', 'old');
  await both('branch', 'topic');
  await commit('old', 'o');
  await commit('topic', 't');
  await commit('main', 'm');
  await both('merge', 'topic');
  remove('t');
  await both('commit', '-a', '-m', 'undo');
  await both('merge', 'old');
  const before = state();
  await both('merge', 'topic');
  expect(state()).toEqual(before);
  expect(files()).toEqual(hostFiles());
});

const stagedEdit = async ({ both, write }: Repo, name = 'a') => {
  write(name, 'staged\n');
  await both('add', name);
};
const localEdit = ({ write }: Repo, name = 'b') => write(name, 'local\n');
const stagedAndEdited = async (repo: Repo, name = 'c') => {
  await stagedEdit(repo, name);
  localEdit(repo, name);
};

it.each<[string, (repo: Repo) => Promise<void> | void, ...string[]]>([
  ['a new file that is staged', (r) => stagedEdit(r, 'n'), 'rm n', 'rm --cached n', 'rm -f n'],
  ['a staged edit', (r) => stagedEdit(r), 'rm a b', 'rm --cached a', 'rm -f a'],
  ['a local edit', (r) => localEdit(r), 'rm b', 'rm --cached b'],
  ['a staged edit with a local one on it', (r) => stagedAndEdited(r), 'rm --cached c', 'rm c'],
  [
    'a staged edit that is undone on the disk',
    async (r) => {
      await stagedEdit(r);
      r.write('a', 'a base\n');
    },
    'rm --cached a',
    'rm a',
    'rm -f a',
  ],
  [
    'several files of a kind',
    async (r) => {
      await stagedEdit(r, 'a');
      await stagedEdit(r, 'n');
      localEdit(r, 'b');
    },
    'rm b n a c',
    'rm -f b n a c',
  ],
  [
    'one of each kind',
    async (r) => {
      await stagedEdit(r);
      localEdit(r);
      await stagedAndEdited(r);
    },
    'rm a b c',
    'rm -f a b c',
  ],
  [
    'files that are gone from the disk',
    async (r) => {
      await stagedEdit(r);
      r.remove('a');
      r.remove('b');
    },
    'rm a b',
  ],
  [
    'the last file of a directory',
    async (r) => {
      r.write('x/y/z', 'new\n');
      r.write('x/n', 'new\n');
      await r.both('add', 'x');
      await r.both('commit', '-m', 'x');
    },
    'rm x/y/z d/e',
  ],
  [
    'a file named like a flag',
    async (r) => {
      r.write('-f', 'new\n');
      await r.both('add', '--', '-f');
      localEdit(r);
    },
    'rm -- -f b',
    'rm -f b -',
    'rm -f -- -f b',
  ],
  [
    'a directory in the place of a file',
    (r) => {
      r.remove('b');
      r.write('b/new', 'mine\n');
    },
    'rm a b',
  ],
])('git rm keeps what only it would lose: %s', async (_, prepare, ...commands) => {
  const repo = await pair();
  await prepare(repo);
  for (const command of commands) {
    const args = command.split(' ');
    expect(await repo.rifty(...args), command).toEqual(repo.oracle(...args));
    expect(repo.files(), command).toEqual(repo.hostFiles());
    for (const at of ['d', 'x', 'x/y'])
      expect(repo.disk.existsSync(`/r/${at}`), at).toBe(existsSync(join(repo.cwd, at)));
    for (const status of [
      ['status', '--porcelain'],
      ['status', '--porcelain', '-uall'],
    ])
      expect((await repo.rifty(...status)).stdout).toBe(repo.oracle(...status).stdout);
  }
});

it.each<[string, ...string[]]>([
  ['a file', 'rm a d/e', 'rm --cached d/e'],
  ['another staged', 'rm d/e', 'rm --cached d/e'],
  ['a file, by force', 'rm -f d/e'],
  ['nothing', 'rm d/e'],
  ['itself', 'rm a d/e'],
])('git rm through a link in the place of the directory: %s', async (behind, ...commands) => {
  const repo = await pair();
  const { cwd, disk, both, rifty, oracle, write, remove, files, hostFiles } = repo;
  if (behind === 'another staged') await stagedEdit(repo, 'd/e');
  const target = behind === 'itself' ? 'd' : 'mine';
  write(behind === 'nothing' ? 'mine/other' : 'mine/e', 'mine\n');
  remove('d/e');
  rmdirSync(join(cwd, 'd'));
  disk.rmSync('/r/d', { recursive: true });
  symlinkSync(target, join(cwd, 'd'));
  disk.symlinkSync(target, '/r/d');
  for (const command of commands) {
    const args = command.split(' ');
    // git warns of a link to itself.
    const { stderr, ...answer } = oracle(...args);
    expect(await rifty(...args), command).toEqual({
      ...answer,
      stderr: stderr.replace(/^warning: .*\n/, ''),
    });
    expect(files(), command).toEqual(hostFiles());
    expect(indexOf(repo), command).toBe(oracle('ls-files', '-s').stdout);
  }
});

it.each([
  ['rm f'],
  ['rm --cached f'],
  ['rm gone-here', 'rm gone-there'],
  ['rm --cached gone-here', 'rm --cached gone-there'],
  ['rm new d/e f a'],
  ['rm f b', 'rm b f'],
  ['restore --staged d/ f gone-there'],
])('git settles a conflict: %s', async (...commands) => {
  const repo = await pair();
  const { cwd, disk, both, rifty, oracle, write, remove, files, hostFiles } = repo;
  for (const name of ['f', 'gone-here', 'gone-there']) write(name, 'base\n');
  await both('add', '.');
  await both('commit', '-m', 'files');
  for (const [branch, gone] of [
    ['side', 'gone-there'],
    ['main', 'gone-here'],
  ] as const) {
    await both('checkout', ...(branch === 'side' ? ['-b'] : []), branch);
    for (const name of ['f', 'gone-here', 'gone-there', 'd/e', 'new']) write(name, `${branch}\n`);
    remove(gone);
    await both('add', '-A');
    await both('commit', '-m', branch);
  }
  expect(oracle('merge', 'side').status).toBe(1);
  write('b', 'edited\n');
  // git's own conflict, in rifty's repository.
  disk.rmSync('/r', { recursive: true });
  for (const entry of readdirSync(cwd, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const at = join(entry.parentPath, entry.name);
    const to = `/r${at.slice(cwd.length)}`;
    disk.mkdirSync(dirname(to), { recursive: true });
    disk.writeFileSync(to, readFileSync(at));
  }
  for (const command of commands) {
    const args = command.split(' ');
    expect(await rifty(...args), command).toEqual(oracle(...args));
    expect(files(), command).toEqual(hostFiles());
    // Of every stage: the other conflicts stay.
    expect(indexOf(repo), command).toBe(oracle('ls-files', '-s').stdout);
  }
});

it('restore --staged with a slash names submodules in either HEAD or the index', async () => {
  const repo = await pair();
  const { oracle, both, takeOver } = repo;
  const id = oracle('rev-parse', 'HEAD').stdout.trim();
  expect(oracle('update-index', '--add', '--cacheinfo', `160000,${id},old`).status).toBe(0);
  expect(oracle('commit', '-m', 'submodule').status).toBe(0);
  expect(oracle('update-index', '--force-remove', 'old').status).toBe(0);
  expect(oracle('update-index', '--add', '--cacheinfo', `160000,${id},new`).status).toBe(0);
  takeOver();
  await both('restore', '--staged', 'old/', 'new/');
  expect(indexOf(repo)).toBe(oracle('ls-files', '-s').stdout);
});

it('git rm keeps a file in the place of a submodule', async () => {
  const { cwd, disk, both, oracle, rifty, write, files, hostFiles } = await pair();
  const oid = oracle('rev-parse', 'HEAD').stdout.trim();
  oracle('update-index', '--add', '--cacheinfo', `160000,${oid},sub`);
  disk.writeFileSync('/r/.git/index', readFileSync(join(cwd, '.git/index')));
  write('.gitmodules', '[submodule "sub"]\n\tpath = sub\n\turl = ../sub\n');
  await both('add', '.gitmodules');
  await both('commit', '-m', 'sub');
  write('sub', 'mine\n');
  expect(await rifty('rm', 'a', 'sub')).toEqual(oracle('rm', 'a', 'sub'));
  expect(files()).toEqual(hostFiles());
});

it.each([
  'reset',
  'reset HEAD~1',
  'reset -- run link d',
  'restore --staged .',
  'restore --staged --worktree run link d',
  'checkout HEAD -- run link d',
  'reset --hard',
])('git %s puts links and executables back as they were', async (command) => {
  const repo = await pair();
  const { both, write, remove, link, chmod, oracle, files, hostFiles } = repo;
  write('run', 'echo 1\n');
  chmod('run', 0o755);
  link('a', 'link');
  await both('add', '.');
  await both('commit', '-m', 'modes');
  write('c', 'later\n');
  await both('commit', '-a', '-m', 'later');
  write('run', 'echo 2\n');
  chmod('run', 0o644);
  remove('link');
  write('link', 'a file\n');
  write('d/e', 'staged\n');
  write('d/n', 'new\n');
  await both('add', '.');
  write('d/e', 'local\n');
  await both(...command.split(' '));
  expect(indexOf(repo)).toBe(oracle('ls-files', '-s').stdout);
  expect(files()).toEqual(hostFiles());
});

it.each<[string, (repo: Repo) => Promise<void> | void, ...string[]]>([
  [
    'files only HEAD has',
    ({ both }) => both('rm', '-r', '--cached', 'a', 'b', 'd'),
    'reset -- a',
    'reset d',
    'rm --cached a',
    'reset .',
  ],
  [
    'files only HEAD has, git restore',
    ({ both }) => both('rm', '-r', '--cached', 'a', 'b', 'd'),
    'restore --staged d a nosuch',
    'restore --staged d a',
    'restore --staged .',
  ],
  [
    'files that are gone from index and disk',
    ({ both }) => both('rm', '-r', 'a', 'd'),
    'reset a',
    'reset d b',
    'reset b d',
    'reset HEAD a',
  ],
  [
    'a file where HEAD has a directory',
    async ({ both, write }) => {
      await both('rm', '-r', 'd');
      write('d', 'a file\n');
      await both('add', 'd');
    },
    'restore --staged d',
    'add d',
    'restore --staged d/e',
  ],
  [
    'names git does not know',
    (repo) => {
      localEdit(repo);
      repo.write('n', 'new\n');
    },
    'reset nosuch',
    'reset nosuch a',
    'reset a nosuch',
    'reset -- nosuch',
    'reset HEAD -- n',
    'reset n',
    'restore --staged n',
  ],
  [
    'the unstaged changes are in the order of their names',
    async (repo) => {
      await stagedEdit(repo, 'd.txt');
      await repo.both('commit', '-m', 'd.txt');
      localEdit(repo, 'd.txt');
      localEdit(repo, 'd/e');
    },
    'reset -- a',
    'reset',
  ],
  [
    'other staged files stay',
    async (repo) => {
      await stagedAndEdited(repo, 'n');
      await stagedAndEdited(repo, 'c');
      await stagedEdit(repo, 'a');
    },
    'reset -- a',
    'reset main -- a',
    'reset c nosuch',
    'reset n',
  ],
])('a path reset takes what HEAD has: %s', async (_, prepare, ...commands) => {
  const repo = await pair();
  await prepare(repo);
  for (const command of commands) {
    const args = command.split(' ');
    expect(await repo.rifty(...args), command).toEqual(repo.oracle(...args));
    expect(indexOf(repo), command).toBe(repo.oracle('ls-files', '-s').stdout);
    expect(repo.files(), command).toEqual(repo.hostFiles());
  }
});

it.each([
  'restore --staged a',
  'restore --staged --worktree a',
  'reset',
  'reset -- a',
  'reset HEAD',
])('git %s before the first commit', async (command) => {
  const repo = await pair();
  repo.oracle('update-ref', '-d', 'refs/heads/main');
  repo.disk.rmSync('/r/.git/refs/heads/main', {});
  repo.remove('a');
  const args = command.split(' ');
  expect(await repo.rifty(...args)).toEqual(repo.oracle(...args));
  expect(indexOf(repo)).toBe(repo.oracle('ls-files', '-s').stdout);
});

it.each(['reset *', 'reset -- *.ts', 'reset -- :/', 'reset a ?'])(
  'git %s says that rifty has no such pathspecs',
  async (command) => {
    const repo = await pair();
    await repo.both('rm', '--cached', 'a');
    const before = repo.state();
    expect(await repo.rifty(...command.split(' '))).toMatchObject({
      status: 128,
      stderr: expect.stringContaining('Not implemented: git.reset.pathspec-magic'),
    });
    expect(repo.state()).toEqual(before);
  },
);

it('git reset refuses pathspec magic from a directory too', async () => {
  const repo = await pair();
  await stagedEdit(repo);
  const before = repo.state();
  const { ctx, err } = makeCtx({ cwd: '/r/d' });
  expect(await git(['reset', '--', ':/'], ctx)).toBe(128);
  expect(err()).toContain('Not implemented: git.reset.pathspec-magic');
  expect(repo.state()).toEqual(before);
});
