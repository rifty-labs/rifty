import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { syncMirror } from '@riftydev/vfs';
import { installMemoryFs } from '@riftydev/vfs/internal';
import { beforeAll, expect, it } from 'vitest';
import { Shell } from '../src/index.ts';
import {
  ENV,
  Repo,
  base,
  both,
  load,
  native,
  older,
  root,
  save,
  session,
  state,
} from './_host-git.ts';

beforeAll(() => {
  mkdirSync(base);
  new Repo(base)
    .git('init', '-b', 'main')
    .write('a', 'base\n')
    .write('b', 'base\n')
    .link('a', 'link')
    .write('gone', 'delete\n')
    .git('add', '.')
    .git('commit', '-m', 'base')
    .write('a', 'mine')
    .git('stash', 'push', '-m', 'user');
});

function edit(r: Repo) {
  r.write('a', 'staged\n')
    .chmod('a', 0o755)
    .rm('gone')
    .rm('link')
    .link('b', 'link')
    .write('new', 'added\n');
  writeFileSync(join(r.dir, 'b'), Buffer.from([0, 255, 1]));
  r.git('add', '-A').write('a', 'working\n').write('new', 'other\n').write('loose', 'untracked\n');
  writeFileSync(join(r.dir, 'b'), Buffer.from([0, 254, 2]));
}

for (const short of [true, false])
  it(`native stash create → store ${short ? 'short' : 'full'} → reset → restore both versions → drop`, async () => {
    const oid = (r: Repo) => native(r.dir, ['stash', 'create']).out.trim();
    // The host creates the same objects in each copy (fixed author and date).
    const setup = (r: Repo) => {
      edit(r);
      return oid(r);
    };
    const source = join(root, `native-${short}`);
    cpSync(base, source, { recursive: true, verbatimSymlinks: true });
    const id = setup(new Repo(source));
    const pair = await session(setup, [
      [
        'stash',
        'store',
        '--quiet',
        '--message',
        'lint-staged automatic backup',
        short ? id.slice(0, 7) : id,
      ],
      ['stash', 'list', '--format=%H %gs', '-z'],
      ['reset', '--hard', 'HEAD'],
      ['stash', 'apply', '--quiet', '--index', short ? '0' : id],
      ['stash', 'drop', '--quiet', '0'],
      ['stash', 'list', '--format=%H %gs', '-z'],
    ]);
    expect(pair.rifty).toEqual(pair.git);
  });

it('quiet push and pop --index keep untracked files and restore binary bytes', async () => {
  const pair = await session(edit, [
    ['stash', 'push', '--quiet'],
    ['stash', 'pop', '--quiet', '--index', '0'],
  ]);
  expect(pair.rifty).toEqual(pair.git);
  expect(syncMirror().readFileBytesSync('/r/b')).toEqual(new Uint8Array([0, 254, 2]));
});

it('host git reads both snapshots created and stored by the shell', async () => {
  const dir = join(root, 'back');
  const source = join(root, 'source');
  cpSync(base, source, { recursive: true, verbatimSymlinks: true });
  edit(new Repo(source));
  const expected = state(source);
  installMemoryFs();
  load(source, '/r');
  const shell = new Shell({ cwd: '/r', env: ENV });
  const run = async (line: string) => {
    const result = await shell.run(`git ${line}`);
    expect(result.exitCode, result.stderr).toBe(0);
    return result.stdout.trim();
  };
  const id = await run('stash create');
  await run(`stash store -q -m backup ${id}`);
  await run('reset --hard HEAD');
  save('/r', dir);
  new Repo(dir).git('stash', 'apply', '--index', '0').git('stash', 'drop', '0');
  expect(state(dir)).toEqual(expected);
  expect(readFileSync(join(dir, 'b'))).toEqual(Buffer.from([0, 254, 2]));
});

for (const kind of ['staged', 'worktree', 'dirty', 'untracked'])
  it(`--index conflict ${kind}`, async () => {
    const pair = await both((r) => {
      r.write('a', 'other\n').write('b', 'staged\n');
      if (kind !== 'worktree') r.git('add', 'b');
      if (kind === 'untracked') r.write('extra', 'added').git('add', 'extra');
      r.write('b', 'working\n').git('stash', 'push');
      if (kind === 'untracked') r.write('extra', 'mine');
      else r.write('b', 'mine\n');
      if (kind === 'staged' || kind === 'worktree') r.git('add', 'b');
    }, 'stash apply --quiet --index 0');
    // Here 1 also of git 2.56: a merge conflict. The rest: see `sameRefusal`.
    expect(pair.git.code).toBe(older || kind === 'worktree' ? 1 : 128);
    expect(pair.rifty).toEqual({ ...pair.git, code: 1 });
  });

it('two shells store at once without losing either entry or the previous stash', async () => {
  installMemoryFs();
  load(base, '/r');
  const shell = () => new Shell({ cwd: '/r', env: ENV });
  const run = async (line: string) => {
    const result = await shell().run(line);
    expect(result.exitCode, result.stderr).toBe(0);
    return result.stdout.trim();
  };
  const older = await run('git stash list --format=%H');
  const one = await run('echo one >a && git stash create');
  const two = await run('echo two >a && git stash create');
  await Promise.all([one, two].map((id) => run(`git stash store --quiet ${id}`)));
  const lines = (await run('git stash list --format=%H')).split('\n');
  expect(lines.pop()).toBe(older);
  expect(lines.sort()).toEqual([one, two].sort());
});

