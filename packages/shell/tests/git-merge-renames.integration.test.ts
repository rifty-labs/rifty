import { dirname } from 'node:path';
import { resetSyncMirror } from '@riftydev/vfs/internal';
import { afterEach, expect, it, onTestFinished } from 'vitest';
import { gitHttpBackendAvailable, startGitServer } from './_git-http-server.ts';
import { type Repo, pair } from './_git-pair.ts';

afterEach(() => resetSyncMirror());

type Change = (repo: Repo) => Promise<void>;
/** Contents by path. */
type Tree = Record<string, string>;

async function diverge(ours: Change, theirs: Change) {
  const repo = await pair();
  const { both, write } = repo;
  write('a', 'first line\nsecond line\nthird line\n');
  write('empty', '');
  write('x/y/empty', '');
  write('twin/a/f', 'twin\n');
  for (const [n, text] of ['same', 'same', 'three', 'four'].entries())
    write(`even/y/${n + 1}`, `even ${text}\n`);
  write('twin/b/f', 'twin\n');
  write('w/top', 'top\n');
  write('w/top2', 'top2\n');
  write('w/y/z', 'below\n');
  write('one/1', 'one\n');
  write('two/2', 'two\n');
  write('LICENSE', 'do as you like\n');
  write('pkg/one/LICENSE', 'do as you like\n');
  write('pkg/two/LICENSE', 'do as you like\n');
  write('pkg/two/main', 'main\n');
  write('twins/1', 'export {};\n');
  write('twins/2', 'export {};\n');
  repo.link('some/where/else', 'link');
  write('x/y/z', `${lines}deep\n`);
  write('x/y/z2', `${lines}deep, another\n`);
  write('x/y/z3', `${lines}a third one\n`);
  await both('add', '-A');
  await both('commit', '-m', 'longer');
  await both('checkout', '-b', 'side');
  await theirs(repo);
  write('side-only', 'from side\n');
  await both('add', '-A');
  await both('commit', '-m', 'side');
  await both('checkout', 'main');
  await ours(repo);
  await both('add', '-A');
  await both('commit', '-m', 'ours');
  repo.takeOver();
  write('b', 'local work\n');
  write('untracked', 'keep\n');
  return repo;
}

const lines = Array.from({ length: 9 }, (_, i) => `line ${i}\n`).join('');
const remove: Change = ({ both }) => both('rm', 'a');
const move: Change = ({ both }) => both('mv', 'a', 'moved');
const edited: Change = async (repo) => {
  await move(repo);
  repo.write('moved', 'first line\nsecond line\nedited\n');
};
const cases: [string, Change, Change, string][] = [
  ['rename/delete', remove, move, 'a'],
  ['rename/delete', move, remove, 'a'],
  ['rename/rename', move, ({ both }) => both('mv', 'a', 'other'), 'a'],
  [
    'rename/delete',
    async (repo) => {
      await move(repo);
      repo.chmod('moved', 0o755);
    },
    remove,
    'a',
  ],
];

for (const verb of ['merge', 'cherry-pick']) {
  it.each(cases)(
    `${verb} refuses %s before writing (case %#)`,
    async (kind, ours, theirs, path) => {
      const { state, rifty, oracle } = await diverge(ours, theirs);
      const real = oracle(verb, 'side');
      expect(real.status).toBe(1);
      expect(real.stdout).toContain(`CONFLICT (${kind})`);
      const before = state();
      const mine = await rifty(verb, 'side');
      expect(mine.status).toBe(128);
      expect(mine.stderr).toContain(`Not implemented: git.${verb}.rename-conflict`);
      expect(mine.stderr).toContain(`Paths: ${path})`);
      expect(state()).toEqual(before);
    },
  );
}

it.skipIf(!gitHttpBackendAvailable()).each([true, false])(
  'pull fetches but refuses rename/delete (local rename %s)',
  async (local) => {
    const { cwd, disk, state, rifty, oracle } = await diverge(
      local ? move : remove,
      local ? remove : move,
    );
    const { server, port } = await startGitServer(dirname(cwd));
    onTestFinished(() => void server.close());
    const real = oracle('pull', '--no-rebase', '.', 'side');
    expect(real.status).toBe(1);
    expect(real.stdout).toContain('CONFLICT (rename/delete)');
    const { files, index, HEAD, main } = state();
    const mine = await rifty('pull', '--no-rebase', `http://localhost:${port}/r/.git`, 'side');
    expect(mine.status).toBe(128);
    expect(mine.stderr).toContain('Not implemented: git.pull.rename-conflict');
    expect(state()).toMatchObject({ files, index, HEAD, main });
    expect(new TextDecoder().decode(disk.readFileBytesSync('/r/.git/FETCH_HEAD'))).toContain(
      new TextDecoder().decode(disk.readFileBytesSync('/r/.git/refs/heads/side')).trim(),
    );
  },
);

