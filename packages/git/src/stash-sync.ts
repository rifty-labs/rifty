import git from 'isomorphic-git';
import { GitIndexManager } from 'isomorphic-git/managers';
import { FileSystem } from 'isomorphic-git/models';
import type { GitFs } from './fs-adapter.ts';
import { changedPaths } from './switch-tree.ts';

type Repo = { fs: GitFs; dir: string; gitdir: string };

/** A previous add, or a retry of create, can have written one of these objects already.
 * Ask about those paths too: a save could have failed before the first sync (ADR-0682). */
export async function syncStash(repo: Repo, oid: string, head: string, index: string) {
  const { sync } = repo.fs.promises;
  if (!sync) return;
  const objects = new Set([oid, index, head]);
  await git.walk({
    ...repo,
    trees: [head, index, oid].map((ref) => git.TREE({ ref })),
    map: async (_, entries) => {
      const ids = await Promise.all(entries.map((e) => e?.oid()));
      for (const id of ids) if (id) objects.add(id);
      if (ids.every((id) => id === ids[0])) return null;
    },
  });
  for (const id of objects) await sync(`${repo.gitdir}/objects/${id.slice(0, 2)}/${id.slice(2)}`);
}

/** isomorphic-git tries a failed write again after mkdir, even on EIO.
 * Only a missing parent calls for that retry. Scope the error to this operation. */
export function stashWrites(fs: GitFs): GitFs {
  const io = fs.promises;
  let failed: unknown;
  return {
    promises: {
      ...io,
      async writeFile(path, data, opts) {
        if (failed) throw failed;
        try {
          await io.writeFile(path, data, opts);
        } catch (error) {
          if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT'))
            failed = error;
          throw error;
        }
      },
    },
  };
}

/** A standalone drop may follow add or apply in another process. Check the current
 * versions of the files the backup covered before removing its last reference. */
export async function syncBeforeDrop(
  repo: Repo,
  abs: (path: string) => string,
  oid: string,
  parents: string[],
) {
  const sync = repo.fs.promises.sync;
  if (!sync) return;
  await sync(`${repo.gitdir}/index`);
  const [base, index] = parents;
  if (!base || !index) return;
  const cache = {};
  const saved = await changedPaths(repo, cache, base, oid);
  const staged = await changedPaths(repo, cache, base, index);
  const paths = new Set([...saved.keys(), ...staged.keys()]);
  for (const path of paths) await sync(abs(path));
  await GitIndexManager.acquire(
    { fs: new FileSystem(repo.fs), gitdir: repo.gitdir, cache },
    async (current) => {
      for (const { path, oid } of current.entries)
        if (paths.has(path))
          await sync(`${repo.gitdir}/objects/${oid.slice(0, 2)}/${oid.slice(2)}`);
    },
  );
}
