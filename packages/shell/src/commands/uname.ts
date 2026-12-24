/** `uname` as GNU's; the names are this machine's, those `os.type()`, `os.hostname()` … give a program. */
import { NotImplementedError } from '@riftydev/io/internal/primitives';
import type { ShellCommand } from '../types.ts';

const MACHINE = 'wasm32';
/** In the order they are written. */
const NAMES: readonly (readonly [letter: string, long: string, name: string])[] = [
  ['s', '--kernel-name', 'Linux'],
  ['n', '--nodename', 'rifty'],
  ['r', '--kernel-release', '0.0.0'],
  ['v', '--kernel-version', 'rifty 0.0.0'],
  ['m', '--machine', MACHINE],
  ['p', '--processor', MACHINE],
  ['i', '--hardware-platform', MACHINE],
  ['o', '--operating-system', 'GNU/Linux'],
];

export const uname: ShellCommand = async (args, ctx) => {
  const wanted = new Set<string>();
  const usage = (message: string): number => {
    ctx.stderr.write(`uname: ${message}\nTry 'uname --help' for more information.\n`);
    return 1;
  };
  for (const [i, arg] of args.entries()) {
    if (arg === '--' && i === args.length - 1) break;
    if (!arg.startsWith('-') || arg === '-') return usage(`extra operand '${arg}'`);
    const long = arg === '--all' ? 'a' : NAMES.find((row) => row[1] === arg)?.[0];
    if (arg.startsWith('--') && long === undefined)
      throw new NotImplementedError(`shell.uname.${arg}`, `option ${arg}`);
    for (const letter of long ?? arg.slice(1)) {
      if (letter !== 'a' && !NAMES.some((row) => row[0] === letter))
        return usage(`invalid option -- '${letter}'`);
      wanted.add(letter);
    }
  }
  if (wanted.size === 0) wanted.add('s');
  const names = NAMES.filter(([letter]) => wanted.has('a') || wanted.has(letter));
  ctx.stdout.write(`${names.map((row) => row[2]).join(' ')}\n`);
  return 0;
};
