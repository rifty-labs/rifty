import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { MemoryVfs } from '@riftydev/vfs';
import { LinkResolvingFsSync } from '@riftydev/vfs/internal';
import isoGit from 'isomorphic-git';
import { expect, it, vi } from 'vitest';
import { InTheWayError } from '../src/errors.ts';
import { vfsToGitFs } from '../src/fs-adapter.ts';
import { type Git, makeGit } from '../src/git.ts';
import {
  type GitStatusMatrixCode,
  porcelainStatusLines,
  requireSupportedStatusEntries,
} from '../src/index.ts';
import { inspectGitStatusMatrixCode } from '../src/status.ts';
import { gitFsOf, memoryVfs, syncOf } from './memory-fs.ts';

const AUTHOR = { name: 'T', email: 't@e.com', timestamp: 1_600_000_000, timezoneOffset: 0 };

const MATRIX_CODES = [
  '000',
  '003',
  '020',
  '022',
  '023',
  '100',
  '101',
  '103',
  '110',
  '111',
  '113',
  '120',
  '121',
  '122',
  '123',
] as const satisfies readonly GitStatusMatrixCode[];

type MatrixSetupOperation =
  | 'seed-head'
  | 'write-head'
  | 'write-index'
  | 'write-worktree'
  | 'add'
  | 'remove-index'
  | 'fs-rm';

interface StatusMatrixOracleCase {
  code: string;
  setup: MatrixSetupOperation[];
  porcelain: string;
}

interface StatusMatrixOracle {
  provenance: {
    gitVersion: string;
    locale: string;
    command: string;
  };
  cases: StatusMatrixOracleCase[];
}

function statusMatrixOracle(): StatusMatrixOracle {
  const path = fileURLToPath(new URL('../fixtures/status-matrix.json', import.meta.url));
  return JSON.parse(readFileSync(path, 'utf8')) as StatusMatrixOracle;
}

async function fresh(): Promise<{ g: ReturnType<typeof makeGit>; vfs: MemoryVfs }> {
  const vfs = memoryVfs();
  await vfs.mkdir('/repo', { recursive: true });
  const g = makeGit({ fs: gitFsOf(vfs), dir: '/repo' });
  await g.init();
  return { g, vfs };
}

async function replayMatrixSetup(
  setup: readonly MatrixSetupOperation[],
): Promise<{ g: ReturnType<typeof makeGit>; vfs: MemoryVfs }> {
  const { g, vfs } = await fresh();
  for (const operation of setup) {
    switch (operation) {
      case 'seed-head':
        await vfs.writeFile('/repo/a.txt', 'head\n');
        await g.add('a.txt');
        await g.commit({ message: 'base', author: AUTHOR });
        break;
      case 'write-head':
        await vfs.writeFile('/repo/a.txt', 'head\n');
        break;
      case 'write-index':
        await vfs.writeFile('/repo/a.txt', 'index\n');
        break;
      case 'write-worktree':
        await vfs.writeFile('/repo/a.txt', 'worktree\n');
        break;
      case 'add':
        await g.add('a.txt');
        break;
      case 'remove-index':
        await g.remove('a.txt');
        break;
      case 'fs-rm':
        await vfs.rm('/repo/a.txt');
        break;
    }
  }
  return { g, vfs };
}

async function seeded(): Promise<{ g: ReturnType<typeof makeGit>; vfs: MemoryVfs }> {
  const vfs = memoryVfs();
  await vfs.mkdir('/repo', { recursive: true });
  const g = makeGit({ fs: gitFsOf(vfs), dir: '/repo' });
  await g.init();
  await vfs.writeFile('/repo/a.txt', 'first\n');
  await g.add('a.txt');
  await g.commit({ message: 'first', author: AUTHOR });
  return { g, vfs };
}

