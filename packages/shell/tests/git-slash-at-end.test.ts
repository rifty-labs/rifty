/** `a/`, `a/.` and `.` name a directory in every command that takes paths. */
import { beforeAll, describe, expect, it } from 'vitest';
import { type Repo, indexOf, pair } from './_git-pair.ts';
import { Repo as HostRepo, base, session } from './_host-git.ts';

/** `f` a file, `d` a directory, both changed; `new` untracked. */
async function changed(): Promise<Repo> {
  const r = await pair();
  r.write('a', 'edited\n');
  r.write('d/e', 'edited\n');
  r.write('new/x', 'x\n');
  r.write('new/y', 'y\n');
  r.write('d/n/z', 'z\n');
  return r;
}

const PATHS = [
  'a/',
  'd/',
  'd/.',
  './d/',
  'new/',
  'new/.',
  'new/x/',
  'd/n/',
  'd/n',
  'new',
  'no/',
  './',
  'd/../a/',
];

describe.each(PATHS)('%s', (path) => {
  it.each([
    ['status', '--porcelain'],
    ['status', '-s', '-uall'],
    ['commit', '-q', '-m', 'n'],
    ['commit', '-q', '-o', '-m', 'n'],
    ['add'],
    ['rm', '-r', '-f'],
    ['reset', '--'],
    ['diff', '--name-only', '--'],
    ['checkout', '--'],
    ['restore'],
  ])('git %s %s', async (...words) => {
    const r = await changed();
    const args = [...words.filter((word) => word !== undefined), path];
    const host = r.oracle(...args);
    const guest = await r.rifty(...args);
    expect({ status: guest.status, stdout: guest.stdout }).toEqual({
      status: host.status,
      stdout: host.stdout,
    });
    expect(indexOf(r)).toBe(r.oracle('ls-files', '-s').stdout);
    expect(r.files()).toEqual(r.hostFiles());
  });
});

describe.each(['new/*\n!new/keep\n', 'new/**\n!new/keep\n', 'new\n', 'new/\n', 'new/*\n'])(
  'with the rules %j',
  (rules) => {
    it.each([
      ['new'],
      ['new/'],
      ['new/.'],
      ['./new/'],
      ['-A', 'new/'],
      ['-u', 'new/'],
      ['-f', 'new/'],
      ['new/x/'],
      ['d/', 'new/'],
    ])('git add %s %s', async (...words) => {
      const r = await changed();
      r.write('new/keep', 'k\n');
      r.write('.gitignore', rules);
      const args = ['add', ...words.filter((word) => word !== undefined)];
      const host = r.oracle(...args);
      expect((await r.rifty(...args)).status).toBe(host.status);
      expect(indexOf(r)).toBe(r.oracle('ls-files', '-s').stdout);
    });
  },
);

it.each([['-u', 's/'], ['-u', 's'], ['-A', 's/'], ['s/']])(
  'git add %s %s of a submodule',
  async (...words) => {
    const r = await changed();
    const { stdout } = r.oracle('rev-parse', 'HEAD');
    r.oracle('update-index', '--add', '--cacheinfo', `160000,${stdout.trim()},s`);
    r.takeOver();
    r.mkdir('s');
    const args = ['add', ...words.filter((word) => word !== undefined)];
    expect(await r.rifty(...args)).toEqual(r.oracle(...args));
    expect(indexOf(r)).toBe(r.oracle('ls-files', '-s').stdout);
  },
);

it.each(['a/ z', 'a z/', 'd/e/ z', 'a d/', 'a/ d', 'a d/.', 'new/x/ z', 'a d/e/'])(
  'git mv %s',
  async (line) => {
    const r = await changed();
    const args = ['mv', ...line.split(' ')];
    const host = r.oracle(...args);
    const guest = await r.rifty(...args);
    expect(guest).toEqual(host);
    expect(indexOf(r)).toBe(r.oracle('ls-files', '-s').stdout);
    expect(r.files()).toEqual(r.hostFiles());
  },
);

describe('from a directory below', () => {
  beforeAll(() => {
    const repo = new HostRepo(base);
    repo.mkdir('.').git('init', '-q', '-b', 'main');
    repo.write('a', '1\n').write('d/e', '2\n').write('d/f/g', '3\n');
    repo.git('add', '.').git('commit', '-qm', 'one');
    repo.write('a', 'x\n').write('d/e', 'x\n').write('d/f/g', 'x\n');
    repo.write('new/x', 'x\n').write('d/new/y', 'y\n');
  });
  it.each(['', '.', './', '..', '../', 'f/', 'new/', '../new/', '../a'])(
    'git status %s',
    async (path) => {
      const lines = [['status', '-s'], ['status'], ['status', '--porcelain']].map((line) =>
        path === '' ? line : [...line, path],
      );
      const { git, rifty } = await session((r) => r, lines, 'd');
      expect(rifty.said).toEqual(git.said);
    },
  );

  it('git add . where a rule covers what is in it, but one file', async () => {
    const { git, rifty } = await session(
      (repo) => repo.write('.gitignore', 'new/*\n!new/keep\n').write('new/keep', 'k\n'),
      [
        ['add', '.'],
        ['status', '--porcelain'],
      ],
      'new',
    );
    expect(rifty.said).toEqual(git.said);
  });
});
