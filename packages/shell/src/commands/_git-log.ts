/** `git log`: which commits, and how each is printed. */
import {
  type LogEntry,
  type LogOptions,
  LostHistoryError,
  LostTipError,
  type StashEntry,
  type makeGit,
} from '@riftydev/git';
import { NotImplementedError } from '@riftydev/io';
import type { CommandContext } from '../types.ts';
import { type PathspecMapper, renderCheckoutOrFatal } from './_git-checkout.ts';
import { dateFormatter } from './_git-date.ts';
import { isNotFound } from './_git-errors.ts';
import { GitUsageError } from './_git-options.ts';
import { type Pretty, type PrettyOptions, type Shown, namesOf, prettyOf } from './_git-pretty.ts';
import { quotePath } from './_git-quote.ts';
import { splitRevisions } from './_git-revision.ts';
import { type ChangesPlan, changesText, readChangesOption } from './_git-stat.ts';
import { hasGlobMeta } from './_glob.ts';

type Git = ReturnType<typeof makeGit>;

/** Options `git log` has and rifty lacks; the rest it does not know. */
const LACKING = new Set(
  `after all-match anchored ancestry-path author author-date-order basic-regexp before binary bisect
  boundary break-rewrites cc check cherry cherry-mark cherry-pick children clear-decorations
  color-moved color-words combined-all-paths committer compact-summary cumulative date-order
  decorate-refs decorate-refs-exclude dense diff-algorithm diff-filter diff-merges dirstat do-walk
  dst-prefix encoding exclude expand-tabs extended-regexp ext-diff find-copies find-copies-harder
  find-object find-renames fixed-strings follow full-history full-index function-context glob graph
  grep grep-reflog histogram ignore-all-space ignore-blank-lines ignore-cr-at-eol ignore-matching-lines
  ignore-missing ignore-space-at-eol ignore-space-change ignore-submodules indent-heuristic
  invert-grep irreversible-delete left-only left-right line-prefix log-size mailmap max-age
  max-parents min-age min-parents minimal   no-expand-tabs no-indent-heuristic
  no-mailmap no-prefix no-renames no-use-mailmap no-walk notes  objects output parents patch
  patch-with-raw patch-with-stat patience perl-regexp pickaxe-all pickaxe-regex raw reflog
  regexp-ignore-case relative remerge-diff remove-empty rename-empty right-only 
  show-linear-break show-notes show-pulls show-signature simplify-by-decoration simplify-merges
  since since-as-filter skip-to rotate-to source sparse src-prefix  stdin submodule summary text
  textconv topo-order unified until use-mailmap walk-reflogs word-diff word-diff-regex
  p u U a b w W M C B D l S G O R L g i E F P c m r t`.split(/\s+/),
);
/** They ask for what rifty does anyway. */
const NOTHING = ['no-color', 'color=never', 'color=auto', 'no-notes', 'no-graph'];

export interface LogPlan extends Pick<LogOptions, 'firstParent' | 'merges' | 'skip'> {
  /** Below zero: all. */
  depth: number;
  /** What of each commit's files is printed, if `listed`. */
  changes: ChangesPlan;
  listed?: boolean;
  style: string;
  date?: string;
  abbrev?: number;
  abbrevCommit?: boolean;
  decorate?: string;
  reverse?: boolean;
  z?: boolean;
  /** `--all` and the like, and revisions, in their order. */
  words: string[];
  readonly dashed: boolean;
  readonly files: readonly string[];
}

const integer = (value: string): number => {
  if (!/^-?\d+$/.test(value)) throw new GitUsageError(`'${value}': not an integer`, 128);
  return Number(value);
};

