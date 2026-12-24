/** What `fetch` and `pull` ask a server for, decided in one place: isomorphic-git is told all of it. */
import git from 'isomorphic-git';
import { isGitNotFound } from './errors.ts';
import type { GitFs } from './fs-adapter.ts';
import { onlyBranch } from './one-branch.ts';
import { getSetting } from './repo-config.ts';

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
}

interface Request {
  readonly remote: string;
  readonly remoteRef: string;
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
  const followed = (await setting('remote')) || (await defaultRemote(repo));
  const remote = asked.remote ?? followed;
  const only = url === undefined ? await onlyBranch(repo, remote) : undefined;
  const own = only && `refs/heads/${only.branch}`;

  const named = asked.remoteRef ?? asked.ref ?? (url === undefined ? undefined : 'HEAD');
  const merge = (await setting('merge')) || undefined;
  const upstream = remote === followed ? merge : undefined;
  // git merges a remote's only branch where the current one follows none at all.
  const target = named ?? (merge ? upstream : own);

  const request = (remoteRef: string, singleBranch: boolean): Request => ({
    remote: url === undefined || asked.remote ? remote : ADDRESS,
    remoteRef,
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

const ADDRESS = '.address';

/**
 * An address is no remote: git moves no `refs/remotes/` for it. isomorphic-git asks for a remote's
 * `fetch` setting and writes by it, so it is told of one here whose refs go nowhere.
 */
export function addressKeepsNoRefs(fs: GitFs): GitFs {
  const inner = fs.promises;
  const own: Pick<GitFs['promises'], 'readFile' | 'writeFile'> = {
    async readFile(path, opts) {
      const data = await inner.readFile(path, opts);
      if (typeof data !== 'string' || !path.endsWith('/config')) return data;
      return `${data}\n[remote "${ADDRESS}"]\n\tfetch = +refs/heads/*:refs/remotes/${ADDRESS}/*\n`;
    },
    async writeFile(path, data, opts) {
      if (!path.includes(`/refs/remotes/${ADDRESS}/`)) await inner.writeFile(path, data, opts);
    },
  };
  return { promises: Object.assign(Object.create(inner), own) };
}

/** The only remote, whatever its name. */
async function defaultRemote(repo: Repo): Promise<string> {
  const [first, second] = await git.listRemotes(repo);
  return first && !second ? first.remote : 'origin';
}
