/** Terminal Git publishes exact worktree paths inside the outer mutation FIFO. */
import { makeGit, vfsToGitFs } from '@riftydev/git';
import { type VfsMutationGuard, type VfsMutationIntent, asyncVfs, syncMirror } from '@riftydev/vfs';
import { installMemoryFs, resetSyncMirror } from '@riftydev/vfs/internal';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { Shell, type ShellOptions } from '../src/index.ts';

const ENV: Record<string, string> = {
  GIT_AUTHOR_NAME: 'rifty',
  GIT_AUTHOR_EMAIL: 'rifty@localhost',
  GIT_AUTHOR_DATE: '1600000000',
  GIT_COMMITTER_NAME: 'rifty',
  GIT_COMMITTER_EMAIL: 'rifty@localhost',
  GIT_COMMITTER_DATE: '1600000000',
};
const CLAIM = 'node_modules/.rifty-install-stamp.json';
const REPO_REPLACEMENT_BATCH: VfsMutationIntent[][] = [
  [
    { kind: 'write', path: '/repo/.git' },
    { kind: 'replace-contents', path: '/repo' },
  ],
];

function eperm(path: string): Error & { code: string } {
  return Object.assign(new Error(`EPERM: reserved install claim, '${path}'`), { code: 'EPERM' });
}

function rejectingShell(): {
  shell: Shell;
  calls: string[][];
  batches: VfsMutationIntent[][];
} {
  const calls: string[][] = [];
  const batches: VfsMutationIntent[][] = [];
  const mutationGuard: VfsMutationGuard = async (intents, apply) => {
    batches.push([...intents]);
    return await apply();
  };
  const options: ShellOptions = {
    cwd: '/repo',
    env: ENV,
    mutationGuard,
    assertPortablePaths(paths) {
      calls.push([...paths]);
      const claim = paths.find((path) => path.endsWith(`/${CLAIM}`) || path.includes(`/${CLAIM}/`));
      if (claim !== undefined) throw eperm(claim);
    },
  };
  return { shell: new Shell(options), calls, batches };
}

async function client() {
  const vfs = asyncVfs();
  if (!vfs) throw new Error('no async vfs');
  return makeGit({ fs: vfsToGitFs(syncMirror()), dir: '/repo' });
}

async function seedBranchWithClaim(claimPath = CLAIM): Promise<{ feature: string }> {
  const vfs = asyncVfs();
  if (!vfs) throw new Error('no async vfs');
  await vfs.mkdir('/repo', { recursive: true });
  const shell = new Shell({ cwd: '/repo', env: ENV });
  expect((await shell.run('git init')).exitCode).toBe(0);
  await vfs.writeFile('/repo/a.txt', 'main\n');
  expect((await shell.run('git add a.txt')).exitCode).toBe(0);
  expect((await shell.run('git commit -m main')).exitCode).toBe(0);
  expect((await shell.run('git checkout -b feature')).exitCode).toBe(0);
  await vfs.writeFile('/repo/a.txt', 'feature\n');
  await vfs.mkdir(`/repo/${claimPath.slice(0, claimPath.lastIndexOf('/'))}`, {
    recursive: true,
  });
  await vfs.writeFile(`/repo/${claimPath}`, 'foreign claim\n');
  expect((await shell.run(`git add -f a.txt ${claimPath}`)).exitCode).toBe(0);
  expect((await shell.run('git commit -m feature')).exitCode).toBe(0);
  const feature = await (await client()).resolveRef('feature');
  expect((await shell.run('git checkout main')).exitCode).toBe(0);
  return { feature };
}

async function expectMainUnchanged(head: string, claimPath = CLAIM): Promise<void> {
  const vfs = asyncVfs();
  if (!vfs) throw new Error('no async vfs');
  const git = await client();
  expect(await vfs.readFileText('/repo/a.txt')).toBe('main\n');
  expect(await vfs.exists(`/repo/${claimPath}`)).toBe(false);
  expect(await git.resolveRef('HEAD')).toBe(head);
  expect(await git.listFiles()).toEqual(['a.txt']);
}

