/** What a revision names: `main`, `v1~2`, a short id. */
import { NotImplementedError } from '@riftydev/io';
import git, { Errors, type FsClient } from 'isomorphic-git';
import { byBytes } from './branch.ts';
import { NotCommitError, isGitNotFound } from './errors.ts';
import type { GitFs } from './fs-adapter.ts';
import type { HistoryEntry } from './history.ts';
import { changesFor } from './left-behind.ts';
import { readRefs, refsMeant } from './refs.ts';
import { shallowCommits } from './shallow.ts';
import { readStoredCommit } from './stored-commit.ts';
import type { GitRef, LogEntry } from './types.ts';

export const toLogEntry = ({ oid, commit, unfetched, left, changes }: HistoryEntry): LogEntry => ({
  oid,
  message: commit.message,
  author: commit.author,
  committer: commit.committer,
  tree: commit.tree,
  parents: commit.parent,
  ...(commit.more.length > 0 && { more: commit.more }),
  ...(unfetched && { unfetched }),
  ...(left && { left }),
  ...(changes && { changes }),
});

const COMMIT = '^{commit}';

/** `cache`: isomorphic-git's, of the packs it has read. */
export function revisionsOf(repo: { fs: GitFs; dir: string; cache: object }) {
  const { dir, cache } = repo;
  const fs = repo.fs as unknown as FsClient;

  const readCommit = async (oid: string): Promise<LogEntry> => {
    const read = await readStoredCommit(repo, await peelTagToCommit(oid));
    if (!(await shallowCommits(repo)).has(read.oid)) return toLogEntry(read);
    const { parent: unfetched } = read.commit;
    return toLogEntry({ ...read, commit: { ...read.commit, parent: [] }, unfetched });
  };

  const resolvePlain = async (ref: string): Promise<string> => {
    if (/^[0-9a-f]{40}$/i.test(ref)) return ref.toLowerCase();
    const [named] = await refsMeant(repo, ref === '@' ? 'HEAD' : ref);
    if (named) return named.oid;
    // A branch `1234` comes before the commit whose id starts so.
    if (!/^[0-9a-f]{4,39}$/i.test(ref)) throw new Errors.NotFoundError(ref);
    return git.expandOid({ fs, dir, cache, oid: ref.toLowerCase() });
  };

  type Seen = (oid: string) => Promise<unknown>;
  const peelTag = async (oid: string, see?: Seen): Promise<{ oid: string; type: string }> => {
    let current = oid;
    const seen = new Set<string>();
    while (true) {
      if (seen.has(current)) throw new Error(`tag cycle while peeling ${oid}`);
      seen.add(current);
      await see?.(current);
      const obj = await git.readObject({ fs, dir, cache, oid: current, format: 'parsed' });
      if (obj.type !== 'tag') return { oid: current, type: obj.type };
      const tag = obj.object as { object: string };
      current = tag.object;
    }
  };

  const peelTagToCommit = async (oid: string, see?: Seen): Promise<string> => {
    const peeled = await peelTag(oid, see);
    if (peeled.type !== 'commit') {
      throw new NotCommitError(peeled.oid, peeled.type);
    }
    return peeled.oid;
  };

  const resolveRevision = async (rev: string, asGit = false): Promise<string> => {
    if (rev.includes('@{')) {
      throw new NotImplementedError('git.revspec.reflog', `unsupported reflog revspec: ${rev}`);
    }
    if (rev.endsWith(COMMIT)) return resolveRevision(rev.slice(0, -COMMIT.length), asGit);
    if (/\^\{/.test(rev)) {
      throw new NotImplementedError('git.revspec.peel', `unsupported peel revspec: ${rev}`);
    }
    const seen = { fs: repo.fs, dir, cache: {} };
    const see = asGit ? (at: string) => changesFor(seen, at) : undefined;
    const firstMarker = rev.search(/[~^]/);
    if (firstMarker === -1) return peelTagToCommit(await resolvePlain(rev), see);
    let oid = await peelTagToCommit(await resolvePlain(rev.slice(0, firstMarker)), see);
    const shallow = await shallowCommits(repo);
    const parentsOf = async (at: string) => {
      await see?.(at);
      return shallow.has(at)
        ? []
        : (await git.readCommit({ fs, dir, cache, oid: at })).commit.parent;
    };
    let i = firstMarker;
    while (i < rev.length) {
      const op = rev[i];
      i += 1;
      let digits = '';
      while (i < rev.length && /\d/.test(rev[i] as string)) {
        digits += rev[i] as string;
        i += 1;
      }
      if (digits === '' && i < rev.length && /[{}:!@A-Za-z_/-]/.test(rev[i] as string)) {
        throw new NotImplementedError('git.revspec.syntax', `unsupported revspec: ${rev}`);
      }
      if (op === '~') {
        const n = digits === '' ? 1 : Number(digits);
        for (let step = 0; step < n; step++) {
          const [parent] = await parentsOf(oid);
          if (parent === undefined) throw new Error(`revision ${rev} has no parent`);
          oid = parent;
        }
      } else if (op === '^') {
        if (digits !== '' && Number(digits) === 0) continue;
        const parentIndex = digits === '' ? 0 : Number(digits) - 1;
        const parent = (await parentsOf(oid))[parentIndex];
        if (parent === undefined)
          throw new Error(`revision ${rev} has no parent ${parentIndex + 1}`);
        oid = parent;
      } else {
        throw new NotImplementedError('git.revspec.syntax', `unsupported revspec: ${rev}`);
      }
    }
    return oid;
  };

  /** By name, as git lists them. */
  const refs = async (): Promise<GitRef[]> => {
    const found: GitRef[] = [];
    for (const [ref, { oid }] of [...(await readRefs(repo))].sort(([a], [b]) => byBytes(a, b))) {
      const at = await peelTag(oid).catch((error: unknown) => {
        if (!isGitNotFound(error)) throw error;
      });
      if (at === undefined) found.push({ ref, oid, lost: true });
      else found.push({ ref, oid, ...(at.type === 'commit' ? { commit: at.oid } : {}) });
    }
    return found;
  };

  const resolveObjectRevision = async (rev: string): Promise<string> => {
    if (rev.includes('@{')) {
      throw new NotImplementedError('git.revspec.reflog', `unsupported reflog revspec: ${rev}`);
    }
    if (rev.endsWith(COMMIT)) return resolveRevision(rev);
    if (/\^\{/.test(rev)) {
      throw new NotImplementedError('git.revspec.peel', `unsupported peel revspec: ${rev}`);
    }
    return rev.search(/[~^]/) === -1 ? resolvePlain(rev) : resolveRevision(rev);
  };

  return { refs, peelTagToCommit, readCommit, resolveRevision, resolveObjectRevision };
}
