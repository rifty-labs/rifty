/** `git log`: which commits, and how each is printed. */
import {
  type LogEntry,
  type LogOptions,
  LostHistoryError,
  LostTipError,
  type StashEntry,
  configBoolean,
  type makeGit,
} from '@riftydev/git';
import { NotImplementedError } from '@riftydev/io';
import type { CommandContext } from '../types.ts';
import { type PathspecMapper, renderCheckoutOrFatal } from './_git-checkout.ts';
import { dateFormatter } from './_git-date.ts';
import { isNotFound } from './_git-errors.ts';
import { GitUsageError } from './_git-options.ts';
import { assertNoPattern, assertOnlyNamed, logPath } from './_git-pathspec.ts';
import {
  NAMED,
  type Pretty,
  type PrettyOptions,
  type Shown,
  namesOf,
  prettyOf,
  styleNamed,
} from './_git-pretty.ts';
import { splitRevisions } from './_git-revision.ts';
import {
  type ChangesPlan,
  assertOneKind,
  changesText,
  diffFilter,
  filterNames,
  namesText,
  pageOf,
  readChangesOption,
  renameOptions,
  warnSkipped,
} from './_git-stat.ts';

type Git = ReturnType<typeof makeGit>;

/** Options `git log` has and rifty lacks; the rest it does not know. */
const LACKING = new Set(
  `after all-match alternate-refs anchored ancestry-path author author-date-order basic-regexp before binary bisect
  boundary break-rewrites cc check cherry cherry-mark cherry-pick children clear-decorations
  color-moved color-moved-ws color-words combined-all-paths committer compact-summary cumulative date-order
  decorate-refs decorate-refs-exclude default-prefix dense diff-algorithm diff-merges dirstat dirstat-by-file do-walk
  dst-prefix encoding exclude exclude-first-parent-only exclude-hidden exit-code expand-tabs extended-regexp ext-diff find-copies find-copies-harder
  find-object find-renames fixed-strings full-diff full-history full-index function-context glob graph
  grep grep-reflog help histogram ignore-all-space ignore-blank-lines ignore-cr-at-eol ignore-matching-lines
  ignore-missing ignore-space-at-eol ignore-space-change ignore-submodules indent-heuristic indexed-objects
  inter-hunk-context invert-grep irreversible-delete ita-invisible-in-index left-only left-right line-prefix log-size mailmap max-age
  max-depth max-parents merge min-age min-parents minimal no-expand-tabs no-indent-heuristic
  no-max-parents no-min-parents no-prefix no-walk notes objects output output-indicator-context output-indicator-new output-indicator-old parents patch
  patch-with-raw patch-with-stat patience perl-regexp pickaxe-all pickaxe-regex quiet raw reflog
  regexp-ignore-case relative remerge-diff remove-empty rename-empty right-only
  show-linear-break show-notes show-notes-by-default show-pulls show-signature simplify-by-decoration simplify-merges single-worktree
  since since-as-filter skip-to rotate-to source sparse src-prefix standard-notes
  stdin submodule summary text
  textconv topo-order unified until use-mailmap walk-reflogs word-diff word-diff-regex
  ws-error-highlight   p u U a b w W M C B D l S G O R L g i E F P I X c h m q r t v`.split(/\s+/),
);
/** They ask for what rifty does anyway. */
const NOTHING = new Set(
  `color=auto color=never no-color no-color-moved no-ext-diff no-graph
  no-commit-id no-decorate-refs no-decorate-refs-exclude no-mailmap no-notes no-relative no-show-signature no-source
  no-standard-notes no-textconv no-use-mailmap`.split(/\s+/),
);

export interface LogPlan extends Pick<LogOptions, 'firstParent' | 'skip'> {
  /** Below zero: all. */
  depth: number;
  /** What of each commit's files is printed, if `listed`. */
  changes: ChangesPlan;
  listed?: boolean;
  filter: string;
  follow?: boolean;
  noRenames?: boolean;
  noRenameEmpty?: boolean;
  noMergeDiff?: boolean;
  style: string;
  /** `style` came as an option. */
  styled?: boolean;
  merges?: boolean;
  noMerges?: boolean;
  date?: string;
  /** Of the repository, if `auto`. */
  abbrev?: number | 'auto';
  abbrevCommit?: boolean;
  /** `--oneline` shortens too, but not what a later `--pretty=raw` prints. */
  oneline?: boolean;
  decorate?: string;
  reverse?: boolean;
  z?: boolean;
  /** `--all` and the like, `--not`, and revisions, in their order. */
  words: string[];
  readonly dashed: boolean;
  readonly files: readonly string[];
}