async function linesFor(g: ReturnType<typeof makeGit>, file: string): Promise<readonly string[]> {
  const entry = requireSupportedStatusEntries(await g.status()).find((e) => e.filepath === file);
  return entry ? porcelainStatusLines(entry.status) : [];
}

// Fault classes: frozen-assumption + sibling-drift + lossy-aggregate.
it('maps every statusMatrix code to its frozen real-Git porcelain oracle', async () => {
  const oracle = statusMatrixOracle();
  expect(oracle.provenance).toEqual({
    gitVersion: '2.50.1',
    locale: 'C',
    command: 'git status --porcelain -- a.txt',
  });
  expect(oracle.cases.map(({ code }) => code)).toEqual(MATRIX_CODES);

  for (const oracleCase of oracle.cases) {
    const code = inspectGitStatusMatrixCode(oracleCase.code);
    const classifierBody = porcelainStatusLines(code)
      .map((xy) => `${xy} a.txt\n`)
      .join('');
    expect(classifierBody, code).toBe(oracleCase.porcelain);

    const { g } = await replayMatrixSetup(oracleCase.setup);
    const entry = requireSupportedStatusEntries(await g.status()).find(
      ({ filepath }) => filepath === 'a.txt',
    );
    if (code === '000') {
      expect(entry, code).toBeUndefined();
    } else {
      expect(entry?.status, code).toBe(code);
      expect(
        (entry === undefined ? [] : porcelainStatusLines(entry.status))
          .map((xy) => `${xy} a.txt\n`)
          .join(''),
        code,
      ).toBe(oracleCase.porcelain);
    }
  }

  expect(() => porcelainStatusLines('999' as GitStatusMatrixCode)).toThrow(
    /git\.status-matrix\.999/,
  );
});

// Fault class: false-fallback. One future upstream code is path-local and must
// not erase the supported siblings returned by the same walk.
it('preserves every path when one status row is unsupported', async () => {
  const { g } = await fresh();
  const walk = vi.spyOn(isoGit, 'walk').mockResolvedValue([
    ['edited.txt', 1, 2, 1],
    ['future.txt', 9, 9, 9],
    ['new.txt', 0, 2, 0],
  ] as never);

  try {
    const entries = await g.status();
    expect(entries).toEqual([
      { kind: 'supported', filepath: 'edited.txt', status: '121' },
      { kind: 'unsupported', filepath: 'future.txt', rawStatusMatrixCode: '999' },
      { kind: 'supported', filepath: 'new.txt', status: '020' },
    ]);
    expect(() => requireSupportedStatusEntries(entries)).toThrow(/git\.status-matrix\.999/);
  } finally {
    walk.mockRestore();
  }
});

it.each([
  ['110', 'first\n'],
  ['120', 'recreated\n'],
] as const)('%s is reachable after staged delete plus same-path recreation', async (code, text) => {
  const { g, vfs } = await seeded();
  await g.remove('a.txt');
  await vfs.writeFile('/repo/a.txt', text);

  const entry = requireSupportedStatusEntries(await g.status()).find(
    (candidate) => candidate.filepath === 'a.txt',
  );
  expect(entry?.status).toBe(code);
  expect(entry === undefined ? [] : porcelainStatusLines(entry.status)).toEqual(['D ', '??']);
});

it('AM is reachable: stage a new file, then keep editing it', async () => {
  const { g, vfs } = await seeded();
  await vfs.writeFile('/repo/new.txt', 'added\n');
  await g.add('new.txt');
  await vfs.writeFile('/repo/new.txt', 'added then edited\n');
  expect(await linesFor(g, 'new.txt')).toEqual(['AM']);
});

it('MD is reachable: stage a modification, then delete the file on disk', async () => {
  const { g, vfs } = await seeded();
  await vfs.writeFile('/repo/a.txt', 'changed\n');
  await g.add('a.txt');
  await vfs.rm('/repo/a.txt');
  expect(await linesFor(g, 'a.txt')).toEqual(['MD']);
});

