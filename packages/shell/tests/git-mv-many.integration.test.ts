import { beforeAll, describe, expect, it } from 'vitest';
import { indexOf, pair } from './_git-pair.ts';
import { Repo, base, session } from './_host-git.ts';

beforeAll(() => {
  const repo = new Repo(base);
  repo.mkdir('.').git('init', '-q', '-b', 'main');
  repo.write('a', '1\n').write('b', '2\n').write('d/c', '3\n').write('d/e/f', '4\n');
  repo.write('s/x', '5\n').write('s/t/y', '6\n').write('x/e/f', '7\n').write('x/e/g', '8\n');
  repo.write('.gitignore', '*.log\n').git('add', '.').git('commit', '-qm', 'one');
  repo.write('un', 'u\n').write('d/un', 'u\n').write('d/e/k.log', 'u\n').write('ud/x', 'u\n');
  repo.mkdir('empty');
});

const same = (r: Repo): Repo => r;
/** `d/c` in conflict. */
const stopped = (r: Repo): Repo =>
  r
    .git('checkout', '-qb', 'o')
    .write('d/c', 'o\n')
    .git('commit', '-qam', 'o')
    .git('checkout', '-q', 'main')
    .write('d/c', 'm\n')
    .git('commit', '-qam', 'm')
    .fails('merge', 'o');

