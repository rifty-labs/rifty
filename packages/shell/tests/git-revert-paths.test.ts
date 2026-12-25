/** `git revert` changes the paths of the commit and nothing beside them, as the host's git. */
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { resetSyncMirror } from '@riftydev/vfs/internal';
import { afterEach, expect, it } from 'vitest';
import { git } from '../src/commands/git.ts';
import { makeCtx } from './_ctx.ts';
import { type Repo, indexOf, pair } from './_git-pair.ts';

afterEach(() => resetSyncMirror());

const commit = async (repo: Repo, message: string) => {
  await repo.both('add', '-A');
  await repo.both('commit', '-m', message);
};
/** Writes the files, or removes them. */
const all = (r: Repo, content: string | undefined, ...names: string[]): void => {
  for (const name of names) {
    if (content === undefined) r.remove(name);
    else r.write(name, content);
  }
};
/** Edits, a commit each; the commit to revert; the directory of the caller. */
const states: Record<string, [((r: Repo) => void)[], string?, string?]> = {
  'names with the letters of a pattern, added': [
    [(r) => r.write('ab', 'mine\n'), (r) => all(r, 'new\n', 'a*', '[ab]', 'a?', ':a')],
  ],
  'names with the letters of a pattern, edited': [
    [
      (r) => all(r, 'one\n', 'a*', '[ab]', 'a?', 'ab', ':a'),
      (r) => all(r, 'two\n', 'a*', '[ab]', ':a'),
    ],
  ],
  'names with the letters of a pattern, deleted': [
    [
      (r) => all(r, 'one\n', 'a*', '[ab]', 'ab', ':a'),
      (r) => all(r, undefined, 'a*', '[ab]', ':a'),
    ],
  ],
  'a name that begins another': [
    [(r) => r.write('src/ab', 'one\n'), (r) => r.write('src/a', 'new\n')],
  ],
  'a directory that became a file': [
    [
      (r) => r.write('d/deep/y', 'one\n'),
      (r) => {
        r.remove('d');
        r.write('d', 'a file\n');
      },
    ],
  ],
  'an earlier commit, a file beside its own added later': [
    [(r) => r.write('d/x', 'new\n'), (r) => r.write('d/y', 'later\n')],
    'HEAD~1',
  ],
  'an earlier commit that emptied a directory, filled later': [
    [(r) => r.remove('d'), (r) => r.write('d/y', 'later\n')],
    'HEAD~1',
  ],
  'from the directory it empties': [[(r) => r.write('n/m/z', 'new\n')], 'HEAD', 'n/m'],
  'from a directory, a file outside it': [[(r) => r.write('a', 'two\n')], 'HEAD', 'd'],
};

const compare = async (repo: Repo, rev: string, cwd = '.') => {
  // git keeps the directory it is called from; with `-C` it is called from another.
  const real = spawnSync('git', ['revert', '--no-edit', rev], {
    cwd: join(repo.cwd, cwd),
    encoding: 'utf8',
    env: { ...repo.env, PATH: process.env.PATH, HOME: join(repo.cwd, '..'), LC_ALL: 'C' },
  });
  const { ctx, err } = makeCtx({ cwd: join('/r', cwd), env: repo.env });
  const status = await git(['revert', rev], ctx);
  expect([status, err()]).toEqual([real.status, real.stderr]);
  expect(repo.files()).toEqual(repo.hostFiles());
  expect(indexOf(repo)).toBe(repo.oracle('ls-files', '-s').stdout);
  for (const at of ['n', 'n/m', 'd', 'd/deep', 'a', 'l'])
    expect(repo.disk.existsSync(`/r/${at}`), at).toBe(existsSync(join(repo.cwd, at)));
};

it.each(Object.entries(states))('git revert: %s', async (_, [edits, rev = 'HEAD', cwd]) => {
  const repo = await pair();
  for (const [at, edit] of edits.entries()) {
    edit(repo);
    await commit(repo, `edit ${at}`);
  }
  await compare(repo, rev, cwd);
});

