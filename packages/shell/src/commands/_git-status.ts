import {
  type BranchUpstream,
  configBoolean,
  directoriesOf,
  type makeGit,
  porcelainStatusLines,
  requireSupportedStatusEntries,
} from '@riftydev/git';
import { joinPath } from '@riftydev/vfs/internal';
import type { CommandContext } from '../types.ts';
import { type PathspecMapper, renderCheckoutOrFatal } from './_git-checkout.ts';
import { isNotFound } from './_git-errors.ts';
import { GitUsageError, type VerbOptions, lacking, parseOptions } from './_git-options.ts';
import { readPaths, relative } from './_git-pathspec.ts';
import { quotePath, quotesHigh } from './_git-quote.ts';
import { renameOptions } from './_git-stat.ts';
import { commandFileSystem } from './_shared.ts';

type Git = ReturnType<typeof makeGit>;

const STATUS: VerbOptions = {
  verb: 'status',
  usage: 'usage: git status [<options>] [--] [<pathspec>...]\n',
  names: {
    verbose: 'v',
    short: 's',
    branch: 'b',
    'show-stash': '',
    'ahead-behind': '',
    porcelain: '?',
    long: '',
    null: 'z',
    'untracked-files': 'u?',
    ignored: '?',
    'ignore-submodules': '?',
    column: '?',
    renames: '',
    'find-renames': 'M?',
  },
};

interface StatusPlan {
  readonly format: 'short' | 'porcelain' | 'long';
  readonly branch: boolean;
  readonly nul: boolean;
  readonly untracked?: string;
  readonly renames?: boolean;
  readonly specs: ReturnType<typeof readPaths>;
}

/** Settings already in effect (compat: git.md). */
const AS_ASKED = ['ahead-behind', 'ignore-submodules'];

function untrackedMode(value: string): string {
  const listed = configBoolean(value);
  if (listed !== undefined) return listed ? 'normal' : 'no';
  if (value === 'normal' || value === 'all') return value;
  throw new GitUsageError(`Invalid untracked files mode '${value}'`, 128);
}

function parseStatus(args: readonly string[], mapPathspec: PathspecMapper): StatusPlan {
  let format: StatusPlan['format'] | undefined;
  let branch = false;
  let nul = false;
  let untracked: string | undefined;
  let renames: boolean | undefined;
  const { options, operands } = parseOptions(STATUS, args);
  for (const { name, value } of options) {
    if (name === 'short' || name === 'long') format = name;
    else if (name === 'no-short' || name === 'no-long' || name === 'no-porcelain')
      format = undefined;
    else if (name === 'renames' || name === 'no-renames') renames = name === 'renames';
    else if (name === 'branch') branch = true;
    else if (name === 'no-branch') branch = false;
    else if (name === 'null' || name === 'no-null') nul = name === 'null';
    else if (name === 'untracked-files') untracked = untrackedMode(value ?? 'all');
    else if (name === 'no-untracked-files') untracked = undefined;
    else if (name === 'porcelain') {
      if (value === 'v2' || value === '2') throw lacking(STATUS, 'porcelain=v2');
      if (value !== undefined && value !== 'v1' && value !== '1')
        throw new GitUsageError(`unsupported porcelain version '${value}'`, 128);
      format = 'porcelain';
    } else if (!AS_ASKED.includes(name)) throw lacking(STATUS, name);
  }
  return {
    format: format ?? (nul ? 'porcelain' : 'long'),
    branch,
    nul,
    ...(renames === undefined ? {} : { renames }),
    ...(untracked === undefined ? {} : { untracked }),
    specs: readPaths('status', operands, mapPathspec),
  };
}

interface StatusRows {
  tracked: { readonly xy: string; readonly path: string; readonly oldPath?: string }[];
  /** `dir/` where nothing under it is in the index, unless every file is asked for. */
  readonly untracked: string[];
}