beforeEach(() => installMemoryFs());
afterEach(() => resetSyncMirror());

it.each([
  'checkout feature',
  'switch feature',
  'restore --source feature -- .',
  'reset --hard feature',
  'merge feature',
])(
  'git %s rejects its complete target before ordinary worktree bytes and inside one outer guard',
  async (args) => {
    await seedBranchWithClaim();
    const git = await client();
    const head = await git.resolveRef('HEAD');
    const { shell, calls, batches } = rejectingShell();

    const result = await shell.run(`git ${args}`);

    expect(result.exitCode).toBe(128);
    expect(result.stderr).toContain('EPERM');
    expect(calls).toEqual([['/repo/a.txt', `/repo/${CLAIM}`]]);
    expect(batches).toEqual(REPO_REPLACEMENT_BATCH);
    await expectMainUnchanged(head);
  },
);

it('git checkout rejects a reserved-claim descendant before ordinary bytes, index, or HEAD', async () => {
  const descendant = `${CLAIM}/payload`;
  await seedBranchWithClaim(descendant);
  const git = await client();
  const head = await git.resolveRef('HEAD');
  const { shell, calls, batches } = rejectingShell();

  const result = await shell.run('git checkout feature');

  expect(result.exitCode).toBe(128);
  expect(result.stderr).toContain('EPERM');
  expect(calls).toEqual([['/repo/a.txt', `/repo/${descendant}`]]);
  expect(batches).toEqual(REPO_REPLACEMENT_BATCH);
  await expectMainUnchanged(head, descendant);
});

it('git cherry-pick wiring rejects before changing HEAD, index, or its first ordinary path', async () => {
  const { feature } = await seedBranchWithClaim();
  const git = await client();
  const head = await git.resolveRef('HEAD');
  const { shell, calls, batches } = rejectingShell();

  const result = await shell.run(`git cherry-pick ${feature}`);

  expect(result.exitCode).toBe(128);
  expect(result.stderr).toContain('EPERM');
  expect(calls).toEqual([['/repo/a.txt', `/repo/${CLAIM}`]]);
  expect(batches).toEqual(REPO_REPLACEMENT_BATCH);
  await expectMainUnchanged(head);
});

it('git stash push preflights before temporary config, index, or worktree mutation', async () => {
  await seedBranchWithClaim();
  const setup = new Shell({ cwd: '/repo', env: ENV });
  expect((await setup.run('git checkout feature')).exitCode).toBe(0);
  const vfs = asyncVfs();
  if (!vfs) throw new Error('no async vfs');
  await vfs.writeFile('/repo/a.txt', 'dirty ordinary\n');
  await vfs.writeFile(`/repo/${CLAIM}`, 'dirty claim\n');
  const git = await client();
  const head = await git.resolveRef('HEAD');
  const status = await git.status();
  const { shell, calls, batches } = rejectingShell();

  const result = await shell.run('git stash push');

  expect(result.exitCode).toBe(128);
  expect(result.stderr).toContain('EPERM');
  expect(calls).toEqual([['/repo/a.txt', `/repo/${CLAIM}`]]);
  expect(batches).toEqual(REPO_REPLACEMENT_BATCH);
  expect(await vfs.readFileText('/repo/a.txt')).toBe('dirty ordinary\n');
  expect(await vfs.readFileText(`/repo/${CLAIM}`)).toBe('dirty claim\n');
  expect(await git.resolveRef('HEAD')).toBe(head);
  expect(await git.status()).toEqual(status);
});

