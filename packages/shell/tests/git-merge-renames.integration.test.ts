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
  write('twins/1', 'export {};\n');
  write('twins/2', 'export {};\n');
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

/** Lines of one length: `n` of each group. */
const lines = (...groups: [string, number][]) =>
  groups.flatMap(([name, n]) => Array.from({ length: n }, (_, i) => `${name} ${i}\n`)).join('');

it.each([
  [5, 1],
  [4, 0],
])('%s of 10 lines kept: a rename or not', async (kept, status) => {
  const { both, write, oracle, rifty } = await pair();
  write('ten', lines(['kept', kept], ['gone', 10 - kept]));
  await both('add', '-A');
  await both('commit', '-m', 'ten');
  await both('checkout', '-b', 'side');
  await both('rm', 'ten');
  write('new', lines(['kept', kept], ['came', 10 - kept]));
  await both('add', '-A');
  await both('commit', '-m', 'side');
  await both('checkout', 'main');
  await both('rm', 'ten');
  await both('commit', '-m', 'ours');
  expect(oracle('merge', 'side').status).toBe(status);
  expect((await rifty('merge', 'side')).status).toBe(status && 128);
});

it.each(['a new file', 'a deleted file'])(
  'both split a file alike, %s of that name on one side changes the pair',
  async (what) => {
    const { both, write, remove, oracle, rifty, state } = await pair();
    write('p/f', lines(['same', 20]));
    write('o/f', lines(['else', 20]));
    await both('add', '-A');
    await both('commit', '-m', 'one');
    const split = async () => {
      remove('p/f');
      write('q/f', lines(['same', 16], ['diff', 4]));
      write('r/main', lines(['same', 19], ['last', 1]));
      await both('add', '-A');
      await both('commit', '-m', 'split');
    };
    await both('checkout', '-b', 'side');
    if (what === 'a new file') write('s/f', lines(['none', 20]));
    else remove('o/f');
    await split();
    await both('checkout', 'main');
    await split();
    expect(oracle('merge', 'side').stdout).toContain('CONFLICT (rename/rename)');
    const before = state();
    expect((await rifty('merge', 'side')).stderr).toContain('git.merge.rename-conflict');
    expect(state()).toEqual(before);
  },
);

