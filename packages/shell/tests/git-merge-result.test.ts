/** The commit `git merge` and `git cherry-pick` make, beside the host's git. */
import { readFileSync, writeFileSync } from 'node:fs';
import { resetSyncMirror } from '@riftydev/vfs/internal';
import { afterEach, expect, it } from 'vitest';
import { pair } from './_git-pair.ts';

afterEach(() => resetSyncMirror());

type Repo = Awaited<ReturnType<typeof pair>>;

/** `side` changes `a` and adds `s`, `main` changes `b`. */
async function diverged(): Promise<Repo> {
  const repo = await pair();
  const { both, write } = repo;
  await both('checkout', '-b', 'side');
  write('a', 'theirs\n');
  write('s', 'theirs\n');
  await both('add', '-A');
  await both('commit', '-m', 'side');
  await both('checkout', 'main');
  write('b', 'ours\n');
  await both('commit', '-a', '-m', 'main');
  return repo;
}

async function expectSame(repo: Repo, ...args: string[]) {
  const { cwd, disk, oracle, rifty, files, hostFiles, reread } = repo;
  const real = oracle(...args);
  const mine = await rifty(...args);
  expect({ status: mine.status, stderr: mine.stderr }).toEqual({
    status: real.status,
    stderr: real.stderr,
  });
  expect(files()).toEqual(hostFiles());
  expect((await rifty('status', '--porcelain')).stdout).toBe(
    oracle('status', '--porcelain').stdout,
  );
  const commit = ['log', '-n', '1', '--format=%T%n%an%n%B'];
  expect(reread(...commit)).toEqual(oracle(...commit));
  const [mineAt, realAt] = [
    disk.readFileBytesSync('/r/.git/HEAD'),
    readFileSync(`${cwd}/.git/HEAD`),
  ];
  const at = (head: Uint8Array) =>
    new TextDecoder().decode(head).replace(/[0-9a-f]{40}/, 'a commit');
  expect(at(mineAt)).toBe(at(realAt));
}

it.each([
  ['a branch', 'side', []],
  ['a branch, into another than main', 'side', [['checkout', '-b', 'topic']]],
  ['a tag', 'v1', [['tag', 'v1', 'side']]],
  ['an annotated tag', 'v1', [['tag', '-a', 'v1', '-m', 'one', 'side']]],
  ['into a detached HEAD', 'side', [['checkout', '--detach', 'main']]],
  [
    'a branch with the name of a file in .git',
    'config',
    [
      ['checkout', '-b', 'config', 'side'],
      ['checkout', 'main'],
    ],
  ],
  [
    'a branch with a name like a commit',
    'beef',
    [
      ['checkout', '-b', 'beef', 'side'],
      ['checkout', 'main'],
    ],
  ],
  ['a branch beside one called refs/side', 'side', [['branch', 'refs/side']]],
  ['a branch beside a tag called refs/side', 'side', [['tag', 'refs/side']]],
])('merge of %s', async (_, theirs, before) => {
  const repo = await diverged();
  for (const args of before) await repo.both(...args);
  await expectSame(repo, 'merge', theirs);
});

it.each([['merge'], ['cherry-pick']])('%s that leaves no file', async (verb) => {
  const repo = await pair();
  const { both } = repo;
  await both('rm', 'c', 'd/e');
  await both('commit', '-m', 'two files');
  await both('checkout', '-b', 'side');
  await both('rm', 'b');
  await both('commit', '-m', 'side');
  await both('checkout', 'main');
  await both('rm', 'a');
  await both('commit', '-m', 'main');
  await expectSame(repo, verb, 'side');
});

it('fast-forward of a detached HEAD', async () => {
  const repo = await diverged();
  await repo.both('checkout', '--detach', 'main~1');
  await expectSame(repo, 'merge', 'side');
});

it.each([
  ['a merge', 'main'],
  ['a fast-forward', 'main~1'],
])('%s into a detached HEAD over a changed file: refused', async (_, at) => {
  const { both, write, rifty, oracle, state, files, hostFiles } = await diverged();
  await both('checkout', '--detach', at);
  write('a', 'mine\n');
  const before = state();
  const [mine, real] = [await rifty('merge', 'side'), oracle('merge', 'side')];
  expect(mine).toMatchObject({ status: real.status, stderr: real.stderr });
  expect(real.stderr).toContain('would be overwritten by merge');
  expect(state()).toEqual(before);
  expect(files()).toEqual(hostFiles());
});

