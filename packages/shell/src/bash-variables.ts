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
  private drawn = 0;
  private since = now();
  private from = 0n;
  /** What each gave or was given last: `+=` adds to it. */
  readonly last = new Map<string, string>();
  /** An integer to bash, given an expression; `SECONDS` from the first time it is read. */
  readonly integers = new Set(['RANDOM']);

  read(name: string): string {
    if (name === 'EPOCHSECONDS') return String(now());
    this.integers.add(name);
    const value = name === 'RANDOM' ? this.random() : this.from + BigInt(now() - this.since);
    this.last.set(name, String(value));
    return String(value);
  }

  private random(): number {
    const before = this.drawn;
    // Never the same number twice.
    while (this.drawn === before) {
      const seed = this.seed || 123_459_876;
      const next = 16_807 * (seed % 127_773) - 2_836 * Math.floor(seed / 127_773);
      this.seed = next < 0 ? next + 0x7fff_ffff : next;
      this.drawn = ((this.seed >>> 16) ^ (this.seed & 0xffff)) & 0x7fff;
    }
    return this.drawn;
  }

  /** `RANDOM=n`, `SECONDS=text`. */
  give(name: string, text: string): void {
    this.last.set(name, text);
    if (name === 'RANDOM') {
      this.seed = Number(BigInt.asUintN(32, BigInt(text)));
      this.drawn = 0;
    } else {
      this.from = bashNumber(text) ?? 0n;
      this.since = now();
    }
  }

  /** A subshell's: random numbers of its own. */
  fork(): BashNumbers {
    const own = new BashNumbers();
    own.since = this.since;
    own.from = this.from;
    for (const [name, text] of this.last) own.last.set(name, text);
    for (const name of this.integers) own.integers.add(name);
    return own;
  }
}