/** Where stash refuses, git 2.56 answers 128 and keeps 1 for merge conflicts. Rifty's codes there are
 * still those of git 2.53 (backlog `shell/git-2-56-answers`). */
const refusal = older ? 1 : 128;
function sameRefusal({ git, rifty }: Awaited<ReturnType<typeof both>>) {
  expect(git.code).toBe(refusal);
  expect(rifty).toEqual({ ...git, code: 1 });
}

const lines = (kind: string): ((r: Repo) => void) => {
  const only = (r: Repo) =>
    r.write('a', 'other\n').write('b', 'staged\n').git('add', '.').git('stash', 'push');
  return {
    // A path that has the saved version already does not take its patch again.
    'one of two paths staged': (r: Repo) => only(r).write('a', 'other\n').git('add', 'a'),
    'all staged beside another change': (r: Repo) =>
      only(r).write('a', 'other\n').write('b', 'staged\n').write('new', 'x').git('add', '.'),
    'the whole index restored': (r: Repo) =>
      only(r).write('a', 'other\n').write('b', 'staged\n').git('add', '.'),
    'a deletion made already': (r: Repo) =>
      r.rm('gone').write('b', 'staged\n').git('add', '.').git('stash', 'push').git('rm', 'gone'),
    'a second time over a new partially staged file': (r: Repo) =>
      r
        .write('n', 'one\n')
        .git('add', 'n')
        .write('n', 'two\n')
        .git('stash', 'push')
        .git('stash', 'apply', '--index'),
  }[kind] as (r: Repo) => void;
};
for (const kind of [
  'one of two paths staged',
  'all staged beside another change',
  'the whole index restored',
  'a deletion made already',
  'a second time over a new partially staged file',
])
  it(`pop --index: ${kind}`, async () => {
    const pair = await both(lines(kind), 'stash pop --quiet --index 0');
    if (kind === 'the whole index restored') expect(pair.rifty).toEqual(pair.git);
    else sameRefusal(pair);
  });

it('apply of an unknown object id', async () => {
  sameRefusal(await both(() => {}, 'stash apply --quiet --index deadbeef'));
});

const lose = (r: Repo, rev: string) => {
  const id = native(r.dir, ['rev-parse', rev]).out.trim();
  r.rm(`.git/objects/${id.slice(0, 2)}/${id.slice(2)}`);
};

it('a staged version whose object is gone is no backup', async () => {
  const pair = await both((r) => {
    r.write('b', 'only copy\n').git('add', 'b');
    lose(r, ':b');
  }, 'stash create');
  expect(pair.git.err).toContain('Cannot save the current index state');
  sameRefusal(pair);
  // Neither does pop put it into the index and forget the stash.
  const pop = await both((r) => {
    r.write('b', 'staged\n').git('add', 'b').write('b', 'work\n').git('stash', 'push');
    lose(r, 'stash^2:b');
  }, 'stash pop --index 0');
  expect(pop.git.code).toBe(refusal);
  expect(pop.rifty.code).not.toBe(0);
  for (const key of ['refs', 'index', 'files'] as const)
    expect(pop.rifty[key]).toEqual(pop.git[key]);
});

it('pop --index keeps the stash when the index names its lost object already', async () => {
  const pop = await both((r) => {
    r.write('b', 'staged\n').git('add', 'b').write('b', 'base\n').git('stash', 'push');
    r.write('b', 'staged\n').git('add', 'b');
    lose(r, ':b');
  }, 'stash pop --index 0');
  expect(pop.git.code).toBe(refusal);
  expect(pop.rifty.code).not.toBe(0);
  expect(pop.rifty.refs).toEqual(pop.git.refs);
});

for (const [kind, save] of Object.entries({
  'a version only staged': (r: Repo) =>
    r.write('b', 'staged\n').git('add', 'b').write('b', 'base\n'),
  'a deletion only staged': (r: Repo) => r.git('rm', '--cached', 'b'),
}))
  for (const edited of [true, false])
    it(`pop --index: ${kind}, the file ${edited ? 'edited since' : 'as it was'}`, async () => {
      const pair = await both((r) => {
        save(r).git('stash', 'push');
        if (edited) r.write('b', 'mine\n');
      }, 'stash pop --quiet --index 0');
      // Git says «Already up to date.» of the worktree here, quiet or not.
      const out = pair.git.out.replace('Already up to date.\n', '');
      const git = { ...pair.git, out };
      if (edited) sameRefusal({ ...pair, git });
      else expect(pair.rifty).toEqual(git);
    });

it('drop removes a stash that nobody can read any more, and reads no index for it', async () => {
  for (const spoil of [
    (r: Repo) => lose(r, 'stash:d'),
    (r: Repo) => r.write('later', 'x').git('add', '-N', 'later'),
  ]) {
    const pair = await both((r) => {
      spoil(r.write('d/x', 'work\n').git('add', 'd').git('stash', 'push'));
    }, 'stash drop --quiet 0');
    expect(pair.git.code).toBe(0);
    expect(pair.rifty).toEqual(pair.git);
  }
});