it.each([
  ['nothing beside it', []],
  ['a branch called by its full name', ['branch', 'refs/heads/fresh', 'side']],
  ['a tag called by its full name', ['tag', 'refs/heads/fresh', 'side']],
])('merge into an unborn branch, %s', async (_, beside) => {
  const repo = await diverged();
  await repo.both('rm', '-r', '.');
  repo.write('.git/HEAD', 'ref: refs/heads/fresh\n');
  if (beside.length > 0) await repo.both(...beside);
  await expectSame(repo, 'merge', 'side~1');
});

/** `HEAD` on `ref`, written past the commands: rifty makes no such branch, git does. `at` is where it starts. */
async function onRef({ write, cwd, disk }: Repo, ref: string, at?: string) {
  write('.git/HEAD', `ref: ${ref}\n`);
  if (at === undefined) return;
  // The ids differ.
  writeFileSync(`${cwd}/.git/${ref}`, readFileSync(`${cwd}/.git/refs/heads/${at}`));
  disk.writeFileSync(`/r/.git/${ref}`, disk.readFileBytesSync(`/r/.git/refs/heads/${at}`));
}

// git's names may end in a blank that isomorphic-git reads the name without.
it.each([
  [['merge', 'side'], 'topic'],
  [['cherry-pick', 'side'], 'topic'],
  [['reset', '--hard', 'side'], 'topic'],
  [['merge', 'side'], undefined],
])('%j on a branch whose name ends in U+00A0, begun at %s', async (args, at) => {
  const repo = await diverged();
  await repo.both('checkout', '-b', 'topic');
  repo.write('c', 'topic\n');
  await repo.both('commit', '-a', '-m', 'topic');
  if (at === undefined) await repo.both('rm', '-r', '.');
  await onRef(repo, 'refs/heads/main\u00a0', at);
  const [mine, real] = [await repo.rifty(...args), repo.oracle(...args)];
  expect(mine).toMatchObject({ status: 0, stderr: real.stderr });
  expect(real.status).toBe(0);
  expect(repo.files()).toEqual(repo.hostFiles());
  for (const ask of [
    ['log', '-n', '1', '--format=%T%n%B', 'HEAD'],
    ['log', '-n', '1', '--format=%T%n%B', 'refs/heads/main'],
    ['diff-index', '--cached', 'HEAD'],
  ])
    expect(repo.reread(...ask), ask.join(' ')).toEqual(repo.oracle(...ask));
});

it.each([['merge'], ['cherry-pick']])('%s on a branch that names another', async (verb) => {
  const repo = await diverged();
  await repo.both('branch', 'topic');
  repo.write('.git/refs/heads/alias', 'ref: refs/heads/topic\n');
  await onRef(repo, 'refs/heads/alias');
  await expectSame(repo, verb, 'side');
  const alias = repo.disk.readFileBytesSync('/r/.git/refs/heads/alias');
  expect(new TextDecoder().decode(alias)).toBe('ref: refs/heads/topic\n');
});

it.each([
  ['names itself', 'ref: refs/heads/broken\n'],
  ['is an empty file', ''],
  ['holds no id', 'garbage\n'],
])('merge and cherry-pick on a branch that %s: refused', async (_, content) => {
  const repo = await diverged();
  await repo.both('rm', '-r', '.');
  repo.write('.git/refs/heads/broken', content);
  await onRef(repo, 'refs/heads/broken');
  const before = repo.state();
  expect(repo.oracle('merge', 'side').status).toBe(128);
  for (const verb of ['merge', 'cherry-pick'])
    expect(await repo.rifty(verb, 'side')).toEqual({
      status: 128,
      stdout: '',
      stderr: 'fatal: your current branch appears to be broken\n',
    });
  expect(repo.state()).toEqual(before);
  const broken = repo.disk.readFileBytesSync('/r/.git/refs/heads/broken');
  expect(new TextDecoder().decode(broken)).toBe(content);
});

