/**
 * dash 0.5.12's `exit [n]` (measured), for sh files and `sh -c` lines alike: no operand is the
 * last status; `n` is read as `number()` reads it (strtoimax: blanks and a sign around the
 * digits, 0…INT_MAX), status `n & 255`; later operands ignored. Else `Illegal number`, status 2.
 */
export function exitStatus(
  args: readonly string[],
  last: number,
): number | { readonly illegal: string } {
  const word = args[0];
  if (word === undefined) return last;
  const digits = /^[\t\n\v\f\r ]*([+-]?\d+)[\t\n\v\f\r ]*$/u.exec(word)?.[1];
  const n = Number(digits);
  return digits !== undefined && n >= 0 && n <= 2_147_483_647 ? n & 255 : { illegal: word };
}
