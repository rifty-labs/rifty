/**
 * What `--stat`, `--numstat` and `--shortstat` print of changed files. The widths of `--stat` are
 * fitted to what git prints for names and counts of many lengths at many `--stat=<width>`.
 */

import { type DiffInput, type makeGit, pathspecMatch } from '@riftydev/git';
import { NotImplementedError } from '@riftydev/io';
import type { CommandContext } from '../types.ts';
import { GitUsageError } from './_git-options.ts';
import { quotePath, quotesHigh } from './_git-quote.ts';
import { columns } from './_git-text.ts';

type Git = ReturnType<typeof makeGit>;

export interface ChangedFile {
  readonly filepath: string;
  /** None of a binary file. */
  readonly lines?: { readonly added: number; readonly deleted: number };
  /** None on a side the file is not on. */
  readonly oldMode?: string | undefined;
  readonly newMode?: string | undefined;
  /** Bytes before and after, of a binary file whose content differs. */
  readonly sizes?: readonly [before: number, after: number];
}

export interface StatOptions {
  readonly width?: number;
  readonly nameWidth?: number;
  readonly graphWidth?: number;
  /** Files shown; the last line counts all. Here and above 0 is as if not given. */
  readonly count?: number;
}

/** Where it is printed: how names are quoted, and how wide `--stat` is if it does not say. */
export interface Page {
  readonly quote: (path: string) => string;
  readonly columns: number;
}

/** git goes by COLUMNS, then by the terminal. */
export async function pageOf(g: Git, { env, isTTY, cols }: CommandContext): Promise<Page> {
  const high = await quotesHigh(g);
  const said = Number.parseInt(env.COLUMNS ?? '', 10);
  return {
    quote: (path) => quotePath(path, high),
    columns: said > 0 ? said : (isTTY && cols) || 80,
  };
}

/** The files `git diff` lists for what `input` compares. */
export async function listedFiles(
  g: Git,
  input: DiffInput,
  { names }: ChangesPlan,
): Promise<readonly ChangedFile[]> {
  const { kind, pathspecs = [] } = input;
  if (kind === 'refs') {
    const from = await g.resolveRevision(input.oldRef);
    const to = await g.resolveRevision(input.newRef);
    return g.changedFiles(from, to, pathspecs, names === undefined);
  }
  if (kind === 'staged' || kind === 'unstaged') {
    const asked =
      typeof pathspecs === 'function'
        ? pathspecs
        : (path: string): boolean =>
            pathspecs.length === 0 || pathspecs.some((spec) => pathspecMatch(path, spec));
    const unmerged = (await g.unmergedPaths()).find(asked);
    if (unmerged !== undefined) throw new NotImplementedError('git.diff.unmerged', unmerged);
  }
  return g.diff(input);
}

/** The end of a name in `width` columns, from a `/` where there is one. */
function shortened(name: string, width: number): string {
  if (columns(name) <= width) return name;
  const rest = [...name];
  while (rest.length > 0 && columns(rest.join('')) > width - 3) rest.shift();
  return `...${rest.slice(Math.max(rest.indexOf('/'), 0)).join('')}`;
}

export function changedLine(files: readonly ChangedFile[]): string {
  if (files.length === 0) return '';
  const sum = (side: 'added' | 'deleted'): number =>
    files.reduce((total, { lines }) => total + (lines?.[side] ?? 0), 0);
  const [added, deleted] = [sum('added'), sum('deleted')];
  const none = added + deleted === 0;
  const parts = [`${files.length} file${files.length === 1 ? '' : 's'} changed`];
  if (added > 0 || none) parts.push(`${added} insertion${added === 1 ? '' : 's'}(+)`);
  if (deleted > 0 || none) parts.push(`${deleted} deletion${deleted === 1 ? '' : 's'}(-)`);
  return ` ${parts.join(', ')}\n`;
}