it.each([
  ['cherry-pick', ['cherry-pick', 'side'], /^\[/],
  ['reset', ['reset', '--hard', 'side'], /^HEAD is now at/],
])(
  '%s on a branch whose name ends in U+00A0, no branch called so without it',
  async (_, args, said) => {
    const repo = await diverged();
    await onRef(repo, 'refs/heads/topic\u00a0', 'main');
    const mine = await repo.rifty(...args);
    expect(mine).toMatchObject({ status: 0, stderr: '', stdout: expect.stringMatching(said) });
    expect(mine.stdout).toMatch(/ side\n$/);
    expect(repo.oracle(...args).status).toBe(0);
    expect(repo.files()).toEqual(repo.hostFiles());
  },
);

it.each([
  ['holds no id', { broken: 'garbage\n' }],
  ['is an empty file', { broken: '' }],
  [
    'is behind six symbolic refs',
    {
      broken: 'ref: refs/heads/n2\n',
      n2: 'ref: refs/heads/n3\n',
      n3: 'ref: refs/heads/n4\n',
      n4: 'ref: refs/heads/n5\n',
      n5: 'ref: refs/heads/main\n',
    },
  ],
])('reset on a branch that %s: refused before anything is written', async (_, refs) => {
  const repo = await diverged();
  for (const [name, content] of Object.entries(refs))
    repo.write(`.git/refs/heads/${name}`, content);
  await onRef(repo, 'refs/heads/broken');
  const before = repo.state();
  for (const mode of ['--soft', '--mixed', '--hard'])
    expect(await repo.rifty('reset', mode, 'side')).toEqual({
      status: 128,
      stdout: '',
      stderr: 'fatal: your current branch appears to be broken\n',
    });
  expect(repo.state()).toEqual(before);
  for (const [name, content] of Object.entries(refs)) {
    const now = repo.disk.readFileBytesSync(`/r/.git/refs/heads/${name}`);
    expect(new TextDecoder().decode(now)).toBe(content);
  }
});

it.each(
  [['HEAD'], ['HEAD', 'a'], [], ['a'], ['--', 'a']].flatMap((args) => [
    { args, beside: false },
    { args, beside: true },
  ]),
)('reset %j on a branch whose name ends in U+00A0: the index of HEAD', async ({ args, beside }) => {
  const repo = await diverged();
  await onRef(repo, 'refs/heads/topic\u00a0', 'main');
  if (beside) await repo.both('branch', 'topic', 'side');
  repo.write('a', 'mine\n');
  await repo.both('add', 'a');
  const [mine, real] = [await repo.rifty('reset', ...args), repo.oracle('reset', ...args)];
  expect(mine).toEqual(real);
  expect(real.status).toBe(0);
  const staged = ['ls-files', '-s'];
  expect(repo.reread(...staged)).toEqual(repo.oracle(...staged));
});

it.each([
  [
    'before the first commit, a branch called by its full name',
    async (repo: Repo) => {
      await repo.both('branch', 'refs/heads/fresh', 'main');
      await onRef(repo, 'refs/heads/fresh');
    },
  ],
  [
    'on a branch whose name ends in U+00A0',
    (repo: Repo) => onRef(repo, 'refs/heads/topic\u00a0', 'main'),
  ],
])('restore --staged %s: the exit code and index of git', async (_, on) => {
  const repo = await diverged();
  await on(repo);
  repo.write('a', 'mine\n');
  await repo.both('add', 'a');
  const args = ['restore', '--staged', '.'];
  const [mine, real] = [await repo.rifty(...args), repo.oracle(...args)];
  expect(mine.status).toBe(real.status);
  const staged = ['ls-files', '-s'];
  expect(repo.reread(...staged)).toEqual(repo.oracle(...staged));
});

it('merge of a short commit id', async () => {
  const { rifty, files } = await diverged();
  const id = (await rifty('log', '-n', '1', '--format=%h', 'side')).stdout.trim();
  expect(await rifty('merge', id)).toMatchObject({ status: 0, stderr: '' });
  expect(files()).toMatchObject({ a: 'theirs\n', b: 'ours\n', s: 'theirs\n' });
  const { stdout } = await rifty('log', '-n', '1', '--format=%s');
  expect(stdout).toBe(`Merge commit '${id}'\n`);
});

it('merge of a commit id that a branch is called by', async () => {
  const { rifty, files, oracle, hostFiles } = await diverged();
  // Not `both`: the ids differ.
  const theirs = oracle('rev-parse', 'side').stdout.trim();
  oracle('update-ref', `refs/heads/${theirs}`, 'main');
  expect(oracle('merge', theirs).status).toBe(0);
  const id = (await rifty('log', '-n', '1', '--format=%H', 'side')).stdout.trim();
  expect(await rifty('branch', id)).toMatchObject({ status: 0 });
  expect(await rifty('merge', id)).toMatchObject({ status: 0 });
  expect(files()).toEqual(hostFiles());
  const subject = ['log', '-n', '1', '--format=%s'];
  expect(oracle(...subject).stdout).toBe(`Merge branch '${theirs}'\n`);
  expect((await rifty(...subject)).stdout).toBe(`Merge branch '${id}'\n`);
});

it.each([
  ['a ref that leads to itself', 'refs/heads/loop', 'ref: refs/heads/loop\n'],
  ['a broken tag of its name', 'refs/tags/side', 'main~0\n'],
])('merge of a branch beside %s', async (_, ref, text) => {
  // No `fsck` here: such a ref is an error to it.
  const { write, oracle, rifty, files, hostFiles } = await diverged();
  write(`.git/${ref}`, text);
  expect(oracle('merge', 'side').status).toBe(0);
  expect(await rifty('merge', 'side')).toMatchObject({ status: 0 });
  expect(files()).toEqual(hostFiles());
  expect((await rifty('branch')).stdout).toBe(oracle('branch').stdout);
});

/** `FETCH_HEAD` on both sides, whose ids differ: the branch and what git says of it, line by line. */
async function fetchedBoth(
  repo: Repo,
  lines: readonly (readonly [branch: string, mark: string, from?: string])[],
) {
  const tip = ['log', '-n', '1', '--format=%H'];
  const sides: [string, string] = ['', ''];
  for (const [branch, mark, from = 'y'] of lines) {
    const ids = [(await repo.rifty(...tip, branch)).stdout, repo.oracle(...tip, branch).stdout];
    for (const i of [0, 1] as const)
      sides[i] += `${ids[i]?.trim()}\t${mark}\tbranch '${branch}' of ${from}\n`;
  }
  repo.disk.writeFileSync('/r/.git/FETCH_HEAD', new TextEncoder().encode(sides[0]));
  writeFileSync(`${repo.cwd}/.git/FETCH_HEAD`, sides[1]);
}

it.each([
  ['for a merge', [['side', '']]],
  ['not for a merge', [['side', 'not-for-merge']]],
  ['of nothing', []],
  ['from here', [['side', '', '.']]],
  [
    'with the one for a merge below',
    [
      ['main', 'not-for-merge'],
      ['side', ''],
    ],
  ],
] as const)('merge of a FETCH_HEAD %s, beside a branch of the name', async (_, lines) => {
  const repo = await diverged();
  await repo.both('branch', 'FETCH_HEAD', 'main');
  await fetchedBoth(repo, lines);
  await expectSame(repo, 'merge', 'FETCH_HEAD');
});

it('merge of a FETCH_HEAD that is an annotated tag', async () => {
  const repo = await diverged();
  await repo.both('tag', '-a', 'v1', '-m', 'one', 'side');
  const line = "\t\ttag 'v1' of y\n";
  const mine = new TextDecoder().decode(repo.disk.readFileBytesSync('/r/.git/refs/tags/v1'));
  repo.disk.writeFileSync('/r/.git/FETCH_HEAD', new TextEncoder().encode(mine.trim() + line));
  const real = repo.oracle('rev-parse', 'v1').stdout.trim();
  writeFileSync(`${repo.cwd}/.git/FETCH_HEAD`, real + line);
  await expectSame(repo, 'merge', 'FETCH_HEAD');
});

it('merge of a FETCH_HEAD with two branches for it: refused, git makes an octopus', async () => {
  const repo = await diverged();
  await repo.both('branch', 'third', 'side~1');
  await repo.both('checkout', 'third');
  repo.write('t', 'third\n');
  await repo.both('add', '-A');
  await repo.both('commit', '-m', 'third');
  await repo.both('checkout', 'main');
  await fetchedBoth(repo, [
    ['side', ''],
    ['third', ''],
  ]);
  const before = repo.state();
  expect(await repo.rifty('merge', 'FETCH_HEAD')).toMatchObject({
    status: 128,
    stderr: expect.stringContaining('git.merge.fetch-head'),
  });
  expect(repo.state()).toEqual(before);
  expect(repo.oracle('merge', 'FETCH_HEAD').status).toBe(0);
  expect(repo.oracle('log', '-1', '--format=%s').stdout).toBe(
    "Merge branches 'side' and 'third' of y\n",
  );
});

it.each([
  ['not for a merge', [['side', 'not-for-merge']]],
  ['of nothing', []],
] as const)('merge into an unborn branch of a FETCH_HEAD %s', async (_, lines) => {
  const repo = await diverged();
  await fetchedBoth(repo, lines);
  repo.write('.git/HEAD', 'ref: refs/heads/new\n');
  const [mine, real] = [
    await repo.rifty('merge', 'FETCH_HEAD'),
    repo.oracle('merge', 'FETCH_HEAD'),
  ];
  expect(mine).toMatchObject({ status: real.status, stderr: real.stderr });
  expect(real.status).not.toBe(0);
});

it('merge of a remote whose HEAD leads nowhere: refused', async () => {
  const { write, both, rifty, state } = await diverged();
  // A branch of the name must not go for it.
  await both('branch', 'refs/remotes/origin/gone', 'side');
  write('.git/refs/remotes/origin/HEAD', 'ref: refs/remotes/origin/gone\n');
  const before = state();
  expect(await rifty('merge', 'origin')).toMatchObject({
    stderr: 'fatal: Could not find origin.\n',
  });
  expect(state()).toEqual(before);
});

it.each([
  ['reset --hard', [['reset', '--hard']]],
  ['stash', [['stash']]],
  ['stash, and pop after the merge', [['stash'], ['merge', 'side'], ['stash', 'pop']]],
])('a merge refused over a changed file, then %s', async (_, after) => {
  const repo = await diverged();
  const { write, rifty, oracle, files, hostFiles } = repo;
  // `c` is changed on neither side, `a` on theirs.
  write('c', 'mine\n');
  if (after.length < 3) write('a', 'mine\n');
  await repo.both('add', 'c');
  const [mine, real] = [await rifty('merge', 'side'), oracle('merge', 'side')];
  expect(mine).toMatchObject({ status: real.status, stderr: real.stderr });
  expect(real.status).not.toBe(0);
  for (const args of after) {
    expect(oracle(...args).status, args.join(' ')).toBe(0);
    expect(await rifty(...args), args.join(' ')).toMatchObject({ status: 0 });
    expect(files(), args.join(' ')).toEqual(hostFiles());
  }
  await expectSame(repo, 'merge', 'side');
});

it('an undone change does not come back with an older branch', async () => {
  const repo = await pair();
  const { both, write } = repo;
  const commit = async (name: string, content: string) => {
    write(name, content);
    await both('add', '-A');
    await both('commit', '-m', `${name} ${content}`);
  };
  await both('checkout', '-b', 'old');
  await commit('o', 'old\n');
  await both('checkout', 'main');
  await both('checkout', '-b', 'topic');
  await commit('a', 'topic\n');
  await both('checkout', 'main');
  await commit('m', 'one\n');
  await both('merge', 'topic');
  await commit('a', 'a base\n');
  await commit('m', 'two\n');
  await both('merge', 'old');
  await expectSame(repo, 'merge', 'topic');
});

/** `one` and `two` each merged both `side` and `main`. */
async function crossed(repo: Repo) {
  const { both, write } = repo;
  await both('checkout', '-b', 'one');
  await both('merge', 'side');
  await both('checkout', 'side');
  await both('checkout', '-b', 'two');
  await both('merge', 'main');
  write('c', 'two\n');
  await both('commit', '-a', '-m', 'two');
  await both('checkout', 'one');
}

it('two best ancestors: merged first', async () => {
  const repo = await diverged();
  await crossed(repo);
  // From `main` alone the merge would bring it back.
  await repo.both('rm', 's');
  await repo.both('commit', '-m', 'one');
  await expectSame(repo, 'merge', 'two');
});

it('two best ancestors, then one file renamed to two names: refused by name', async () => {
  const repo = await diverged();
  const { both, rifty, state } = repo;
  await crossed(repo);
  await both('mv', 'd/e', 'here');
  await both('commit', '-m', 'here');
  await both('checkout', 'two');
  await both('mv', 'd/e', 'there');
  await both('commit', '-m', 'there');
  await both('checkout', 'one');
  const before = state();
  expect(await rifty('merge', 'two')).toMatchObject({
    status: 128,
    stderr: expect.stringMatching(/Conflicts: d\/e\)\n$/),
  });
  expect(state()).toEqual(before);
});

