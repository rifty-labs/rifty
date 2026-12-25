/**
 * How a `merge` or a `pull` ends: by its flags, else by `.git/config` (`git help config`: `merge.ff`,
 * `pull.ff`, `pull.rebase`, `branch.<name>.rebase`, `pull.autoStash`, `rebase.autoStash`). rifty has
 * no rebase: a `pull` that needs one is refused.
 */
import { NotImplementedError } from '@riftydev/io';
import git from 'isomorphic-git';
import { configBoolean } from './config-text.ts';
import { MergeStoppedError } from './errors.ts';
import type { GitFs } from './fs-adapter.ts';
import { getSwitch } from './repo-config.ts';
import { type Uncommitted, uncommitted } from './status.ts';
import type { FastForward, PullArgs, Rebase } from './types.ts';

interface Repo {
  readonly fs: GitFs;
  readonly dir: string;
}
/** `undefined`: nobody said. */
export type PullSettings = Pick<PullArgs, 'fastForward' | 'rebase'>;

const setting = ({ fs, dir }: Repo, key: string) => getSwitch(fs, dir, key);

const stop = (message: string): never => {
  throw new MergeStoppedError('refused', message);
};

/** git passes over a `merge.ff` it does not know. */
export async function mergeFastForward(repo: Repo): Promise<FastForward> {
  const value = (await setting(repo, 'merge.ff')) ?? 'true';
  if (value === 'only') return 'only';
  return configBoolean(value) === false ? 'never' : 'allow';
}

/** What is known before the fetch. Refused here, nothing is fetched. */
export async function pullSettings(
  repo: Repo & { statusFs(): GitFs },
  branch: string | undefined,
  args: PullSettings,
): Promise<PullSettings> {
  const autostash = await autostashSetting(repo);
  const fastForward = args.fastForward ?? (await fastForwardSetting(repo, args.rebase));
  const rebase = args.rebase ?? (await rebaseSetting(repo, branch));
  if (rebase) refuseUnclean(await uncommitted(repo.statusFs(), repo.dir), autostash);
  return { fastForward, rebase };
}

async function autostashSetting(repo: Repo): Promise<boolean> {
  for (const key of ['pull.autostash', 'rebase.autostash']) {
    const value = await setting(repo, key);
    if (value === undefined) continue;
    return configBoolean(value) ?? stop(`bad boolean config value '${value}' for '${key}'`);
  }
  return false;
}

async function fastForwardSetting(
  repo: Repo,
  rebaseFlag: Rebase | undefined,
): Promise<FastForward | undefined> {
  const value = await setting(repo, 'pull.ff');
  if (value === undefined) return undefined;
  // `--rebase` and `--no-rebase` go on where the setting alone would stop.
  if (value === 'only') return rebaseFlag === undefined ? 'only' : 'allow';
  const may = configBoolean(value) ?? stop(`invalid value for 'pull.ff': '${value}'`);
  return may ? 'allow' : 'never';
}

const REBASE: Readonly<Record<string, Rebase>> = {
  merges: 'merges',
  m: 'merges',
  interactive: 'interactive',
  i: 'interactive',
};

async function rebaseSetting(repo: Repo, branch: string | undefined): Promise<Rebase | undefined> {
  const own = branch === undefined ? [] : [`branch.${branch}.rebase`];
  for (const key of [...own, 'pull.rebase']) {
    const value = await setting(repo, key);
    if (value === undefined) continue;
    if (Object.hasOwn(REBASE, value)) return REBASE[value];
    return configBoolean(value) ?? stop(`invalid value for '${key}': '${value}'`);
  }
  return undefined;
}

function refuseUnclean({ staged, unstaged }: Uncommitted, autostash: boolean): void {
  if (!unstaged && !staged) return;
  if (autostash) {
    throw new NotImplementedError(
      'git.pull.autostash',
      'nothing was fetched; `git stash` before and `git stash pop` after do the same',
    );
  }
  const index = 'our index contains uncommitted changes.';
  throw new MergeStoppedError(
    'unclean',
    [
      `cannot pull with rebase: ${unstaged ? 'You have unstaged changes.' : `Y${index}`}`,
      ...(unstaged && staged ? [`additionally, y${index}`] : []),
      'Please commit or stash them.',
    ].join('\n'),
  );
}

/**
 * How the merge after the fetch ends; `undefined`: as `merge.ff` says. Throws where none may be.
 * `bases`: the best common ancestors of the two.
 */
export async function mergeOfPull(
  repo: Repo,
  { fastForward, rebase }: PullSettings,
  { ours, theirs, bases }: { ours: string; theirs: string; bases: readonly string[] },
): Promise<FastForward | undefined> {
  if (fastForward === 'only') return 'only';
  if (rebase === false || (rebase === undefined && fastForward !== undefined)) return fastForward;
  const ahead = !bases.includes(ours);
  const behind = !bases.includes(theirs);
  if (rebase === undefined) {
    if (!ahead || !behind) return undefined;
    throw new MergeStoppedError('diverged', 'Need to specify how to reconcile divergent branches.');
  }
  const moves = behind || rebase === 'interactive' || (rebase === true && (await hasMerge()));
  if (ahead && moves) {
    throw new NotImplementedError(
      'git.pull.rebase',
      'fetched, but your branch and files are as they were; the same command with `--no-rebase --no-ff` merges',
    );
  }
  return 'only';

  /** Above `theirs`, an ancestor: a plain rebase would flatten it. */
  async function hasMerge(): Promise<boolean> {
    const cache = {};
    for (let oid = ours; oid !== theirs; ) {
      const [parent, second] = (await git.readCommit({ ...repo, cache, oid })).commit.parent;
      if (parent === undefined || second !== undefined) return true;
      oid = parent;
    }
    return false;
  }
}
