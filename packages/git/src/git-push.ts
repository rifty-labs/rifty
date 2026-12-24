import { NotImplementedError } from '@riftydev/io';
import git, { type PrePushCallback } from 'isomorphic-git';
import { PushRefusal, isGitNotFound } from './errors.ts';
import type { GitFs } from './fs-adapter.ts';
import type { PushArgs } from './types.ts';

interface Repo {
  readonly fs: GitFs;
  readonly dir: string;
}

/**
 * What a push sends and where to, as git decides it. Left to itself isomorphic-git writes a branch
 * that follows `origin/main` into `main` (`branch.<name>.merge`), and always takes `origin`.
 */
export async function pushTarget(
  repo: Repo,
  { url, remote, remoteRef, force, delete: gone, ...named }: PushArgs,
): Promise<Pick<PushArgs, 'remote' | 'ref' | 'remoteRef'> & { onPrePush?: PrePushCallback }> {
  const config = (path: string): Promise<string | undefined> => git.getConfig({ ...repo, path });
  const all = (path: string): Promise<string[]> => git.getConfigAll({ ...repo, path });
  const current = (await git.currentBranch(repo)) || undefined;
  const ofCurrent = async (key: string) => current && (await config(`branch.${current}.${key}`));
  const follows = await ofCurrent('remote');
  const to =
    remote ??
    (await ofCurrent('pushRemote')) ??
    (await config('remote.pushDefault')) ??
    follows ??
    'origin';
  if (to === '') throw new PushRefusal("bad repository ''");
  if (url === undefined && isSet(await config(`remote.${to}.mirror`)))
    throw new NotImplementedError('git.push.remote.mirror');
  // A deletion reads nothing here; isomorphic-git wants a ref that is there.
  if (gone) {
    const name = remoteRef ?? named.ref;
    const onPrePush: PrePushCallback = ({ remoteRef: { oid } }) => {
      if (!isZero(oid) || name?.startsWith('refs/')) return true;
      throw new PushRefusal(`unable to delete '${name}': remote ref does not exist`);
    };
    return { remote: to, ref: 'HEAD', remoteRef: name, onPrePush };
  }

  const how = (await config('push.default')) ?? 'simple';
  const toUpstream = how === 'upstream' || how === 'tracking';
  const mapped = url === undefined ? await all(`remote.${to}.push`) : [];
  const ref = named.ref ?? (remoteRef === undefined ? undefined : 'HEAD');
  if (ref !== undefined) {
    const source = ref === 'HEAD' && current ? `refs/heads/${current}` : await fullName(repo, ref);
    if (remoteRef !== undefined) {
      return { remote: to, ref: source, remoteRef, onPrePush: checked(remoteRef, force) };
    }
    if (!source.startsWith('refs/')) throw new PushRefusal(NOT_FULL);
    if (mapped.some((spec) => maps(spec, ref === 'HEAD' ? ref : source)))
      throw new NotImplementedError('git.push.remote.push');
    const [, branch] = (ref !== 'HEAD' && /^refs\/heads\/(.+)/.exec(source)) || [];
    const merge = toUpstream && branch ? await all(`branch.${branch}.merge`) : [];
    return { remote: to, ref: source, remoteRef: merge.length === 1 ? merge[0] : source };
  }
  if (mapped.length > 0) throw new NotImplementedError('git.push.remote.push');
  if (how === 'nothing') {
    throw new PushRefusal(
      'You didn\'t specify any refspecs to push, and push.default is "nothing".',
    );
  }
  if (!toUpstream && how !== 'simple' && how !== 'current')
    throw new NotImplementedError(`git.push.default=${how}`);
  const place = url ?? to;
  if (current === undefined) throw new PushRefusal(detached(place));
  const own = `refs/heads/${current}`;
  const elsewhere = place !== (follows ?? 'origin');
  if (how === 'current' || (elsewhere && !toUpstream)) {
    return { remote: to, ref: own, remoteRef: own };
  }
  if (elsewhere) throw new PushRefusal(notUpstream(place, current));
  const [merge, another] = follows === undefined ? [] : await all(`branch.${current}.merge`);
  if (another !== undefined) {
    throw new PushRefusal(
      `The current branch ${current} has multiple upstream branches, refusing to push.`,
    );
  }
  if (merge === undefined) {
    if (isSet(await config('push.autoSetupRemote')))
      throw new NotImplementedError('git.push.autoSetupRemote');
    throw new PushRefusal(noUpstream(place, current));
  }
  if (merge !== own && !toUpstream) throw new PushRefusal(otherName(place, merge));
  return { remote: to, ref: own, remoteRef: merge };
}

/**
 * isomorphic-git takes the tag of a tag and a branch with one name, where git takes neither, and
 * `.git/config` for a branch `config`.
 */
async function fullName(repo: Repo, ref: string): Promise<string> {
  const named: string[] = [];
  for (const full of [`refs/heads/${ref}`, `refs/tags/${ref}`]) {
    const oid = await git.resolveRef({ ...repo, ref: full }).catch((error: unknown) => {
      if (!isGitNotFound(error)) throw error;
    });
    if (oid) named.push(full);
  }
  if (named.length > 1) throw new PushRefusal(`src refspec ${ref} matches more than one`);
  return named[0] ?? git.expandRef({ ...repo, ref });
}

/** The server has no such ref. */
const isZero = (oid: string): boolean => /^0+$/.test(oid);

/** Also by a word git does not take for a yes or no: it stops there. */
const isSet = (value = ''): boolean => !/^(false|no|off|0|)$/i.test(value);

/** Whether a `remote.<name>.push` says where `ref` goes. */
function maps(spec: string, ref: string): boolean {
  const [source = ''] = spec.replace(/^\+/, '').split(':');
  return source.includes('*') || source === ref;
}

/** git's rules for the destination typed, once the server has said what it has. */
const checked =
  (typed: string, force = false): PrePushCallback =>
  ({ localRef, remoteRef: { ref, oid } }) => {
    const fresh = isZero(oid);
    // isomorphic-git makes a branch of anything; git makes a tag of a tag, and asks for the rest.
    if (fresh && !typed.startsWith('refs/') && !localRef.ref.startsWith('refs/heads/'))
      throw new PushRefusal(NOT_FULL);
    if (!fresh && !force && ref.startsWith('refs/tags/') && oid !== localRef.oid)
      throw new PushRefusal(`'${ref}' already exists`);
    return true;
  };

const NOT_FULL = `The destination you provided is not a full refname (i.e.,
starting with "refs/").`;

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
