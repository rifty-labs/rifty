/** `git branch`: list, make, rename and delete branches, with git's text and exit codes. */
import {
  type BranchEntry,
  BranchRefusal,
  type BranchResult,
  MissingUpstreamError,
  NotCommitError,
  type makeGit,
} from '@riftydev/git';
import { NotImplementedError } from '@riftydev/io';
import type { CommandContext } from '../types.ts';
import { renderCheckoutOrFatal } from './_git-checkout.ts';
import { throwIfStorageFailure } from './_git-errors.ts';
import { refFormat } from './_git-ref-format.ts';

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
  track: 't',
  // What rifty does anyway.
  'no-color': '',
  'no-column': '',
  'sort=refname': '',
};

/** Options that take a value: `--name=<value>`, or the next word. */
const VALUES = ['contains', 'format', 'set-upstream-to'] as const;
type Values = Partial<Record<(typeof VALUES)[number], string[]>>;

/** git's words for options it cannot use, before it does anything: exit 129. */
class OptionError extends Error {}

interface Plan {
  op: 'list' | 'create' | 'delete' | 'move' | 'current' | 'follow';
  has(flag: string): boolean;
  values: Values;
  /** The last of `-a` and `-r`. */
  kind?: string;
  verbose: number;
  names: string[];
}

function parseBranch(args: readonly string[]): Plan {
  const names: string[] = [];
  const values: Values = {};
  let flags = '';
  const rest = args.slice(1);
  const take = (name: (typeof VALUES)[number], value = rest.shift(), called?: string) => {
    if (value !== undefined) values[name] = [...(values[name] ?? []), value];
    else if (name === 'contains') values[name] = [...(values[name] ?? []), 'HEAD'];
    else throw new OptionError(`${called ?? `option \`${name}'`} requires a value`);
  };
  const track = (value: string) => {
    if (value === 'direct' || value === 'inherit') {
      throw new NotImplementedError(`git.branch.track=${value}`);
    }
    throw new OptionError('option `--track\' expects "direct" or "inherit"');
  };
  for (let arg = rest.shift(); arg !== undefined; arg = rest.shift()) {
    if (!arg.startsWith('-') || arg === '-') names.push(arg);
    else if (arg === '--') names.push(...rest.splice(0));
    else if (arg.startsWith('--')) {
      const at = `${arg}=`.indexOf('=');
      const valued = VALUES.find((known) => known === arg.slice(2, at));
      const flag = FLAGS[arg.slice(2)];
      if (valued) take(valued, at < arg.length ? arg.slice(at + 1) : undefined);
      else if (arg.startsWith('--track=')) track(arg.slice(at + 1));
      else if (flag === undefined) throw new NotImplementedError(`git.branch.${arg.slice(2)}`);
      else flags += flag;
    } else {
      // What follows `t` or `u` is its value.
      const at = `${arg}u`.search(/[tu]/);
      const [letters, value] = [arg.slice(1, at), arg.slice(at + 1)];
      const unknown = /[^adDflmMqrv]/.exec(letters)?.[0];
      if (unknown !== undefined) throw new NotImplementedError(`git.branch.${unknown}`);
      flags += letters;
      if (arg[at] === 'u') take('set-upstream-to', value || undefined, "switch `u'");
      else if (value) track(value);
      else if (arg[at] === 't') flags += 't';
    }
  }
  const has = (flag: string) => flags.includes(flag);
  const ops: Plan['op'][] = [];
  if (/d/i.test(flags)) ops.push('delete');
  if (/m/i.test(flags)) ops.push('move');
  if (has('l') || values.contains) ops.push('list');
  if (has('s')) ops.push('current');
  if (values['set-upstream-to']) ops.push('follow');
  if (ops.length > 1) throw new NotImplementedError('git.branch.args', ops.join(' with '));
  const op = ops[0] ?? (names.length > 0 ? 'create' : 'list');
  const kind = flags.match(/[ar]/g)?.at(-1);
  if (op === 'create' && kind !== undefined) {
    throw new Error(
      "the -a, and -r, options to 'git branch' do not take a branch name.\nDid you mean to use: -a|-r --list <pattern>?",
    );
  }
  return { op, has, values, kind, names, verbose: flags.split('v').length - 1 };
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
    if (plan.op === 'follow') {
      if (names.length > 1) throw new Error('too many arguments to set new upstream');
      const upstream = plan.values['set-upstream-to']?.at(-1) as string;
      say(await g.branch({ op: 'follow', name: names[0], upstream }), plan, ctx);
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
    const [force, track] = [has('f'), has('t')];
    say(await g.branch({ op: 'create', name, start, force, track }), plan, ctx);
    return 0;
  } catch (e) {
    if (e instanceof OptionError) {
      ctx.stderr.write(`error: ${e.message}\n`);
      return 129;
    }
    if (e instanceof MissingUpstreamError) {
      ctx.stderr.write(`fatal: ${e.message}\n${UPSTREAM_HINT}`);
      return 128;
    }
    const why = e instanceof Error ? e.cause : undefined;
    if (why instanceof BranchRefusal || why instanceof NotCommitError) {
      ctx.stderr.write(`error: ${why.message}\n`);
    }
    return renderCheckoutOrFatal(e, ctx);
  }
}

