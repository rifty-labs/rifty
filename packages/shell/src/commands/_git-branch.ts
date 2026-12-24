/** `git branch`: list, make, rename and delete branches, with git's text and exit codes. */
import { type BranchEntry, BranchRefusal, NotCommitError, type makeGit } from '@riftydev/git';
import { NotImplementedError } from '@riftydev/io';
import type { CommandContext } from '../types.ts';
import { renderCheckoutOrFatal } from './_git-checkout.ts';

type Git = ReturnType<typeof makeGit>;

const FLAGS: Record<string, string> = {
  all: 'a',
  delete: 'd',
  force: 'f',
  list: 'l',
  move: 'm',
  quiet: 'q',
  // As git's own hint has it.
  remote: 'r',
  remotes: 'r',
  verbose: 'v',
  'show-current': 's',
  // What rifty does anyway.
  'no-color': '',
  'no-column': '',
  'sort=refname': '',
};

interface Plan {
  op: 'list' | 'create' | 'delete' | 'move' | 'current';
  has(flag: string): boolean;
  /** The last of `-a` and `-r`. */
  kind?: string;
  verbose: number;
  names: string[];
}

function parseBranch(args: readonly string[]): Plan {
  const names: string[] = [];
  let flags = '';
  let ended = false;
  for (const arg of args.slice(1)) {
    if (ended || !arg.startsWith('-') || arg === '-') names.push(arg);
    else if (arg === '--') ended = true;
    else if (arg.startsWith('--')) {
      const flag = FLAGS[arg.slice(2)];
      if (flag === undefined) throw new NotImplementedError(`git.branch.${arg.slice(2)}`);
      flags += flag;
    } else {
      const unknown = /[^adDflmMqrv]/.exec(arg.slice(1))?.[0];
      if (unknown !== undefined) throw new NotImplementedError(`git.branch.${unknown}`);
      flags += arg.slice(1);
    }
  }
  const has = (flag: string) => flags.includes(flag);
  const ops: Plan['op'][] = [];
  if (/d/i.test(flags)) ops.push('delete');
  if (/m/i.test(flags)) ops.push('move');
  if (has('l')) ops.push('list');
  if (has('s')) ops.push('current');
  if (ops.length > 1) throw new NotImplementedError('git.branch.args', ops.join(' with '));
  const op = ops[0] ?? (names.length > 0 ? 'create' : 'list');
  const kind = flags.match(/[ar]/g)?.at(-1);
  if (op === 'create' && kind !== undefined) {
    throw new Error(
      "the -a, and -r, options to 'git branch' do not take a branch name.\nDid you mean to use: -a|-r --list <pattern>?",
    );
  }
  return { op, has, kind, names, verbose: flags.split('v').length - 1 };
}

/** False only for a line that lists or is refused as it stands. */
export function branchMayWrite(args: readonly string[]): boolean {
  try {
    return !['list', 'current'].includes(parseBranch(args).op);
  } catch {
    return false;
  }
}

export async function doBranch(g: Git, args: string[], ctx: CommandContext): Promise<number> {
  try {
    const plan = parseBranch(args);
    const { names, has } = plan;
    if (plan.op === 'list') return await list(g, plan, ctx);
    if (plan.op === 'delete') return await remove(g, plan, ctx);
    if (plan.op === 'current') {
      const current = await g.currentBranch();
      if (current) ctx.stdout.write(`${current}\n`);
      return 0;
    }
    if (names.length > 2) {
      if (plan.op === 'move') throw new Error('too many arguments for a rename operation');
      throw new NotImplementedError('git.branch.args');
    }
    if (plan.op === 'move') {
      if (names.length === 0) throw new Error('branch name required');
      const force = has('M') || has('f');
      await g.branch({ op: 'rename', to: names.at(-1) as string, from: names.at(-2), force });
      return 0;
    }
    const [name, start] = names as [string, string?];
    const { upstream } = await g.branch({ op: 'create', name, start, force: has('f') });
    if (upstream !== undefined && !has('q')) {
      ctx.stdout.write(`branch '${name}' set up to track '${upstream}'.\n`);
    }
    return 0;
  } catch (e) {
    const why = e instanceof Error ? e.cause : undefined;
    if (why instanceof BranchRefusal || why instanceof NotCommitError) {
      ctx.stderr.write(`error: ${why.message}\n`);
    }
    return renderCheckoutOrFatal(e, ctx);
  }
}

