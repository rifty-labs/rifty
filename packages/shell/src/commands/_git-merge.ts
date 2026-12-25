import {
  AuthenticationFailedError,
  CheckedOutBranchError,
  MergeRefusedError,
  PullTargetError,
} from '@riftydev/git';
import type { CommandContext } from '../types.ts';
import { renderRefusals } from './_git-checkout.ts';

/** What git says when `merge`, `cherry-pick` or `pull` would lose uncommitted work, and its exit code. */
export function renderMergeError(e: unknown, ctx: CommandContext, lead = 'fatal: '): number {
  if (e instanceof PullTargetError) {
    ctx.stderr.write(e.message);
    return 1;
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
  const isFatal = e instanceof AuthenticationFailedError || e instanceof CheckedOutBranchError;
  if (!isFatal) return renderMergeError(e, ctx, '');
  ctx.stderr.write(`fatal: ${e.message}\n`);
  return verb === 'pull' ? 1 : 128;
}