const ROWS: Record<string, [setup: (r: Repo) => unknown, lines: string[], cwd?: string]> = {
  'a directory gets a new name': [same, ['-v d z', '-v z/e k', 'k/ z/']],
  'a directory into another': [same, ['-v d s', '-v s/d/e/ .', 's/d ./e/../x/']],
  'a directory to a name with a slash at the end': [same, ['d no/', '-v no/e no/more/']],
  'several files into a directory': [same, ['-v a b d', 'd/a d/b ./', '-n a b s', '-v b a s/t/']],
  'files and directories': [same, ['-n d a s', '-v d a s', '-v s/x s/t/y s/d/e ud']],
  'from a directory below': [same, ['-v ../b ../x .', 'nope ../un .', 'c b nope', '. ..'], 'd'],
  'a directory with changes of all kinds': [
    (r) =>
      r
        .write('d/c', 'staged\n')
        .git('add', 'd/c')
        .write('d/c', 'more\n')
        .write('d/new', 'new\n')
        .git('add', 'd/new')
        .chmod('d/e/f', 0o755)
        .link('c', 'd/l')
        .git('add', 'd/l'),
    ['-v d z'],
  ],
  'a directory with a file taken out of the index': [
    (r) => r.git('rm', '-q', '--cached', 'd/c'),
    ['-v d s'],
  ],
  'a directory with a file gone': [(r) => r.rm('d/c'), ['-v d z', '-n d z', '-kv d a s']],
  'a directory gone': [(r) => r.rm('d'), ['d s', '-k d a s']],
  'a directory with a conflict': [stopped, ['-v d s', '-kv d s', '-kv d a s']],
  'a directory where the index has what the disk has not': [
    (r) => r.write('z/c', 'z\n').write('y', 'y\n').git('add', 'z', 'y').rm('z').rm('y'),
    ['d z', 'x y'],
  ],
  'refusals of a directory': [
    (r) => r.mkdir('s/d').mkdir('s/ud'),
    ['d s', '-vf d s', '-k d s', 'd a', '-f d a', '-k d a', 'ud s', 'ud z', 'empty s', 'd d/e/z'],
  ],
  'a directory onto itself': [same, ['d d', 'd/ d', 'd d/e', 'd/e d/e/', '. s', '-k . a s']],
  'a slash or a dot at the end': [
    (r) =>
      r
        .write('d/b', 'old\n')
        .link('d', 'l')
        .link('a', 'la')
        .link('no', 'ln')
        .git('add', 'l', 'la', 'ln'),
    [
      ...['a a/', 'a a/.', '-f a a/', 'a/ a', 'la la/', 'a la/', 'b ln/', 'b no/.'],
      ...[
        'b ln/.',
        'x/. s',
        'x/./ s',
        'x/. z',
        'x/. z/',
        '-k a/. x/. s',
        'l/. s',
        'l/. z',
        'a/. s',
      ],
      ...[
        'empty z/',
        '-n d z/',
        'd a/',
        'x/. a/',
        '-n l z/',
        '-n l/ z/',
        'la z/',
        'ln z/',
        'a/ z/',
      ],
      // Git 2.56 refuses a path below a link where no file is yet: shell/git-2-56-answers.
      ...['b l/.', '-f b l/.', '-kv a a/ s/.', 'l/ s', '-v s/l ./', 'd s/.', '-n s/d/. x'],
    ],
  ],
  'dots at the end': [
    (r) => r.link('d', 'l').link('a', 'la').git('add', 'l', 'la').write('b', 'edited\n'),
    [
      ...[
        '-f a b/y/..',
        '-f a/y/.. b',
        'a s/..',
        'd s/..',
        'd/e/.. s',
        'd/e/.. s/t',
        'd/e/../ z',
        '-f l b/.',
      ],
      ...['-n d z/.', '-n d b/.', 'd b/', '-n l z/.', '-n l b/', '-n l/ z/.', '-f a la/.', 'a b//'],
      ...['a ./b/.', 'd ./', '-n d// z//', '-v a// s/x/..', 'd z/y/..'],
    ],
  ],
  'dots at the end, from a directory below': [
    same,
    ['.. ../../z', '../ ../../z', '../.. ../../z', './ ../../z', 'f ..', '../f ../../s/..'],
    'd/e',
  ],
  'a file of the index is a directory, and there is one of the name': [
    (r) => r.rm('a').write('a/q', 'q\n').write('s/a/z', 'z\n'),
    ['a s', '-kv a b s'],
  ],
  'onto a conflict whose file is gone': [
    (r) => stopped(r).rm('d/c').write('s/c', 's\n').git('add', 's/c'),
    ['-v b d/c', 's/x d'],
  ],
  'a directory over a conflict whose directory is gone': [
    (r) => stopped(r).write('q/c', 'q\n').write('q/r', 'r\n').git('add', 'q').rm('d'),
    ['-v q d'],
  ],
  'dots out of the repository': [
    same,
    ['a ../', '../ a', '.././ b s', 'd/.. ..', 'a/.. s/..', '-k b/.. .'],
  ],
  '-k has no long name': [same, ['--k a s', '--no-k a s', '-kk a nope s']],
  'where a directory cannot go': [
    (r) => r.link('d', 'ld').git('add', 'ld'),
    ['a b ld', 'x ld', 'x/e ld/', '-v ld z'],
  ],
  'refusals of several': [
    same,
    [
      'a b d/c',
      'a b nope',
      '-k a b nope/',
      'a b a',
      '-v a nope d',
      '-n a nope d',
      '-n a d/e un s',
      'a a d',
      '-f a a d',
      'd d s',
      'd/e x/e s',
      'a b .',
      'a/ b s',
      'a b ../s',
    ],
  ],
  'a directory and what is in it': [
    same,
    [
      'd/c d s',
      'd d/c s',
      'd/e/f d d/c s',
      '-k d d/e s',
      '-n nope d d/e s',
      '-n d d/e s',
      '-k d/un d s',
      '-kn ud ud/x s',
    ],
  ],
  '-k passes over what cannot move': [
    (r) => r.write('s/a', 'z\n'),
    ['-kv a nope un ud empty b s', '-k nope z', '-k', '-k d', '-kv d d s', '-nk un x/e nope d'],
  ],
  '-f over files': [
    (r) => r.write('s/a', 'z\n').write('s/b', 'z\n').git('add', 's/a'),
    ['a b s', '-fv a b s', '-fvk d/c d/e/f s/x'],
  ],
  // Named by the index, a change of it is not one that `switch` and `revert` may overwrite.
  'to a name the ignore rules cover': [
    (r) => r.write('a', 'edited\n').write('d/c', 'staged\n').git('add', 'd/c'),
    ['a a.log', '-v b d/e/f x', 'x/b x/e/b.log', 'd d.log', 'un un.log', '-k d.log/c un s.log s'],
  ],
  'over an ignored file': [
    (r) => r.write('k.log', 'k\n').write('b', 'edited\n'),
    ['a k.log', '-fv b k.log', '-f a d/e/k.log', '-f d/e k.log'],
  ],
  'into an ignored directory': [
    (r) => r.write('.gitignore', '/out/\n').git('add', '.gitignore').mkdir('out'),
    ['-v a d/c out', 's out/', 'out/s/t out/a z', 'out/s/x out/y'],
  ],
  'a file where a directory was, and the other way': [
    (r) => r.rm('d/c').write('d/c/q', 'q\n'),
    ['-v d s', 'd/c z', '-n a d/c s', 'a s'],
  ],
};