export const integer = (value: string): number => {
  if (!/^\s*[-+]?\d+$/.test(value)) throw new GitUsageError(`'${value}': not an integer`, 128);
  return Number(value);
};

/** Any text is a number here: what it begins with, else 0. Below zero is all of them. */
function digitsOf(value: string): number {
  const digits = Number.parseInt(value, 10) || 0;
  return digits < 0 ? 40 : Math.min(40, Math.max(4, digits));
}

export function parseLog(args: readonly string[], style: string): LogPlan {
  const dash = args.indexOf('--');
  const plan: LogPlan = {
    style,
    depth: -1,
    words: [],
    changes: {},
    filter: '',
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
      plan.styled = true;
      plan.oneline = true;
      plan.abbrevCommit ||= undefined;
    } else if (arg === '--pretty') {
      plan.style = 'medium';
      plan.styled = true;
    } else if (long && (name === 'pretty' || name === 'format') && value !== undefined) {
      plan.style = value;
      plan.styled = true;
      // `--format=x` is `--pretty=tformat:x`, and so is a name git does not know there.
    } else if (arg === '--abbrev-commit') plan.abbrevCommit = true;
    else if (arg === '--no-abbrev-commit') plan.abbrevCommit = false;
    else if (arg === '--no-abbrev') plan.abbrev = 40;
    else if (long && name === 'abbrev')
      plan.abbrev = value === undefined ? 'auto' : digitsOf(value);
    else if (arg === '--decorate') plan.decorate = 'short';
    else if (arg === '--no-decorate') plan.decorate = 'no';
    else if (long && name === 'decorate') plan.decorate = value;
    else if (arg === '--relative-date') plan.date = 'relative';
    else if (long && name === 'date') plan.date = needed();
    else if (long && name === 'max-count') most(needed());
    else if (long && name === 'skip') plan.skip = Math.max(0, integer(needed()));
    else if (long && name === 'diff-filter') plan.filter += diffFilter(value ?? rest.shift());
    else if (arg === '--no-rename-empty') plan.noRenameEmpty = true;
    else if (arg === '--no-renames') plan.noRenames = true;
    else if (arg === '--no-diff-merges') plan.noMergeDiff = true;
    else if (arg === '--follow' || arg === '--no-follow') plan.follow = arg === '--follow';
    else if (long && name === 'follow') throw new GitUsageError("option `follow' takes no value");
    else if (long && readChangesOption(plan.changes, name, value, () => rest.shift()))
      plan.listed = true;
    else if (arg === '-s' || arg === '--no-patch') {
      plan.changes = { none: true };
      plan.listed = false;
    } else if (arg === '--reverse') plan.reverse = !plan.reverse;
    else if (arg === '--merges') plan.merges = true;
    else if (arg === '--no-merges') plan.noMerges = true;
    else if (arg === '--first-parent') plan.firstParent = true;
    else if (/^--(all|branches|tags|remotes|not)$/.test(arg)) plan.words.push(arg);
    else if (/^--(branches|tags|remotes)=/.test(arg))
      throw new NotImplementedError(`git.log.${name}=<pattern>`);
    else if (NOTHING.has(arg.replace(/^--?/, ''))) continue;
    else if (LACKING.has(long ? name : (name[0] as string)) || name === 'color')
      throw new NotImplementedError(`git.log.${long ? name : name[0]}`);
    else throw new GitUsageError(`unrecognized argument: ${arg}`, 128);
  }
  assertOneKind(plan.changes);
  return plan;
}

/** A name of `pretty.<name>` may stand for another one; git's own names stand for themselves. */
async function styleOf(
  config: (key: string) => Promise<string | undefined>,
  typed: string,
): Promise<string> {
  const seen = new Set<string>();
  let style = typed;
  while (/^[\w-]+$/.test(style) && !NAMED.includes(style)) {
    if (seen.has(style))
      throw new GitUsageError(
        `invalid --pretty format: '${typed}' references an alias which points to itself`,
        128,
      );
    seen.add(style);
    const meant = await config(`pretty.${style}`);
    if (meant === undefined) return style;
    style = meant;
  }
  return style;
}

