import {
  AuthenticationFailedError,
  CheckedOutBranchError,
  type FastForward,
  FetchRejectedError,
  MergeRefusedError,
  MergeStoppedError,
  PullTargetError,
  type Rebase,
} from '@riftydev/git';
import type { CommandContext } from '../types.ts';
import { renderRefusals } from './_git-checkout.ts';

/** How a `merge` or a `pull` may end, as its flags have it; the last one counts. */
export interface MergeFlags {
  fastForward?: FastForward;
  rebase?: Rebase;
}
const FAST_FORWARD: Readonly<Record<string, FastForward>> = {
  '--ff': 'allow',
  '--no-ff': 'never',
  '--ff-only': 'only',
};
const REBASE: Readonly<Record<string, Rebase>> = {
  '--rebase': true,
  '-r': true,
  '--rebase=true': true,
  '--rebase=merges': 'merges',
  '--rebase=interactive': 'interactive',
  '--rebase=false': false,
  '--no-rebase': false,
};

/** Whether `flag` is one of them; it goes into `flags`. */
export function takeMergeFlag(verb: 'merge' | 'pull', flag: string, flags: MergeFlags): boolean {
  if (Object.hasOwn(FAST_FORWARD, flag)) flags.fastForward = FAST_FORWARD[flag];
  else if (verb === 'pull' && Object.hasOwn(REBASE, flag)) flags.rebase = REBASE[flag];
  else return false;
  return true;
}

/** git's advice, of the commands rifty has. */
const HINTS: Partial<Record<MergeStoppedError['reason'], string>> = {
  diverged: `You have divergent branches and need to specify how to reconcile them.
You can do so by running one of the following commands sometime before
your next pull:

  git config pull.rebase false  # merge
  git config pull.ff only       # fast-forward only

You can also pass --no-rebase or --ff-only on the command line to override
the configured default per invocation.`,
  'no-fast-forward': `Diverging branches can't be fast-forwarded;
the same command with --no-ff merges them (a pull: with --no-rebase --no-ff).`,
};

export const warnTo =
  ({ stderr }: CommandContext) =>
  (lines: string) =>
    stderr.write(`${lines.replace(/^/gm, 'warning: ')}\n`);

/** What git says when `merge`, `cherry-pick` or `pull` stops, and its exit code. */
export function renderMergeError(e: unknown, ctx: CommandContext, lead = 'fatal: '): number {
  if (e instanceof PullTargetError) {
    ctx.stderr.write(e.message);
    return 1;
  }
  if (e instanceof MergeStoppedError) {
    const say = (kind: string, text: string) =>
      ctx.stderr.write(`${text.replace(/^/gm, `${kind}: `).replace(/ +$/gm, '')}\n`);
    const hint = HINTS[e.reason];
    if (hint !== undefined) say('hint', hint);
    if (e.reason === 'empty') {
      ctx.stderr.write(`${e.message}\nNothing was committed, and no cherry-pick is in progress.\n`);
      return 1;
    }
    say(e.reason === 'unclean' ? 'error' : 'fatal', e.message);
    return 128;
  }
  if (!(e instanceof MergeRefusedError)) {
    ctx.stderr.write(`${lead}${e instanceof Error ? e.message : String(e)}\n`);
    return 128;
  }
  const pick = e.verb === 'cherry-pick';
  if (e.cause) renderRefusals(e.cause, ctx, 'merge');
  else if (pick) {
    ctx.stderr.write('error: your local changes would be overwritten by cherry-pick.\n');
    ctx.stderr.write('hint: commit your changes or stash them to proceed.\n');
  } else {
    ctx.stderr.write(
      `error: Your local changes to the following files would be overwritten by merge:\n  ${e.staged.join(' ')}\n`,
    );
  }
  if (pick) ctx.stderr.write('fatal: cherry-pick failed\n');
  else if (!e.fastForward) ctx.stderr.write('Merge with strategy ort failed.\n');
  return pick ? 128 : e.fastForward ? 1 : 2;
}

/** What a command that asked a server says of its failure, and its exit code: a refused login as git. */
export function renderNetworkError(e: unknown, ctx: CommandContext, verb?: string): number {
  if (e instanceof FetchRejectedError) {
    ctx.stderr.write(`${e.message}\n`);
    return 1;
  }
  const isFatal = e instanceof AuthenticationFailedError || e instanceof CheckedOutBranchError;
  if (!isFatal) return renderMergeError(e, ctx, '');
  ctx.stderr.write(`fatal: ${e.message}\n`);
  return verb === 'pull' ? 1 : 128;
}
