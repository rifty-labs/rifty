import {
  PushRefusal,
  PushStopped,
  type PushTarget,
  type PushedRef,
  type makeGit,
} from '@riftydev/git';
import { NotImplementedError } from '@riftydev/io';
import { repositoryTurn } from '../repository-lock.ts';
import type { CommandContext } from '../types.ts';
import { renderCheckoutError } from './_git-checkout.ts';
import { warnSkippedHooks } from './_git-hooks.ts';
import { GitUsageError, type VerbOptions, lacking, parseOptions } from './_git-options.ts';
import { commandFileSystem } from './_shared.ts';

type Git = ReturnType<typeof makeGit>;

const PUSH: VerbOptions = {
  verb: 'push',
  usage: 'usage: git push [<options>] [<repository> [<refspec>...]]\n',
  names: {
    verbose: 'v',
    quiet: 'q',
    repo: '=',
    all: '',
    branches: '',
    mirror: '',
    delete: 'd',
    tags: '',
    'dry-run': 'n',
    porcelain: '',
    force: 'f',
    'force-with-lease': '?',
    'force-if-includes': '',
    'recurse-submodules': '=',
    thin: '',
    'receive-pack': '=',
    exec: '=',
    'set-upstream': 'u',
    progress: '',
    prune: '',
    'no-verify': '',
    verify: '',
    'follow-tags': '',
    signed: '?',
    atomic: '',
    'push-option': 'o=',
    ipv4: '4',
    ipv6: '6',
  },
};

const SWITCHES = [
  'verbose',
  'quiet',
  'delete',
  'tags',
  'follow-tags',
  'dry-run',
  'porcelain',
  'force',
  'set-upstream',
  'verify',
  // Nothing is drawn here with it or without.
  'progress',
] as const;
type Switch = (typeof SWITCHES)[number];
const isSwitch = (name: string): name is Switch => (SWITCHES as readonly string[]).includes(name);

interface PushPlan {
  readonly on: Readonly<Partial<Record<Switch, boolean>>>;
  readonly repository?: string;
  readonly specs: readonly string[];
}

function parsePush(args: readonly string[]): PushPlan {
  const { options, operands } = parseOptions(PUSH, args.slice(1));
  const on: Partial<Record<Switch, boolean>> = {};
  for (const { name } of options) {
    const bare = name.replace(/^no-/, '');
    if (!isSwitch(bare)) throw lacking(PUSH, name);
    on[bare] = bare === name;
  }
  const [repository, ...named] = operands;
  const specs: string[] = [];
  for (let i = 0; i < named.length; i++) {
    const spec = named[i] as string;
    if (spec === 'tag' && named[i + 1] !== undefined) {
      const tag = `refs/tags/${named[++i]}`;
      // Both sides: the configuration has no say for it.
      specs.push(on.delete ? `:${tag}` : `${tag}:${tag}`);
    } else if (!on.delete) specs.push(spec);
    else if (spec === '' || spec.includes(':'))
      throw new GitUsageError('--delete only accepts plain target ref names', 128);
    else specs.push(`:${spec}`);
  }
  if (on.delete && on.tags)
    throw new GitUsageError("options '--delete' and '--tags' cannot be used together", 128);
  if (on.delete && specs.length === 0)
    throw new GitUsageError("--delete doesn't make sense without any refs", 128);
  return { on, specs, ...(repository === undefined ? {} : { repository }) };
}