it.each([
  ['the same rename on both sides', move, move],
  ['an independent deletion and addition', remove, async ({ write }) => write('new', 'new file\n')],
  [
    'a moved directory beside a deletion',
    remove,
    async ({ write, remove }) => {
      remove('d/e');
      write('moved/e', 'd/e base\n');
    },
  ],
  [
    'a deletion on both sides beside an unrelated addition',
    remove,
    async (repo: Repo) => {
      await remove(repo);
      repo.write('new', 'different content entirely\n');
    },
  ],
  [
    'a new directory inside a moved one',
    async ({ both, write }) => {
      await both('mv', 'd', 'moved');
      write('ours', 'more\n');
    },
    async ({ write }) => write('d/new/file', 'new\n'),
  ],
  [
    'a new file above a moved directory',
    async ({ both }) => both('mv', 'x/y', 'moved'),
    async ({ write }) => write('x/new', 'new\n'),
  ],
  [
    'a rename both made beside a file like it',
    async (repo) => {
      await move(repo);
      repo.write('similar', 'first line\nsecond line\nanother\n');
    },
    move,
  ],
  [
    'a new file in a directory only part of which moved',
    ({ both }) => both('mv', 'x/y/z', 'z'),
    async ({ write }) => write('x/new', 'new\n'),
  ],
  [
    'a move both made of files alike, beside a new one',
    async (repo) => {
      await repo.both('mv', 'twins', 'pair');
      repo.write('ours', 'more\n');
    },
    ({ both }) => both('mv', 'twins', 'pair'),
  ],
  [
    'a new file above a directory whose files mostly went to one place',
    async ({ both, write }) => {
      write('here/n', 'n\n');
      write('there/n', 'nn\n');
      await both('mv', 'x/y/z', 'here/z');
      await both('mv', 'x/y/z2', 'here/z2');
      await both('mv', 'x/y/z3', 'there/z3');
      await both('rm', 'x/y/empty');
    },
    async ({ write }) => write('x/new', 'new\n'),
  ],
  [
    'an empty file beside a deleted one',
    async (repo) => {
      repo.remove('empty');
    },
    async (repo) => {
      repo.remove('empty');
      repo.write('hollow', '');
    },
  ],
  [
    'a file with the text of a deleted link',
    async (repo) => {
      repo.remove('link');
    },
    async (repo) => {
      repo.remove('link');
      repo.write('text', 'some/where/else');
    },
  ],
  [
    'packages with one licence: both moved one, ours has another less',
    async (repo) => {
      await repo.both('mv', 'pkg/two', 'libs');
      await repo.both('rm', '-r', 'pkg/one');
    },
    ({ both }) => both('mv', 'pkg/two', 'libs'),
  ],
  [
    'a new file in a deleted package, its licence like one that moved',
    async ({ both }) => {
      await both('mv', 'LICENSE', 'terms');
      await both('rm', '-r', 'pkg/two');
    },
    async ({ write }) => write('pkg/two/new', 'new\n'),
  ],
  [
    'a new file of the name another would move to',
    async ({ both, write }) => {
      await both('mv', 'one/1', 'elsewhere');
      write('two/3', 'three\n');
    },
    ({ both }) => both('mv', 'two/2', 'one/3'),
  ],
  [
    'a new directory inside a moved one, a new file in another',
    ({ both }) => both('mv', 'd/e', 'elsewhere'),
    async ({ write }) => {
      write('d/deep/new', 'new\n');
      write('one/new', 'new too\n');
    },
  ],
  [
    'a new file above a directory where equal files became one',
    async ({ both, write }) => {
      write('here/n', 'n\n');
      write('there/n', 'nn\n');
      await both('mv', 'even/y/1', 'here/1');
      await both('rm', 'even/y/2');
      await both('mv', 'even/y/3', 'there/3');
      await both('mv', 'even/y/4', 'there/4');
    },
    async ({ write }) => write('even/new', 'new\n'),
  ],
  [
    'two directories that change places',
    ({ both }) => both('mv', 'one/1', 'two/1'),
    ({ both }) => both('mv', 'two/2', 'one/2'),
  ],
  [
    'two directories that change places, one with a directory in it',
    async ({ both }) => {
      await both('mv', 'w/y', 'two/y');
      await both('mv', 'w/top', 'two/top');
      await both('rm', '-r', 'w');
    },
    ({ both }) => both('mv', 'two/2', 'w/2'),
  ],
  [
    'two that change places, a part of one gone elsewhere',
    async ({ both, write }) => {
      await both('mv', 'w/top', 'two/top');
      await both('mv', 'w/top2', 'two/top2');
      write('here/n', 'n\n');
      await both('mv', 'w/y', 'here/y');
    },
    ({ both }) => both('mv', 'two/2', 'w/2'),
  ],
  [
    'a new file above a directory whose changed file decides where it went',
    async ({ both, write }) => {
      write('here/n', 'n\n');
      write('there/n', 'nn\n');
      await both('mv', 'x/y/z', 'here/z');
      await both('mv', 'x/y/z2', 'there/z2');
      await both('mv', 'x/y/z3', 'here/z3');
      write('here/z3', `${lines}a third one\nand more\n`);
      await both('rm', 'x/y/empty');
    },
    async ({ write }) => write('x/new', 'new\n'),
  ],
] as [string, Change, Change][])('still merges %s', async (_, ours, theirs) => {
  const { oracle, rifty, reread } = await diverge(ours, theirs);
  expect(oracle('merge', 'side').status).toBe(0);
  expect(await rifty('merge', 'side')).toMatchObject({ status: 0 });
  expect(reread('rev-parse', 'HEAD^{tree}')).toEqual(oracle('rev-parse', 'HEAD^{tree}'));
});