export function parseLog(args: readonly string[], style: string): LogPlan {
  const dash = args.indexOf('--');
  const plan: LogPlan = {
    style,
    depth: -1,
    words: [],
    changes: {},
    dashed: dash >= 0,
    files: dash < 0 ? [] : args.slice(dash + 1),
  };
  const rest = dash < 0 ? [...args] : args.slice(0, dash);
  let ended = false;
  const most = (value: string): void => {
    plan.depth = integer(value);
  };
  for (let arg = rest.shift(); arg !== undefined; arg = rest.shift()) {
    if (!arg.startsWith('-')) {
      plan.words.push(arg);
      continue;
    }
    if (ended)
      throw new GitUsageError(`option '${arg}' must come before non-option arguments`, 128);
    if (arg === '--end-of-options') {
      ended = true;
      continue;
    }
    const [, name = '', value] = /^--?([^=]*)(?:=(.*))?$/s.exec(arg) ?? [];
    const long = arg.startsWith('--');
    const needed = (): string => {
      const given = value ?? rest.shift();
      if (given === undefined) throw new GitUsageError(`Option '${arg}' requires a value`, 128);
      return given;
    };
    if (!long && /^\d/.test(name)) most(name);
    else if (!long && name.startsWith('n')) {
      const given = name.slice(1) || rest.shift();
      if (given === undefined) throw new GitUsageError('error: -n requires an argument', 128);
      most(given);
    } else if (arg === '-z') plan.z = true;
    else if (arg === '--oneline') {
      plan.style = 'oneline';
      plan.abbrevCommit = true;
    } else if (arg === '--pretty') plan.style = 'medium';
    else if (long && (name === 'pretty' || name === 'format') && value !== undefined) {
      plan.style = value;
      // `--format=x` is `--pretty=tformat:x`, and so is a name git does not know there.
    } else if (arg === '--abbrev-commit') plan.abbrevCommit = true;
    else if (arg === '--no-abbrev-commit') plan.abbrevCommit = false;
    else if (arg === '--no-abbrev') plan.abbrev = 40;
    else if (long && name === 'abbrev')
      plan.abbrev = value === undefined ? 7 : Math.min(40, Math.max(4, integer(value)));
    else if (arg === '--decorate') plan.decorate = 'short';
    else if (arg === '--no-decorate') plan.decorate = 'no';
    else if (long && name === 'decorate') plan.decorate = value;
    else if (arg === '--relative-date') plan.date = 'relative';
    else if (long && name === 'date') plan.date = needed();
    else if (long && name === 'max-count') most(needed());
    else if (long && name === 'skip') plan.skip = Math.max(0, integer(needed()));
    else if (long && readChangesOption(plan.changes, name, value, () => rest.shift()))
      plan.listed = true;
    else if (arg === '-s' || arg === '--no-patch') {
      plan.changes = {};
      plan.listed = false;
    } else if (arg === '--reverse') plan.reverse = !plan.reverse;
    else if (arg === '--merges') plan.merges = true;
    else if (arg === '--no-merges') plan.merges = false;
    else if (arg === '--first-parent') plan.firstParent = true;
    else if (/^--(all|branches|tags|remotes)$/.test(arg)) plan.words.push(arg);
    else if (/^--(branches|tags|remotes)=/.test(arg))
      throw new NotImplementedError(`git.log.${name}=<pattern>`);
    else if (NOTHING.includes(arg.replace(/^--?/, ''))) continue;
    else if (LACKING.has(long ? name : (name[0] as string)) || name === 'color')
      throw new NotImplementedError(`git.log.${long ? name : name[0]}`);
    else throw new GitUsageError(`unrecognized argument: ${arg}`, 128);
  }
  return plan;
}

