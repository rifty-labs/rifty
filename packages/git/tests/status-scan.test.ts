import { MemoryFsSync, linkView } from '@riftydev/vfs/internal';
import git from 'isomorphic-git';
import { expect, it, vi } from 'vitest';
import { worktreeLinksAsLeaves } from '../src/fs-adapter.ts';
import {
  makeGit,
  porcelainStatusLines,
  requireSupportedStatusEntries,
  vfsToGitFs,
} from '../src/index.ts';

const dir = '/r';

async function repo() {
  const disk = linkView(new MemoryFsSync());
  disk.mkdirSync(dir, {});
  const fs = vfsToGitFs(disk);
  const g = makeGit({ fs, dir });
  await g.init();
  const write = (path: string, value = 'x') =>
    disk.writeFileSync(`${dir}/${path}`, new TextEncoder().encode(value));
  return { disk, fs, g, write };
}

it('one status reads each ignore source once and only lists directories', async () => {
  const { disk, fs, g, write } = await repo();
  disk.mkdirSync('/r/pkg/lib', { recursive: true });
  disk.mkdirSync('/r/.git/info', { recursive: true });
  write('.git/info/exclude', '*.tmp\n');
  write('pkg/.gitignore', '*.map\n');
  for (let i = 0; i < 40; i++) write(`pkg/lib/${i}.js`);
  const reads = vi.spyOn(fs.promises, 'readFile');
  const stats = vi.spyOn(fs.promises, 'stat');
  const types = vi.spyOn(fs.promises, 'lstat');
  const dirs = vi.spyOn(fs.promises, 'readdir');
  expect(await g.status()).toHaveLength(41);
  const ignore = (path: string) => path?.endsWith('/.gitignore') || path?.endsWith('/info/exclude');
  const paths = reads.mock.calls.map(([path]) => path).filter(ignore);
  // Absent files may be ruled out by a type probe. No path gets a second read.
  expect(paths).toContain('/r/.git/info/exclude');
  expect(paths).toContain('/r/pkg/.gitignore');
  expect(paths).toHaveLength(new Set(paths).size);
  expect(types.mock.calls.filter(([path]) => path.endsWith('.js'))).toHaveLength(40);
  expect({
    stats: stats.mock.calls.filter(([path]) => ignore(path)).length,
    fileListings: dirs.mock.calls.filter(([path]) => path.endsWith('.js')).length,
  }).toEqual({ stats: 1, fileListings: 0 });
});

// git 2.43, status --porcelain=v1 -uall, over the same trees.
it('a nested .git/HEAD stays private even without ignore rules', async () => {
  const { disk, g, write } = await repo();
  disk.mkdirSync('/r/sub/.git', { recursive: true });
  write('sub/.git/HEAD', 'ref: refs/heads/main\n');
  write('sub/code');
  expect(await porcelain(g)).toEqual(['?? sub/code']);
});

it('CRLF excludes, escaped # and negation leave a force-added file tracked', async () => {
  const { disk, g, write } = await repo();
  disk.mkdirSync('/r/.git/info', { recursive: true });
  write('.git/info/exclude', '# comment\r\n\r\n\\#secret\r\n*.log\r\n!keep.log\r\n');
  for (const name of ['#secret', 'drop.log', 'keep.log', 'force.log', 'visible']) write(name);
  await g.add('force.log', { force: true });
  write('force.log', 'y');
  expect(await porcelain(g)).toEqual(['AM force.log', '?? keep.log', '?? visible']);
});

async function porcelain(g: ReturnType<typeof makeGit>) {
  return requireSupportedStatusEntries(await g.status()).flatMap(({ filepath, status }) =>
    porcelainStatusLines(status).map((xy) => `${xy} ${filepath}`),
  );
}