it.each(['apply', 'pop'])(
  'git stash %s wiring rejects before worktree, index, or stash-list mutation',
  async (operation) => {
    await seedBranchWithClaim();
    const setup = new Shell({ cwd: '/repo', env: ENV });
    expect((await setup.run('git checkout feature')).exitCode).toBe(0);
    const vfs = asyncVfs();
    if (!vfs) throw new Error('no async vfs');
    await vfs.writeFile('/repo/a.txt', 'stashed ordinary\n');
    await vfs.writeFile(`/repo/${CLAIM}`, 'stashed claim\n');
    expect((await setup.run('git stash push')).exitCode).toBe(0);

    const git = await client();
    const head = await git.resolveRef('HEAD');
    const status = await git.status();
    const stashBefore = await git.stash('list');
    const { shell, calls, batches } = rejectingShell();

    const result = await shell.run(`git stash ${operation}`);

    expect(result.exitCode).toBe(128);
    expect(result.stderr).toContain('EPERM');
    expect(calls).toEqual([['/repo/a.txt', `/repo/${CLAIM}`]]);
    expect(batches).toEqual(REPO_REPLACEMENT_BATCH);
    expect(await vfs.readFileText('/repo/a.txt')).toBe('feature\n');
    expect(await vfs.readFileText(`/repo/${CLAIM}`)).toBe('foreign claim\n');
    expect(await git.resolveRef('HEAD')).toBe(head);
    expect(await git.status()).toEqual(status);
    expect(await git.stash('list')).toEqual(stashBefore);
  },
);

it('git apply rejects all planned patch targets before applying its earlier ordinary hunk', async () => {
  await seedBranchWithClaim();
  const vfs = asyncVfs();
  if (!vfs) throw new Error('no async vfs');
  await vfs.writeFile(
    '/repo/change.patch',
    [
      'diff --git a/a.txt b/a.txt',
      '--- a/a.txt',
      '+++ b/a.txt',
      '@@ -1 +1 @@',
      '-main',
      '+patched',
      `diff --git a/${CLAIM} b/${CLAIM}`,
      'new file mode 100644',
      '--- /dev/null',
      `+++ b/${CLAIM}`,
      '@@ -0,0 +1 @@',
      '+foreign claim',
      '',
    ].join('\n'),
  );
  const git = await client();
  const head = await git.resolveRef('HEAD');
  const before = await git.status();
  const { shell, calls, batches } = rejectingShell();

  const result = await shell.run('git apply change.patch');

  expect(result.exitCode).toBe(128);
  expect(result.stderr).toContain('EPERM');
  expect(calls).toEqual([['/repo/a.txt', `/repo/${CLAIM}`]]);
  expect(batches).toEqual(REPO_REPLACEMENT_BATCH);
  expect(await vfs.readFileText('/repo/a.txt')).toBe('main\n');
  expect(await vfs.exists(`/repo/${CLAIM}`)).toBe(false);
  expect(await git.resolveRef('HEAD')).toBe(head);
  expect(await git.status()).toEqual(before);
});

it('git revert rejects its full inverse before ordinary bytes, index, or HEAD mutate', async () => {
  await seedBranchWithClaim();
  const setup = new Shell({ cwd: '/repo', env: ENV });
  expect((await setup.run('git checkout feature')).exitCode).toBe(0);
  const vfs = asyncVfs();
  if (!vfs) throw new Error('no async vfs');
  const git = await client();
  const head = await git.resolveRef('HEAD');
  const before = await git.status();
  const { shell, calls, batches } = rejectingShell();

  const result = await shell.run('git revert HEAD');

  expect(result.exitCode).toBe(128);
  expect(result.stderr).toContain('EPERM');
  expect(calls).toEqual([['/repo/a.txt', `/repo/${CLAIM}`]]);
  expect(batches).toEqual(REPO_REPLACEMENT_BATCH);
  expect(await vfs.readFileText('/repo/a.txt')).toBe('feature\n');
  expect(await vfs.readFileText(`/repo/${CLAIM}`)).toBe('foreign claim\n');
  expect(await git.resolveRef('HEAD')).toBe(head);
  expect(await git.status()).toEqual(before);
});