describe('beside git', () => {
  for (const [name, [setup, lines, cwd]] of Object.entries(ROWS)) {
    it(name, async () => {
      const words = lines.map((line) => ['mv', ...line.split(' ')]);
      const { git, rifty } = await session(setup, words, cwd);
      expect(rifty).toEqual(git);
    });
  }
});

it('an entry stays assumed unchanged', async () => {
  const r = await pair();
  for (const path of ['a', 'b', 'd/c', 'd/e', 's/x']) r.write(path, `${path}\n`);
  r.oracle('add', '.');
  r.oracle('commit', '-qm', 'one');
  r.oracle('update-index', '--assume-unchanged', 'a', 'd/c');
  r.takeOver();
  for (const line of ['d s', 'a a2', 'b b2']) {
    const args = ['mv', ...line.split(' ')];
    expect(await r.rifty(...args)).toEqual(r.oracle(...args));
  }
  expect(indexOf(r, '-v')).toBe(r.oracle('ls-files', '-s', '-v').stdout);
});

type Pair = Awaited<ReturnType<typeof pair>>;
/** `d/e` in conflict. */
const conflicted = (r: Pair): void => {
  r.oracle('checkout', '-qb', 'o');
  r.write('d/e', 'o\n');
  r.oracle('commit', '-qam', 'o');
  r.oracle('checkout', '-q', 'main');
  r.write('d/e', 'm\n');
  r.oracle('commit', '-qam', 'm');
  expect(r.oracle('merge', 'o').status).toBe(1);
};
/** Here the index, HEAD or the stages of a conflict would be lost. */
const REFUSED: Record<string, [feature: string, setup: (r: Pair) => unknown, lines: string[]]> = {
  'into .git, by any of its names': [
    'git.mv.into-git-dir',
    (r) => {
      r.link('.git', 'lg');
      r.link('.', 'here');
      r.oracle('add', 'lg', 'here');
    },
    [
      ...['a .git', '-n a .git', '-v d .git/k', '-k a .GIT', 'd d2/.git', 'd git~1', '-k d a .git'],
      ...['b d/.git.', 'a .git\\k', 'a d/.git\\k', '-f a .git/index', '-f a .git/HEAD'],
      ...['a lg/', '-f a lg/index', '-f a lg/config', 'a lg/index.lock', 'd lg/refs'],
      ...['-k d a lg/objects', 'a here/lg/x', 'a here/.git/x', 'lg here/lg/y'],
    ],
  ],
  'over the .git file of a submodule or a worktree, and into what it names': [
    'git.mv.into-git-dir',
    (r) => {
      r.mkdir('.git/modules');
      r.oracle('init', '-q', '--separate-git-dir', '.git/modules/lib', 'lib');
      r.write('lib/f', 'f\n');
      r.oracle('-C', 'lib', 'add', 'f');
      r.oracle('-C', 'lib', 'commit', '-qm', 'lib');
      r.oracle('add', 'lib');
      r.oracle('worktree', 'add', '-q', '-b', 'w', 'wt');
      r.link('.git/modules/lib', 'lm');
      r.link('.git/worktrees/wt', 'lw');
      r.link('lib', 'll');
      expect(r.oracle('status', '-s').stdout).toContain('A  lib\n');
    },
    [
      ...['-f a lib/.git', '-f a lib/x/../.git', '-f a ll/.git', '-f a wt/.git', 'a lib/.git/k'],
      ...['a lm/k', '-f a lm/HEAD', '-f a lm/index', 'd lm/refs', 'a lw/k', '-f a lw/HEAD'],
    ],
  ],
  'out of .git': [
    'git.mv.into-git-dir',
    (r) => {
      r.write('lg/HEAD', 'x\n');
      r.oracle('add', 'lg');
      r.remove('lg');
      r.link('.git', 'lg');
    },
    ['lg/HEAD h', '-k a lg/HEAD d'],
  ],
  'a file where a conflict has its directory': [
    'git.mv.over-conflict',
    (r) => {
      conflicted(r);
      r.remove('d');
    },
    ['b d', '-n b d', '-f b d', '-k b d'],
  ],
  'below the name of a conflict': [
    'git.mv.over-conflict',
    (r) => {
      r.write('s/x', 'x\n');
      r.oracle('add', 's');
      r.oracle('commit', '-qm', 's');
      conflicted(r);
      r.remove('d/e');
      r.mkdir('d/e');
    },
    ['b d/e', 'a b d/e', 's d/e/k', '-k nope a d/e'],
  ],
};
for (const [name, [feature, setup, lines]] of Object.entries(REFUSED)) {
  it(`refused by name, and nothing moves: ${name}`, async () => {
    const r = await pair();
    setup(r);
    r.takeOver();
    const before = r.state();
    for (const line of lines) {
      const said = await r.rifty('mv', ...line.split(' '));
      expect(said, line).toMatchObject({ status: 128, stderr: expect.stringContaining(feature) });
      expect(r.state(), line).toEqual(before);
    }
  });
}