it('two best ancestors, then a new file in a directory the other side renamed: refused by name', async () => {
  const repo = await diverged();
  const { both, write, rifty, state } = repo;
  await crossed(repo);
  await both('mv', 'd/e', 'e');
  await both('commit', '-m', 'e');
  await both('checkout', 'two');
  write('d/new', 'new\n');
  await both('add', '-A');
  await both('commit', '-m', 'new');
  await both('checkout', 'one');
  const before = state();
  expect(await rifty('merge', 'two')).toMatchObject({
    status: 128,
    stderr: expect.stringMatching(/Conflicts: d\/new\)\n$/),
  });
  expect(state()).toEqual(before);
  expect(repo.oracle('merge', 'two').status).toBe(1);
});

type Change = (repo: Repo) => Promise<void>;
const addTo =
  (...names: string[]): Change =>
  async ({ write }) => {
    for (const name of names) write(name, `${name}\n`);
  };
const apart: Record<string, [ours: Change, theirs: Change, setting?: string]> = {
  'a new directory in one the other side renamed': [
    ({ both }) => both('mv', 'd/e', 'e'),
    addTo('d/deep/new'),
  ],
  'a new file in a renamed directory, merge.directoryRenames=false': [
    ({ both }) => both('mv', 'd/e', 'e'),
    addTo('d/new'),
    'merge.directoryRenames',
  ],
  'one file renamed to two names, merge.renames=false': [
    ({ both }) => both('mv', 'd/e', 'here'),
    ({ both }) => both('mv', 'd/e', 'there'),
    'merge.renames',
  ],
};
async function crossedThen(ours: Change, theirs: Change) {
  const repo = await diverged();
  const { both } = repo;
  await crossed(repo);
  await ours(repo);
  await both('add', '-A');
  await both('commit', '-m', 'ours');
  await both('checkout', 'two');
  await theirs(repo);
  await both('add', '-A');
  await both('commit', '-m', 'theirs');
  await both('checkout', 'one');
  return repo;
}
it.each(Object.entries(apart))(
  'two best ancestors, then %s: merged',
  async (_, [ours, theirs, setting]) => {
    const repo = await crossedThen(ours, theirs);
    if (setting) await repo.both('config', setting, 'false');
    expect(repo.oracle('merge-tree', '--write-tree', 'one', 'two').status).toBe(0);
    await expectSame(repo, 'merge', 'two');
  },
);

