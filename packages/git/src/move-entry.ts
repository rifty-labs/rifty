import { GitIndexManager } from 'isomorphic-git/managers';
import { FileSystem } from 'isomorphic-git/models';
import type { GitFs } from './fs-adapter.ts';
import { gitdirOf } from './repo-config.ts';

interface Repo {
  readonly fs: GitFs;
  readonly dir: string;
}

const indexOf = async ({ fs, dir }: Repo) => ({
  fs: new FileSystem(fs),
  gitdir: await gitdirOf(fs, dir),
  cache: {},
});

/** Entries go to other paths as they are, in one write of the index. */
export async function moveEntries(
  repo: Repo,
  moves: readonly (readonly [from: string, to: string])[],
): Promise<void> {
  await GitIndexManager.acquire(await indexOf(repo), async (index) => {
    const moved = moves.map(([from, to]) => {
      const entry = index.entriesMap.get(from);
      if (entry === undefined) throw new Error(`${from} is not in the index`);
      return { to, entry };
    });
    for (const [filepath] of moves) index.delete({ filepath });
    for (const { to, entry } of moved) {
      // What is staged in the place of `to`, or under it, and gone from the disk.
      const parts = to.split('/');
      const inPlace = parts.map((_, i) => parts.slice(0, i + 1).join('/'));
      const under = [...index.entriesMap.keys()].filter((path) => path.startsWith(`${to}/`));
      for (const filepath of [...inPlace, ...under]) {
        if (index.has({ filepath })) index.delete({ filepath });
      }
      index.insert({ filepath: to, oid: entry.oid, stats: entry });
      const flags = index.entriesMap.get(to)?.flags;
      if (flags) flags.assumeValid = entry.flags.assumeValid;
    }
  });
}