const CONFLICT = ['', 'DD', 'AU', 'UD', 'UA', 'DU', 'AA', 'UU'];

async function statusRows(
  g: Git,
  specs: StatusPlan['specs'],
  everyFile: boolean,
): Promise<StatusRows> {
  const files = await g.indexStages();
  const inIndex = directoriesOf(files.keys());
  const row = (path: string): string | undefined => {
    for (let at = path.indexOf('/'); at > 0; at = path.indexOf('/', at + 1)) {
      const dir = path.slice(0, at);
      if (inIndex.has(dir)) continue;
      if (specs.excludes(`${dir}/`)) return undefined;
      // A path asked for inside it: git goes in.
      if (everyFile || !specs.matches(`${dir}/`) || specs.enters(`${dir}/`)) continue;
      // git says nothing of a directory whose name the index has as a file.
      return files.has(dir) ? undefined : `${dir}/`;
    }
    return path;
  };
  const tracked: StatusRows['tracked'] = [];
  const untracked = new Set<string>();
  for (const [path, { mask, submodule }] of files)
    if (mask && specs.matches(path, submodule)) tracked.push({ xy: CONFLICT[mask]!, path });
  for (const { filepath, status } of requireSupportedStatusEntries(await g.status())) {
    if (!specs.matches(filepath) || files.get(filepath)?.mask) continue;
    for (const xy of porcelainStatusLines(status)) {
      if (xy !== '??') tracked.push({ xy, path: filepath });
      else {
        const named = row(filepath);
        if (named !== undefined) untracked.add(named);
      }
    }
  }
  const byPath = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
  return {
    tracked: tracked.sort((a, b) => byPath(a.path, b.path)),
    untracked: [...untracked].sort(byPath),
  };
}

/** Pair only the staged sides. A later edit at the destination keeps its own column. */
async function pairRenames(g: Git, rows: StatusRows, plan: StatusPlan) {
  if (plan.renames === false) return;
  const added = new Set(
    rows.tracked.filter((r) => r.xy[0] === 'A' && !UNMERGED[r.xy]).map((r) => r.path),
  );
  if (!added.size) return;
  const deleted = new Set(rows.tracked.filter((r) => r.xy === 'D ').map((r) => r.path));
  if (!deleted.size) return;
  const { limit } = await renameOptions(g, plan.renames === true ? 'force' : 'status');
  if (limit === false) return;
  // Past the limit git's status, unlike its diff, does not warn.
  const { files } = await g.stagedNames(
    undefined,
    (path) => added.has(path) || deleted.has(path),
    limit,
  );
  const from = new Map<string, string>();
  const removed = new Set<string>();
  for (const { filepath, oldPath } of files) {
    if (!oldPath) continue;
    from.set(filepath, oldPath);
    removed.add(oldPath);
  }
  rows.tracked = rows.tracked
    .filter((row) => !removed.has(row.path))
    .map((row) => {
      const oldPath = from.get(row.path);
      return oldPath ? { path: row.path, oldPath, xy: `R${row.xy[1]}` } : row;
    });
}

function absent<T>(reading: Promise<T>): Promise<T | undefined> {
  return reading.catch((error: unknown) => {
    if (isNotFound(error)) return undefined;
    throw error;
  });
}

interface Standing {
  readonly branch: string | undefined;
  readonly head: string | undefined;
  readonly upstream: BranchUpstream | undefined;
}

async function standing(g: Git): Promise<Standing> {
  const [branch, head] = await Promise.all([g.currentBranch(), absent(g.resolveRef('HEAD'))]);
  return { branch, head, upstream: branch ? await g.upstream(branch) : undefined };
}

