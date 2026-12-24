import { NotImplementedError } from '@riftydev/io';
import git from 'isomorphic-git';
import { PushRefusal, isGitNotFound } from './errors.ts';
import type { GitFs } from './fs-adapter.ts';
import type { PushArgs } from './types.ts';

interface Repo {
  readonly fs: GitFs;
  readonly dir: string;
}

/** The values of `push.default` that name one branch, or none. */
const DEFAULTS = ['simple', 'current', 'upstream', 'tracking', 'nothing'];

/**
 * What a push sends and where to, as git decides it. Left to itself isomorphic-git writes a branch
 * that follows `origin/main` into `main` (`branch.<name>.merge`), and always takes `origin`.
 */
export async function pushTarget(
  repo: Repo,
  { url, remote, ref, remoteRef }: PushArgs,
): Promise<Pick<PushArgs, 'remote' | 'ref' | 'remoteRef'>> {
  const config = (path: string): Promise<string | undefined> => git.getConfig({ ...repo, path });
  const current = (await git.currentBranch(repo)) || undefined;
  const ofCurrent = async (key: string) => current && (await config(`branch.${current}.${key}`));
  const follows = await ofCurrent('remote');
  const to =
    remote ??
    (await ofCurrent('pushRemote')) ??
    (await config('remote.pushDefault')) ??
    follows ??
    'origin';
  if (remoteRef !== undefined) return { remote: to, ref, remoteRef };

  const how = (await config('push.default')) ?? 'simple';
  if (!DEFAULTS.includes(how)) throw new NotImplementedError(`git.push.default=${how}`);
  const toUpstream = how === 'upstream' || how === 'tracking';
  for (const key of ['push', 'mirror']) {
    if (url === undefined && (await config(`remote.${to}.${key}`)) !== undefined)
      throw new NotImplementedError(`git.push.remote.${key}`);
  }
  const upstreams = (branch: string): Promise<string[]> =>
    git.getConfigAll({ ...repo, path: `branch.${branch}.merge` });

  if (ref !== undefined) {
    const own = ref === 'HEAD' && current ? `refs/heads/${current}` : await fullName(repo, ref);
    const [, branch] = /^refs\/heads\/(.+)/.exec(own) ?? [];
    const merge = toUpstream && branch ? await upstreams(branch) : [];
    return { remote: to, ref: own, remoteRef: merge.length === 1 ? merge[0] : own };
  }
  if (how === 'nothing') {
    throw new PushRefusal(
      'You didn\'t specify any refspecs to push, and push.default is "nothing".',
    );
  }
  const place = url ?? to;
  if (current === undefined) throw new PushRefusal(detached(place));
  const own = `refs/heads/${current}`;
  const elsewhere = place !== (follows ?? 'origin');
  if (how === 'current' || (elsewhere && !toUpstream)) {
    return { remote: to, ref: own, remoteRef: own };
  }
  if (elsewhere) throw new PushRefusal(notUpstream(place, current));
  const [merge, another] = follows === undefined ? [] : await upstreams(current);
  if (another !== undefined) {
    throw new PushRefusal(
      `The current branch ${current} has multiple upstream branches, refusing to push.`,
    );
  }
  if (merge === undefined) {
    if (/^(true|yes|on|1)$/i.test((await config('push.autoSetupRemote')) ?? ''))
      throw new NotImplementedError('git.push.autoSetupRemote');
    throw new PushRefusal(noUpstream(place, current));
  }
  if (merge !== own && !toUpstream) throw new PushRefusal(otherName(place, merge));
  return { remote: to, ref: own, remoteRef: merge };
}

/** isomorphic-git takes the tag of a tag and a branch with one name; git takes neither. */
async function fullName(repo: Repo, ref: string): Promise<string> {
  const named = await Promise.all(
    ['heads', 'tags'].map((kind) =>
      git.resolveRef({ ...repo, ref: `refs/${kind}/${ref}` }).catch((error: unknown) => {
        if (!isGitNotFound(error)) throw error;
      }),
    ),
  );
  if (named.every(Boolean)) throw new PushRefusal(`src refspec ${ref} matches more than one`);
  const full = await git.expandRef({ ...repo, ref });
  if (full.startsWith('refs/')) return full;
  throw new PushRefusal(
    'The destination you provided is not a full refname (i.e.,\nstarting with "refs/").',
  );
}

const detached = (remote: string): string => `You are not currently on a branch.
To push the history leading to the current (detached HEAD)
state now, use

    git push ${remote} HEAD:<name-of-remote-branch>
`;

const notUpstream = (
  remote: string,
  branch: string,
): string => `You are pushing to remote '${remote}', which is not the upstream of
your current branch '${branch}', without telling me what to push
to update which remote branch.`;

const noUpstream = (
  remote: string,
  branch: string,
): string => `The current branch ${branch} has no upstream branch.
To push the current branch and set the remote as upstream, use

    git push --set-upstream ${remote} ${branch}

To have this happen automatically for branches without a tracking
upstream, see 'push.autoSetupRemote' in 'git help config'.
`;

const otherName = (
  remote: string,
  merge: string,
): string => `The upstream branch of your current branch does not match
the name of your current branch.  To push to the upstream branch
on the remote, use

    git push ${remote} HEAD:${merge.replace(/^refs\/heads\//, '')}

To push to the branch of the same name on the remote, use

    git push ${remote} HEAD

To choose either option permanently, see push.default in 'git help config'.

To avoid automatically configuring an upstream branch when its name
won't match the local branch, see option 'simple' of branch.autoSetupMerge
in 'git help config'.
`;