const UPSTREAM_HINT = `hint:
hint: If you are planning on basing your work on an upstream
hint: branch that already exists at the remote, you may need to
hint: run "git fetch" to retrieve it.
hint:
hint: If you are planning to push out a new local branch that
hint: will track its remote counterpart, you may want to use
hint: "git push -u" to set the upstream config as you push.
hint: Disable this message with "git config set advice.setUpstreamFailure false"
`;

/** What a branch follows now. */
function say({ name, upstream, ownUpstream }: BranchResult, { has }: Plan, ctx: CommandContext) {
  if (ownUpstream) {
    ctx.stderr.write(`warning: not setting branch '${name}' as its own upstream\n`);
  } else if (upstream !== undefined && !has('q')) {
    ctx.stdout.write(`branch '${name}' set up to track '${upstream}'.\n`);
  }
}

/** The commits of `--contains`: a name git cannot take for one is an error of the option. */
async function commitsOf(g: Git, names: readonly string[]): Promise<string[]> {
  const commits: string[] = [];
  for (const name of names) {
    commits.push(
      await g
        .resolveRevision(name.replace(/^@(?=$|[~^])/, 'HEAD'), true)
        .catch((error: unknown) => {
          if (error instanceof NotImplementedError) throw error;
          throwIfStorageFailure(error);
          const why = error instanceof NotCommitError ? `${error.message}\nerror: ` : '';
          const known = why || /^[0-9a-f]{40}$/i.test(name);
          throw new OptionError(
            `${why}${known ? 'no such commit' : 'malformed object name'} ${name}`,
          );
        }),
    );
  }
  return commits;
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

async function list(g: Git, plan: Plan, ctx: CommandContext): Promise<number> {
  const { names, kind, values } = plan;
  const format = values.format?.at(-1);
  const lineOf = format === undefined ? undefined : refFormat(format, 'git.branch.format');
  const verbose = lineOf ? 0 : plan.verbose;
  const remote = kind !== undefined;
  const local = kind !== 'r';
  const all = await g.branches({
    local,
    remote,
    verbose: verbose > 0,
    follows: format?.replaceAll('%%', '').includes('%(upstream'),
    contains: values.contains && (await commitsOf(g, values.contains)),
  });
  const patterns = names.map(patternOf);
  // A detached HEAD is `HEAD` to a pattern.
  const nameOf = ({ kind, name }: BranchEntry) => (kind === 'detached' ? 'HEAD' : name);
  const shown = all.filter(
    (entry) => patterns.length === 0 || patterns.some((p) => p.test(nameOf(entry))),
  );
  if (lineOf) {
    for (const entry of shown) ctx.stdout.write(`${lineOf(entry)}\n`);
    return 0;
  }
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

/** A pattern of `--list`: here `*` takes `/` too. */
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
