import { NotImplementedError } from '@riftydev/io';
import git from 'isomorphic-git';
import { configValues, linkEntries } from './config-text.ts';
import { PushRefusal, withoutLogins } from './errors.ts';
import type { GitFs } from './fs-adapter.ts';
import { places } from './push-refs.ts';
import { configText, listRemotes } from './repo-config.ts';
import { isOn } from './switch-ref.ts';
import type { PushChoice, PushTarget } from './types.ts';

interface Repo {
  readonly fs: GitFs;
  readonly dir: string;
}

/** The first `remote.<name>.push` that places a ref. */
function mapped(lines: readonly string[], ref: string): string | undefined {
  for (const line of lines) {
    if (line.includes('*')) throw new NotImplementedError('git.push.wildcard-refspec');
    const [, force = '', source, to] = /^(\+?)([^:]*):(.+)$/.exec(line) ?? [];
    if (source === ref) return `${force}${ref}:${to}`;
  }
  return undefined;
}

/**
 * Where `git push` goes and what it sends there. isomorphic-git, given a branch alone, writes one
 * that follows `origin/main` into `main` (`branch.<name>.merge`), and always takes `origin`.
 */
export async function pushTarget(
  repo: Repo,
  { repository, specs = [], tags = false }: PushChoice,
): Promise<PushTarget> {
  const text = await configText(repo.fs, repo.dir);
  linkEntries(text);
  const all = (key: string): string[] => configValues(text, key);
  const config = (key: string): string | undefined => all(key).at(-1);
  const isSet = (key: string): boolean => {
    const value = configValues(text, key, 'true').at(-1);
    return value !== undefined && isOn(key, value);
  };
  const current = (await git.currentBranch(repo)) || undefined;
  const ofCurrent = (key: string) => current && config(`branch.${current}.${key}`);
  const remotes = (await listRemotes(repo.fs, repo.dir)).map(({ remote }) => remote);
  const [only, more] = remotes;
  const follows = ofCurrent('remote');
  const fetches = follows ?? (more === undefined ? only : undefined) ?? 'origin';
  const place = repository ?? ofCurrent('pushRemote') ?? config('remote.pushDefault') ?? fetches;
  if (place === '') throw new PushRefusal("bad repository ''");
  const remote = remotes.includes(place) ? place : undefined;
  const shown = remote ?? withoutLogins(place, [place]);
  if (repository === undefined && remote === undefined && place === 'origin')
    throw new PushRefusal(NOWHERE);

  const how = config('push.default') ?? 'simple';
  const toUpstream = how === 'upstream' || how === 'tracking';
  const named = specs.length > 0 || tags;
  if (remote !== undefined && isSet(`remote.${remote}.mirror`))
    throw new NotImplementedError('git.push.remote.mirror');
  if (isSet('push.followTags')) throw new NotImplementedError('git.push.followTags');
  const lines = remote === undefined ? [] : all(`remote.${remote}.push`);
  if (lines.some((line) => line.startsWith('^')))
    throw new NotImplementedError('git.push.wildcard-refspec');
  if (!toUpstream && !['simple', 'current', 'nothing'].includes(how))
    if (how !== 'matching' || !(named || lines.length > 0))
      throw new NotImplementedError(`git.push.default=${how}`);

  const upstreams = (branch: string): string[] => all(`branch.${branch}.merge`);
  /** What git sends when nothing is named. */
  const own = async (): Promise<Pick<PushTarget, 'specs' | 'setUpstream'>> => {
    if (how === 'nothing')
      throw new PushRefusal(
        'You didn\'t specify any refspecs to push, and push.default is "nothing".',
      );
    if (current === undefined) throw new PushRefusal(detached(shown));
    const branch = `refs/heads/${current}`;
    const [merge, another] = follows === undefined ? [] : upstreams(current);
    const setUpstream = merge === undefined && isSet('push.autoSetupRemote');
    const same = { specs: [branch], ...(setUpstream ? { setUpstream } : {}) };
    const elsewhere = place !== fetches;
    if (how === 'current' || (elsewhere && !toUpstream)) return same;
    if (elsewhere) throw new PushRefusal(notUpstream(shown, current));
    if (another !== undefined)
      throw new PushRefusal(
        `The current branch ${current} has multiple upstream branches, refusing to push.`,
      );
    if (merge === undefined && !setUpstream) throw new PushRefusal(noUpstream(shown, current));
    if (merge === undefined || merge === branch) return same;
    if (!toUpstream) throw new PushRefusal(otherName(shown, merge));
    return { specs: [`${branch}:${merge}`] };
  };
  const refs =
    toUpstream || lines.length > 0
      ? [
          ...(await git.listBranches(repo)).map((name) => `refs/heads/${name}`),
          ...(await git.listTags(repo)).map((name) => `refs/tags/${name}`),
        ]
      : [];
  /** The configuration has a say for one ref named alone, not for `HEAD` or `+<branch>`. */
  const placed = async (spec: string): Promise<string> => {
    const [ref, other] = refs.filter((ref) => places(spec).includes(ref));
    if (ref === undefined || other !== undefined) return spec;
    const line = mapped(lines, ref);
    if (line !== undefined || !toUpstream || !ref.startsWith('refs/heads/')) return line ?? spec;
    const branch = ref.slice('refs/heads/'.length);
    if (config(`branch.${branch}.remote`) === undefined) return spec;
    const [merge, another] = upstreams(branch);
    return merge === undefined || another !== undefined ? spec : `${ref}:${merge}`;
  };
  const sent = {
    ...(named
      ? { specs: await Promise.all(specs.map(placed)) }
      : lines.length > 0
        ? { specs: lines }
        : await own()),
    ...(tags ? { tags } : {}),
  };

  if (remote === undefined) {
    if (/[:/]/.test(place) || place.startsWith('.')) return { url: place, ...sent };
    throw new PushRefusal(notRepository(shown));
  }
  // An empty one takes back those before it.
  const left = (urls: string[]) => urls.slice(urls.lastIndexOf('') + 1);
  const urls = left(all(`remote.${remote}.pushurl`));
  const [url, second] = urls.length > 0 ? urls : left(all(`remote.${remote}.url`));
  if (url === undefined) throw new PushRefusal(notRepository(shown));
  if (second !== undefined) throw new NotImplementedError('git.push.remote.urls');
  return { url, remote, ...sent };
}

const NOWHERE = `No configured push destination.
Either specify the URL from the command-line or configure a remote repository using

    git remote add <name> <url>

and then push using the remote name

    git push <name>
`;

const notRepository = (place: string): string => `'${place}' does not appear to be a git repository
fatal: Could not read from remote repository.

Please make sure you have the correct access rights
and the repository exists.`;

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