it('status is byte-read-only with respect to the Git index', async () => {
  const { g, vfs } = await seeded();
  const before = await vfs.readFile('/repo/.git/index');
  // Archive replacement can rewrite an unchanged tracked file with fresh stat
  // metadata. Status must compare it without refreshing the index cache.
  await vfs.writeFile('/repo/a.txt', 'first\n');

  expect(await linesFor(g, 'a.txt')).toEqual([]);
  expect(await vfs.readFile('/repo/.git/index')).toEqual(before);
});

// git 2.53: `git rm --cached dist`, then the files the submodule had go into the repository itself.
it('files in the place of a submodule only HEAD has are untracked, and add stages them', async () => {
  const { g, vfs } = await fresh();
  await vfs.writeFile('/repo/src', 'x');
  await g.add('src');
  const first = await g.commit({ message: 'a', author: AUTHOR, committer: AUTHOR });
  const repo = { fs: gitFsOf(vfs), dir: '/repo' };
  const { tree } = await isoGit.readTree({ ...repo, oid: first });
  const oid = await isoGit.writeTree({
    ...repo,
    tree: [...tree, { mode: '160000', path: 'dist', oid: first, type: 'commit' }],
  });
  await isoGit.commit({ ...repo, message: 'link', author: AUTHOR, tree: oid, parent: [first] });
  await vfs.mkdir('/repo/dist', { recursive: true });
  await vfs.writeFile('/repo/dist/file', 'unique');
  expect(await g.status()).toContainEqual({
    kind: 'supported',
    filepath: 'dist/file',
    status: '020',
  });
  await g.add('.');
  expect(await g.listFiles()).toEqual(['dist/file', 'src']);
  await vfs.rm('/repo/dist/file');
  expect(await g.status()).toContainEqual({
    kind: 'supported',
    filepath: 'dist/file',
    status: '003',
  });
});

// git 2.53: `A  d` (submodules are not listed here) and `D  d/x`; `git add .` leaves both alone.
it('files HEAD has in the place of a staged submodule are deletions', async () => {
  const { g, vfs } = await fresh();
  await vfs.mkdir('/repo/d', { recursive: true });
  await vfs.writeFile('/repo/d/x', 'x');
  await g.add('d/x');
  const oid = await g.commit({ message: 'a', author: AUTHOR, committer: AUTHOR });
  const repo = { fs: gitFsOf(vfs), dir: '/repo' };
  await g.remove('d/x');
  await isoGit.updateIndex({ ...repo, filepath: 'd', oid, mode: 0o160000, add: true });
  const deleted = [{ kind: 'supported', filepath: 'd/x', status: '100' }];
  expect(await g.status()).toEqual(deleted);
  await g.add('.');
  expect(await g.listFiles()).toEqual(['d']);
  expect(await g.status()).toEqual(deleted);
});

it('reset and unstage keep a submodule in the index', async () => {
  const { g, vfs } = await fresh();
  await vfs.writeFile('/repo/a', 'x');
  await g.add('a');
  const oid = await g.commit({ message: 'a', author: AUTHOR, committer: AUTHOR });
  const repo = { fs: gitFsOf(vfs), dir: '/repo' };
  await isoGit.updateIndex({ ...repo, filepath: 'sub', oid, mode: 0o160000, add: true });
  await g.commit({ message: 'sub', author: AUTHOR, committer: AUTHOR });
  await g.reset({ target: 'HEAD', mode: 'mixed' });
  expect(await g.listFiles()).toEqual(['a', 'sub']);
  await g.unstage(['a', 'sub']);
  expect(await g.listFiles()).toEqual(['a', 'sub']);
});

