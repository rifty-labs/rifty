import { NotImplementedError } from '@riftydev/io/internal/primitives';
import { type Flag, SET_LETTERS, SET_NAMES } from './builtin-options.ts';

export type ShInvocation =
  | { kind: 'file'; file: string; args: readonly string[]; options: ReadonlySet<Flag> }
  | ({ kind: 'line'; line: string | undefined } & ShLine);
/** What `sh -c line` takes besides its line. */
export interface ShLine {
  readonly bash?: import('./bash-program.ts').BashStart;
  /** `$0`: the operand after the line; none: the name sh was started by. */
  readonly zero: string | undefined;
  readonly params: readonly string[];
  /** `sh -ec`: the options on from the start. */
  readonly options: ReadonlySet<Flag>;
}

/** `sh <argv>` of a file as its process gets it: the file first unless options stand before it. */
export function fileArgv(
  { file, args, options }: Extract<ShInvocation, { kind: 'file' }>,
  argv: readonly string[],
): readonly string[] {
  return options.size > 0 || /^[-+]/u.test(file) ? argv : [file, ...args];
}

/** dash still scans options after -c. A lone + continues, - and -- end the scan. */
export function parseShInvocation(argv: readonly string[]): ShInvocation {
  let command = false;
  const options = new Set<Flag>();
  let i = 0;
  for (; i < argv.length; i++) {
    const each = argv[i]!;
    if (each === '-' || each === '--') {
      i++;
      break;
    }
    if (!each.startsWith('-') && !each.startsWith('+')) break;
    for (const letter of each.slice(1)) {
      if (letter === 'c') {
        command = true;
        continue;
      }
      const off = each[0] === '+';
      const name = letter === 'o' ? argv[++i] : SET_LETTERS[letter];
      if (name === undefined || !SET_NAMES.has(name))
        throw new NotImplementedError('child_process.sh.invocation', `sh option ${each}`);
      if (off) options.delete(name as Flag);
      else options.add(name as Flag);
    }
  }
  const input = argv[i];
  const args = argv.slice(i + 1);
  if (command) return { kind: 'line', line: input, zero: args[0], params: args.slice(1), options };
  if (input === undefined)
    throw new NotImplementedError('child_process.sh.invocation', 'sh reading commands from stdin');
  return { kind: 'file', file: input, args, options };
}