it('git rm expands a recursive pathspec and rejects before worktree or index mutation', async () => {
  await seedBranchWithClaim();
  const setup = new Shell({ cwd: '/repo', env: ENV });
  expect((await setup.run('git checkout feature')).exitCode).toBe(0);
  const vfs = asyncVfs();
  if (!vfs) throw new Error('no async vfs');
  const git = await client();
  const before = await git.status();
  const { shell, calls, batches } = rejectingShell();

  const result = await shell.run('git rm -rf .');

  expect(result.exitCode).toBe(128);
  expect(result.stderr).toContain('EPERM');
  expect(result.stdout).toBe('');
  expect(calls).toEqual([['/repo/a.txt', `/repo/${CLAIM}`]]);
  expect(batches).toEqual(REPO_REPLACEMENT_BATCH);
  expect(await vfs.readFileText('/repo/a.txt')).toBe('feature\n');
  expect(await vfs.readFileText(`/repo/${CLAIM}`)).toBe('foreign claim\n');
  expect(await git.status()).toEqual(before);
});

it('git mv preflights its exact source and resolved destination before writing', async () => {
  await seedBranchWithClaim();
  const vfs = asyncVfs();
  if (!vfs) throw new Error('no async vfs');
  const git = await client();
  const before = await git.status();
  const { shell, calls, batches } = rejectingShell();

  const result = await shell.run(`git mv a.txt ${CLAIM}`);

  expect(result.exitCode).toBe(128);
  expect(result.stderr).toContain('EPERM');
  expect(calls).toEqual([['/repo/a.txt', `/repo/${CLAIM}`]]);
  expect(batches).toEqual([
    [
      { kind: 'write', path: '/repo/.git' },
      { kind: 'rename', sourcePath: '/repo/a.txt', targetPath: `/repo/${CLAIM}` },
    ],
  ]);
  expect(await vfs.readFileText('/repo/a.txt')).toBe('main\n');
  expect(await vfs.exists(`/repo/${CLAIM}`)).toBe(false);
  expect(await git.status()).toEqual(before);
});

it('git rm publishes the names after -- as names', async () => {
  await seedBranchWithClaim('ordinary/other.txt');
  const fs = syncMirror();
  for (const name of ['-f', '--cached']) fs.writeFileSync(`/repo/${name}`, new Uint8Array([1]));
  const { shell, batches } = rejectingShell();
  expect((await shell.run('git add . && git commit -m names')).exitCode).toBe(0);
  batches.length = 0;
  expect((await shell.run('git rm -- -f --cached')).exitCode).toBe(0);
  expect(batches).toEqual([
    [
      ...(REPO_REPLACEMENT_BATCH[0] ?? []),
      { kind: 'rm', path: '/repo/-f' },
      { kind: 'rm', path: '/repo/--cached' },
    ],
  ]);
  expect(fs.existsSync('/repo/-f') || fs.existsSync('/repo/--cached')).toBe(false);
});

it('awaits one owner preflight for an entire branch switch before moving HEAD or writing', async () => {
  await seedBranchWithClaim('ordinary/other.txt');
  const repo = await client();
  const head = await repo.resolveRef('HEAD');
  const batches: VfsMutationIntent[][] = [];
  const plans: string[][] = [];
  const shell = new Shell({
    cwd: '/repo',
    env: ENV,
    mutationGuard: async (intents, apply) => {
      batches.push([...intents]);
      return apply(async (paths) => {
        plans.push([...paths]);
        await Promise.resolve();
        throw new Error('claim transition failed');
      });
    },
  });
  const result = await shell.run('git switch feature');
  expect(result.stderr).toContain('claim transition failed');
  expect(result.exitCode).toBe(128);
  expect(batches).toEqual(REPO_REPLACEMENT_BATCH);
  expect(plans).toEqual([['/repo/a.txt', '/repo/ordinary/other.txt']]);
  await expectMainUnchanged(head, 'ordinary/other.txt');
});