const FAST_FORWARDS = "See the 'Note about fast-forwards' in 'git push --help' for details.";
const ADVICE: readonly [is: (ref: PushedRef, head?: string) => boolean, text: string][] = [
  [
    ({ reason, dst }, head) => reason === 'non-fast-forward' && dst === head,
    `Updates were rejected because the tip of your current branch is behind\nits remote counterpart. If you want to integrate the remote changes,\nuse 'git pull' before pushing again.\n${FAST_FORWARDS}`,
  ],
  [
    ({ reason }) => reason === 'non-fast-forward',
    `Updates were rejected because a pushed branch tip is behind its remote\ncounterpart. If you want to integrate the remote changes, use 'git pull'\nbefore pushing again.\n${FAST_FORWARDS}`,
  ],
  [
    ({ reason }) => reason === 'already exists',
    'Updates were rejected because the tag already exists in the remote.',
  ],
  [
    ({ reason }) => reason === 'fetch first',
    `Updates were rejected because the remote contains work that you do not\nhave locally. This is usually caused by another repository pushing to\nthe same ref. If you want to integrate the remote changes, use\n'git pull' before pushing again.\n${FAST_FORWARDS}`,
  ],
];

const FLAGS: Record<PushedRef['status'], string> = {
  'up-to-date': '=',
  new: '*',
  'fast-forward': ' ',
  forced: '+',
  deleted: '-',
  rejected: '!',
  'remote rejected': '!',
};

