import { shellCommandExitCode } from '@riftydev/io/internal/primitives';
import type { ProcessExit, ShellCommandResult } from './types.ts';

/** dash 0.5.12's `number()`: strtoimax's blanks and sign around the digits, 0…INT_MAX. */
export function dashNumber(word: string): number | undefined {
  const digits = /^[\t\n\v\f\r ]*([+-]?\d+)[\t\n\v\f\r ]*$/u.exec(word)?.[1];
  const n = Number(digits);
  return digits !== undefined && n >= 0 && n <= 2_147_483_647 ? n : undefined;
}

/**
 * dash's `exit [n]` (measured), for sh files and `sh -c` lines alike: no operand is the last
 * status, else `n & 255`; later operands ignored. Else `Illegal number`, status 2.
 */
export function exitStatus(
  args: readonly string[],
  last: number,
): number | { readonly illegal: string } {
  const word = args[0];
  if (word === undefined) return last;
  const n = dashNumber(word);
  return n === undefined ? { illegal: word } : n & 255;
}

export function exactExit(result: ShellCommandResult): ProcessExit {
  const code = shellCommandExitCode(result); // refuses a malformed result
  return typeof result === 'number' ? { code, signal: null } : result;
}