function branchHeader({ branch, head, upstream }: Standing): string {
  if (branch === undefined) return '## HEAD (no branch)';
  let line = `## ${head === undefined ? 'No commits yet on ' : ''}${branch}`;
  if (!upstream) return line;
  const { name, gone, ahead, behind } = upstream;
  const apart = [
    ...(gone ? ['gone'] : []),
    ...(ahead > 0 ? [`ahead ${ahead}`] : []),
    ...(behind > 0 ? [`behind ${behind}`] : []),
  ];
  line += `...${name}`;
  return apart.length > 0 ? `${line} [${apart.join(', ')}]` : line;
}

function trackingLines({ name, gone, ahead, behind }: BranchUpstream): string[] {
  const commits = (n: number): string => `${n} commit${n === 1 ? '' : 's'}`;
  if (gone)
    return [
      `Your branch is based on '${name}', but the upstream is gone.`,
      '  (use "git branch --unset-upstream" to fixup)',
    ];
  if (ahead > 0 && behind > 0)
    return [
      `Your branch and '${name}' have diverged,`,
      `and have ${ahead} and ${behind} different commits each, respectively.`,
      '  (use "git pull" if you want to integrate the remote branch with yours)',
    ];
  if (ahead > 0)
    return [
      `Your branch is ahead of '${name}' by ${commits(ahead)}.`,
      '  (use "git push" to publish your local commits)',
    ];
  if (behind > 0)
    return [
      `Your branch is behind '${name}' by ${commits(behind)}, and can be fast-forwarded.`,
      '  (use "git pull" to update your local branch)',
    ];
  return [`Your branch is up to date with '${name}'.`];
}

const LABELS: Record<string, string> = {
  A: 'new file:   ',
  M: 'modified:   ',
  D: 'deleted:    ',
  R: 'renamed:    ',
};
const UNMERGED: Record<string, string> = {
  DD: 'both deleted:',
  AU: 'added by us:',
  UD: 'deleted by them:',
  UA: 'added by them:',
  DU: 'deleted by us:',
  AA: 'both added:',
  UU: 'both modified:',
};

function longStatus(
  { branch, head, upstream }: Standing,
  { tracked, untracked }: StatusRows,
  listed: boolean,
  merging: boolean,
  name: (path: string) => string,
): string {
  const lines = [
    // No reflog: git names what was checked out, rifty the commit HEAD is at.
    branch === undefined ? `HEAD detached at ${head?.slice(0, 7)}` : `On branch ${branch}`,
    ...(upstream && head !== undefined ? [...trackingLines(upstream), ''] : []),
  ];
  if (head === undefined) lines.push('', 'No commits yet', '');
  const conflicts = tracked.filter(({ xy }) => UNMERGED[xy]);
  if (merging) {
    if (conflicts.length)
      lines.push(
        'You have unmerged paths.',
        '  (fix conflicts and run "git commit")',
        '  (use "git merge --abort" to abort the merge)',
        '',
      );
    else
      lines.push(
        'All conflicts fixed but you are still merging.',
        '  (use "git commit" to conclude merge)',
        '',
      );
  }
  const section = (title: string, hints: string[], rows: string[]): void => {
    if (rows.length === 0) return;
    lines.push(title, ...hints.map((hint) => `  (use ${hint})`), ...rows.map((row) => `\t${row}`));
    lines.push('');
  };
  const side = (at: 0 | 1): string[] =>
    tracked.flatMap(({ xy, path, oldPath }) => {
      if (UNMERGED[xy]) return [];
      const label = LABELS[xy[at] as string];
      return label === undefined
        ? []
        : [label + (at === 0 && oldPath ? `${name(oldPath)} -> ` : '') + name(path)];
    });
  const [staged, unstaged] = [side(0), side(1)];
  const unstage = head === undefined ? 'git rm --cached' : 'git restore --staged';
  const hint = merging ? [] : [`"${unstage} <file>..." to unstage`];
  section('Changes to be committed:', hint, staged);
  if (conflicts.length) {
    const remove = conflicts.some(({ xy }) => xy.includes('D'));
    const both = remove && conflicts.some(({ xy }) => xy !== 'DD');
    const action = both ? 'add/rm' : remove ? 'rm' : 'add';
    section(
      'Unmerged paths:',
      [...hint, `"git ${action} <file>..."${both ? ' as appropriate' : ''} to mark resolution`],
      conflicts.map(({ xy, path }) => UNMERGED[xy]!.padEnd(17) + name(path)),
    );
  }
  const add = tracked.some(({ xy }) => !UNMERGED[xy] && xy[1] === 'D') ? 'git add/rm' : 'git add';
  section(
    'Changes not staged for commit:',
    [
      `"${add} <file>..." to update what will be committed`,
      '"git restore <file>..." to discard changes in working directory',
    ],
    unstaged,
  );
  section(
    'Untracked files:',
    ['"git add <file>..." to include in what will be committed'],
    untracked.map(name),
  );
  if (staged.length > 0 || (merging && !conflicts.length)) {
    if (!listed) lines.push('Untracked files not listed (use -u option to show untracked files)');
  } else if (unstaged.length > 0 || conflicts.length) {
    lines.push('no changes added to commit (use "git add" and/or "git commit -a")');
  } else if (untracked.length > 0) {
    lines.push('nothing added to commit but untracked files present (use "git add" to track)');
  } else if (head === undefined) {
    lines.push('nothing to commit (create/copy files and use "git add" to track)');
  } else {
    lines.push(
      listed
        ? 'nothing to commit, working tree clean'
        : 'nothing to commit (use -u to show untracked files)',
    );
  }
  return `${lines.join('\n')}\n`;
}