it.each([
  ['reset --hard', (g: Git) => g.reset({ target: 'HEAD', mode: 'hard' })],
  [
    'restore --staged --worktree',
    (g: Git) =>
      g.checkout({ op: 'restore', source: 'HEAD', pathspecs: ['.'], removeMissing: true }),
  ],
])('status reads no file that %s wrote', async (_, back) => {
  const { vfs } = await fresh();
  const fs = gitFsOf(vfs);
  const read = vi.spyOn(fs.promises, 'readFile');
  const g = makeGit({ fs, dir: '/repo' });
  for (const name of ['a', 'b', 'c']) {
    await vfs.writeFile(`/repo/${name}`, 'one');
    await g.add(name);
  }
  await g.commit({ message: 'a', author: AUTHOR, committer: AUTHOR });
  await vfs.writeFile('/repo/a', 'two!');
  await vfs.writeFile('/repo/b', 'two!');
  await g.add('b');
  await back(g);
  read.mockClear();
  for (const name of ['a', 'b', 'c']) expect(await linesFor(g, name)).toEqual([]);
  const files = read.mock.calls
    .map(([path]) => path)
    .filter((path) => path?.startsWith('/repo/') && !path.includes('/.git'));
  expect(files).toEqual([]);

  // Somebody writes `a` while the command writes `b`.
  await vfs.writeFile('/repo/b', 'two!');
  const write = fs.promises.writeFile;
  vi.spyOn(fs.promises, 'writeFile').mockImplementation(async (path, ...rest) => {
    await write(path, ...rest);
    if (path === '/repo/b') await vfs.writeFile('/repo/a', 'theirs');
  });
  await back(g);
  expect(await linesFor(g, 'a')).toEqual([' M']);

  // Another worker's write gets in between any two calls: after `b` is written, before its stat.
  await vfs.writeFile('/repo/b', 'two!');
  vi.mocked(fs.promises.writeFile).mockImplementation(async (path, ...rest) => {
    await write(path, ...rest);
    if (path === '/repo/b') await vfs.writeFile('/repo/b', 'theirs');
  });
  await back(g);
  expect(await linesFor(g, 'b')).toEqual([' M']);
});

it.each([
  ['a restore', (g: Git) => g.checkout({ op: 'restore', pathspecs: ['a'] })],
  [
    'a forced switch',
    (g: Git) => g.checkout({ op: 'switch', ref: 'HEAD', detach: true, force: true }),
  ],
  ['a hard reset', (g: Git) => g.reset({ target: 'HEAD', mode: 'hard' })],
])(
  '%s empties a directory in the way, not what a link put there meanwhile gives',
  async (_, run) => {
    const { vfs } = await fresh();
    // As in the shell: over a view that follows links. The store itself refuses them.
    const fs = vfsToGitFs(new LinkResolvingFsSync(syncOf(vfs)));
    const g = makeGit({ fs, dir: '/repo' });
    await vfs.writeFile('/repo/a', 'a');
    await g.add('a');
    await g.commit({ message: 'all', author: AUTHOR, committer: AUTHOR });
    await vfs.rm('/repo/a');
    for (const directory of ['a', 'notes']) {
      await vfs.mkdir(`/repo/${directory}`);
      for (const name of ['one', 'two']) await vfs.writeFile(`/repo/${directory}/${name}`, name);
    }
    const unlink = fs.promises.unlink;
    let swapped = false;
    vi.spyOn(fs.promises, 'unlink').mockImplementation(async (path) => {
      await unlink(path);
      if (swapped || !path.startsWith('/repo/a/')) return;
      swapped = true;
      for (const name of await fs.promises.readdir('/repo/a')) await unlink(`/repo/a/${name}`);
      await fs.promises.rmdir('/repo/a');
      await fs.promises.symlink('notes', '/repo/a');
    });
    await run(g).catch(() => undefined);
    expect(swapped).toBe(true);
    for (const name of ['one', 'two'])
      expect(await vfs.readFileText(`/repo/notes/${name}`)).toBe(name);
  },
);