it('two best ancestors, then new files where the other side renamed the directory, ours: refused by name', async () => {
  const { oracle, rifty, state } = await crossedThen(addTo('d/new', 'd/deep/new'), ({ both }) =>
    both('mv', 'd/e', 'e'),
  );
  const before = state();
  expect(await rifty('merge', 'two')).toMatchObject({
    status: 128,
    stderr: expect.stringMatching(/Conflicts: d\/deep\/new, d\/new\)\n$/),
  });
  expect(state()).toEqual(before);
  expect(oracle('merge', 'two').status).toBe(1);
});

it('two best ancestors that conflict: refused by name', async () => {
  const { both, write, rifty, state } = await pair();
  const set = async (branch: string, content: string, ...from: string[]) => {
    await both('checkout', '-b', branch, ...from);
    write('a', `${content}\n`);
    await both('commit', '-a', '-m', `${branch} ${content}`);
  };
  await set('side', 'theirs');
  await set('other', 'ours', 'main');
  // Each takes the other's `a` before it merges it.
  await set('two', 'ours', 'side');
  await both('merge', 'other');
  await set('one', 'theirs', 'other');
  await both('merge', 'side');
  const before = state();
  expect(await rifty('merge', 'two')).toEqual({
    status: 128,
    stdout: '',
    stderr:
      'fatal: Not implemented: git.merge.criss-cross (the merge was not started and your files are as they were: the branches have 2 best common ancestors, and those do not merge)\n',
  });
  expect(state()).toEqual(before);
});

it.each([
  ['a NUL', 'a\0\n', 'b\0\n'],
  ['new on both sides', undefined, undefined],
])('%s on both sides: refused before anything is written', async (_, theirs, ours) => {
  const { both, write, rifty, state } = await pair();
  const name = theirs === undefined ? 'n' : 'a';
  await both('checkout', '-b', 'side');
  write(name, theirs ?? 'theirs\n');
  await both('add', '-A');
  await both('commit', '-m', 'side');
  await both('checkout', 'main');
  write(name, ours ?? 'ours\n');
  await both('add', '-A');
  await both('commit', '-m', 'main');
  const before = state();
  expect(await rifty('merge', 'side')).toMatchObject({
    status: 128,
    stderr: expect.stringMatching(new RegExp(`Conflicts: ${name}\\)\\n$`)),
  });
  expect(state()).toEqual(before);
});
