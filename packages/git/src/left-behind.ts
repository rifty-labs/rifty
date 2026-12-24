import git, { type CommitObject } from 'isomorphic-git';
import { isGitNotFound } from './errors.ts';
import { absentOnProbe } from './exact-read-failures.ts';
import type { GitFs } from './fs-adapter.ts';
import { gitdirOf } from './switch-tree.ts';

/**
 * Commits reachable from `from` and neither from `to` nor from any ref, newest first. The walk
 * goes by commit date and stops once all it still has to visit is reachable, so it does not read
 * the whole history.
 */
export async function commitsLeftBehind(
  repo: { fs: GitFs; dir: string },
  from: string,
  to: string,
): Promise<{ oid: string; subject: string }[]> {
  const args = { ...repo, cache: {} };
  // Commits whose parents were not fetched: git reads them as having none.
  const shallow = String(
    (await repo.fs.promises
      .readFile(`${await gitdirOf(repo.fs, repo.dir)}/shallow`, 'utf8')
      .catch(absentOnProbe)) || '',
  );
  const reached = new Map<string, boolean>();
  const queue: { oid: string; commit: CommitObject }[] = [];
  const visit = async (oid: string, held: boolean): Promise<void> => {
    const known = reached.get(oid);
    if (known === undefined) {
      const { commit } = await git.readCommit({ ...args, oid });
      const older = queue.findIndex(
        (at) => at.commit.committer.timestamp < commit.committer.timestamp,
      );
      queue.splice(older < 0 ? queue.length : older, 0, { oid, commit });
    }
    if (!known) reached.set(oid, held);
  };
  await visit(to, true);
  for (const ref of await git.listRefs({ ...repo, filepath: 'refs' })) {
    let oid = await git.resolveRef({ ...repo, ref: `refs/${ref}` }).catch((error: unknown) => {
      if (!isGitNotFound(error)) throw error;
    });
    // `origin/HEAD` of a branch the remote no longer has.
    if (oid === undefined) continue;
    let object = await git.readObject({ ...args, oid });
    while (object.type === 'tag') {
      oid = (object.object as { object: string }).object;
      object = await git.readObject({ ...args, oid });
    }
    if (object.type === 'commit') await visit(oid, true);
  }
  await visit(from, false);
  const behind: { oid: string; subject: string }[] = [];
  while (queue.some(({ oid }) => !reached.get(oid))) {
    const { oid, commit } = queue.shift() as (typeof queue)[number];
    const held = reached.get(oid) as boolean;
    if (!held) behind.push({ oid, subject: commit.message.split('\n', 1)[0] as string });
    for (const parent of shallow.includes(oid) ? [] : commit.parent) await visit(parent, held);
  }
  return behind.filter(({ oid }) => !reached.get(oid));
}