it.each([
  ['a restore', (g: Git) => g.checkout({ op: 'restore', pathspecs: ['p/a'] })],
  ['a hard reset', (g: Git) => g.reset({ target: 'HEAD', mode: 'hard' })],
])('%s stops where a link takes the place of a directory it is in', async (_, run) => {
  for (const at of ['unlink', 'rmdir', 'mkdir'] as const) {
    const { vfs } = await fresh();
    const fs = vfsToGitFs(new LinkResolvingFsSync(syncOf(vfs)));
    const g = makeGit({ fs, dir: '/repo' });
    await vfs.mkdir('/repo/p');
    await vfs.mkdir('/repo/p/q');
    for (const name of ['a', 'q/z']) await vfs.writeFile(`/repo/p/${name}`, 'committed');
    await g.add('p/a');
    if (at === 'mkdir') await g.add('p/q/z');
    await g.commit({ message: 'all', author: AUTHOR, committer: AUTHOR });
    await vfs.rm('/repo/p/q', { recursive: true });
    if (at !== 'mkdir') {
      await vfs.rm('/repo/p/a');
      await vfs.mkdir('/repo/p/a');
      for (const name of ['one', 'two']) await vfs.writeFile(`/repo/p/a/${name}`, name);
    } else await vfs.rm('/repo/p', { recursive: true });
    await vfs.mkdir('/repo/notes');
    await vfs.writeFile('/repo/notes/a', 'mine');
    const { unlink, rmdir, mkdir, symlink } = fs.promises;
    let swapped = false;
    vi.spyOn(fs.promises, at).mockImplementation(async (path: string) => {
      await { unlink, rmdir, mkdir }[at](path);
      if (swapped || !path.startsWith('/repo/p')) return;
      swapped = true;
      await vfs.rm('/repo/p', { recursive: true });
      await symlink('notes', '/repo/p');
    });
    await run(g).catch(() => undefined);
    expect(swapped, at).toBe(true);
    expect(await vfs.readdir('/repo/notes'), at).toHaveLength(1);
    expect(await vfs.readFileText('/repo/notes/a'), at).toBe('mine');
  }
});

it('a restore that keeps untracked files looks at the disk last', async () => {
  const { vfs } = await fresh();
  const options = { fs: gitFsOf(vfs), dir: '/repo' };
  await vfs.writeFile('/repo/a', 'committed');
  await makeGit(options).add('a');
  await vfs.rm('/repo/a');
  await vfs.mkdir('/repo/a');
  const assertPortablePaths = () => vfs.writeFile('/repo/a/mine', 'mine');
  const restore = makeGit({ ...options, assertPortablePaths }).checkout({
    op: 'restore',
    pathspecs: ['a'],
    keepUntracked: true,
  });
  await expect(restore).rejects.toBeInstanceOf(InTheWayError);
  expect(await vfs.readFileText('/repo/a/mine')).toBe('mine');
});

it('a restore that keeps untracked files takes the place of directories without a file', async () => {
  const { vfs } = await fresh();
  const g = makeGit({ fs: gitFsOf(vfs), dir: '/repo' });
  await vfs.writeFile('/repo/a', 'committed');
  await g.add('a');
  await vfs.rm('/repo/a');
  await vfs.mkdir('/repo/a/b/c', { recursive: true });
  const restore = { op: 'restore' as const, pathspecs: ['a'], keepUntracked: true };
  await vfs.writeFile('/repo/a/b/c/mine', 'mine');
  await expect(g.checkout(restore)).rejects.toThrow('a/b/c/mine');
  await vfs.rm('/repo/a/b/c/mine');
  await g.checkout(restore);
  expect(await vfs.readFileText('/repo/a')).toBe('committed');
});

