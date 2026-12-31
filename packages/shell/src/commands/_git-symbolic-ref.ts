/** `git symbolic-ref <name>`: reading only; a write, `--delete` and `--no-recurse` are refused by name. */
import { symbolicRef } from '@riftydev/git';
import type { CommandContext } from '../types.ts';
import { renderCheckoutOrFatal } from './_git-checkout.ts';
import { GitUsageError, type VerbOptions, lacking, parseOptions } from './_git-options.ts';
import { gitFs } from './_sync-vfs.ts';

const SYMBOLIC_REF: VerbOptions = {
  verb: 'symbolic-ref',
  usage:
    'usage: git symbolic-ref [-m <reason>] <name> <ref>\n' +
    '   or: git symbolic-ref [-q] [--short] [--no-recurse] <name>\n' +
    '   or: git symbolic-ref --delete [-q] <name>\n',
  names: { quiet: 'q', delete: 'd', short: '', recurse: '', m: 'm=' },
};

export async function doSymbolicRef(
  dir: string,
  args: string[],
  ctx: CommandContext,
): Promise<number> {
  try {
    const { options, operands } = parseOptions(SYMBOLIC_REF, args.slice(1));
    const on = new Map<string, boolean>();
    for (const { name } of options) {
      if (name === 'm') throw lacking(SYMBOLIC_REF, 'm');
      on.set(name.replace(/^no-/, ''), !name.startsWith('no-'));
    }
    const [name, target, extra] = operands;
    const remove = on.get('delete') === true;
    if (name === undefined || extra !== undefined || (remove && target !== undefined))
      throw new GitUsageError(SYMBOLIC_REF.usage);
    if (remove) throw lacking(SYMBOLIC_REF, 'delete');
    if (target !== undefined) throw lacking(SYMBOLIC_REF, 'write');
    if (on.get('recurse') === false) throw lacking(SYMBOLIC_REF, 'no-recurse');
    const ref = await symbolicRef({ fs: gitFs(ctx), dir }, name, on.get('short') === true);
    if (ref === null) throw new GitUsageError(`No such ref: ${name}`, 128);
    if (ref !== undefined) {
      ctx.stdout.write(`${ref}\n`);
      return 0;
    }
    if (on.get('quiet')) return 1;
    throw new GitUsageError(`ref ${name} is not a symbolic ref`, 128);
  } catch (error) {
    return renderCheckoutOrFatal(error, ctx);
  }
}