/** `log.date` and the like stand where no option does. */
export async function prettyFor(g: Git, plan: LogPlan, ctx: CommandContext): Promise<Pretty> {
  const config = async (key: string): Promise<string | undefined> => {
    const value: unknown = await g.getConfig(key);
    return value === undefined ? undefined : String(value);
  };
  const style = await styleOf(config, plan.style);
  // Of `--pretty=raw` an option decides alone; `format.pretty` and `log -1` look like any style.
  const raw = plan.styled === true && styleNamed(style) === 'raw';
  const wanted =
    plan.decorate ?? (raw ? 'no' : ((await g.getConfig('log.decorate', 'true')) ?? 'auto'));
  const [on, off] = [/^(true|yes|on|1|short)$/, /^(false|no|off|0|auto)$/];
  const decorate =
    wanted === 'full'
      ? 'full'
      : on.test(wanted) || (wanted === 'auto' && ctx.isTTY === true)
        ? 'short'
        : undefined;
  if (decorate === undefined && !off.test(wanted))
    throw new GitUsageError(`invalid --decorate option: ${wanted}`, 128);
  // Before any commit is read: it refuses a pack index that isomorphic-git cannot read.
  const shorten = await g.shortIds();
  const named = decorate !== undefined || /%[-+ ]?[dD]/.test(style);
  const [refs, head, branch] = named
    ? [await g.refs(), await g.resolveRevision('HEAD').catch(absent), await g.currentBranch()]
    : [[]];
  const abbreviated = (await g.getConfig('log.abbrevCommit', 'true')) ?? 'false';
  const short = configBoolean(abbreviated);
  if (short === undefined)
    throw new GitUsageError(
      `bad boolean config value '${abbreviated}' for 'log.abbrevcommit'`,
      128,
    );
  const configuredDate = await config('log.date');
  if (plan.date !== undefined) dateFormatter(plan.date);
  try {
    dateFormatter(configuredDate ?? 'default');
  } catch (error) {
    // One rifty lacks matters only where a date is shown.
    if (!(error instanceof NotImplementedError)) throw error;
  }
  const options: PrettyOptions = {
    date: plan.date,
    configuredDate,
    short: (oid) => shorten(oid, plan.abbrev === 'auto' ? undefined : plan.abbrev),
    abbrevCommit: plan.abbrevCommit ?? ((plan.oneline || short) && !raw),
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

/** What a revision names after `--not`. */
function turned(word: string): string[] {
  if (word.startsWith('^')) return [word.slice(1)];
  if (word.includes('...')) throw new NotImplementedError('git.log.not', `--not ${word}`);
  const [left, right] = word.split('..');
  return right === undefined ? [`^${left}`] : [left || 'HEAD', `^${right || 'HEAD'}`];
}

/** The commits `--all` and the like stand for, in place. */
async function tipsOf(g: Git, words: readonly string[]): Promise<string[]> {
  const tips: string[] = [];
  let not = false;
  const add = (...revisions: string[]): void => {
    tips.push(...(not ? revisions.flatMap(turned) : revisions));
  };
  for (const word of words) {
    if (word === '--not') {
      not = !not;
      continue;
    }
    const under = {
      '--branches': 'refs/heads/',
      '--tags': 'refs/tags/',
      '--remotes': 'refs/remotes/',
    }[word];
    if (word !== '--all' && under === undefined) {
      add(word);
      continue;
    }
    for (const { ref, commit, lost } of await g.refs()) {
      if (!ref.startsWith(under ?? 'refs/')) continue;
      if (lost) throw new LostTipError(ref.slice(under?.length ?? 0));
      if (commit !== undefined) add(commit);
    }
    const head = word === '--all' ? await g.resolveRevision('HEAD').catch(absent) : undefined;
    if (head !== undefined) add(head);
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
    const { words, dashed, reverse, depth, skip, firstParent, merges, noMerges } = plan;
    const typed = words.filter((word) => !word.startsWith('--'));
    const { revisions, files } = await splitRevisions(g, typed, dashed, ctx);
    const paths = [...files, ...plan.files];
    if (plan.follow && paths.length !== 1)
      throw new GitUsageError('--follow requires exactly one pathspec', 128);
    for (const path of paths) assertNoPattern(path, 'log');
    const pretty = await prettyFor(g, plan, ctx);
    const kept = words.filter((word) => word.startsWith('--') || revisions.includes(word));
    const ref = await tipsOf(g, kept);
    const asked = kept.some((word) => word !== '--not');
    if (!asked && (await g.resolveRevision('HEAD').catch(absent)) === undefined) {
      const branch = await g.currentBranch();
      throw new GitUsageError(
        `your current branch '${branch ?? 'HEAD'}' does not have any commits yet`,
        128,
      );
    }
    if (asked && ref.length === 0) return 0;
    const mapped = paths.map((path) => logPath(path, mapPathspec));
    const page = await pageOf(g, ctx);
    const counted = plan.changes.names === undefined;
    let selection: LogOptions['changes'];
    let mostSkipped = 0;
    const filter = filterNames(plan.filter);
    if (filter || plan.follow) {
      if (reverse) throw new NotImplementedError('git.log.reverse-filter');
      if (plan.follow && typeof mapped[0] !== 'string')
        throw new NotImplementedError('git.log.follow-glob');
      const { copies, limit } = await renameOptions(g);
      if (copies && !plan.noRenames) throw new NotImplementedError('git.log.copies');
      selection = {
        follow: plan.follow === true,
        renames: plan.noRenames ? false : limit,
        renameEmpty: !plan.noRenameEmpty,
        mergeDiff: !!firstParent && !plan.noMergeDiff,
        select(files, skipped) {
          mostSkipped = Math.max(mostSkipped, skipped);
          return filter?.(files) ?? files;
        },
      };
    }
    const changes = async ({ oid, parents, changes: selected }: Shown): Promise<string> => {
      // Of a merge git shows none, but for those since its first parent.
      if (!plan.listed || (parents.length > 1 && !firstParent)) return '';
      if (selected && plan.changes.names)
        return namesText(selected, plan.changes.names, page, plan.z);
      if (selected?.some((f) => f.oldPath !== undefined))
        throw new NotImplementedError('git.log.rename-stat');
      const names = selected?.map((f) => f.filepath);
      const files = await g.changedFiles(parents[0], oid, names ?? mapped, counted);
      // As a pathspec a name also takes what is under it: `a` that became `a/b`.
      const shown = names ? files.filter((f) => names.includes(f.filepath)) : files;
      return changesText(shown, plan.changes, page, plan.z);
    };
    const entries = await g
      .log({
        ...(ref.length === 0 ? {} : { ref }),
        filepath: mapped,
        ...(selection && { changes: selection }),
        ...(merges && noMerges ? { depth: 0 } : depth < 0 ? {} : { depth }),
        ...(skip === undefined ? {} : { skip }),
        ...(firstParent ? { firstParent } : {}),
        ...(merges || noMerges ? { merges: merges === true } : {}),
      })
      .finally(() => warnSkipped(ctx, mostSkipped))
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
    if (plan.filter || plan.follow)
      throw new NotImplementedError(`git.stash.list.${plan.follow ? 'follow' : 'diff-filter'}`);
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
    const { depth, skip = 0, merges, noMerges } = plan;
    const stashes = (await g.stash('list')) as StashEntry[];
    // rifty reads no SHA-256 commit, but the log beside it.
    if (args.length === 0 && stashes.some(({ oid }) => oid.length > 40)) {
      for (const { index, message } of stashes) ctx.stdout.write(`stash@{${index}}: ${message}\n`);
      return 0;
    }
    const entries: Shown[] = [];
    for (const { index, oid, message, by } of stashes) {
      const [commit] = await g.log({ ref: oid, depth: 1 });
      if (commit === undefined || (commit.parents.length > 1 ? noMerges : merges)) continue;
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

/** `show` selects the commit before filtering its files. `log -1 -- path` can walk past it. */
export async function showNames(
  g: Git,
  args: string[],
  ctx: CommandContext,
  map: PathspecMapper,
): Promise<number> {
  try {
    const before = args.slice(0, args.includes('--') ? args.indexOf('--') : undefined);
    for (const flag of before)
      if (flag.startsWith('-') && !/^(?:--name-only|-z|--(?:pretty|format)=.*)$/.test(flag))
        throw new NotImplementedError(`git.show.${flag.replace(/^--?/, '').split('=')[0]}`);
    const plan = parseLog(args, (await g.getConfig('format.pretty')) ?? 'medium');
    if (plan.words.length > 1) throw new NotImplementedError('git.show.args');
    for (const file of plan.files) assertNoPattern(file, 'show');
    const [word = 'HEAD'] = plan.words;
    if (word.includes('..')) throw new NotImplementedError('git.show.range');
    // Of a tree or a file git shows the contents, of an annotated tag its text first.
    if (word.includes(':')) throw new NotImplementedError('git.show.object');
    const object = await g.resolveObjectRevision(word);
    const [commit] = await g.log({ ref: word, depth: 1 });
    if (!commit) throw new NotImplementedError('git.show.object');
    if (commit.oid !== object) throw new NotImplementedError('git.show.tag');
    if (commit.parents.length > 1) throw new NotImplementedError('git.show.combined');
    await assertOnlyNamed(g, 'show', plan.files, map, {
      revisions: [commit.oid, ...commit.parents],
    });
    const files = await g.changedFiles(commit.parents[0], commit.oid, plan.files.map(map), false);
    if (plan.files.length > 0 && files.length === 0) return 0;
    const names = changesText(files, plan.changes, await pageOf(g, ctx), plan.z);
    if (plan.style === 'format:' || plan.style === '') ctx.stdout.write(names);
    else await writeEntries([commit], await prettyFor(g, plan, ctx), ctx, () => names);
    return 0;
  } catch (error) {
    return renderCheckoutOrFatal(error, ctx);
  }
}