it('a submodule, alone or in a directory, empty as `git clone` leaves it, stays with what is beside it', async () => {
  const link = `160000,${'1'.repeat(40)},d/lib`;
  const setup = (r: Repo) => r.git('update-index', '--add', '--cacheinfo', link).mkdir('d/lib');
  const lines = ['d/lib lob', 'd z', 'a d s', '-k a d s'].map((line) => ['mv', ...line.split(' ')]);
  const { rifty } = await session(setup, lines);
  for (const said of rifty.said) {
    expect(said).toMatchObject({ code: 128, err: expect.stringContaining('git.mv.submodule') });
  }
  expect(rifty.index).toBe((await session(setup, [])).git.index);
});

it('a directory to where no directory is', async () => {
  const { git, rifty } = await session(same, [
    ['mv', 'd', 'no/z'],
    ['mv', 'd', 's/x/z'],
  ]);
  expect(rifty.said.map((said) => (said as { err: string }).err)).toEqual([
    "fatal: renaming 'd' failed: No such file or directory\n",
    "fatal: renaming 'd' failed: Not a directory\n",
  ]);
  expect({ ...rifty, said: [] }).toEqual({ ...git, said: [] });
});

it('two directories of one name: the second does not fit', async () => {
  const setup = (r: Repo) => r.git('rm', '-q', 'x/e/f');
  const { git, rifty } = await session(setup, [['mv', 'd/e', 'x/e', 's']]);
  // git 2.56 names the destination too.
  const said = JSON.parse(JSON.stringify(git.said).replace(/ to '[^']*'(?= failed)/, ''));
  expect(rifty.said).toEqual(said);
  // The index stays as it was: with -k git writes names into it that the disk does not have.
  expect({ ...rifty, said: [] }).toEqual({ ...git, said: [] });
});
