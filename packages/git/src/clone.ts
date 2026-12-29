/** `git clone` into a directory without a repository. isomorphic-git's own writes the config by itself. */
import git from 'isomorphic-git';
import { cutPack, escapedLogin, withoutLogins } from './errors.ts';
import type { GitFs } from './fs-adapter.ts';
import { initRepository } from './init.ts';
import { followOneBranch, narrow } from './one-branch.ts';
import { addRemote, fetchOf, listRemotes, setSetting } from './repo-config.ts';
import { follow, orAbsent } from './switch-ref.ts';
import type { CloneArgs } from './types.ts';
import { fileIn } from './worktree-entry.ts';

/**
 * isomorphic-git would fetch, then check out the ref that is there, not the fetched one, and delete
 * the files of the index. A `.git` file or link points at a repository elsewhere.
 */
export async function assertNothingIn(
  io: Parameters<typeof fileIn>[0],
  abs: Parameters<typeof fileIn>[1],
  dir: string,
  gitdir: { isDirectory(): boolean },
): Promise<void> {
  let found = !gitdir.isDirectory();
  for (const path of ['.git/refs', '.git/packed-refs', '.git/index']) {
    found ||= (await fileIn(io, abs, path)) !== undefined;
  }
  if (found)
    throw new Error(`destination path '${dir}' already exists and is not an empty directory.`);
}

/** `fs` shows isomorphic-git its config ({@link withShownConfig}), `fileFs` has the file itself. */
export async function cloneInto(
  {
    fs,
    fileFs,
    dir,
    saveProxy,
  }: {
    readonly fs: GitFs;
    readonly fileFs: GitFs;
    readonly dir: string;
    /** Not the realm's: that one may change, and the setting goes before it. */
    readonly saveProxy: boolean;
  },
  args: CloneArgs,
  net: Omit<Parameters<typeof followOneBranch>[2], 'url'>,
  /** The host's word on the files of a commit, before the first is written. */
  preflight: (refs: string[]) => Promise<void>,
): Promise<{ empty: boolean }> {
  const file = { fs: fileFs, dir };
  const url = escapedLogin(args.url);
  // An empty repository leaves the name of its branch unsaid.
  await initRepository(fileFs, dir, 'main');
  // It is there already after a clone that failed in a `.git` of the caller.
  const [origin] = (await listRemotes(fileFs, dir)).filter(
    (known) => known.remote === 'origin' && known.url === args.url,
  );
  if (!origin) await addRemote(fileFs, dir, 'origin', args.url);
  else await setSetting(fileFs, dir, 'remote.origin.fetch', fetchOf('origin'));
  if (saveProxy && net.corsProxy)
    await setSetting(fileFs, dir, 'http.corsProxy', withoutLogins(net.corsProxy, [net.corsProxy]));
  const { defaultBranch, fetchHead } = await git
    .fetch({
      ...{ fs, dir, ...net, remote: 'origin', url },
      ref: args.ref,
      singleBranch: args.singleBranch,
      depth: args.depth,
      tags: !args.noTags,
    })
    .catch(cutPack);
  if (fetchHead === null) {
    await (await follow(file, 'main', { remote: 'origin', branch: 'main' }))();
    if (args.singleBranch) await narrow(file, 'main');
    return { empty: true };
  }
  // HEAD of the remote can be a commit, even one with a tag, and then it is one here.
  const branch = defaultBranch?.startsWith('refs/heads/') ? defaultBranch : fetchHead;
  const ref = (args.ref || branch).replace('refs/heads/', '');
  if ((await git.resolveRef({ fs, dir, ref }).catch(orAbsent)) === undefined) {
    await git.resolveRef({ fs, dir, ref: `refs/remotes/origin/${ref}` });
    await (await follow(file, ref, { remote: 'origin', branch: ref }))();
  }
  // The files come last: what may still fail, fails before them. A host may refuse the paths.
  await git.checkout({ fs, dir, ref, noCheckout: true, track: false });
  if (args.singleBranch) await followOneBranch({ fs, dir }, fileFs, { ...net, url }, args);
  if (args.noCheckout) return { empty: false };
  await preflight([ref]);
  await git.checkout({ fs, dir, ref });
  return { empty: false };
}
