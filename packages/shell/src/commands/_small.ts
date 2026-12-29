import { NotImplementedError } from '@riftydev/io/internal/primitives';
import type { CommandContext } from '../types.ts';
import { getopt, tryHelp } from './_getopt.ts';
import { quoteName } from './_shell-escape.ts';

/** Only admitted options go in the table. Read the whole line before opening anything. */
export function parse(
  cmd: string,
  args: string[],
  short: string,
  ctx: CommandContext,
  long: Record<string, string> = {},
) {
  const operands: string[] = [];
  const options: string[] = [];
  const flags = new Map<string, string>();
  const utf8 = /utf-?8/i.test(ctx.env.LC_ALL || ctx.env.LC_CTYPE || ctx.env.LANG || '');
  const quote = (word: string, always = true) =>
    quoteName(word, utf8, !always ? 'diagnostic' : cmd === 'ln' ? 'always' : 'locale');
  const fail = (what: string, usage = false) => {
    ctx.stderr.write(`${cmd}: ${what}\n${usage ? `${tryHelp(cmd)}\n` : ''}`);
    return 1;
  };
  for (const opt of getopt(cmd, args, { short, long }, operands)) {
    if (opt.error !== undefined) {
      if (opt.unknownOption) throw new NotImplementedError(`shell.${cmd}.${opt.unknownOption}`);
      ctx.stderr.write(`${opt.error}\n`);
      return;
    }
    // A prefix unique in this subset can be ambiguous in GNU (ln --s).
    const word = args[opt.word]!.split('=', 1)[0]!;
    if (word.startsWith('--') && !Object.hasOwn(long, word.slice(2)))
      throw new NotImplementedError(`shell.${cmd}.${word}`);
    options.push(opt.name);
    flags.set(opt.name, opt.value);
  }
  return { operands, flags, options, fail, quote };
}
