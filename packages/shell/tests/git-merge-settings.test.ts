/** `git merge` under `merge.ff` and its flags, and a `cherry-pick` with nothing to add, beside git. */
import { mkdirSync } from 'node:fs';
import { beforeAll, expect, it } from 'vitest';
import { Repo, base, both, native, session } from './_host-git.ts';

// `ahead` is one commit on from `main`, `side` left it before its last commit.
// `alias` is an annotated tag of `ahead` with no ref by its own name.
beforeAll(() => {
  mkdirSync(base);
  new Repo(base)
    .git('init', '-q', '-b', 'main')
    .write('a', 'base\n')
    .write('b', 'base\n')
    .git('add', '.')
    .git('commit', '-qm', 'base')
    .git('checkout', '-qb', 'side')
    .write('b', 'side\n')
    .git('commit', '-qam', 'side')
    .git('checkout', '-q', 'main')
    .write('a', 'main\n')
    .git('commit', '-qam', 'main')
    .git('checkout', '-qb', 'ahead')
    .write('b', 'side\n')
    .git('commit', '-qam', 'the same change as side')
    .git('tag', '-a', 'v', '-m', 'v')
    .git('tag', 'alias', 'v')
    .git('tag', '-d', 'v')
    .git('tag', '-a', 'silent', '-m', '')
    .git('checkout', '-q', 'main');
});

type Side = Awaited<ReturnType<typeof both>>['git'];
/** Without advice, which changes with git's versions, and the id a message goes into. */
const seen = ({ code, err, tip, index, status, files }: Side) => {
  return { code, err: err.replace(/^hint:.*\n/gm, ''), tip, index, status, files };
};

it.each(
  [undefined, 'only', 'false', 'true', 'often', '0'].flatMap((ff) =>
    ['', '--ff', '--no-ff', '--ff-only', '--ff-only --no-ff', '--no-ff --ff-only'].flatMap(
      (flags) => ['ahead', 'side'].map((branch) => [ff, flags, branch] as const),
    ),
  ),
)('merge.ff %s, flags %j, %s', async (ff, flags, branch) => {
  const { git, rifty } = await both(
    (repo) => void (ff && repo.git('config', 'merge.ff', ff)),
    `merge ${flags ? `${flags} ` : ''}${branch}`,
  );
  expect(seen(rifty)).toEqual(seen(git));
});

it.each(['', 'staged '])('merge --no-ff over %swork in the way', async (staged) => {
  const { git, rifty } = await both((repo) => {
    repo.write('b', 'mine\n');
    if (staged) repo.git('add', 'b');
  }, 'merge --no-ff ahead');
  expect(seen(rifty)).toEqual(seen(git));
  expect(rifty.files).toContain('b mine\n');
});

it.each(['alias', '--ff alias', '--no-ff alias', '--ff-only alias', 'ID', 'SHORT'])(
  'merge %s: a tag gone from its name',
  async (args) => {
    const [id = ''] = native(base, ['rev-parse', 'alias']).out.split('\n');
    const line = args.replace('ID', id).replace('SHORT', id.slice(0, 9));
    const { git, rifty } = await both(() => {}, `merge ${line}`);
    expect(seen(rifty)).toEqual(seen(git));
  },
);

// The id is of the message too.
it.each(['silent', 'alias'])('a merge of the tag %s is the same commit', async (tag) => {
  const lines = [
    ['merge', '--no-ff', tag],
    ['rev-parse', 'HEAD'],
  ];
  const { git, rifty } = await session(() => {}, lines);
  expect(rifty.said[1]).toEqual(git.said[1]);
});

it.each([
  ['', '--no-ff ahead'],
  ['false', 'ahead'],
  ['only', 'ahead'],
  ['false', '--ff ahead'],
])('merge before the first commit, merge.ff %j, %s', async (ff, args) => {
  const { git, rifty } = await both((repo) => {
    repo.git('checkout', '-q', '--orphan', 'new').git('rm', '-rfq', '.');
    if (ff) repo.git('config', 'merge.ff', ff);
  }, `merge ${args}`);
  expect(seen(rifty)).toEqual(seen(git));
});

it('merge --ff-only of another history', async () => {
  const { git, rifty } = await both((repo) => {
    repo.git('checkout', '-q', '--orphan', 'other').git('commit', '-qm', 'other');
    repo.git('checkout', '-q', 'main');
  }, 'merge --ff-only other');
  expect(seen(rifty)).toEqual(seen(git));
});

it('merge of what is already there, --no-ff', async () => {
  const { git, rifty } = await both(() => {}, 'merge --no-ff main');
  expect(seen(rifty)).toEqual(seen(git));
});

it.each([
  ['is there already', (repo: Repo) => repo.git('checkout', '-q', 'ahead')],
  [
    'is there already, over an edit',
    (repo: Repo) => repo.git('checkout', '-q', 'ahead').write('a', 'mine\n'),
  ],
  [
    'changes nothing itself',
    (repo: Repo) =>
      repo
        .git('checkout', '-q', 'side')
        .git('commit', '-q', '--allow-empty', '-m', 'nothing')
        .git('checkout', '-q', 'main'),
  ],
])('cherry-pick of a commit that %s: 1 and no commit', async (_, setup) => {
  const { git, rifty } = await both((repo) => void setup(repo), 'cherry-pick side');
  expect({ ...seen(rifty), err: '' }).toEqual({ ...seen(git), err: '' });
  expect(rifty.refs).toBe(git.refs);
  expect(rifty.err).toBe(
    `${git.err.split('\n', 1)[0]}\nNothing was committed, and no cherry-pick is in progress.\n`,
  );
});

it('cherry-pick of a commit that is there already, over staged work', async () => {
  const { git, rifty } = await both(
    (repo) => void repo.git('checkout', '-q', 'ahead').write('a', 'mine\n').git('add', 'a'),
    'cherry-pick side',
  );
  expect(rifty).toEqual(git);
});