it('a restore takes files and index from one commit, whoever moves HEAD meanwhile', async () => {
  const { vfs } = await fresh();
  const fs = gitFsOf(vfs);
  const g = makeGit({ fs, dir: '/repo' });
  for (const content of ['old', 'new']) {
    await vfs.writeFile('/repo/a', content);
    await g.add('a');
    await g.commit({ message: content, author: AUTHOR, committer: AUTHOR });
  }
  const target = await g.resolveRevision('HEAD~1');
  await vfs.writeFile('/repo/a', 'mine!');
  await g.add('a');
  const write = fs.promises.writeFile;
  vi.spyOn(fs.promises, 'writeFile').mockImplementation(async (path, ...rest) => {
    await write(path, ...rest);
    if (path === '/repo/a') await vfs.writeFile('/repo/.git/refs/heads/main', `${target}\n`);
  });
  await g.checkout({ op: 'restore', source: 'HEAD', pathspecs: ['a'], removeMissing: true });
  expect(await vfs.readFileText('/repo/a')).toBe('new');
  expect(await linesFor(g, 'a')).toEqual(['M ']);
});

it.each([
  ['a switch', false],
  ['a forced switch', true],
])('status shows what another worker writes during %s', async (_, force) => {
  const { vfs } = await fresh();
  const fs = gitFsOf(vfs);
  const g = makeGit({ fs, dir: '/repo' });
  for (const content of ['old', 'new']) {
    for (const name of ['a', 'b']) {
      await vfs.writeFile(`/repo/${name}`, content);
      await g.add(name);
    }
    await g.commit({ message: content, author: AUTHOR, committer: AUTHOR });
  }
  const write = fs.promises.writeFile;
  vi.spyOn(fs.promises, 'writeFile').mockImplementation(async (path, ...rest) => {
    await write(path, ...rest);
    // `a` was stated by now, `b` was not.
    if (path === '/repo/b') {
      await vfs.writeFile('/repo/a', 'their a');
      await vfs.writeFile('/repo/b', 'their b');
    }
  });
  await g.checkout({ op: 'switch', ref: 'HEAD~1', detach: true, force });
  for (const name of ['a', 'b']) {
    expect(await vfs.readFileText(`/repo/${name}`)).toBe(`their ${name}`);
    expect(await linesFor(g, name)).toEqual([' M']);
  }
});

it.each([
  [
    'a restore',
    (g: Git, source: string) =>
      g.checkout({ op: 'restore', source, pathspecs: ['.'], removeMissing: true }),
  ],
  [
    'a forced switch',
    (g: Git, ref: string) => g.checkout({ op: 'switch', ref, detach: true, force: true }),
  ],
  ['a hard reset', (g: Git, target: string) => g.reset({ target, mode: 'hard' })],
])('%s deletes nothing through a link another worker puts there meanwhile', async (_, run) => {
  const { vfs } = await fresh();
  // As in the shell: over a view that follows links. The store itself refuses them.
  const fs = vfsToGitFs(new LinkResolvingFsSync(syncOf(vfs)));
  const g = makeGit({ fs, dir: '/repo' });
  await vfs.mkdir('/repo/d');
  for (const name of ['a', 'keep', 'd/e']) {
    await vfs.writeFile(`/repo/${name}`, name);
    await g.add(name);
  }
  await g.commit({ message: 'all', author: AUTHOR, committer: AUTHOR });
  for (const name of ['a', 'd/e']) await g.remove(name);
  const without = await g.commit({ message: 'without', author: AUTHOR, committer: AUTHOR });
  await g.reset({ target: 'HEAD~1', mode: 'hard' });
  await vfs.mkdir('/repo/other');
  await vfs.writeFile('/repo/other/e', 'theirs');
  const unlink = fs.promises.unlink;
  vi.spyOn(fs.promises, 'unlink').mockImplementation(async (path) => {
    await unlink(path);
    if (path !== '/repo/a') return;
    await unlink('/repo/d/e');
    await fs.promises.rmdir('/repo/d');
    await fs.promises.symlink('other', '/repo/d');
  });
  await run(g, without);
  expect(await vfs.exists('/repo/a')).toBe(false);
  expect(await vfs.readFileText('/repo/other/e')).toBe('theirs');
});
