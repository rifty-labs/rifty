import { GitIndexManager } from 'isomorphic-git/managers';
import { FileSystem } from 'isomorphic-git/models';
import type { GitFs } from './fs-adapter.ts';
import { gitdirOf } from './switch-tree.ts';

interface Repo {
  readonly fs: GitFs;
  readonly dir: string;
}

const indexOf = async ({ fs, dir }: Repo) => ({
  fs: new FileSystem(fs),
  gitdir: await gitdirOf(fs, dir),
  cache: {},
});

export async function unmergedFiles(repo: Repo): Promise<string[]> {
  return GitIndexManager.acquire(await indexOf(repo), async (index) => index.unmergedPaths);
}

/** The entry of `from` goes to `to` as it is, in one write of the index. */
export async function moveEntry(repo: Repo, from: string, to: string): Promise<void> {
  await GitIndexManager.acquire(await indexOf(repo), async (index) => {
    const entry = index.entries.find(({ path }) => path === from);
    if (entry === undefined) throw new Error(`${from} is not in the index`);
    index.delete({ filepath: from });
    // What is staged in the place of `to`, or under it, and gone from the disk.
    const parts = to.split('/');
    for (let i = 1; i <= parts.length; i++) {
      const filepath = parts.slice(0, i).join('/');
      if (i === parts.length || index.has({ filepath })) index.delete({ filepath });
    }
    index.insert({ filepath: to, oid: entry.oid, stats: entry });
  });
}