export async function doStatus(
  g: Git,
  args: string[],
  ctx: CommandContext,
  root: string,
  mapPathspec: PathspecMapper,
): Promise<number> {
  try {
    const plan = parseStatus(args.slice(1), mapPathspec);
    const { format, nul, specs } = plan;
    // git reads the config, and stops at a wrong word, also where `-u` is given.
    const configured = untrackedMode(
      (await g.getConfig('status.showUntrackedFiles', 'true')) ?? 'normal',
    );
    const untracked = plan.untracked ?? configured;
    const rows = await statusRows(g, specs, untracked === 'all');
    await pairRenames(g, rows, plan);
    if (untracked === 'no') rows.untracked.length = 0;
    const high = await quotesHigh(g);
    const from = format === 'porcelain' ? '.' : mapPathspec('.').replace(/\/$/, '');
    const name = (path: string): string => quotePath(relative(from, path), high);
    if (format === 'long') {
      const merging =
        commandFileSystem(ctx).statSyncOrNull(joinPath(root, '.git/MERGE_HEAD')) !== null;
      ctx.stdout.write(longStatus(await standing(g), rows, untracked !== 'no', merging, name));
      return 0;
    }
    const field = (path: string): string => {
      if (nul) return path;
      const quoted = name(path);
      return quoted.startsWith('"') || !quoted.includes(' ') ? quoted : `"${quoted}"`;
    };
    const lines = [
      ...(plan.branch ? [branchHeader(await standing(g))] : []),
      ...rows.tracked.map(({ xy, path, oldPath }) => {
        if (!oldPath) return `${xy} ${field(path)}`;
        return nul ? `${xy} ${path}\0${oldPath}` : `${xy} ${field(oldPath)} -> ${field(path)}`;
      }),
      ...rows.untracked.map((path) => `?? ${field(path)}`),
    ];
    ctx.stdout.write(lines.map((line) => line + (nul ? '\0' : '\n')).join(''));
    return 0;
  } catch (e) {
    // A corrupt repository: git's `fatal:`, not the shell's generic exit 1.
    if (isNotFound(e)) {
      ctx.stderr.write(`fatal: ${e instanceof Error ? e.message : String(e)}\n`);
      return 128;
    }
    return renderCheckoutOrFatal(e, ctx);
  }
}
