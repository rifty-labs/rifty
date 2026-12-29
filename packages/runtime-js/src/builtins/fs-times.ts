/**
 * `utimes` time arguments as Node 24.16.0 turns them into the file's times:
 * `toUnixTimestamp` in JS, then libuv's `uv__fs_to_timespec` (ADR-0029). The
 * VFS stores ms and never a non-finite time.
 */
import { isDate } from '@riftydev/io/internal';
import type { OpenFile } from '@riftydev/vfs';
import { syncMirror } from '@riftydev/vfs/internal';

// A program may put a clock of its own over it later.
const { now } = Date;
const { getTime } = Date.prototype;
/** As Node: a `getTime` of the date's own is not asked. */
export const timeOf = (date: Date): number => getTime.call(date);

/** The largest time a 64-bit nanosecond clock holds (libuv/macOS saturate there). */
const MAX_TIME_MS = 9223372036854.775;

/**
 * Node's `toUnixTimestamp`, then libuv: a numeric string is its number as is
 * (a negative one too; `''` is 0; an infinite one is now, libuv UTIME_NOW); a
 * finite number is seconds, a negative one now; a Date is its time (NaN for an
 * invalid one); anything else (NaN/Infinity numbers, other strings, null, …)
 * is a loud ERR_INVALID_ARG_TYPE.
 */
function toMs(t: number | string | Date): number {
  if (isDate(t)) return timeOf(t);
  // biome-ignore lint/suspicious/noDoubleEquals: Node's own test, `+time == time`.
  if (typeof t === 'string' && +t == (t as unknown as number)) {
    const n = +t;
    if (!Number.isFinite(n)) return now();
    // Below -2^63 s libuv's tv_sec saturates at INT64_MIN and the negative nanosecond
    // remainder borrows one more second: it wraps to INT64_MAX (darwin stores the top).
    return n < -(2 ** 63) ? MAX_TIME_MS : Math.floor(n * 1000);
  }
  if (typeof t === 'number' && Number.isFinite(t)) return t < 0 ? now() : Math.floor(t * 1000);
  const e = new TypeError('The "time" argument must be of type number, string, or Date.');
  (e as { code?: string }).code = 'ERR_INVALID_ARG_TYPE';
  throw e;
}

/** Validated before the path is touched, as Node validates arguments first. */
export function utimesArgs(atime: number | Date, mtime: number | Date): [number, number] {
  return [toMs(atime), toMs(mtime)];
}

/**
 * libuv: a NaN time leaves that time as it was (UTIME_OMIT); a time past a 64-bit
 * nanosecond clock saturates at ±2^63 ns, its sign as Node 24.16.0 on darwin (Linux:
 * EINVAL, compat ⚠️); never a non-finite time stored.
 */
export function setTimes(np: string | OpenFile, [atime, mtime]: [number, number]): void {
  const file = typeof np === 'string' ? null : np;
  const now = file ? file.statSync() : syncMirror().statSync(np as string);
  const stored = (ms: number, current: number | undefined): number =>
    Number.isNaN(ms) ? (current ?? 0) : Math.max(-MAX_TIME_MS, Math.min(ms, MAX_TIME_MS));
  const times = [stored(atime, now.atime), stored(mtime, now.mtime)] as const;
  if (file) file.utimes(...times);
  else syncMirror().utimes(np as string, ...times);
}