it('files of a removed directory still compete for a name without directory renames', async () => {
  const { both, write, oracle, rifty, state } = await pair();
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

/** Both sides delete `old/*` and add `same/*`; theirs adds `new/*`. Written past the working tree: thousands. */
async function many(
  gone: number,
  added: number,
  first: (old: string) => [name: string, content: string] | undefined,
  { empty = 0, common = 0 }: { empty?: number; common?: number } = {},
) {
  const repo = await pair();
  const run = (...args: string[]) => expect(repo.oracle(...args).status).toBe(0);
  const old = (i: number) => Array.from({ length: 5 }, (_, n) => `old ${i} ${n}\n`).join('');
  const file = (path: string, text: string) =>
    `M 100644 inline ${path}\ndata ${text.length}\n${text}\n`;
  const range = (n: number, each: (i: number) => string) =>
    Array.from({ length: n }, (_, i) => each(i)).join('');
  const commit = (branch: string, mark: number, from: string) =>
    `commit refs/heads/${branch}\nmark :${mark}\ncommitter T <t@e> 1700000000 +0000\ndata 1\nx\nfrom ${from}\n`;
  const alike = range(common, (i) => file(`same/${i}`, `same ${i}\n`));
  const special = first(old(0));
  const start = repo.oracle('rev-parse', 'HEAD').stdout.trim();
  repo.feed(
    [
      commit('base', 1, start),
      range(gone, (i) => file(`old/${i}`, old(i))),
      range(empty, (i) => file(`old/empty${i}`, '')),
      commit('ours', 2, ':1'),
      'D old\n',
      alike,
      commit('side', 3, ':1'),
      'D old\n',
      alike,
      special ? file(...special) : '',
      range(empty, (i) => file(`new/empty${i}`, '')),
      range(added - Number(special !== undefined), (i) => file(`new/x${i}`, `new ${i}\n`)),
    ].join(''),
  );
  run('checkout', '-q', 'ours');
  return repo;
}
const SKIPPED = 'warning: exhaustive rename detection was skipped due to too many files.\n';
const OURS = `${SKIPPED}warning: rifty compares at most 100000 pairs of files on each side; a file renamed and changed may have gone unnoticed.\n`;
const none = () => undefined;
const exact = (old: string): [string, string] => ['new/moved', old];
const similar = (old: string): [string, string] => ['new/moved', `${old}more\n`];
const sameName = (old: string): [string, string] => ['new/0', `${old}more\n`];
/** `git`: its exit code; `words`: what rifty says when it merges, 'git': the words of git. */
const LIMITS: [string, Parameters<typeof many>, string | undefined, git: number, words?: string][] =
  [
    ['100,000 pairs', [10, 10_000, none], undefined, 0, ''],
    ['100,010 pairs', [10, 10_001, none], undefined, 0, OURS],
    // The one a git with its larger limit stops at.
    ['100,010 pairs, one alike', [10, 10_001, similar], undefined, 1, OURS],
    ['100,010 pairs, one the same', [10, 10_001, exact], undefined, 1],
    ['100,010 pairs, one alike by the same name', [10, 10_001, sameName], undefined, 1],
    ['past the limit of git', [7001, 7001, none], undefined, 0, OURS],
    ['past the limit of git, one alike', [7001, 7001, similar], undefined, 0, OURS],
    ['past the limit of git, one the same', [7001, 7001, exact], undefined, 1],
    ['a limit of 1, one alike', [3, 3, similar], 'merge.renameLimit=1', 0, 'git'],
    ['a limit of 1, one the same', [3, 3, exact], 'merge.renameLimit=1', 1],
    ['a limit of 1, one alike by the same name', [3, 3, sameName], 'merge.renameLimit=1', 1],
    ['a limit of 1 for diffs', [3, 3, similar], 'diff.renameLimit=1', 0, 'git'],
    [
      'a limit of 1 for diffs, 3 for merges',
      [3, 3, similar],
      'diff.renameLimit=1 merge.renameLimit=3',
      1,
    ],
    ['a limit of 0: the default', [3, 3, similar], 'merge.renameLimit=0', 1],
    ['320 empty files gone, 320 new', [1, 1, none, { empty: 320 }], undefined, 0, ''],
    [
      '230 gone and new on both sides, and one more',
      [230, 1, none, { common: 230 }],
      undefined,
      0,
      '',
    ],
  ];
it.each(LIMITS)('limit: %s', { timeout: 60_000 }, async (_, args, settings, git, words) => {
  const { oracle, rifty, reread, takeOver, state } = await many(...args);
  for (const setting of settings?.split(' ') ?? [])
    expect(oracle('config', ...setting.split('=')).status).toBe(0);
  takeOver();
  const real = oracle('merge', 'side');
  expect(real.status).toBe(git);
  const before = words === undefined ? state() : undefined;
  const mine = await rifty('merge', 'side');
  if (before) {
    expect(mine.stderr).toContain('git.merge.rename-conflict');
    expect(state()).toEqual(before);
    return;
  }
  expect(mine).toMatchObject({ status: 0, stderr: words === 'git' ? real.stderr : words });
  if (git === 0)
    expect(reread('rev-parse', 'HEAD^{tree}')).toEqual(oracle('rev-parse', 'HEAD^{tree}'));
});

it.each(['cherry-pick', 'pull'])('%s warns of the limit as git does', async (verb) => {
  const { oracle, rifty, takeOver, cwd } = await many(3, 3, similar);
  expect(oracle('config', 'merge.renameLimit', '1').status).toBe(0);
  takeOver();
  let args = ['cherry-pick', 'side'];
  if (verb === 'pull') {
    if (!gitHttpBackendAvailable()) return;
    const { server, port } = await startGitServer(dirname(cwd));
    onTestFinished(() => void server.close());
    args = ['pull', '--no-rebase', `http://localhost:${port}/r/.git`, 'side'];
  }
  const mine = await rifty(...args);
  const real = oracle(verb, ...(verb === 'pull' ? ['--no-rebase', '--no-edit', '.'] : []), 'side');
  expect([mine.status, real.status]).toEqual([0, 0]);
  const warnings = (text: string) => text.split('\n').filter((line) => line.startsWith('warning'));
  expect(warnings(mine.stderr)).toEqual(warnings(real.stderr));
  expect(warnings(mine.stderr)).toHaveLength(2);
});