export function statText(
  files: readonly ChangedFile[],
  { width, nameWidth, graphWidth, count }: StatOptions,
  { quote, columns: across }: Page,
): string {
  const rows = files.slice(0, count || files.length).map(({ filepath, lines, sizes }) => ({
    name: quote(filepath),
    added: lines?.added ?? 0,
    deleted: lines?.deleted ?? 0,
    binary: lines ? undefined : sizes ? ` ${sizes[0]} -> ${sizes[1]} bytes` : '',
  }));
  const most = Math.max(0, ...rows.map(({ added, deleted }) => added + deleted));
  const number = Math.max(
    `${most}`.length,
    rows.some(({ binary }) => binary !== undefined) ? 3 : 0,
  );
  // A blank, ` | `, a blank before the graph, and one column left free.
  const wide = Math.max(width || across, 16 + 6 + number);
  const room = wide - 6 - number;
  let names = Math.min(
    nameWidth || Number.POSITIVE_INFINITY,
    Math.max(0, ...rows.map(({ name }) => columns(name))),
  );
  const bars = Math.max(most, ...rows.map(({ binary = '' }) => binary.length - 1));
  let graph = Math.min(graphWidth || bars, bars);
  if (names + graph > room) {
    const share = Math.floor((wide * 3) / 8) - 6 - number;
    if (graph > share) graph = Math.max(6, share);
    if (names > room - graph) names = room - graph;
    else graph = room - names;
  }
  const scaled = (n: number): number =>
    n === 0 || most <= graph ? n : 1 + Math.floor((n * (graph - 1)) / most);
  let text = '';
  for (const { name, added, deleted, binary } of rows) {
    const shown = shortened(name, names);
    text += ` ${shown}${' '.repeat(Math.max(0, names - columns(shown)))} | `;
    if (binary !== undefined) {
      text += `${'Bin'.padStart(number)}${binary}\n`;
      continue;
    }
    // The shorter bar is scaled, the longer one takes what is left of the sum.
    const all = Math.max(scaled(added + deleted), added > 0 && deleted > 0 ? 2 : 0);
    const less = scaled(Math.min(added, deleted));
    const [plus, minus] = added < deleted ? [less, all - less] : [all - less, less];
    const drawn = `${'+'.repeat(plus)}${'-'.repeat(minus)}`;
    text += `${`${added + deleted}`.padStart(number)}${drawn && ` ${drawn}`}\n`;
  }
  if (rows.length < files.length) text += ' ...\n';
  return text + changedLine(files);
}

/** `-z`: names as they are, each line ended by a NUL. */
export function numstatText(
  files: readonly ChangedFile[],
  quote: (path: string) => string,
  z = false,
): string {
  return files
    .map(({ filepath, lines }) => {
      const counts = `${lines?.added ?? '-'}\t${lines?.deleted ?? '-'}`;
      return `${counts}\t${z ? `${filepath}\0` : `${quote(filepath)}\n`}`;
    })
    .join('');
}

/** What of the changes is asked for. */
export interface ChangesPlan {
  stat?: StatOptions;
  numstat?: boolean;
  shortstat?: boolean;
  names?: 'only' | 'status';
  /** `-s`, till one that counts follows. */
  none?: boolean;
  /** Both kinds of names. */
  twoNames?: boolean;
}

/** After the last option: git goes by them all. */
export function assertOneKind({ names, none, twoNames }: ChangesPlan): void {
  if (twoNames || (names && none))
    throw new GitUsageError(
      "options '--name-only', '--name-status', '--check', and '-s' cannot be used together",
      128,
    );
}

const STAT_PARTS = {
  'stat-width': 'width',
  'stat-name-width': 'nameWidth',
  'stat-graph-width': 'graphWidth',
  'stat-count': 'count',
} as const;

/** Takes `--<name>[=<value>]` into the plan; false: another option. */
export function readChangesOption(
  plan: ChangesPlan,
  name: string,
  value: string | undefined,
  next: () => string | undefined,
): boolean {
  if (name === 'stat') {
    const parts = value === undefined ? [] : value.split(',');
    if (parts.length > 3 || parts.some((part) => !/^\d*$/.test(part)))
      throw new GitUsageError(`invalid --stat value: ${value}`);
    const [width, nameWidth, count] = parts.map((part) => (part === '' ? undefined : Number(part)));
    plan.stat = {
      ...plan.stat,
      ...(width === undefined ? {} : { width }),
      ...(nameWidth === undefined ? {} : { nameWidth }),
      ...(count === undefined ? {} : { count }),
    };
  } else if (Object.hasOwn(STAT_PARTS, name)) {
    const part = value ?? next();
    if (part === undefined) throw new GitUsageError(`option \`${name}' requires a value`);
    if (!/^\d+$/.test(part)) throw new GitUsageError(`${name} expects a numerical value`);
    plan.stat = { ...plan.stat, [STAT_PARTS[name as keyof typeof STAT_PARTS]]: Number(part) };
  } else if (!/^(numstat|shortstat|name-only|name-status)$/.test(name)) return false;
  else if (value !== undefined) throw new GitUsageError(`option \`${name}' takes no value`);
  else if (name === 'numstat') plan.numstat = true;
  else if (name === 'shortstat') plan.shortstat = true;
  else {
    const names = name === 'name-only' ? 'only' : 'status';
    plan.twoNames = plan.twoNames || (plan.names ?? names) !== names;
    plan.names = names;
    return true;
  }
  plan.none = false;
  return true;
}

