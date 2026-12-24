/** `uname [-s] [-o]` as GNU's on Linux; what tells one machine from another is refused by name. */
import { NotImplementedError } from '@riftydev/io/internal/primitives';
import type { ShellCommand } from '../types.ts';

const LONG: Readonly<Record<string, string>> = {
  ...{ '--kernel-name': 's', '--operating-system': 'o', '--all': 'a', '--machine': 'm' },
  ...{ '--nodename': 'n', '--kernel-release': 'r', '--kernel-version': 'v' },
};

export const uname: ShellCommand = async (args, ctx) => {
  const wanted = new Set<string>();
  const usage = (message: string): number => {
    ctx.stderr.write(`uname: ${message}\nTry 'uname --help' for more information.\n`);
    return 1;
  };
  for (const [i, arg] of args.entries()) {
    if (arg === '--' && i === args.length - 1) break;
    if (!arg.startsWith('-') || arg === '-') return usage(`extra operand '${arg}'`);
    if (arg.startsWith('--') && !Object.hasOwn(LONG, arg))
      throw new NotImplementedError(`shell.uname.${arg}`, `option ${arg}`);
    for (const letter of LONG[arg] ?? arg.slice(1)) {
      if ('amnrvpi'.includes(letter))
        throw new NotImplementedError(`shell.uname.-${letter}`, "rifty's machine has no such name");
      if (letter !== 's' && letter !== 'o') return usage(`invalid option -- '${letter}'`);
      wanted.add(letter);
    }
  }
  const names = [
    ...(wanted.has('s') || wanted.size === 0 ? ['Linux'] : []),
    ...(wanted.has('o') ? ['GNU/Linux'] : []),
  ];
  ctx.stdout.write(`${names.join(' ')}\n`);
  return 0;
};
