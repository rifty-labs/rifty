/** The numbers bash keeps itself and gives when asked: `RANDOM`, `SECONDS`, `EPOCHSECONDS`. */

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
const now = (): number => Math.floor(Date.now() / 1000);

export class BashNumbers {
  /** Of the generator, 32 bits; bash's own steps (Park and Miller), so a seed gives its numbers. */
  private seed = Math.floor(Math.random() * 2 ** 32);
  private last = 0;
  private since = now();
  private from = 0n;
  /** `SECONDS` was read: an integer to bash from then on, as `RANDOM` always is. */
  counted = false;

  read(name: string): string {
    if (name === 'RANDOM') return String(this.random());
    if (name === 'EPOCHSECONDS') return String(now());
    this.counted = true;
    return String(this.from + BigInt(now() - this.since));
  }

  private random(): number {
    const { last } = this;
    // Never the same number twice.
    while (this.last === last) {
      const seed = this.seed || 123_459_876;
      const next = 16_807 * (seed % 127_773) - 2_836 * Math.floor(seed / 127_773);
      this.seed = next < 0 ? next + 0x7fff_ffff : next;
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
    own.counted = this.counted;
    return own;
  }
}