/** `log.date` and the like stand where no option does. */
export async function prettyFor(g: Git, plan: LogPlan, ctx: CommandContext): Promise<Pretty> {
  const config = async (key: string): Promise<string | undefined> => {
    const value: unknown = await g.getConfig(key);
    return value === undefined ? undefined : String(value);
  };
  const wanted = plan.decorate ?? (await config('log.decorate')) ?? 'auto';
  const [on, off] = [/^(true|yes|on|1|short)$/, /^(false|no|off|0|auto)$/];
  const decorate =
    wanted === 'full'
      ? 'full'
      : on.test(wanted) || (wanted === 'auto' && ctx.isTTY === true)
        ? 'short'
        : undefined;
  if (decorate === undefined && !off.test(wanted))
    throw new GitUsageError(`invalid --decorate option: ${wanted}`, 128);
  const alias = /^[\w-]+$/.test(plan.style) ? await config(`pretty.${plan.style}`) : undefined;
  const style = alias ?? plan.style;
  const named = decorate !== undefined || /%[-+ ]?[dD]/.test(style);
  const [refs, head, branch] = named
    ? [await g.refs(), await g.resolveRevision('HEAD').catch(absent), await g.currentBranch()]
    : [[]];
  const date = plan.date ?? (await config('log.date'));
  const options: PrettyOptions = {
    ...(date === undefined ? {} : { date }),
    abbrev: plan.abbrev ?? 7,
    abbrevCommit: plan.abbrevCommit ?? (await config('log.abbrevCommit')) === 'true',
    ...(decorate === undefined ? {} : { decorate }),
    names: namesOf(refs, head, branch),
    z: plan.z ?? false,
  };
  return prettyOf(style, options);
}

const absent = (error: unknown): undefined => {
  if (isNotFound(error)) return undefined;
  throw error;
};

/** `changes`: what is printed under each commit, empty for none. */
export async function writeEntries(
  entries: readonly Shown[],
  { text, separator, terminates, tight }: Pretty,
  ctx: CommandContext,
  changes: (entry: Shown) => Promise<string> | string = () => '',
): Promise<void> {
  for (const [i, entry] of entries.entries()) {
    const last = i === entries.length - 1;
    const under = await changes(entry);
    if (terminates) {
      const gap = under === '' || tight ? '' : '\n';
      ctx.stdout.write(`${text(entry)}${separator}${gap}${under}`);
    } else {
      const gap = under === '' || tight ? '' : '\n';
      ctx.stdout.write(`${text(entry)}${gap}${under}${last ? '' : separator}`);
    }
  }
}

/** The commits `--all` and the like stand for, in place. */
async function tipsOf(g: Git, words: readonly string[]): Promise<string[]> {
  const tips: string[] = [];
  for (const word of words) {
    const under = {
      '--branches': 'refs/heads/',
      '--tags': 'refs/tags/',
      '--remotes': 'refs/remotes/',
    }[word];
    if (word !== '--all' && under === undefined) {
      tips.push(word);
      continue;
    }
    for (const { ref, commit, lost } of await g.refs()) {
      if (!ref.startsWith(under ?? 'refs/')) continue;
      if (lost) throw new LostTipError(ref.slice(under?.length ?? 0));
      if (commit !== undefined) tips.push(commit);
    }
    const head = word === '--all' ? await g.resolveRevision('HEAD').catch(absent) : undefined;
    if (head !== undefined) tips.push(head);
  }
  return tips;
}

