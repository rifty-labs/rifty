/** `git symbolic-ref <name>` beside the host's git: reading only (A15). */
import { beforeAll, expect, it } from 'vitest';
import { Repo, base, session } from './_host-git.ts';

beforeAll(() => {
  new Repo(base)
    .mkdir('.')
    .git('init', '-qb', 'main')
    .git('commit', '--allow-empty', '-qm', 'one')
    .git('update-ref', 'refs/remotes/origin/main', 'HEAD')
    .git('symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main');
});

const sr = (...args: string[]) => ['symbolic-ref', ...args];

it('reads HEAD and a remote HEAD, whole or short', async () => {
  const { rifty, git } = await session(
    (r) => r,
    [
      sr('HEAD'),
      sr('--short', 'HEAD'),
      sr('-q', 'HEAD'),
      sr('--short', '--no-short', 'HEAD'),
      sr('--recurse', '--quiet', 'HEAD'),
      sr('refs/remotes/origin/HEAD'),
      sr('--short', 'refs/remotes/origin/HEAD'),
      sr('origin/HEAD'),
    ],
  );
  expect(git.said[1]).toMatchObject({ code: 0, out: 'main\n' });
  expect(git.said[6]).toMatchObject({ code: 0, out: 'origin/main\n' });
  expect(rifty).toEqual(git);
});

it('a short name another ref answers to keeps what tells them apart', async () => {
  const { rifty, git } = await session(
    (r) => r.git('tag', 'main').git('update-ref', 'refs/main', 'HEAD').git('pack-refs', '--all'),
    [sr('--short', 'HEAD'), sr('--short', 'refs/remotes/origin/HEAD')],
  );
  expect(git.said.map((said) => (said as { out: string }).out)).toEqual([
    'heads/main\n',
    'origin/main\n',
  ]);
  expect(rifty).toEqual(git);
  // Only a rule before its own counts: `refs/remotes/main` comes after `refs/heads/main`.
  const later = await session(
    (r) => r.git('update-ref', 'refs/remotes/main', 'HEAD'),
    [sr('--short', 'HEAD')],
  );
  expect(later.git.said[0]).toMatchObject({ out: 'main\n' });
  expect(later.rifty).toEqual(later.git);
});

it('follows a row of symbolic refs, up to the fifth', async () => {
  const row = (r: Repo, names: string[]) => {
    for (const [i, name] of names.slice(0, -1).entries())
      r.git('symbolic-ref', name, names[i + 1] as string);
    return r;
  };
  const four = ['HEAD', 'refs/heads/a', 'refs/heads/b', 'refs/heads/c', 'refs/heads/main'];
  const five = ['HEAD', 'refs/heads/a', 'refs/heads/b', 'refs/heads/c', 'refs/heads/d', 'main'];
  const lines = [sr('HEAD'), sr('--short', 'HEAD'), sr('refs/heads/b'), sr('-q', 'HEAD')];
  expect((await session((r) => row(r, four), lines)).rifty).toEqual(
    (await session((r) => row(r, four), lines)).git,
  );
  const long = await session((r) => row(r, five), lines);
  expect(long.git.said[0]).toMatchObject({ code: 128, err: 'fatal: No such ref: HEAD\n' });
  expect(long.rifty).toEqual(long.git);
});

it('a detached HEAD, a ref that is no symbolic one, a name git reads no ref by', async () => {
  const { rifty, git } = await session(
    (r) => r.git('checkout', '-q', '--detach'),
    [
      sr('HEAD'),
      sr('-q', 'HEAD'),
      sr('--short', '-q', 'HEAD'),
      sr('refs/heads/main'),
      sr('-q', 'refs/heads/main'),
      sr('main'),
      sr('FOO'),
      sr('-q', 'FOO'),
      sr('refs/heads'),
      sr(''),
      sr('bad..name'),
      sr('-q', 'bad..name'),
    ],
  );
  expect(rifty).toEqual(git);
});

it('a broken ref on the way: git reads none by the first name', async () => {
  const broken = {
    dots: 'ref: bad..name',
    none: 'ref: ',
    blank: 'ref: refs/heads/main x',
    out: 'ref: ../file',
    config: 'ref: config',
    text: 'garbage',
    empty: '',
    leads: 'ref: refs/heads/text',
  };
  const names = Object.keys(broken).map((name) => `refs/heads/${name}`);
  const { rifty, git } = await session(
    (r) => {
      r.write('file', 'ref: refs/heads/main\n');
      for (const [name, text] of Object.entries(broken))
        r.write(`.git/refs/heads/${name}`, `${text}\n`);
      return r;
    },
    [...names.flatMap((name) => [sr(name), sr('-q', '--short', name)]), sr('-q', 'config')],
  );
  for (const said of git.said) expect(said).toMatchObject({ code: 128, out: '' });
  expect(rifty.said).toEqual(git.said);
});

it('an unborn branch', async () => {
  const { rifty, git } = await session(
    (r) => r.git('checkout', '-q', '--orphan', 'new'),
    [sr('HEAD'), sr('--short', 'HEAD')],
  );
  expect(rifty).toEqual(git);
});

it('usage', async () => {
  const { rifty, git } = await session(
    (r) => r,
    [sr(), sr('--nope', 'HEAD'), sr('a', 'b', 'c'), sr('-d', 'a', 'b'), sr('-x')],
  );
  expect(rifty).toEqual(git);
});

it('a write, --delete, --no-recurse and -m are refused by name, and nothing changes', async () => {
  const { rifty, git } = await session(
    (r) => r,
    [
      sr('HEAD', 'refs/heads/other'),
      sr('-d', 'refs/remotes/origin/HEAD'),
      sr('--no-recurse', 'HEAD'),
      sr('-m', 'why', 'HEAD'),
    ],
  );
  expect(rifty.said).toMatchObject(
    ['write', 'delete', 'no-recurse', 'm'].map((what) => ({
      code: 128,
      out: '',
      err: `Not implemented: git.symbolic-ref.${what}\n`,
    })),
  );
  expect(rifty.head).toBe('ref: refs/heads/main\n');
  expect(git.head).toBe('ref: refs/heads/other\n');
});
