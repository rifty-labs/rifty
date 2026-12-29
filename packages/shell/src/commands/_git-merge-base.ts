import { NotCommitError, type makeGit } from '@riftydev/git';
import { NotImplementedError } from '@riftydev/io';
import type { CommandContext } from '../types.ts';
import { renderCheckoutOrFatal } from './_git-checkout.ts';
import { throwIfStorageFailure } from './_git-errors.ts';
import { GitUsageError, type VerbOptions, lacking, parseOptions } from './_git-options.ts';

type Git = ReturnType<typeof makeGit>;

const MERGE_BASE: VerbOptions = {
  verb: 'merge-base',
  usage:
    'usage: git merge-base [-a | --all] <commit> <commit>...\n' +
    '   or: git merge-base [-a | --all] --octopus <commit>...\n' +
    '   or: git merge-base --is-ancestor <commit> <commit>\n' +
    '   or: git merge-base --independent <commit>...\n' +
    '   or: git merge-base --fork-point <ref> [<commit>]\n',
  names: { all: 'a', octopus: '', independent: '', 'is-ancestor': '', 'fork-point': '' },
};

/** A full id can name an object even if the repository lacks the commit. */
async function commit(g: Git, name: string, ctx: CommandContext): Promise<string> {
  if (name.includes(':')) throw lacking(MERGE_BASE, 'revision');
  let oid: string | undefined;
  try {
    oid = await g.resolveObjectRevision(name);
    return await g.resolveRevision(oid);
  } catch (error) {
    if (error instanceof NotImplementedError) throw error;
    throwIfStorageFailure(error);
    if (error instanceof NotCommitError) ctx.stderr.write(`error: ${error.message}\n`);
    throw new GitUsageError(`Not a valid ${oid ? 'commit' : 'object'} name ${name}`, 128);
  }
}

export async function doMergeBase(g: Git, args: string[], ctx: CommandContext): Promise<number> {
  try {
    const { options, operands } = parseOptions(MERGE_BASE, args.slice(1));
    let all = false;
    let ancestor = false;
    for (const { name } of options) {
      if (name === 'all' || name === 'no-all') all = name === 'all';
      else if (name === 'is-ancestor') ancestor = true;
      else throw lacking(MERGE_BASE, name);
    }
    const [left, right, extra] = operands;
    if (right === undefined || left === undefined) throw new GitUsageError(MERGE_BASE.usage);
    if (ancestor && all)
      throw new GitUsageError("options '--is-ancestor' and '--all' cannot be used together", 128);
    if (extra !== undefined) {
      if (ancestor) throw new GitUsageError('--is-ancestor takes exactly two commits', 128);
      throw lacking(MERGE_BASE, 'args');
    }
    const one = await commit(g, left, ctx);
    const bases = await g.mergeBases(one, await commit(g, right, ctx));
    if (ancestor) return bases.includes(one) ? 0 : 1;
    if (!bases.length) return 1;
    for (const base of all ? bases : bases.slice(0, 1)) ctx.stdout.write(`${base}\n`);
    return 0;
  } catch (error) {
    return renderCheckoutOrFatal(error, ctx);
  }
}