it.each<[string, (r: Repo) => void, string, number]>([
  ['a file that became a directory', (r) => r.write('a/x', 'new\n'), 'a', 0],
  [
    'a file that became a directory, a file in it added later',
    (r) => r.write('a/x', 'new\n'),
    'a',
    1,
  ],
])('git revert changes nothing: %s', async (_, edit, gone, later) => {
  const repo = await pair();
  repo.remove(gone);
  edit(repo);
  await commit(repo, 'replaced');
  if (later) {
    repo.write('a/y', 'later\n');
    await commit(repo, 'later');
  }
  const before = [repo.files(), indexOf(repo)];
  const { status, stderr } = await repo.rifty('revert', later ? 'HEAD~1' : 'HEAD');
  expect([status, stderr]).toEqual([128, 'Not implemented: git.revert.non-blob\n']);
  expect([repo.files(), indexOf(repo)]).toEqual(before);
});

it.each([false, true])(
  'git revert of the first commit (a later file beside: %s)',
  async (later) => {
    const repo = await pair();
    if (later) {
      repo.write('d/y', 'later\n');
      await commit(repo, 'later');
    }
    await compare(repo, later ? 'HEAD~1' : 'HEAD');
  },
);

it("git revert changes nothing: a later commit's file in the place of its directory", async () => {
  const repo = await pair();
  repo.remove('d');
  await commit(repo, 'emptied');
  repo.write('d', 'later\n');
  await commit(repo, 'later');
  const before = [repo.files(), indexOf(repo)];
  const { status, stderr } = await repo.rifty('revert', 'HEAD~1');
  expect([status, stderr]).toEqual([128, 'Not implemented: git.revert.conflict\n']);
  expect([repo.files(), indexOf(repo)]).toEqual(before);
});

/** What a commit changes: a file's content, the digit of a submodule's commit, `null`: it goes. */
type Edit = [name: string, now: string | number | null][];

/** The host makes the commits, rifty gets a copy. */
const committed = async (edits: Edit[]): Promise<Repo> => {
  const repo = await pair();
  for (const edit of edits) {
    for (const [name, now] of edit) {
      if (typeof now === 'string') {
        repo.write(name, now);
        repo.oracle('add', name);
      } else if (now === null) {
        repo.oracle('rm', '-r', '--cached', name);
        repo.remove(name);
      } else {
        repo.mkdir(name);
        const entry = `160000,${String(now).repeat(40)},${name}`;
        repo.oracle('update-index', '--add', '--cacheinfo', entry);
      }
    }
    expect(repo.oracle('commit', '-m', 'edit')).toMatchObject({ status: 0 });
  }
  repo.takeOver();
  return repo;
};

it.each<[string, Edit[]]>([
  [
    'added',
    [
      [
        ['s', 1],
        ['b', 'two\n'],
      ],
    ],
  ],
  ['added alone', [[['s', 1]]]],
  [
    'moved',
    [
      [['s', 1]],
      [
        ['s', 2],
        ['b', 'two\n'],
      ],
    ],
  ],
  [
    'removed',
    [
      [['s', 1]],
      [
        ['s', null],
        ['b', 'two\n'],
      ],
    ],
  ],
  [
    'below a directory',
    [
      [
        ['d/deep/s', 1],
        ['b', 'two\n'],
      ],
    ],
  ],
  [
    'in the place of a directory',
    [
      [['s/f', 'f\n']],
      [
        ['s', null],
        ['s', 1],
      ],
    ],
  ],
  [
    'replaced by a directory',
    [
      [['s', 1]],
      [
        ['s', null],
        ['s/f', 'f\n'],
      ],
    ],
  ],
  [
    'in the place of a file',
    [
      [['s', 'f\n']],
      [
        ['s', null],
        ['s', 1],
      ],
    ],
  ],
])('git revert changes nothing: a submodule %s', async (_, edits) => {
  const repo = await committed(edits);
  const before = [repo.files(), indexOf(repo)];
  const { status, stderr } = await repo.rifty('revert', 'HEAD');
  expect([status, stderr]).toEqual([128, 'Not implemented: git.revert.submodule\n']);
  expect([repo.files(), indexOf(repo)]).toEqual(before);
});

it.each<[string, Edit[]]>([
  [
    'replaced by a file',
    [
      [['s', 1]],
      [
        ['s', null],
        ['s', 'f\n'],
      ],
    ],
  ],
  ['left alone', [[['s', 1]], [['b', 'two\n']]]],
])('git revert: a submodule %s', async (_, edits) => {
  await compare(await committed(edits), 'HEAD');
});
