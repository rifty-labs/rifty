import { StashRefusal, type makeGit, requireSupportedStatusEntries } from '@riftydev/git';
import { NotImplementedError } from '@riftydev/io';
import type { CommandContext } from '../types.ts';
import { renderCheckoutError } from './_git-checkout.ts';
import { authorFrom, committerFrom } from './_git-identity.ts';
import { doStashList } from './_git-log.ts';
import { assertRepoPaths } from './_git-pathspec.ts';

type Git = ReturnType<typeof makeGit>;

function stashRefIndex(ref: string): number | undefined {
  const match = /^stash@\{(\d+)\}$/.exec(ref);
  return match?.[1] === undefined ? undefined : Number(match[1]);
}

export async function doStash(
  g: Git,
  args: string[],
  ctx: CommandContext,
  root: string,
): Promise<number> {
  const first = args[1];
  const sub = first === undefined || first.startsWith('-') ? 'push' : first;
  const legacySave = sub === 'save';
  const op = sub === 'save' ? 'push' : sub;
  if (!['push', 'pop', 'apply', 'drop', 'list', 'clear', 'create', 'store'].includes(op)) {
    return renderCheckoutError(new NotImplementedError(`git.stash.${op}`), ctx);
  }
  if (op === 'list') return doStashList(g, args.slice(2), ctx);
  let message: string | undefined;
  let refIdx: number | string | undefined;
  let index = false;
  let quiet = false;
  const rest = first === undefined || first.startsWith('-') ? args.slice(1) : args.slice(2);
  if (op === 'push' || op === 'create' || op === 'store') {
    const parts: string[] = [];
    for (let i = 0; i < rest.length; i++) {
      const t = rest[i] as string;
      if (op !== 'create' && (t === '-q' || t === '--quiet')) {
        quiet = true;
        continue;
      }
      if (t === '-u' || t === '--include-untracked' || t === '--all') {
        return renderCheckoutError(new NotImplementedError('git.stash.include-untracked'), ctx);
      }
      if (t === '-m' || t === '--message') {
        const msg = rest[++i];
        if (msg === undefined)
          return renderCheckoutError(new NotImplementedError('git.stash.message-missing'), ctx);
        parts.push(msg);
      } else if (t.startsWith('-m') && t.length > 2) {
        parts.push(t.slice(2));
      } else if (t.startsWith('--message=')) {
        parts.push(t.slice('--message='.length));
      } else if (t.startsWith('-')) {
        return renderCheckoutError(
          new NotImplementedError(`git.stash.${t.replace(/^-+/, '')}`),
          ctx,
        );
      } else {
        if (op === 'store' && refIdx === undefined) {
          refIdx = t;
          continue;
        }
        if (!legacySave) {
          return renderCheckoutError(new NotImplementedError('git.stash.pathspec'), ctx);
        }
        parts.push(t);
      }
    }
    message = parts.join(' ') || undefined;
  } else if (op === 'pop' || op === 'apply' || op === 'drop') {
    for (const t of rest) {
      if (t === '-q' || t === '--quiet') {
        quiet = true;
        continue;
      }
      if (op !== 'drop' && t === '--index') {
        index = true;
        continue;
      }
      if (t.startsWith('-')) {
        return renderCheckoutError(
          new NotImplementedError(`git.stash.${t.replace(/^-+/, '')}`),
          ctx,
        );
      }
      if (refIdx !== undefined)
        return renderCheckoutError(new NotImplementedError('git.stash.args'), ctx);
      refIdx = /^\d+$/.test(t) ? t : stashRefIndex(t);
      if (refIdx === undefined && op === 'apply' && /^[a-f0-9]{4,40}$/i.test(t)) refIdx = t;
      if (refIdx === undefined)
        return renderCheckoutError(new NotImplementedError('git.stash.ref'), ctx);
    }
  } else if (rest.length > 0) {
    return renderCheckoutError(new NotImplementedError('git.stash.args'), ctx);
  }
  try {
    if (op === 'push') {
      const tracked = requireSupportedStatusEntries(await g.status())
        .filter(({ status }) => status[0] !== '0' || status[2] !== '0')
        .map(({ filepath }) => filepath);
      await assertRepoPaths(ctx.assertPortablePaths, root, tracked);
    }
    const author =
      op === 'store'
        ? await committerFrom(g, ctx.env)
        : op === 'push' || op === 'create'
          ? await authorFrom(g, ctx.env)
          : undefined;
    const result = await g.stash(op as Parameters<Git['stash']>[0], message, refIdx, author, index);
    if (!quiet && op === 'push' && result === undefined)
      ctx.stdout.write('No local changes to save\n');
    if (!quiet && typeof result === 'string') ctx.stdout.write(`${result}\n`);
    return 0;
  } catch (e) {
    if (e instanceof StashRefusal) {
      if (e.kept) ctx.stdout.write('The stash entry is kept in case you need it again.\n');
      if (!quiet || op !== 'store' || e.exitCode !== 1) ctx.stderr.write(`${e.message}\n`);
      return e.exitCode;
    }
    ctx.stderr.write(`fatal: ${e instanceof Error ? e.message : String(e)}\n`);
    return 128;
  }
}
