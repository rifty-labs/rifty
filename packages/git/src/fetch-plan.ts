/** What `fetch` and `pull` ask a server for, decided in one place: isomorphic-git is told all of it. */
import { NotImplementedError } from '@riftydev/io';
import git from 'isomorphic-git';
import { isGitNotFound } from './errors.ts';
import type { GitFs } from './fs-adapter.ts';
import { onlyBranch } from './one-branch.ts';
import { getSetting, getSettings, listRemotes } from './repo-config.ts';

interface Repo {
  readonly fs: GitFs;
  readonly dir: string;
}

interface Asked {
  readonly url?: string | undefined;
  readonly remote?: string | undefined;
  readonly ref?: string | undefined;
  readonly remoteRef?: string | undefined;
  readonly singleBranch?: boolean | undefined;
  readonly tags?: boolean | undefined;
  readonly prune?: boolean | undefined;
  readonly pruneTags?: boolean | undefined;
  readonly pull?: boolean | undefined;
}

interface Request {
  /** None for an address. */
  readonly remote: string | undefined;
  readonly remoteRef: string;
  /** By the user; else by the settings. */
  readonly named: boolean;
  readonly singleBranch: boolean;
  readonly prune: boolean;
}

export interface FetchPlan {
  /** Bring the tags. */
  readonly tags: boolean;
  /** Delete the tags the server has not. */
  readonly dropTags: boolean;
  readonly main: Request;
  /** The branch a clone was made of, where `main` brings another. */
  readonly also: Request | undefined;
  /** In place of `main` where the server has not the branch followed: nothing to merge then. */
  readonly otherwise: Request | undefined;
  /** Whether git merges what `main` brings; else the remote's HEAD stands in for it. */
  readonly forMerge: boolean;
}

export async function planFetch(repo: Repo, asked: Asked): Promise<FetchPlan> {
  const { url, prune } = asked;
  // Beside a named branch git takes no notice of `--prune-tags`; alone it brings the tags.
  const pruneTags = asked.pruneTags === true && (asked.remoteRef ?? asked.ref) === undefined;
  const tags = asked.tags === true || pruneTags;
  const current = (await git.currentBranch(repo)) || undefined;
  const setting = async (key: string) =>
    current && getSetting(repo.fs, repo.dir, `branch.${current}.${key}`);
  const setRemote = (await setting('remote')) || undefined;
  const followed = setRemote ?? (await defaultRemote(repo));
  const remote = asked.remote ?? followed;
  const only = url === undefined ? await onlyBranch(repo, remote) : undefined;
  const own = only && `refs/heads/${only.branch}`;

  const named = asked.remoteRef ?? asked.ref ?? (url === undefined ? undefined : 'HEAD');
  // git reads it only beside the remote it is a branch of.
  const merge = setRemote && ((await setting('merge')) || undefined);
  const upstream = remote === followed ? merge : undefined;
  if (asked.pull && named === undefined && upstream) {
    const all = new Set(await getSettings(repo.fs, repo.dir, `branch.${current}.merge`));
    if (all.size > 1)
      throw new NotImplementedError(
        'git.pull.branches',
        `branch.${current}.merge names ${all.size} branches to merge at once; name one`,
      );
  }
  // git merges a remote's only branch where the current one follows none at all.
  const target = named ?? (merge ? upstream : own);

  const request = (remoteRef: string, singleBranch: boolean): Request => ({
    remote: url === undefined || asked.remote ? remote : undefined,
    remoteRef,
    named: (asked.remoteRef ?? asked.ref) !== undefined,
    singleBranch,
    // git prunes where the branches asked for go: beside a named one that is nowhere.
    prune: named === undefined && prune === true,
  });
  // Told to bring one ref, isomorphic-git writes, and prunes, no other tag.
  const alone = !tags && (named ?? own) !== undefined;
  const also =
    named === undefined && own && upstream && own !== upstream ? request(own, true) : undefined;
  return {
    main: request(target ?? own ?? 'HEAD', asked.singleBranch ?? alone),
    also,
    tags,
    dropTags: pruneTags && prune === true,
    otherwise:
      named === undefined && upstream && upstream !== own
        ? (also ?? request('HEAD', false))
        : undefined,
    forMerge: target !== undefined,
  };
}

/** isomorphic-git's answer where the server has no such ref. */
export function isMissingThere(error: unknown, remoteRef: string): boolean {
  return isGitNotFound(error) && (error as { data?: { what?: string } }).data?.what === remoteRef;
}

/** The only remote, whatever its name. */
async function defaultRemote(repo: Repo): Promise<string> {
  const [first, second] = await listRemotes(repo.fs, repo.dir);
  return first && !second ? first.remote : 'origin';
}
