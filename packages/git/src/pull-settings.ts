/**
 * How a `merge` or a `pull` ends: by its flags, else by `.git/config` (`git help config`: `merge.ff`,
 * `pull.ff`, `pull.rebase`, `branch.<name>.rebase`, `pull.autoStash`, `rebase.autoStash`). rifty has
 * no rebase: a `pull` that needs one is refused.
 */
import { NotImplementedError } from '@riftydev/io';
import { MergeStoppedError } from './errors.ts';
import type { GitFs } from './fs-adapter.ts';
import { type History, aheadBehind, commitOf, commitUnder } from './left-behind.ts';
import { getSetting } from './repo-config.ts';
import type { StatusRow } from './status.ts';
import type { FastForward, PullArgs, Rebase } from './types.ts';

interface Repo {
  readonly fs: GitFs;
  readonly dir: string;
}
/** `undefined`: nobody said. */
export type PullSettings = Pick<PullArgs, 'fastForward' | 'rebase'>;

/** A value as git's boolean, or none. */
function booleanOf(value: string): boolean | undefined {
  const word = value.toLowerCase();
  if (['true', 'yes', 'on'].includes(word)) return true;
  if (['false', 'no', 'off', ''].includes(word)) return false;
  if (!/^[-+]?(0x[\da-f]+|\d+)[kmg]?$/.test(word)) return undefined;
  return !/^[-+]?(0x)?0+[kmg]?$/.test(word);
}

/** The last value of `key`; a name without `=` is true. */
const setting = ({ fs, dir }: Repo, key: string) => getSetting(fs, dir, key, 'true');

const stop = (message: string): never => {
  throw new MergeStoppedError('refused', message);
};

/** git passes over a `merge.ff` it does not know. */
export async function mergeFastForward(repo: Repo): Promise<FastForward> {
  const value = (await setting(repo, 'merge.ff')) ?? 'true';
  if (value === 'only') return 'only';
  return booleanOf(value) === false ? 'never' : 'allow';
}

/** What is known before the fetch. Refused here, nothing is fetched. */
export async function pullSettings(
  repo: Repo,
  branch: string,
  args: PullSettings,
  status: () => Promise<readonly StatusRow[]>,
): Promise<PullSettings> {
  const autostash = await autostashSetting(repo);
  const fastForward = args.fastForward ?? (await fastForwardSetting(repo, args.rebase));
  const rebase = args.rebase ?? (await rebaseSetting(repo, branch));
  if (rebase) refuseUnclean(await status(), autostash);
  return { fastForward, rebase };
}

async function autostashSetting(repo: Repo): Promise<boolean> {
  for (const key of ['pull.autostash', 'rebase.autostash']) {
    const value = await setting(repo, key);
    if (value === undefined) continue;
    return booleanOf(value) ?? stop(`bad boolean config value '${value}' for '${key}'`);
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
  return (booleanOf(value) ?? stop(`invalid value for 'pull.ff': '${value}'`)) ? 'allow' : 'never';
}

const REBASE: Readonly<Record<string, Rebase>> = {
  merges: 'merges',
  m: 'merges',
  interactive: 'interactive',
  i: 'interactive',
};

async function rebaseSetting(repo: Repo, branch: string): Promise<Rebase | undefined> {
  for (const key of [`branch.${branch}.rebase`, 'pull.rebase']) {
    const value = await setting(repo, key);
    if (value === undefined) continue;
    if (Object.hasOwn(REBASE, value)) return REBASE[value];
    return booleanOf(value) ?? stop(`invalid value for '${key}': '${value}'`);
  }
  return undefined;
}

function refuseUnclean(rows: readonly StatusRow[], autostash: boolean): void {
  // Columns: HEAD, file, index. Index 1 is HEAD's content, 2 the file's, 3 neither, 0 no entry.
  const unstaged = rows.some(([, , file, index]) => index === 3 || (index === 1 && file !== 1));
  const staged = rows.some(([, head, , index]) => index !== head);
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

/** How the merge after the fetch ends; `undefined`: as `merge.ff` says. Throws where none may be. */
export async function mergeOfPull(
  history: History,
  { fastForward, rebase }: PullSettings,
  ours: string,
  fetched: string,
): Promise<FastForward | undefined> {
  if (fastForward === 'only') return 'only';
  if (rebase === false || (rebase === undefined && fastForward !== undefined)) return fastForward;
  // An annotated tag is no commit itself.
  const theirs = (await commitUnder(history, fetched)) ?? fetched;
  const { ahead, behind } = await aheadBehind(history, ours, theirs);
  if (rebase === undefined) {
    if (ahead === 0 || behind === 0) return undefined;
    throw new MergeStoppedError('diverged', 'Need to specify how to reconcile divergent branches.');
  }
  const moves =
    behind > 0 || rebase === 'interactive' || (rebase === true && (await hasMerge(ours)));
  if (ahead > 0 && moves) {
    throw new NotImplementedError(
      'git.pull.rebase',
      'fetched, but your branch and files are as they were; the same command with `--no-rebase` merges',
    );
  }
  return 'only';

  /** Above `theirs`, an ancestor: a plain rebase would flatten it. */
  async function hasMerge(from: string): Promise<boolean> {
    for (let oid = from; oid !== theirs; ) {
      const [parent, second] = (await commitOf(history, oid)).parent;
      if (parent === undefined || second !== undefined) return true;
      oid = parent;
    }
    return false;
  }
}