function rowOf({ src, dst, oid = '', old = '', status, reason }: PushedRef, porcelain: boolean) {
  const kind = /^refs\/(head|tag)s\//.exec(dst)?.[1];
  const range = (dots: string): string => `${old.slice(0, 7)}${dots}${oid.slice(0, 7)}`;
  const summary = {
    'up-to-date': '[up to date]',
    new: kind === 'head' ? '[new branch]' : kind === 'tag' ? '[new tag]' : '[new reference]',
    'fast-forward': range('..'),
    forced: range('...'),
    deleted: '[deleted]',
    rejected: '[rejected]',
    'remote rejected': '[remote rejected]',
  }[status];
  const why = status === 'forced' ? 'forced update' : reason;
  const tail = why === undefined ? '' : ` (${why})`;
  if (porcelain) return `${FLAGS[status]}\t${src ?? ''}:${dst}\t${summary}${tail}\n`;
  const short = (ref: string): string => ref.replace(/^refs\/(heads|tags|remotes)\//, '');
  const names = src === undefined ? short(dst) : `${short(src)} -> ${short(dst)}`;
  return ` ${FLAGS[status]} ${summary.padEnd(17)} ${names}${tail}\n`;
}

/** The address as git prints it: no name or password. */
const shown = (url: string): string => url.replace(/^(\w+:\/\/)[^/@]*@/, '$1');

async function push(g: Git, plan: PushPlan, ctx: CommandContext, root: string): Promise<number> {
  const { on } = plan;
  const branch = await g.currentBranch();
  const { specs, repository } = plan;
  const to = await g.pushTarget({
    specs,
    ...(repository === undefined ? {} : { repository }),
    ...(on.tags ? { tags: true } : {}),
    ...(on['follow-tags'] === undefined ? {} : { followTags: on['follow-tags'] }),
  });
  const follows = on['set-upstream'] || to.setUpstream;
  // Written as it is by isomorphic-git, a quote makes the config unreadable to git.
  if (follows && [branch, ...to.specs].some((name) => name?.includes('"')))
    throw new NotImplementedError('git.config.quote', 'upstream of a branch with a quote');
  const url = shown(to.url);
  if (on.verbose) ctx.stderr.write(`Pushing to ${url}\n`);
  let refs: PushedRef[];
  let stopped: PushStopped | undefined;
  try {
    refs = await g.push({
      ...to,
      ...(on.force ? { force: true } : {}),
      ...(on['dry-run'] ? { dryRun: true } : {}),
      onMessage: (line) => {
        const text = line.trimEnd();
        ctx.stderr.write(`remote: ${text === '' ? '' : `${text}        `}\n`);
      },
    });
  } catch (error) {
    if (error instanceof PushStopped) {
      stopped = error;
      refs = error.refs;
    } else {
      if (!(error instanceof PushRefusal) || error.fatal) throw error;
      ctx.stderr.write(`error: ${error.message}\nerror: failed to push some refs to '${url}'\n`);
      return 1;
    }
  }

  const row = ctx[on.porcelain ? 'stdout' : 'stderr'];
  const refused = refs.filter(({ status }) => FLAGS[status] === '!');
  const same = refs.filter(({ status }) => status === 'up-to-date');
  const moved = refs.filter((ref) => !refused.includes(ref) && !same.includes(ref));
  const rows = [...(on.verbose || on.porcelain ? same : []), ...moved, ...refused];
  if (rows.length > 0 && !(on.quiet && refused.length === 0 && !stopped)) {
    row.write(`To ${url}\n`);
    for (const ref of rows) row.write(rowOf(ref, on.porcelain ?? false));
  }
  const arrived = refs.filter((ref) => !refused.includes(ref));
  if (follows) await follow(g, arrived, to, plan, ctx, root);
  if (on.verbose && !on['dry-run'] && to.remote !== undefined)
    for (const { dst } of arrived)
      if (dst.startsWith('refs/heads/'))
        ctx.stderr.write(
          `updating local tracking ref 'refs/remotes/${to.remote}/${dst.slice('refs/heads/'.length)}'\n`,
        );
  if (stopped) throw stopped.cause;
  if (on.porcelain) ctx.stdout.write('Done\n');
  else if (!on.quiet && refused.length === 0 && moved.length === 0)
    ctx.stderr.write('Everything up-to-date\n');
  if (moved.length > 0 && !on['dry-run'] && on.verify !== false)
    await warnSkippedHooks('push', g, root, ctx);
  if (refused.length === 0) return 0;
  ctx.stderr.write(`error: failed to push some refs to '${url}'\n`);
  const head = branch === undefined ? undefined : `refs/heads/${branch}`;
  // For what was not sent; the server says its own.
  const kept = refused.filter(({ status }) => status === 'rejected');
  const [, advice = ''] = ADVICE.find(([is]) => kept.some((ref) => is(ref, head))) ?? [];
  if (advice !== '')
    ctx.stderr.write(
      advice
        .split('\n')
        .map((line) => `hint: ${line}\n`)
        .join(''),
    );
  return 1;
}

/** `-u`: each branch that arrived follows where it went. */
async function follow(
  g: Git,
  refs: readonly PushedRef[],
  { remote, url }: PushTarget,
  { on }: PushPlan,
  ctx: CommandContext,
  root: string,
): Promise<void> {
  const here = await g.currentBranch();
  for (const { src, dst } of refs) {
    const local = src === 'HEAD' ? here : /^refs\/heads\/(.*)$/.exec(src ?? '')?.[1];
    const there = /^refs\/heads\/(.*)$/.exec(dst)?.[1];
    if (local === undefined || there === undefined) continue;
    const from = remote ?? url;
    if (on['dry-run']) {
      ctx.stdout.write(`Would set upstream of '${local}' to '${there}' of '${from}'\n`);
      continue;
    }
    const write = async (): Promise<void> => {
      await g.setConfig(`branch.${local}.remote`, from);
      await g.setConfig(`branch.${local}.merge`, dst);
    };
    await repositoryTurn({ fileSystem: commandFileSystem(ctx), root }, write, ctx.signal);
    if (!on.quiet)
      ctx.stdout.write(
        `branch '${local}' set up to track '${remote === undefined ? dst : `${remote}/${there}`}'.\n`,
      );
  }
}

export async function doPush(
  g: Git,
  args: readonly string[],
  ctx: CommandContext,
  root: string,
): Promise<number> {
  try {
    return await push(g, parsePush(args), ctx, root);
  } catch (raw) {
    const error = raw instanceof PushRefusal ? new GitUsageError(`${raw.message}\n`, 128) : raw;
    try {
      return renderCheckoutError(error, ctx);
    } catch (network) {
      ctx.stderr.write(`${network instanceof Error ? network.message : String(network)}\n`);
      return 128;
    }
  }
}
