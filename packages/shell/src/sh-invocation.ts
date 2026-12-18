import { NotImplementedError } from '@riftydev/io';

export type ShInvocation =
  | { kind: 'file'; file: string; args: readonly string[] }
  | { kind: 'line'; line: string | undefined };

/** dash still scans options after -c. A lone + continues, - and -- end the scan. */
export function parseShInvocation(argv: readonly string[]): ShInvocation {
  let command = false;
  let i = 0;
  for (; i < argv.length; i++) {
    const word = argv[i]!;
    if (word === '-' || word === '--') {
      i++;
      break;
    }
    if (!word.startsWith('-') && !word.startsWith('+')) break;
    for (const flag of word.slice(1)) {
      if (flag === 'c') command = true;
      else if (word[0] !== '+' || (flag !== 'e' && flag !== 'x')) {
        throw new NotImplementedError('child_process.sh.invocation', `sh option ${word}`);
      }
    }
  }
  const input = argv[i];
  const args = argv.slice(i + 1);
  if (command) {
    if (args.length) {
      throw new NotImplementedError('child_process.sh.invocation', 'sh -c positional parameters');
    }
    return { kind: 'line', line: input };
  }
  if (input === undefined) {
    throw new NotImplementedError('child_process.sh.invocation', 'sh reading commands from stdin');
  }
  return { kind: 'file', file: input, args };
}