// Compare against the same worktree adapter without the per-scan cache.
it.each(['symlinked .gitignore', 'gitdir: file'])(
  'matches the uncached matrix with a %s',
  async (layout) => {
    const { disk, fs, g, write } = await repo();
    if (layout === 'symlinked .gitignore') {
      write('rules', 'hidden\n');
      disk.symlinkSync('rules', '/r/.gitignore');
    } else {
      disk.mkdirSync('/r/.git/info', { recursive: true });
      write('.git/info/exclude', 'hidden\n');
      disk.renameSync('/r/.git', '/metadata');
      write('.git', 'gitdir: ../metadata\n');
    }
    write('hidden');
    write('other');
    const matrix = await git.statusMatrix({
      fs: worktreeLinksAsLeaves(fs, dir),
      dir,
      refresh: false,
    });
    expect(await g.status()).toEqual(
      matrix.map(([filepath, head, workdir, stage]) => ({
        kind: 'supported',
        filepath,
        status: `${head}${workdir}${stage}`,
      })),
    );
  },
);

it('[fault: poisoned-cache] a write during status is visible on the next call', async () => {
  const { fs, g, write } = await repo();
  write('.gitignore', 'old\n');
  write('old');
  write('new');
  const read = fs.promises.readFile.bind(fs.promises);
  let edited = false;
  vi.spyOn(fs.promises, 'readFile').mockImplementation(async (path, opts) => {
    const data = await read(path, opts);
    if (!edited && path === '/r/.gitignore') {
      edited = true;
      write('.gitignore', 'new\n');
      write('added');
    }
    return data;
  });
  expect(await porcelain(g)).toEqual(['?? .gitignore', '?? new']);
  expect(edited).toBe(true);
  expect(await porcelain(g)).toEqual(['?? .gitignore', '?? added', '?? old']);
});

it.each(['status', 'add'] as const)(
  '[fault: observable-order] %s passes over an ignored file deleted while it runs',
  async (command) => {
    const { fs, g, write } = await repo();
    write('.gitignore', '*.tmp\n');
    write('a');
    write('b.tmp');
    const { readdir } = fs.promises;
    vi.spyOn(fs.promises, 'readdir').mockImplementation(async (path) => {
      const names = await readdir(path);
      if (path === dir && names.includes('b.tmp')) await fs.promises.unlink('/r/b.tmp');
      return names;
    });
    if (command === 'add') await g.add('.');
    expect(await porcelain(g)).toEqual(
      command === 'add' ? ['A  .gitignore', 'A  a'] : ['?? .gitignore', '?? a'],
    );
  },
);

it('keeps the physical lstat distinct from the lexically joined listing', async () => {
  const { disk, fs } = await repo();
  disk.mkdirSync('/r/x', {});
  disk.mkdirSync('/other/d', { recursive: true });
  disk.mkdirSync('/other/r/.git', { recursive: true });
  disk.writeFileSync('/other/r/x', new Uint8Array());
  disk.symlinkSync('/other/d', '/link');
  const alias = '/link/../r';
  expect(await porcelain(makeGit({ fs, dir: alias }))).toEqual(['?? x']);
});

it('follows the pack directory link outside the worktree through a gitdir file', async () => {
  const { disk, fs, g, write } = await repo();
  write('a');
  await g.add('a');
  const head = await g.commit({
    message: 'seed',
    author: { name: 'A', email: 'a@b', timestamp: 1_600_000_000, timezoneOffset: 0 },
  });
  const { filename } = await git.packObjects({ fs, dir, oids: [head], write: true });
  await git.indexPack({ fs, dir, filepath: `.git/objects/pack/${filename}` });
  await fs.promises.unlink(`/r/.git/objects/${head.slice(0, 2)}/${head.slice(2)}`);
  disk.renameSync('/r/.git', '/metadata');
  disk.renameSync('/metadata/objects/pack', '/packs');
  disk.symlinkSync('/packs', '/metadata/objects/pack');
  write('.git', 'gitdir: /metadata\n');
  expect(await g.status()).toEqual([{ kind: 'supported', filepath: 'a', status: '111' }]);
});
