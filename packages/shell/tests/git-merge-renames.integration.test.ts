import { dirname } from 'node:path';
import { resetSyncMirror } from '@riftydev/vfs/internal';
import { afterEach, expect, it, onTestFinished } from 'vitest';
import { gitHttpBackendAvailable, startGitServer } from './_git-http-server.ts';
import { type Repo, pair } from './_git-pair.ts';

afterEach(() => resetSyncMirror());

type Change = (repo: Repo) => Promise<void>;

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
    'file location',
    ({ both }) => both('mv', 'd/e', 'elsewhere'),
    async ({ write }) => write('d/new', 'new\n'),
    'd/new',
  ],
];

const LOCATIONS: [string, Change, Change][] = [
  [
    'a new directory in the part that moved',
    ({ both }) => both('mv', 'x/y', 'moved'),
    async ({ write }) => {
      write('x/new', 'new\n');
      write('x/y/deep/new', 'deep\n');
    },
  ],
  [
    'a directory whose part below mostly moved with it',
    async ({ both, write }) => {
      write('q/y/n', 'n\n');
      write('q/n', 'nn\n');
      await both('mv', 'x/y/z', 'q/y/z');
      await both('mv', 'x/y/z2', 'q/y/z2');
      await both('mv', 'x/y/z3', 'q/z3');
      await both('rm', 'x/y/empty');
    },
    async ({ write }) => write('x/new', 'new\n'),
  ],
  [
    'a directory whose file has two copies now',
    async ({ both, write }) => {
      write('copy/1', 'one\n');
      await both('mv', 'one/1', 'moved');
    },
    async ({ write }) => write('one/new', 'new\n'),
  ],
  [
    'one of two directories of equal files, both moved',
    async ({ both, write }) => {
      write('p/n', 'n\n');
      await both('mv', 'twin/a/f', 'p/1');
      await both('mv', 'twin/b/f', 'p/2');
    },
    async ({ write }) => write('twin/b/new', 'new\n'),
  ],
  [
    'a directory moved with the one below',
    async ({ both, write }) => {
      write('q/n', 'n\n');
      await both('mv', 'x', 'q/x');
    },
    async ({ write }) => write('x/new', 'new\n'),
  ],
];
it.each(LOCATIONS)('a new file has another place: %s', async (_, ours, theirs) => {
  const { oracle, rifty, state } = await diverge(ours, theirs);
  expect(oracle('merge', 'side').stdout).toContain('CONFLICT (file location)');
  const before = state();
  expect((await rifty('merge', 'side')).stderr).toContain('git.merge.rename-conflict');
  expect(state()).toEqual(before);
});

it('a new file above a directory that went to two places', async () => {
  const { oracle, rifty, state } = await diverge(
    async ({ both, write }) => {
      write('here/n', 'n\n');
      write('there/n', 'nn\n');
      await both('mv', 'x/y/z', 'here/z');
      await both('mv', 'x/y/z2', 'there/z2');
      write('third/n', 'nnn\n');
      await both('mv', 'x/y/z3', 'third/z3');
      await both('rm', 'x/y/empty');
    },
    async ({ write }) => write('x/new', 'new\n'),
  );
  expect(oracle('merge', 'side').stdout).toContain('CONFLICT (directory rename split)');
  const before = state();
  expect(await rifty('merge', 'side')).toMatchObject({
    status: 128,
    stderr: expect.stringContaining('git.merge.rename-conflict'),
  });
  expect(state()).toEqual(before);
});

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
const LOCATION = [cases.at(-1)![1], cases.at(-1)![2]] as const;
it.each([
  ['merge.renames=false', RENAME, 0],
  ['merge.renames=no diff.renames=true', RENAME, 0],
  ['diff.renames=false', RENAME, 0],
  ['diff.renames=false merge.renames=true', RENAME, 1],
  ['merge.renames=copies', RENAME, 1],
  ['merge.renames=maybe', RENAME, 128],
  ['merge.directoryRenames=false', RENAME, 1],
  ['merge.directoryRenames=false', LOCATION, 0],
  ['merge.directoryRenames=conflict', LOCATION, 1],
  ['merge.renames=false', LOCATION, 0],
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

/** Conflicts only a comparison by content, or git's order among equal files, can see (`shell/git-merge-renames`). */
it.each([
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
