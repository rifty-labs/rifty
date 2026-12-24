import {
  type makeGit,
  pathspecMatch,
  porcelainStatusLines,
  requireSupportedStatusEntries,
} from '@riftydev/git';
import type { CommandContext } from '../types.ts';
import { type PathspecMapper, renderCheckoutError } from './_git-checkout.ts';
import { isNotFound } from './_git-errors.ts';
import { GitUsageError, type VerbOptions, lacking, parseOptions } from './_git-options.ts';
import { hasGlobMeta } from './_glob.ts';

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
  readonly specs: string[];
}

/** What rifty does anyway: it names no renames and looks into no submodule (compat: git.md). */
const AS_ASKED = ['ahead-behind', 'no-renames', 'ignore-submodules'];

/** git's reading of a yes or no in `.git/config`, undefined for another word. */
function yes(value: string): boolean | undefined {
  if (/^(true|yes|on|1)$/i.test(value)) return true;
  return /^(false|no|off|0)$/i.test(value) ? false : undefined;
}

function untrackedMode(value: string): string {
  const listed = yes(value);
  if (listed !== undefined) return listed ? 'normal' : 'no';
  if (value === 'normal' || value === 'all') return value;
  throw new GitUsageError(`Invalid untracked files mode '${value}'`, 128);
}

function parseStatus(args: readonly string[], mapPathspec: PathspecMapper): StatusPlan {
  let format: StatusPlan['format'] | undefined;
  let branch = false;
  let nul = false;
  let untracked: string | undefined;
  const { options, operands } = parseOptions(STATUS, args);
  for (const { name, value } of options) {
    if (name === 'short' || name === 'long') format = name;
    else if (name === 'no-short' || name === 'no-long' || name === 'no-porcelain')
      format = undefined;
    else if (name === 'branch') branch = true;
    else if (name === 'no-branch') branch = false;
    else if (name === 'null' || name === 'no-null') nul = name === 'null';
    else if (name === 'untracked-files') untracked = untrackedMode(value ?? 'all');
    else if (name === 'no-untracked-files') untracked = undefined;
    else if (name === 'porcelain') {
      if (value === 'v2' || value === '2') throw lacking(STATUS, name, value);
      if (value !== undefined && value !== 'v1' && value !== '1')
        throw new GitUsageError(`unsupported porcelain version '${value}'`, 128);
      format = 'porcelain';
    } else if (!AS_ASKED.includes(name)) throw lacking(STATUS, name);
  }
  const specs = operands.map((operand) => {
    if (operand.startsWith(':') || hasGlobMeta(operand)) throw lacking(STATUS, 'pathspec');
    return mapPathspec(operand);
  });
  return {
    format: format ?? (nul ? 'porcelain' : 'long'),
    branch,
    nul,
    ...(untracked === undefined ? {} : { untracked }),
    specs: specs.length > 0 ? specs : ['.'],
  };
}

const ESCAPES: Record<string, string> = {
  '\x07': '\\a',
  '\b': '\\b',
  '\t': '\\t',
  '\n': '\\n',
  '\v': '\\v',
  '\f': '\\f',
  '\r': '\\r',
  '"': '\\"',
  '\\': '\\\\',
};

/** git's `quote_c_style`; `high` escapes the bytes past ASCII too (`core.quotePath`). */
function quotePath(path: string, high: boolean): string {
  const octal = (char: string): string =>
    [...new TextEncoder().encode(char)]
      .map((byte) => `\\${byte.toString(8).padStart(3, '0')}`)
      .join('');
  let out = '';
  for (const char of path) {
    const plain = (char >= ' ' && char < '\x7f') || (char > '\x7f' && !high);
    out += ESCAPES[char] ?? (plain ? char : octal(char));
  }
  return out === path ? path : `"${out}"`;
}

/** `path` as seen from the directory `from`, both from the root of the repository. */
function relative(from: string, path: string): string {
  if (from === '.') return path;
  const [here, there] = [from.split('/'), path.split('/')];
  let same = 0;
  while (same < here.length && here[same] === there[same]) same++;
  return '../'.repeat(here.length - same) + there.slice(same).join('/') || './';
}

interface StatusRows {
  readonly tracked: { readonly xy: string; readonly path: string }[];
  /** `dir/` where nothing under it is in the index, unless every file is asked for. */
  readonly untracked: string[];
}

