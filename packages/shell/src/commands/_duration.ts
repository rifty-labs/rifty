/** The durations of GNU `sleep` and `timeout`: what C's `strtod` reads, then one of `s m h d`. */
import { clearTimeout, setTimeout } from '@riftydev/io/internal';

const UNIT_SECONDS: Record<string, number> = { '': 1, s: 1, m: 60, h: 3600, d: 86400 };
const DURATION =
  /^[ \t\n\v\f\r]*([+-]?)(?:(inf(?:inity)?)|0x([\da-f]*)\.?([\da-f]*)(?:p([+-]?\d+))?|((?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?))(.?)$/isu;

/** Seconds, or `null` for what GNU refuses (`''`, `-1`, `1x`, `nan`, `1ms`). */
export function parseDuration(word: string): number | null {
  const found = DURATION.exec(word);
  const scale = found && UNIT_SECONDS[found[7]!];
  if (!found || scale == null) return null;
  const [, sign, infinite, whole, fraction = '', power = '0', decimal] = found;
  let seconds = Number.POSITIVE_INFINITY;
  if (decimal !== undefined) seconds = Number(decimal);
  else if (infinite === undefined) {
    if (whole + fraction === '') return null;
    const digits = Number.parseInt(whole + fraction, 16);
    // `0x0p1024`: not 0 × ∞.
    seconds = digits && (digits / 16 ** fraction.length) * 2 ** Number(power);
  }
  // GNU rounds up what is too small for a double: a time, not the absence of one.
  if (seconds === 0 && /[1-9a-f]/iu.test(decimal?.split(/e/iu)[0] ?? whole! + fraction))
    seconds = Number.MIN_VALUE;
  return sign === '-' && seconds > 0 ? null : seconds * scale;
}

const LONGEST_TIMER_MS = 2 ** 31 - 1;

/**
 * Calls `run` once `seconds` have passed, however many (a timer holds 24.8 days); the cancel.
 * `aside`: a program in this same realm (no-COI) does not live on for it.
 */
export function after(seconds: number, run: () => void, aside = false): () => void {
  let timer: ReturnType<typeof setTimeout>;
  const wait = (ms: number): void => {
    const step = Math.min(ms, LONGEST_TIMER_MS);
    timer = setTimeout(() => (step < ms ? wait(ms - step) : run()), step);
    if (aside) (timer as unknown as { unref?(): void }).unref?.();
  };
  wait(Math.ceil(seconds * 1000));
  return () => clearTimeout(timer);
}