const kind = (mode: string): string => mode.slice(0, -3);

export function changesText(
  files: readonly ChangedFile[],
  plan: ChangesPlan,
  page: Page,
  z = false,
): string {
  const { quote } = page;
  const end = z ? '\0' : '\n';
  const name = (path: string): string => (z ? path : quote(path));
  if (plan.names === 'only') return files.map((file) => `${name(file.filepath)}${end}`).join('');
  if (plan.names === 'status')
    return files
      .map(({ filepath, oldMode, newMode }) => {
        const letter =
          oldMode === undefined
            ? 'A'
            : newMode === undefined
              ? 'D'
              : kind(oldMode) === kind(newMode)
                ? 'M'
                : 'T';
        return `${letter}${z ? '\0' : '\t'}${name(filepath)}${end}`;
      })
      .join('');
  return [
    plan.numstat ? numstatText(files, quote, z) : '',
    plan.stat ? statText(files, plan.stat, page) : '',
    plan.shortstat ? changedLine(files) : '',
  ].join('');
}

export async function renderDiffEntries(
  g: Git,
  entries: Awaited<ReturnType<Git['diff']>>,
  ctx: CommandContext,
): Promise<void> {
  const kind = (mode?: string) => mode?.slice(0, 3);
  const changed = entries.find((e) => !e.file && kind(e.oldMode) !== kind(e.newMode));
  if (changed) throw new NotImplementedError('git.diff.typechange', changed.filepath);
  const shorten = entries.some((e) => e.file) ? await g.shortIds() : undefined;
  const range = (start: number, n: number) =>
    n === 0 ? '0,0' : n === 1 ? String(start) : `${start},${n}`;
  for (const e of entries) {
    // Unquoted, a tab would end the name for whoever applies the patch.
    const [a, b] = ['a/', 'b/'].map((side) => quotePath(side + e.filepath, false));
    ctx.stdout.write(`diff --git ${a} ${b}\n`);
    const added = e.change === 'add';
    if (e.file && shorten) {
      const id = shorten(e.file.oid);
      const empty = shorten('0'.repeat(40));
      ctx.stdout.write(`${added ? 'new' : 'deleted'} file mode ${e.newMode ?? e.oldMode}\n`);
      ctx.stdout.write(`index ${added ? empty : id}..${added ? id : empty}\n`);
      if (!e.binary && !e.hunks.length) continue;
    }
    const from = added ? '/dev/null' : a;
    const to = e.change === 'delete' ? '/dev/null' : b;
    if (e.binary) {
      // git renders binary changes as a single marker line, never a text hunk.
      ctx.stdout.write(`Binary files ${from} and ${to} differ\n`);
      continue;
    }
    // git ends a name that has a space with a tab.
    const end = e.file && e.filepath.includes(' ') ? '\t' : '';
    ctx.stdout.write(`--- ${from}${added ? '' : end}\n+++ ${to}${added ? end : ''}\n`);
    for (const h of e.hunks) {
      if (e.file)
        ctx.stdout.write(
          `@@ -${range(h.oldStart, h.oldLines)} +${range(h.newStart, h.newLines)} @@\n`,
        );
      else ctx.stdout.write(`@@ -${h.oldStart},${h.oldLines} +${h.newStart},${h.newLines} @@\n`);
      for (const line of h.lines) ctx.stdout.write(`${line}\n`);
    }
    if (e.file?.noFinalLF) ctx.stdout.write('\\ No newline at end of file\n');
  }
}
