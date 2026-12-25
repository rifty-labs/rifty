/** A clone of one branch (`--single-branch`, `--depth`): what it follows, and which tags it has. */
import git, { type HttpClient } from 'isomorphic-git';
import { isGitNotFound } from './errors.ts';
import { fetchWhole } from './fetch-store.ts';
import type { GitFs } from './fs-adapter.ts';
import { getSettings, setSetting } from './repo-config.ts';

interface Repo {
  readonly fs: GitFs;
  readonly dir: string;
}

/** The branch and its tracking ref, if `remote.<remote>.fetch` names one and no pattern. */
export async function onlyBranch(
  repo: Repo,
  remote: string,
): Promise<{ branch: string; tracking: string } | undefined> {
  const [line, more] = await getSettings(repo.fs, repo.dir, `remote.${remote}.fetch`);
  if (line === undefined || more !== undefined) return undefined;
  const [, branch, tracking] = /^\+?refs\/heads\/([^*:]+):(refs\/remotes\/[^*]+)$/.exec(line) ?? [];
  return branch && tracking ? { branch, tracking } : undefined;
}

export async function narrow({ fs, dir }: Repo, branch: string): Promise<void> {
  const value = `+refs/heads/${branch}:refs/remotes/origin/${branch}`;
  await setSetting(fs, dir, 'remote.origin.fetch', value);
}

/**
 * After such a clone, which has the pattern of all branches and no tag. `fileFs` has the config
 * itself, which `repo` shows isomorphic-git ({@link withShownConfig}).
 */
export async function followOneBranch(
  repo: Repo,
  fileFs: GitFs,
  net: Pick<
    Parameters<typeof git.listServerRefs>[0],
    'corsProxy' | 'onAuth' | 'onAuthFailure' | 'url'
  > & {
    http: HttpClient;
  },
  { noTags = false }: { noTags?: boolean | undefined },
): Promise<void> {
  const branch = await git.currentBranch({ ...repo, test: true });
  if (!branch) return;
  await narrow({ ...repo, fs: fileFs }, branch);
  if (noTags) return;
  // One parse of the pack's index for all the tags.
  const cache = {};
  for (const { ref, oid, peeled } of await git.listServerRefs({
    ...net,
    prefix: 'refs/tags/',
    peelTags: true,
  })) {
    if (!(await has({ ...repo, cache }, peeled ?? oid))) continue;
    if (peeled === undefined) await git.writeRef({ ...repo, ref, value: oid });
    // The tag's own object. `ref` says what is here already.
    else
      await fetchWhole(repo, {
        ...net,
        ref: branch,
        remote: 'origin',
        remoteRef: ref,
        singleBranch: true,
        tags: true,
      });
  }
}

const has = (repo: Repo & { cache: object }, oid: string): Promise<boolean> =>
  git.readObject({ ...repo, oid, format: 'deflated' }).then(
    () => true,
    (error: unknown) => {
      if (isGitNotFound(error)) return false;
      throw error;
    },
  );