it('combined restore admits every path before unstaging the first file', async () => {
  await seedBranchWithClaim();
  const setup = new Shell({ cwd: '/repo', env: ENV });
  expect((await setup.run('git checkout feature')).exitCode).toBe(0);
  const fs = syncMirror();
  fs.writeFileSync('/repo/a.txt', new TextEncoder().encode('staged\n'));
  expect((await setup.run('git add a.txt')).exitCode).toBe(0);
  const before = fs.readFileBytesSync('/repo/.git/index').slice();
  const { shell, calls } = rejectingShell();
  const result = await shell.run('git restore --staged --worktree -- .');
  expect(result.stderr).toContain(CLAIM);
  expect(calls).toEqual([['/repo/a.txt', `/repo/${CLAIM}`]]);
  expect(fs.readFileBytesSync('/repo/.git/index')).toEqual(before);
});

it('an abort during admission leaves HEAD, the index and worktree intact', async () => {
  await seedBranchWithClaim('ordinary/other.txt');
  const head = await (await client()).resolveRef('HEAD');
  const abort = new AbortController();
  const shell = new Shell({
    cwd: '/repo',
    env: ENV,
    mutationGuard: async (_, apply) =>
      apply(async () => {
        abort.abort();
      }),
  });
  const result = await shell.run('git switch feature', {
    signal: abort.signal,
    awaitAbortSettlement: true,
  });
  expect(result.exitCode).toBe(130);
  await expectMainUnchanged(head, 'ordinary/other.txt');
});

it('combined restore checks staged additions and HEAD together and removes staged additions', async () => {
  await seedBranchWithClaim();
  const setup = new Shell({ cwd: '/repo', env: ENV });
  const fs = syncMirror();
  fs.writeFileSync('/repo/new', new TextEncoder().encode('new\n'));
  expect((await setup.run('git add new')).exitCode).toBe(0);
  const { shell, calls } = rejectingShell();
  const result = await shell.run('git restore --staged --worktree -- .');
  expect(result.exitCode, result.stderr).toBe(0);
  expect(calls).toEqual([['/repo/a.txt', '/repo/new']]);
  expect(fs.existsSync('/repo/new')).toBe(false);
  expect(await (await client()).listFiles()).toEqual(['a.txt']);
});

it('combined restore validates the union of HEAD and index before touching either', async () => {
  await seedBranchWithClaim();
  const setup = new Shell({ cwd: '/repo', env: ENV });
  const fs = syncMirror();
  fs.writeFileSync('/repo/new', new TextEncoder().encode('new\n'));
  expect((await setup.run('git add new')).exitCode).toBe(0);
  expect((await setup.run('git rm a.txt')).exitCode).toBe(0);
  const { shell, calls } = rejectingShell();
  const before = fs.readFileBytesSync('/repo/.git/index').slice();
  const missing = await shell.run('git restore -S -W -- new missing');
  expect(missing.exitCode).toBe(1);
  expect(fs.readFileBytesSync('/repo/.git/index')).toEqual(before);
  expect(calls).toEqual([]);
  const result = await shell.run('git restore -S -W -- a.txt new');
  expect(result.exitCode, result.stderr).toBe(0);
  expect(calls).toEqual([['/repo/a.txt', '/repo/new']]);
  expect(fs.existsSync('/repo/new')).toBe(false);
  expect(new TextDecoder().decode(fs.readFileBytesSync('/repo/a.txt'))).toBe('main\n');
  expect(await (await client()).listFiles()).toEqual(['a.txt']);
});

