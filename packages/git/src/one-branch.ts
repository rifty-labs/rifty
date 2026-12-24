/** A clone of one branch (`--single-branch`, `--depth`): what it follows, and which tags it has. */
import git, { type HttpClient } from 'isomorphic-git';
import { isGitNotFound } from './errors.ts';
import type { GitFs } from './fs-adapter.ts';

interface Repo {
  readonly fs: GitFs;
  readonly dir: string;
}

/** The branch, if `remote.<remote>.fetch` names one and no pattern. */
export async function onlyBranch(repo: Repo, remote?: string): Promise<string | undefined> {
  const current = (await git.currentBranch(repo)) || undefined;
  const follows =
    remote ?? (current && (await git.getConfig({ ...repo, path: `branch.${current}.remote` })));
  const path = `remote.${follows ?? 'origin'}.fetch`;
  const [line, more] = await git.getConfigAll({ ...repo, path });
  if (line === undefined || more !== undefined) return undefined;
  return /^\+?refs\/heads\/([^*:]+):refs\/remotes\/[^*]+$/.exec(line)?.[1];
}

export async function narrow(repo: Repo, branch: string): Promise<void> {
  const value = `+refs/heads/${branch}:refs/remotes/origin/${branch}`;
  await git.setConfig({ ...repo, path: 'remote.origin.fetch', value });
}

/** After such a clone. isomorphic-git writes the pattern of all branches, and brings no tag. */
export async function followOneBranch(
  repo: Repo,
  net: Pick<Parameters<typeof git.listServerRefs>[0], 'corsProxy' | 'onAuth' | 'url'> & {
    http: HttpClient;
  },
  { noTags = false }: { noTags?: boolean | undefined },
): Promise<void> {
  const branch = await git.currentBranch({ ...repo, test: true });
  if (!branch) return;
  await narrow(repo, branch);
  if (noTags) return;
  for (const { ref, oid, peeled } of await git.listServerRefs({
    ...net,
    prefix: 'refs/tags/',
    peelTags: true,
  })) {
    if (!(await has(repo, peeled ?? oid))) continue;
    if (peeled === undefined) await git.writeRef({ ...repo, ref, value: oid });
    // The tag's own object. `ref` says what is here already.
    else
      await git.fetch({
        ...repo,
        ...net,
        ref: branch,
        remote: 'origin',
        remoteRef: ref,
        singleBranch: true,
        tags: true,
      });
  }
}

const has = (repo: Repo, oid: string): Promise<boolean> =>
  git.readObject({ ...repo, oid, format: 'deflated' }).then(
    () => true,
    (error: unknown) => {
      if (isGitNotFound(error)) return false;
      throw error;
    },
  );
