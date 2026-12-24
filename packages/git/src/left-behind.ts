import git, { type CommitObject } from 'isomorphic-git';
import { GitRefManager } from 'isomorphic-git/managers';
import { FileSystem } from 'isomorphic-git/models';
import { isGitNotFound } from './errors.ts';
import { absentOnProbe } from './exact-read-failures.ts';
import type { GitFs } from './fs-adapter.ts';
import { isRefName } from './ref-name.ts';
import { gitdirOf } from './switch-tree.ts';

interface Seen {
  readonly oid: string;
  readonly commit: CommitObject;
  /** Reachable from `to` or a ref. */
  held: boolean;
}

/** git's `SLOP`: held commits read past the last loose one, for dates that run backwards. */
const SLOP = 5;

/**
 * Commits reachable from `from` and neither from `to` nor from any ref, newest first. As in git's
 * `limit_list` the walk goes by commit date and stops a little below the oldest loose commit, so
 * it does not read the whole history.
 */
export async function commitsLeftBehind(
  repo: { fs: GitFs; dir: string },
  from: string,
  to: string,
): Promise<{ oid: string; subject: string }[]> {
  const args = { ...repo, cache: {} };
  const io = repo.fs.promises;
  const gitdir = await gitdirOf(repo.fs, repo.dir);
  // Commits whose parents were not fetched: git reads them as having none.
  const shallow = String(
    (await io.readFile(`${gitdir}/shallow`, 'utf8').catch(absentOnProbe)) || '',
  );
  const seen = new Map<string, Seen>();
  const queue: Seen[] = [];
  const parentsOf = ({ oid, commit }: Seen) => (shallow.includes(oid) ? [] : commit.parent);
  /** What a held commit reaches is held, also where the walk has been already. */
  const hold = (first: Seen): void => {
    const stack = [first];
    for (let at = stack.pop(); at; at = stack.pop()) {
      if (at.held) continue;
      at.held = true;
      for (const parent of parentsOf(at)) {
        const next = seen.get(parent);
        if (next) stack.push(next);
      }
    }
  };
  const visit = async (oid: string, held: boolean): Promise<void> => {
    let at = seen.get(oid);
    if (!at) {
      const { commit } = await git.readCommit({ ...args, oid });
      at = { oid, commit, held: false };
      seen.set(oid, at);
      const date = dateOf(at);
      const older = queue.findIndex((other) => dateOf(other) < date);
      queue.splice(older < 0 ? queue.length : older, 0, at);
    }
    if (held) hold(at);
  };
  await visit(to, true);
  // `git.resolveRef` reads the whole of packed-refs for each ref: only for symbolic ones.
  const packed = await GitRefManager.packedRefs({ fs: new FileSystem(repo.fs), gitdir });
  for (const name of await git.listRefs({ ...repo, filepath: 'refs' })) {
    // A lock, a `.DS_Store`, the commit packed-refs notes under a tag (`v1^{}`).
    if (!isRefName(name)) continue;
    const ref = `refs/${name}`;
    const file = await io.readFile(`${gitdir}/${ref}`, 'utf8').catch(absentOnProbe);
    let oid = String(file || packed.get(ref) || '').trim();
    if (oid.startsWith('ref: ')) {
      oid = await git.resolveRef({ ...repo, ref }).catch((error: unknown) => {
        if (isGitNotFound(error)) return '';
        throw error;
      });
    }
    // `origin/HEAD` of a branch the remote no longer has.
    if (oid === '') continue;
    let object = await git.readObject({ ...args, oid });
    while (object.type === 'tag') {
      oid = (object.object as { object: string }).object;
      object = await git.readObject({ ...args, oid });
    }
    if (object.type === 'commit') await visit(oid, true);
  }
  await visit(from, false);
  const loose: Seen[] = [];
  let slop = SLOP;
  for (let at = queue.shift(); at && slop > 0; at = queue.shift()) {
    for (const parent of parentsOf(at)) {
      await visit(parent, at.held).catch((error: unknown) => {
        // git passes over a lost commit of a branch.
        if (!at?.held || !isGitNotFound(error)) throw error;
      });
    }
    if (!at.held) loose.push(at);
    const last = loose.at(-1);
    const next = queue[0];
    const open = next && last && dateOf(next) >= dateOf(last);
    slop = open || queue.some((other) => !other.held) ? SLOP : slop - 1;
  }
  return loose
    .filter(({ held }) => !held)
    .map(({ oid, commit }) => ({ oid, subject: commit.message.split('\n', 1)[0] as string }));
}

const dateOf = ({ commit }: Seen): number => commit.committer.timestamp;