it('combined restore includes index-only reserved files before touching ordinary bytes', async () => {
  await seedBranchWithClaim();
  const fs = syncMirror();
  const setup = new Shell({ cwd: '/repo', env: ENV });
  fs.mkdirSync('/repo/node_modules', { recursive: true });
  fs.writeFileSync(`/repo/${CLAIM}`, new TextEncoder().encode('incoming'));
  fs.writeFileSync('/repo/a.txt', new TextEncoder().encode('edit'));
  expect((await setup.run(`git add -f a.txt ${CLAIM}`)).exitCode).toBe(0);
  const before = fs.readFileBytesSync('/repo/.git/index').slice();
  const { shell, calls } = rejectingShell();
  const result = await shell.run('git restore -S -W -- .');
  expect(result.stderr).toContain(CLAIM);
  expect(calls).toEqual([['/repo/a.txt', `/repo/${CLAIM}`]]);
  expect(fs.readFileBytesSync('/repo/.git/index')).toEqual(before);
  expect(new TextDecoder().decode(fs.readFileBytesSync('/repo/a.txt'))).toBe('edit');
});

it.each(['file', 'link'])(
  'combined restore plans an obstructing %s with its leaf',
  async (kind) => {
    const shell = new Shell({ cwd: '/repo', env: ENV });
    const fs = syncMirror();
    fs.mkdirSync('/repo/src', { recursive: true });
    fs.mkdirSync('/repo/other', { recursive: true });
    const encode = (s: string) => new TextEncoder().encode(s);
    fs.writeFileSync('/repo/src/a', encode('base'));
    fs.writeFileSync('/repo/other/a', encode('unrelated'));
    for (const cmd of ['git init', 'git add src/a', 'git commit -m base'])
      expect((await shell.run(cmd)).exitCode).toBe(0);
    fs.writeFileSync('/repo/src/a', encode('staged'));
    expect((await shell.run('git add src/a')).exitCode).toBe(0);
    fs.rmSync('/repo/src', { recursive: true });
    if (kind === 'file') fs.writeFileSync('/repo/src', encode('file'));
    else fs.symlinkSync('other', '/repo/src');
    const guarded = rejectingShell();
    const result = await guarded.shell.run('git restore -S -W -- src/a');
    expect(result.exitCode, result.stderr).toBe(0);
    expect(guarded.calls).toEqual([['/repo/src', '/repo/src/a']]);
    expect(fs.lstatSync('/repo/src').isDirectory).toBe(true);
    expect(fs.readFileBytesSync('/repo/src/a')).toEqual(encode('base'));
    expect(fs.readFileBytesSync('/repo/other/a')).toEqual(encode('unrelated'));
    expect((await shell.run('git show :src/a')).stdout).toBe('base');
  },
);

it('keeps a combined restore obstruction if the required blob is missing', async () => {
  const shell = new Shell({ cwd: '/repo', env: ENV });
  const fs = syncMirror();
  fs.mkdirSync('/repo/src', { recursive: true });
  fs.writeFileSync('/repo/src/a', new TextEncoder().encode('base'));
  for (const cmd of ['git init', 'git add src/a', 'git commit -m base'])
    expect((await shell.run(cmd)).exitCode).toBe(0);
  const oid = await (await client()).hashBlob('base');
  fs.rmSync(`/repo/.git/objects/${oid.slice(0, 2)}/${oid.slice(2)}`, {});
  fs.rmSync('/repo/src', { recursive: true });
  fs.symlinkSync('other', '/repo/src');
  const result = await rejectingShell().shell.run('git restore -S -W -- src/a');
  expect(result.exitCode).not.toBe(0);
  expect(fs.readlinkSync('/repo/src')).toBe('other');
});

it('preserves an empty directory when the blob replacing it is missing', async () => {
  await seedBranchWithClaim();
  const fs = syncMirror();
  const oid = await (await client()).hashBlob('main\n');
  fs.rmSync(`/repo/.git/objects/${oid.slice(0, 2)}/${oid.slice(2)}`, {});
  fs.rmSync('/repo/a.txt', {});
  fs.mkdirSync('/repo/a.txt', {});
  const result = await rejectingShell().shell.run('git restore -S -W -- a.txt');
  expect(result.exitCode).not.toBe(0);
  expect(fs.lstatSync('/repo/a.txt').isDirectory).toBe(true);
});
