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
  repo.link('some/where/else', 'link');
  write('x/y/z', 'deep\n');
  write('x/y/z2', 'deep, another\n');
  write('x/y/z3', 'a third one\n');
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

const remove: Change = ({ both }) => both('rm', 'a');
const move: Change = ({ both }) => both('mv', 'a', 'moved');
const edited: Change = async (repo) => {
  await move(repo);
  repo.write('moved', 'first line\nsecond line\nedited\n');
};
const cases: [string, Change, Change, string][] = [
  ['rename/delete', remove, move, 'a'],
  ['rename/delete', move, remove, 'a'],
  ['rename/delete', edited, remove, 'a'],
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
      write('one/n', 'n\n');
      write('two/n', 'nn\n');
      await both('mv', 'x/y/z', 'one/z');
      await both('mv', 'x/y/z2', 'two/z2');
      await both('rm', 'x/y/z3');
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
    'a new file above a directory whose files mostly went to one place',
    async ({ both, write }) => {
      write('one/n', 'n\n');
      write('two/n', 'nn\n');
      await both('mv', 'x/y/z', 'one/z');
      await both('mv', 'x/y/z2', 'one/z2');
      await both('mv', 'x/y/z3', 'two/z3');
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

it.each([true, false])(
  'the same new name can come from different files (identical %s)',
  async (identical) => {
    const { both, write, oracle, rifty, state } = await pair();
    write('a', identical ? 'same\nx\n' : 'same\ny\n');
    write('b', 'same\nx\n');
    await both('commit', '-am', 'twins');
    await both('checkout', '-b', 'side');
    await both('mv', identical ? 'b' : 'a', 'moved');
    write('moved', 'same\nx\n');
    await both('add', 'moved');
    await both('commit', '-m', 'side');
    await both('checkout', 'main');
    await both('mv', 'b', 'moved');
    await both('rm', 'a');
    await both('commit', '-m', 'ours');
    const real = oracle('merge', 'side');
    expect(real.status).toBe(1);
    expect(real.stdout).toContain('CONFLICT (rename/delete)');
    const before = state();
    expect((await rifty('merge', 'side')).stderr).toContain('git.merge.rename-conflict');
    expect(state()).toEqual(before);
  },
);

it('contents git takes for alike by its hash', async () => {
  const { both, write, oracle, rifty } = await pair();
  write('a', `${'B'.repeat(640)}\n`);
  await both('add', '-A');
  await both('commit', '-m', 'run of one byte');
  await both('checkout', '-b', 'side');
  await both('rm', 'a');
  await both('commit', '-m', 'side');
  await both('checkout', 'main');
  await both('rm', 'a');
  write('m', `${'C'.repeat(640)}\n`);
  await both('add', '-A');
  await both('commit', '-m', 'ours');
  expect(oracle('merge', 'side').stdout).toContain('CONFLICT (rename/delete)');
  expect((await rifty('merge', 'side')).stderr).toContain('git.merge.rename-conflict');
});

it('files of a removed directory still compete for a name without directory renames', async () => {
  const { both, write, oracle, rifty, state } = await pair();
  const lines = (...groups: [string, number][]) =>
    groups.flatMap(([name, n]) => Array.from({ length: n }, (_, i) => `${name} ${i}\n`)).join('');
  write('a', lines(['shared', 6], ['own', 4]));
  write('d/b', lines(['shared', 6], ['new', 3], ['old', 1]));
  await both('rm', 'd/e');
  await both('add', '-A');
  await both('commit', '-m', 'more');
  await both('checkout', '-b', 'side');
  await both('rm', 'a', 'd/b');
  write('m', lines(['shared', 6], ['new', 3], ['last', 1]));
  await both('add', '-A');
  await both('commit', '-m', 'side');
  await both('checkout', 'main');
  await both('rm', 'a');
  write('m', lines(['shared', 6], ['new', 3], ['last', 1]));
  write('d/new', 'new\n');
  await both('add', '-A');
  await both('commit', '-m', 'ours');
  await both('config', 'merge.directoryRenames', 'false');
  expect(oracle('merge', 'side').stdout).toContain('CONFLICT (rename/delete)');
  const before = state();
  expect((await rifty('merge', 'side')).stderr).toContain('git.merge.rename-conflict');
  expect(state()).toEqual(before);
});

it('files moved alike on both sides are not compared', async () => {
  const { oracle, rifty, write, takeOver, reread } = await pair();
  const run = (...args: string[]) => expect(oracle(...args).status).toBe(0);
  for (let i = 0; i < 500; i++) write(`src/${i}`, `original ${i}\n`);
  run('add', '.');
  run('commit', '-m', 'files');
  run('checkout', '-b', 'side');
  run('mv', 'src', 'dst');
  run('commit', '-m', 'side');
  run('checkout', 'main');
  run('mv', 'src', 'dst');
  for (let i = 0; i < 201; i++) write(`extra/${i}`, `independent ${i}\n`);
  run('add', '.');
  run('commit', '-m', 'ours');
  takeOver();
  run('merge', 'side');
  expect(await rifty('merge', 'side')).toMatchObject({ status: 0 });
  expect(reread('rev-parse', 'HEAD^{tree}')).toEqual(oracle('rev-parse', 'HEAD^{tree}'));
});

it.each([false, true])('large shared deletion (exact move %s)', async (exact) => {
  const { oracle, rifty, write, takeOver, state } = await pair();
  const run = (...args: string[]) => expect(oracle(...args).status).toBe(0);
  for (let i = 0; i < 320; i++) write(`src/${i}`, `original ${i}\n`);
  run('add', '.');
  run('commit', '-m', 'files');
  run('checkout', '-b', 'side');
  run('rm', '-r', 'src');
  for (let i = 0; i < 320; i++) {
    write(`dst/${i}`, exact && i === 319 ? 'original 319\n' : `independent ${i}\n`);
  }
  run('add', '.');
  run('commit', '-m', 'side');
  run('checkout', 'main');
  run('rm', '-r', 'src');
  run('commit', '-m', 'ours');
  takeOver();
  expect(oracle('merge', 'side').status).toBe(exact ? 1 : 0);
  const before = state();
  const mine = await rifty('merge', 'side');
  expect(mine.status).toBe(128);
  if (exact) {
    expect(mine.stderr).toContain('git.merge.rename-conflict');
    expect(mine.stderr).toContain('src/319');
  } else {
    expect(mine.stderr).toContain('git.merge.rename-limit');
    expect(mine.stderr).toContain('320 deleted');
    expect(mine.stderr).toContain('320 added');
    expect(mine.stderr).toContain('merge in smaller parts');
  }
  expect(state()).toEqual(before);
});