const RENAME = [move, remove] as const;
const LOCATION: [Change, Change] = [
  ({ both }) => both('mv', 'd/e', 'elsewhere'),
  async ({ write }) => write('d/new', 'new\n'),
];
it.each([
  ['merge.renames=false', RENAME, 0],
  ['merge.renames=no diff.renames=true', RENAME, 0],
  ['diff.renames=false', RENAME, 0],
  ['diff.renames=false merge.renames=true', RENAME, 1],
  ['merge.renames=copies', RENAME, 1],
  ['merge.renames=maybe', RENAME, 128],
  ['merge.directoryRenames=false', RENAME, 1],
  ['merge.directoryRenames=true', RENAME, 1],
] as const)('as told by %s (case %#)', async (settings, [ours, theirs], status) => {
  const { oracle, rifty, reread, state } = await diverge(async (repo) => {
    await ours(repo);
    for (const setting of settings.split(' ')) {
      const [key, value] = setting.split('=') as [string, string];
      expect(repo.oracle('config', key, value).status).toBe(0);
    }
  }, theirs);
  const real = oracle('merge', 'side');
  expect(real.status).toBe(status);
  const before = state();
  const mine = await rifty('merge', 'side');
  expect(mine.status).toBe(status === 1 ? 128 : status);
  if (status === 0) {
    expect(reread('rev-parse', 'HEAD^{tree}')).toEqual(oracle('rev-parse', 'HEAD^{tree}'));
    return;
  }
  expect(state()).toEqual(before);
  if (status === 128) expect(mine.stderr).toBe(real.stderr);
  else expect(mine.stderr).toContain('git.merge.rename-conflict');
});

/**
 * Conflicts of directories, which are not looked for, and those only a comparison by content or git's order
 * among equal files can see (`shell/git-merge-renames`).
 */
