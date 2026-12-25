import type { GitIdentity } from './types.ts';

/** A moment and the zone it is told in, as git keeps them. */
export type GitDate = Pick<GitIdentity, 'timestamp' | 'timezoneOffset'>;

/** A date rifty cannot read, in git's words. */
export class DateFormatError extends Error {
  constructor(text: string) {
    super(`invalid date format: ${text}`);
    this.name = 'DateFormatError';
  }
}

const ZONE = '(?: *(Z|UTC|GMT|[+-]\\d\\d(?::?\\d\\d)?))?';
const TIME = '(\\d\\d?):(\\d\\d?)(?::(\\d\\d?)(?:[.,]\\d+)?)?';
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const form = (source: string): RegExp => new RegExp(`^${source}$`, 'i');

const SECONDS = form(`(@?)(\\d+)${ZONE}`);
/** The day in its orders, each with the groups of year, month and day. */
const DAYS: readonly (readonly [RegExp, readonly [number, number, number]])[] = [
  [form(`(\\d{4})([-./])(\\d\\d?)\\2(\\d\\d?)[T ]${TIME}${ZONE}`), [1, 3, 4]],
  [form(`(\\d\\d?)(/)(\\d\\d?)/(\\d{4}) ${TIME}${ZONE}`), [4, 1, 3]],
  [form(`(\\d\\d?)(\\.)(\\d\\d?)\\.(\\d{4}) ${TIME}${ZONE}`), [4, 3, 1]],
  [form(`(?:[a-z]{3}, )?(\\d\\d?)( )([a-z]{3}) (\\d{4}) ${TIME}${ZONE}`), [4, 3, 1]],
];
/** git's own default form: `Thu Apr 7 22:13:13 2005 +0200`. */
const DEFAULT = form(`[a-z]{3} ([a-z]{3}) +(\\d\\d?) ${TIME} (\\d{4})${ZONE}`);

/** Minutes west of UTC; the zone of a date without one is UTC here. */
function offsetOf(zone: string | undefined): number | undefined {
  const [, sign, hours = '', minutes = '0'] = /^([+-])(\d\d):?(\d\d)?$/.exec(zone ?? '') ?? [];
  if (sign === undefined) return 0;
  const offset = Number(hours) * 60 + Number(minutes);
  if (Number(hours) > 23 || Number(minutes) > 59) return undefined;
  return sign === '+' && offset > 0 ? -offset : offset;
}

function read(text: string): GitDate | undefined {
  const [, at, seconds, end] = SECONDS.exec(text) ?? [];
  if (seconds !== undefined) {
    // Fewer digits need both, the zone in full: git takes them for a part of another form.
    if (seconds.length < 9 && !(at && /^[+-]\d{4}$/.test(end ?? ''))) return undefined;
    const timezoneOffset = offsetOf(end);
    return timezoneOffset === undefined
      ? undefined
      : { timestamp: Number(seconds), timezoneOffset };
  }
  const told = DEFAULT.exec(text);
  const parts = told
    ? [told[6], told[1], told[2], ...told.slice(3, 6), told[7]]
    : DAYS.flatMap(([pattern, order]) => {
        const found = pattern.exec(text);
        return found ? [...order.map((group) => found[group]), ...found.slice(5)] : [];
      });
  if (parts.length === 0) return undefined;
  const [year, named = '', day, hour, minute, second = '0', zone] = parts;
  const month = /^\d/.test(named) ? Number(named) : MONTHS.indexOf(named.toLowerCase()) + 1;
  const inside = (value: unknown, from: number, to: number): boolean =>
    Number(value) >= from && Number(value) <= to;
  const timezoneOffset = offsetOf(zone);
  if (
    !(inside(month, 1, 12) && inside(day, 1, 31) && inside(hour, 0, 24)) ||
    !(inside(minute, 0, 59) && inside(second, 0, 60)) ||
    timezoneOffset === undefined
  )
    return undefined;
  // A day past the end of its month is one of the next, as in git.
  const local = Date.UTC(
    ...([year, month - 1, day, hour, minute, second].map(Number) as [number, number]),
  );
  return local < 0 ? undefined : { timestamp: local / 1000 + timezoneOffset * 60, timezoneOffset };
}

/** The last second git takes: the end of 2099. */
const LAST = 4_102_444_799;

/** `GIT_AUTHOR_DATE` and `GIT_COMMITTER_DATE`: the forms `git help commit` names under DATE FORMATS. */
export function parseDate(text: string): GitDate {
  const date = read(text.trim());
  if (date === undefined || date.timestamp < 0 || date.timestamp > LAST)
    throw new DateFormatError(text);
  return date;
}