/** A name that stays does not keep the others. */
async function remove(g: Git, { names, has, kind }: Plan, ctx: CommandContext): Promise<number> {
  if (kind === 'a') throw new Error('cannot use -a with -d');
  if (names.length === 0) throw new Error('branch name required');
  // git then deletes none of them.
  if (new Set(names).size < names.length) throw new NotImplementedError('git.branch.args');
  const remote = kind === 'r';
  const force = has('D') || has('f');
  const { deletions = [] } = await g.branch({ op: 'delete', names, remote, force });
  for (const { name, deleted = '', refusal, warnings } of deletions) {
    for (const warning of warnings) ctx.stderr.write(`warning: ${warning}\n`);
    if (refusal) {
      ctx.stderr.write(`error: ${refusal.message}\n`);
      if (!refusal.unmerged) continue;
      ctx.stderr.write(
        `hint: If you are sure you want to delete it, run 'git branch -D ${name}'\nhint: Disable this message with "git config set advice.forceDeleteBranch false"\n`,
      );
    } else if (!has('q')) {
      const was = /^[0-9a-f]{40}$/.test(deleted) ? deleted.slice(0, 7) : deleted;
      const what = remote ? 'remote-tracking branch' : 'branch';
      ctx.stdout.write(`Deleted ${what} ${name} (was ${was}).\n`);
    }
  }
  return deletions.some(({ refusal }) => refusal) ? 1 : 0;
}

async function list(g: Git, { names, kind, verbose }: Plan, ctx: CommandContext): Promise<number> {
  const remote = kind !== undefined;
  const local = kind !== 'r';
  const all = await g.branches({ local, remote, verbose: verbose > 0 });
  const patterns = names.map(patternOf);
  // A detached HEAD is `HEAD` to a pattern.
  const nameOf = ({ kind, name }: BranchEntry) => (kind === 'detached' ? 'HEAD' : name);
  const shown = all.filter(
    (entry) => patterns.length === 0 || patterns.some((p) => p.test(nameOf(entry))),
  );
  const labelOf = ({ kind, name }: BranchEntry) =>
    kind === 'remote' && local ? `remotes/${name}` : name;
  const width = verbose > 0 ? Math.max(0, ...shown.map((e) => [...labelOf(e)].length)) : 0;
  for (const entry of shown) {
    const label = labelOf(entry);
    const pad = ' '.repeat(Math.max(0, width - [...label].length));
    const short = entry.target?.replace(/^refs\/(heads|remotes)\//, '');
    let line = `${entry.current ? '*' : ' '} ${label}`;
    if (short !== undefined) line += `${pad} -> ${short}`;
    else if (verbose > 0) {
      line += `${pad} ${entry.oid.slice(0, 7)} ${standing(entry, verbose > 1)}${entry.subject}`;
    }
    ctx.stdout.write(`${line}\n`);
  }
  return 0;
}

/** `[origin/main: ahead 1, behind 2] `; `-v` alone leaves the name out. */
function standing({ upstream }: BranchEntry, named: boolean): string {
  if (!upstream) return '';
  const { name, gone, ahead, behind } = upstream;
  const parts = gone ? ['gone'] : [];
  if (ahead > 0) parts.push(`ahead ${ahead}`);
  if (behind > 0) parts.push(`behind ${behind}`);
  const inner = [named ? name : '', parts.join(', ')].filter(Boolean).join(': ');
  return inner && `[${inner}] `;
}

/** git's `wildmatch` with no path rule: `*` takes `/` too. */
function patternOf(pattern: string): RegExp {
  const source = pattern.replace(
    /\\(.)|\[([!^]?)(\]?[^\]]*)\]|[\s\S]/g,
    (char, quoted?: string, not?: string, set?: string) => {
      if (set !== undefined) return `[${not ? '^' : ''}${set.replace(/[\\\]^[]/g, '\\$&')}]`;
      if (char === '*') return '[^]*';
      if (char === '?') return '[^]';
      return (quoted ?? char).replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
    },
  );
  try {
    if (!/\[[^\]]*(\[:|\\)/.test(pattern)) return new RegExp(`^${source}$`, 'u');
  } catch {}
  throw new NotImplementedError('git.branch.pattern', pattern);
}