it.each([
  ['a new file in a directory the other side moved', ...LOCATION, 'file location'],
  [
    'a new file above a directory whose files went to two places',
    async ({ both, write }) => {
      write('here/n', 'n\n');
      write('there/n', 'nn\n');
      await both('mv', 'w/top', 'here/top');
      await both('mv', 'w/top2', 'there/top2');
      await both('rm', '-r', 'w/y');
    },
    async ({ write }) => write('w/new', 'new\n'),
    'directory rename split',
  ],
  ['a file renamed and changed, deleted there', edited, remove, 'rename/delete'],
  [
    'a file renamed and changed, both otherwise there',
    edited,
    async (repo) => {
      await repo.both('mv', 'a', 'other');
      repo.write('other', 'changed\nsecond line\nthird line\n');
    },
    'rename/rename',
  ],
  [
    'a licence moved with its package, that of another package deleted',
    async ({ both }) => {
      await both('mv', 'pkg/one', 'libs');
      await both('rm', 'pkg/two/LICENSE');
    },
    ({ both }) => both('rm', 'pkg/one/LICENSE'),
    'rename/delete',
  ],
  [
    'a new file in a directory whose files moved and changed',
    async (repo) => {
      await repo.both('mv', 'x/y', 'moved');
      for (const name of ['z', 'z2', 'z3']) repo.write(`moved/${name}`, `${lines}${name}\n`);
    },
    async ({ write }) => write('x/y/new', 'new\n'),
    'file location',
  ],
  [
    'a new file in a directory moved into one deleted there',
    ({ both }) => both('mv', 'd/e', 'two/e'),
    async ({ both, write }) => {
      await both('rm', 'two/2');
      write('d/new', 'new\n');
    },
    'file location',
  ],
  [
    'a file both moved, beside a copy of it on one side',
    ({ both }) => both('mv', 'one/1', 'one/2'),
    async ({ both, write }) => {
      await both('mv', 'one/1', 'one/2');
      write('one/0', 'one\n');
    },
    'rename/rename',
  ],
  [
    'one of two equal files, the other kept there',
    async ({ both }) => {
      await both('mv', 'twins/2', 'pair');
      await both('rm', 'twins/1');
    },
    ({ both }) => both('mv', 'twins/2', 'pair'),
    'rename/delete',
  ],
] as [string, Change, Change, string][])(
  'merges %s, where git stops',
  async (_, ours, theirs, kind) => {
    const { oracle, rifty } = await diverge(ours, theirs);
    const real = oracle('merge', 'side');
    expect(real.status).toBe(1);
    expect(real.stdout).toContain(`CONFLICT (${kind})`);
    expect(await rifty('merge', 'side')).toMatchObject({ status: 0, stderr: '' });
  },
);

/**
 * A declared difference, no parity: git 2.53 moves a file after its directory, which settles the conflict,
 * and exits 0. rifty does not move files after directories and refuses; without it both names would stay.
 */
it.each([
  [
    'back to its old name, by default',
    undefined,
    { 'n/b/x': 'x', 'n/k': 'k', 'n/m': 'm' },
    { 'n/x': 'x', 'n/k': 'k', 'n/b/m': 'm' },
    { 'n/x': 'x', 'n/k': 'k', 'o/m': 'm' },
    ['n/k', 'n/x', 'o/m'],
    'n/m',
  ],
  [
    'to where the other side has it, with merge.directoryRenames=true',
    'true',
    { 'n/f': 'f', 'o/k': 'k' },
    { 'p/f': 'f', 'p/k': 'k' },
    { 'o/f': 'f', 'o/k': 'k' },
    ['p/f', 'p/k'],
    'n/f',
  ],
] as [string, string | undefined, Tree, Tree, Tree, string[], string][])(
  'git merges, rifty refuses: a file moved after its directory %s',
  async (_, setting, base, ours, theirs, merged, path) => {
    const { both, write, remove, oracle, rifty, state, takeOver } = await pair();
    const commit = async (from: Tree, to: Tree, message: string) => {
      for (const name of Object.keys(from)) if (!(name in to)) remove(name);
      for (const [name, text] of Object.entries(to)) write(name, `${text} of its own\n`);
      await both('add', '-A');
      await both('commit', '-m', message);
    };
    await commit({}, base, 'files');
    await both('checkout', '-b', 'side');
    await commit(base, theirs, 'side');
    await both('checkout', 'main');
    await commit(base, ours, 'ours');
    if (setting) expect(oracle('config', 'merge.directoryRenames', setting).status).toBe(0);
    takeOver();
    const before = state();
    expect(oracle('merge', 'side').status).toBe(0);
    const files = oracle('ls-tree', '-r', '--name-only', 'HEAD', 'n/', 'o/', 'p/').stdout;
    expect(files.trim().split('\n')).toEqual(merged);
    const mine = await rifty('merge', 'side');
    expect(mine.status).toBe(128);
    expect(mine.stderr).toContain('git.merge.rename-conflict');
    expect(mine.stderr).toContain(`Paths: ${path})`);
    expect(state()).toEqual(before);
  },
);
