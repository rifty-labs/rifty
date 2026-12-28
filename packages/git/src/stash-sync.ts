import git from 'isomorphic-git';
import { GitIndexManager } from 'isomorphic-git/managers';
import { FileSystem } from 'isomorphic-git/models';
import { StashRefusal, isGitNotFound } from './errors.ts';
import { absentOnProbe } from './exact-read-failures.ts';
import type { GitFs } from './fs-adapter.ts';
import { changedPaths } from './switch-tree.ts';

type Repo = { fs: GitFs; dir: string; gitdir: string };

const objectPath = (repo: Repo, id: string) =>
  `${repo.gitdir}/objects/${id.slice(0, 2)}/${id.slice(2)}`;

/** An object written again has the same bytes: that alone saves one whose save was refused, as
 * isomorphic-git writes no object it finds there. */
async function saveObject(repo: Repo, id: string) {
  const io = repo.fs.promises;
  const path = objectPath(repo, id);
  try {
    await io.sync?.(path);
  } catch (error) {
    const bytes = await io.readFile(path).catch(absentOnProbe);
    if (bytes === false) throw error;
    await io.writeFile(path, bytes);
    await io.sync?.(path);
  }
}

/** A previous add, or a retry of create, can have written one of these objects already.
 * Ask about those paths too: a save could have failed before the first sync (ADR-0682).
 * Reads each version: an index can name an object that a refused save lost. */
export async function syncStash(repo: Repo, oid: string, head: string, index: string) {
  const objects = new Set([oid, index, head]);
  await git.walk({
    ...repo,
    trees: [head, index, oid].map((ref) => git.TREE({ ref })),
    map: async (path, entries) => {
      const ids = await Promise.all(entries.map((e) => e?.oid()));
      if (ids.every((id) => id === ids[0])) return null;
      for (const id of ids) if (id) objects.add(id);
      for (const e of entries) {
        if (!e || (await e.type()) !== 'blob') continue;
        const object = `${(await e.mode()).toString(8)} ${await e.oid()}`;
        await e.content().catch((error) => {
          if (!isGitNotFound(error)) throw error;
          throw new StashRefusal(
            `error: invalid object ${object} for '${path}'\nCannot save the current index state`,
          );
        });
      }
    },
  });
  for (const id of objects) await saveObject(repo, id);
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

/** The current versions of all files the backup covers: an earlier apply, or an add in another
 * process, can have written what this command finds in place. Precedes the end of its last reference. */
export async function syncRestored(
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
      for (const { path, oid } of current.entries) if (paths.has(path)) await saveObject(repo, oid);
    },
  );
}