async function statusRows(g: Git, specs: string[], everyFile: boolean): Promise<StatusRows> {
  const inIndex = new Set<string>();
  // `listFiles` has the submodules too.
  const files = new Set(everyFile ? [] : await g.listFiles());
  for (const file of files) {
    for (let at = file.lastIndexOf('/'); at > 0; at = file.lastIndexOf('/', at - 1))
      inIndex.add(file.slice(0, at));
  }
  const row = (path: string): string | undefined => {
    if (everyFile) return path;
    for (let at = path.indexOf('/'); at > 0; at = path.indexOf('/', at + 1)) {
      const dir = path.slice(0, at);
      const asked = specs.some((spec) => pathspecMatch(dir, spec));
      // A path asked for inside it: git goes in.
      if (inIndex.has(dir) || !asked || specs.some((spec) => spec.startsWith(`${dir}/`))) continue;
      // git says nothing of a directory whose name the index has as a file.
      return files.has(dir) ? undefined : `${dir}/`;
    }
    return path;
  };
  const tracked: StatusRows['tracked'] = [];
  const untracked = new Set<string>();
  for (const { filepath, status } of requireSupportedStatusEntries(await g.status())) {
    if (!specs.some((spec) => pathspecMatch(filepath, spec))) continue;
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

interface Upstream {
  readonly name: string;
  readonly gone: boolean;
  readonly ahead: number;
  readonly behind: number;
}

/** What the branch follows. TODO(backlog: shell/git-status-other-forms) */
async function upstreamOf(g: Git, branch: string, head: string | undefined) {
  const [remote, merge] = await Promise.all([
    g.getConfig(`branch.${branch}.remote`),
    g.getConfig(`branch.${branch}.merge`),
  ]);
  if (!remote || !merge) return undefined;
  const short = merge.replace(/^refs\/heads\//, '');
  const name = remote === '.' ? short : `${remote}/${short}`;
  const there = await absent(g.resolveRef(remote === '.' ? merge : `refs/remotes/${name}`));
  const gone = there === undefined || head === undefined;
  const upstream: Upstream = { name, gone, ahead: 0, behind: 0 };
  if (gone || there === head) return upstream;
  const oids = async (ref: string) => new Set((await g.log({ ref })).map(({ oid }) => oid));
  const [ours, theirs] = await Promise.all([oids(head), oids(there)]);
  const only = (of: Set<string>, other: Set<string>) =>
    [...of].filter((oid) => !other.has(oid)).length;
  return { ...upstream, ahead: only(ours, theirs), behind: only(theirs, ours) };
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
  readonly upstream: Upstream | undefined;
}

async function standing(g: Git): Promise<Standing> {
  const [branch, head] = await Promise.all([g.currentBranch(), absent(g.resolveRef('HEAD'))]);
  return { branch, head, upstream: branch ? await upstreamOf(g, branch, head) : undefined };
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

function trackingLines({ name, gone, ahead, behind }: Upstream): string[] {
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

const LABELS: Record<string, string> = { A: 'new file:   ', M: 'modified:   ', D: 'deleted:    ' };

function longStatus(
  { branch, head, upstream }: Standing,
  { tracked, untracked }: StatusRows,
  listed: boolean,
  name: (path: string) => string,
): string {
  const lines = [
    // No reflog: git names what was checked out, rifty the commit HEAD is at.
    branch === undefined ? `HEAD detached at ${head?.slice(0, 7)}` : `On branch ${branch}`,
    ...(upstream && head !== undefined ? [...trackingLines(upstream), ''] : []),
  ];
  if (head === undefined) lines.push('', 'No commits yet', '');
  const section = (title: string, hints: string[], rows: string[]): void => {
    if (rows.length === 0) return;
    lines.push(title, ...hints.map((hint) => `  (use ${hint})`), ...rows.map((row) => `\t${row}`));
    lines.push('');
  };
  const side = (at: 0 | 1): string[] =>
    tracked.flatMap(({ xy, path }) => {
      const label = LABELS[xy[at] as string];
      return label === undefined ? [] : [label + name(path)];
    });
  const [staged, unstaged] = [side(0), side(1)];
  const unstage = head === undefined ? 'git rm --cached' : 'git restore --staged';
  section('Changes to be committed:', [`"${unstage} <file>..." to unstage`], staged);
  const add = tracked.some(({ xy }) => xy[1] === 'D') ? 'git add/rm' : 'git add';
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
  if (staged.length > 0) {
    if (!listed) lines.push('Untracked files not listed (use -u option to show untracked files)');
  } else if (unstaged.length > 0) {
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
  mapPathspec: PathspecMapper,
): Promise<number> {
  try {
    const plan = parseStatus(args.slice(1), mapPathspec);
    const { format, nul, specs } = plan;
    // git reads the config, and stops at a wrong word, also where `-u` is given.
    const configured = untrackedMode((await g.getConfig('status.showUntrackedFiles')) ?? 'normal');
    const untracked = plan.untracked ?? configured;
    const rows = await statusRows(g, specs, untracked === 'all');
    if (untracked === 'no') rows.untracked.length = 0;
    const high = yes((await g.getConfig('core.quotePath')) ?? 'true') !== false;
    const from = format === 'porcelain' ? '.' : mapPathspec('.');
    const name = (path: string): string => quotePath(relative(from, path), high);
    if (format === 'long') {
      ctx.stdout.write(longStatus(await standing(g), rows, untracked !== 'no', name));
      return 0;
    }
    const field = (path: string): string => {
      if (nul) return path;
      const quoted = name(path);
      return quoted.startsWith('"') || !quoted.includes(' ') ? quoted : `"${quoted}"`;
    };
    const lines = [
      ...(plan.branch ? [branchHeader(await standing(g))] : []),
      ...rows.tracked.map(({ xy, path }) => `${xy} ${field(path)}`),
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
    return renderCheckoutError(e, ctx);
  }
}
