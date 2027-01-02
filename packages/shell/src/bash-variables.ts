/** The numbers bash keeps itself and gives when asked: `RANDOM`, `SECONDS`, `EPOCHSECONDS`. */
import { dateNow } from '@riftydev/io/internal';
import { NotImplementedError } from '@riftydev/io/internal/primitives';

/** Those this shell does not keep, a value given to them or not. */
const KEPT =
  /^(?:BASHPID|BASH_(?:SUBSHELL|VERSINFO)|EPOCHREALTIME|LINENO|PIPESTATUS|PPID|SRANDOM)$/u;
/** The same until `gone`: by `unset`; `BASH_LINENO` is 0 outside functions and sourced files. */
const LOSES = /^(?:BASH_(?:LINENO|MONOSECONDS)|GROUPS)$/u;
/** Those bash starts with, a line's own from then on; `UID` where the host names no account. */
const GIVEN = /^(?:COLUMNS|E?UID|LINES|OPTIND|SHLVL)$/u;

/** Asked for in an expression: they would count as 0, or stand still. `program`: a bash that is no terminal's has no `COLUMNS`. */
export function refuseKept(
  name: string,
  value: string | undefined,
  program = false,
  gone = false,
): void {
  const given = name === 'OPTERR' || (!program && GIVEN.test(name));
  if (KEPT.test(name) || (!gone && (LOSES.test(name) || (value === undefined && given))))
    throw new NotImplementedError(
      'shell.special-parameter',
      `\`${name}\`: bash keeps this variable itself, rifty does not yet — use a name of your own, or a node script`,
    );
}

/**
 * In an expression's text: those rifty never has a value of, before anything runs. Where `source`
 * itself unsets one it is known when it is reached.
 */
export function refuseWritten(name: string, source: string): void {
  if (!/^(?:BASH_(?:MONOSECONDS|VERSINFO)|GROUPS)$/u.test(name)) return;
  if (!new RegExp(`\\b(?:unset|local)\\b[^;\\n]*\\b${name}\\b`, 'u').test(source))
    refuseKept(name, undefined);
}

/** Each of them, until `unset` or a command's own assignment makes it an ordinary variable. */
export const COMPUTED: readonly string[] = ['RANDOM', 'SECONDS', 'EPOCHSECONDS'];

/** `[+-]digits`, blanks around, in 64 bits. */
export function bashNumber(word: string): bigint | undefined {
  const digits = /^[\t\n\v\f\r ]*([+-]?\d+)[\t\n\v\f\r ]*$/u.exec(word)?.[1];
  if (digits === undefined) return undefined;
  const n = BigInt(digits.replace('+', ''));
  return BigInt.asIntN(64, n) === n ? n : undefined;
}

/** Whole seconds of the clock: `SECONDS` counts their changes. */
const now = (): number => Math.floor(dateNow() / 1000);

export class BashNumbers {
  /** Of the generator, 32 bits: a seed gives the numbers live bash gives. */
  private seed = Math.floor(Math.random() * 2 ** 32);
  private last = 0;
  private since = now();
  private from = 0n;

  read(name: string): string {
    if (name === 'RANDOM') return String(this.random());
    if (name === 'EPOCHSECONDS') return String(now());
    return String(this.from + BigInt(now() - this.since));
  }

  private random(): number {
    const { last } = this;
    // Never the same number twice.
    while (this.last === last) {
      this.seed = (16_807 * (this.seed || 123_459_876)) % 0x7fff_ffff;
      this.last = ((this.seed >>> 16) ^ (this.seed & 0xffff)) & 0x7fff;
    }
    return this.last;
  }

  /** `RANDOM=n`. */
  sow(n: bigint): void {
    this.seed = Number(BigInt.asUintN(32, n));
    this.last = 0;
  }

  /** `SECONDS=value`. */
  count(value: string): void {
    this.from = bashNumber(value) ?? 0n;
    this.since = now();
  }

  /** A subshell's: random numbers of its own. */
  fork(): BashNumbers {
    const own = new BashNumbers();
    own.since = this.since;
    own.from = this.from;
    return own;
  }
}