export async function doLog(
  g: Git,
  args: readonly string[],
  ctx: CommandContext,
  mapPathspec: PathspecMapper,
): Promise<number> {
  try {
    const plan = parseLog(args.slice(1), (await g.getConfig('format.pretty')) ?? 'medium');
    const { words, dashed, reverse, depth, skip, firstParent, merges } = plan;
    const typed = words.filter((word) => !word.startsWith('--'));
    const { revisions, files } = await splitRevisions(g, typed, dashed, ctx);
    const paths = [...files, ...plan.files];
    if (paths.some((path) => path.startsWith(':') || hasGlobMeta(path)))
      throw new NotImplementedError('git.log.glob-pathspec');
    const pretty = await prettyFor(g, plan, ctx);
    const kept = words.filter((word) => word.startsWith('--') || revisions.includes(word));
    const ref = await tipsOf(g, kept);
    if (kept.length === 0 && (await g.resolveRevision('HEAD').catch(absent)) === undefined) {
      const branch = await g.currentBranch();
      throw new GitUsageError(
        `your current branch '${branch ?? 'HEAD'}' does not have any commits yet`,
        128,
      );
    }
    if (kept.length > 0 && ref.length === 0) return 0;
    const mapped = paths.map((file) =>
      // `a/` is a directory only.
      file.endsWith('/') ? `${mapPathspec(file).replace(/\/*$/, '')}/` : mapPathspec(file),
    );
    const high = (await g.getConfig('core.quotePath')) !== 'false';
    const changedFiles = g.changedFiles(mapped, plan.changes.names === undefined);
    const changes = async ({ oid, parents }: Shown): Promise<string> => {
      // Of a merge git shows none, but for those since its first parent.
      if (!plan.listed || (parents.length > 1 && !firstParent)) return '';
      const files = await changedFiles(parents[0], oid);
      return changesText(files, plan.changes, (path) => quotePath(path, high), plan.z);
    };
    const entries = await g
      .log({
        ...(ref.length === 0 ? {} : { ref }),
        filepath: mapped,
        ...(depth < 0 ? {} : { depth }),
        ...(skip === undefined ? {} : { skip }),
        ...(firstParent ? { firstParent } : {}),
        ...(merges === undefined ? {} : { merges }),
      })
      .catch(async (error: unknown) => {
        if (!(error instanceof LostHistoryError)) throw error;
        const { lost, child, why, listed } = error as LostHistoryError<LogEntry>;
        if (!reverse) await writeEntries(listed, pretty, ctx, changes);
        ctx.stderr.write(`error: Could not read ${lost}\n`);
        throw new GitUsageError(
          {
            path: `cannot simplify commit ${child} (because of ${lost})`,
            range: 'revision walk setup failed',
            walk: `Failed to traverse parents of commit ${child}`,
          }[why],
          128,
        );
      });
    await writeEntries(reverse ? entries.reverse() : entries, pretty, ctx, changes);
    return 0;
  } catch (error) {
    return renderCheckoutOrFatal(error, ctx);
  }
}

/** `git stash list`: `git log` of what was stashed. */
export async function doStashList(
  g: Git,
  args: readonly string[],
  ctx: CommandContext,
): Promise<number> {
  try {
    const plan = parseLog(args, '%gd: %gs');
    if (plan.reverse)
      throw new GitUsageError(
        "options '--reverse' and '--walk-reflogs' cannot be used together",
        128,
      );
    if (plan.files.length > 0) throw new NotImplementedError('git.stash.list.pathspec');
    if (plan.words.some((word) => word.startsWith('--')))
      throw new NotImplementedError(`git.stash.list.${plan.words[0]?.slice(2)}`);
    // A name is one of a revision, whose own reflog would follow.
    if ((await splitRevisions(g, plan.words, true, ctx)).revisions.length > 0)
      throw new NotImplementedError('git.stash.list.revision');
    if (plan.listed) throw new NotImplementedError('git.stash.list.stat');
    const pretty = await prettyFor(g, plan, ctx);
    const { depth, skip = 0, merges } = plan;
    const stashes = (await g.stash('list')) as StashEntry[];
    // rifty reads no SHA-256 commit, but the log beside it.
    if (args.length === 0 && stashes.some(({ oid }) => oid.length > 40)) {
      for (const { index, message } of stashes) ctx.stdout.write(`stash@{${index}}: ${message}\n`);
      return 0;
    }
    const entries: Shown[] = [];
    for (const { index, oid, message, by } of stashes) {
      const [commit] = await g.log({ ref: oid, depth: 1 });
      if (commit === undefined || (merges ?? true) !== commit.parents.length > 1) continue;
      const at = plan.date === undefined ? index : dateFormatter(plan.date)(by);
      entries.push({ ...commit, reflog: { selector: `refs/stash@{${at}}`, message, by } });
    }
    const shown = entries.slice(skip, depth < 0 ? undefined : skip + depth);
    await writeEntries(shown, pretty, ctx);
    return 0;
  } catch (error) {
    return renderCheckoutOrFatal(error, ctx);
  }
}
