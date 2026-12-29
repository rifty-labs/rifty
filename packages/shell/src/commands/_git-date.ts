/** Dates as git prints them; the zone here is UTC. */
import type { GitIdentity } from '@riftydev/git';
import { NotImplementedError } from '@riftydev/io';
import { dateNow } from '@riftydev/io/internal';
import { GitUsageError } from './_git-options.ts';
import { relativeDate } from './_git-text.ts';

export type When = Pick<GitIdentity, 'timestamp' | 'timezoneOffset'>;

/** The words of a date in its own zone. */
function partsOf({ timestamp, timezoneOffset }: When) {
  const at = new Date((timestamp - timezoneOffset * 60) * 1000);
  const [, week = '', , month = '', year = '', time = ''] =
    /^(\w+), (\d+) (\w+) (\d+) ([\d:]+)/.exec(at.toUTCString()) ?? [];
  const minutes = Math.abs(timezoneOffset);
  const two = (n: number): string => String(n).padStart(2, '0');
  const zone = [timezoneOffset > 0 ? '-' : '+', two(Math.floor(minutes / 60)), two(minutes % 60)];
  return {
    week,
    month,
    year,
    time,
    zone,
    day: at.getUTCDate(),
    iso: at.toISOString().slice(0, 10),
  };
}

/** git's default date: `Sun Sep 13 12:26:40 2020 +0000`. */
export function formatDate(when: When, local = false): string {
  const { week, month, day, time, year, zone } = partsOf(when);
  return `${week} ${month} ${day} ${time} ${year}${local ? '' : ` ${zone.join('')}`}`;
}

const FORMS: Record<string, (when: When, local: boolean) => string> = {
  default: formatDate,
  iso: (when) => {
    const { iso, time, zone } = partsOf(when);
    return `${iso} ${time} ${zone.join('')}`;
  },
  'iso-strict': (when) => {
    const { iso, time, zone } = partsOf(when);
    const [sign, hours, minutes] = zone;
    return `${iso}T${time}${when.timezoneOffset === 0 ? 'Z' : `${sign}${hours}:${minutes}`}`;
  },
  rfc: (when) => {
    const { week, day, month, year, time, zone } = partsOf(when);
    return `${week}, ${day} ${month} ${year} ${time} ${zone.join('')}`;
  },
  short: (when) => partsOf(when).iso,
  raw: (when) => `${when.timestamp} ${partsOf(when).zone.join('')}`,
  unix: ({ timestamp }) => String(timestamp),
  relative: ({ timestamp }) => relativeDate(timestamp, Math.floor(dateNow() / 1000)),
};
const OTHER_NAMES: Record<string, string> = {
  iso8601: 'iso',
  'iso8601-strict': 'iso-strict',
  rfc2822: 'rfc',
};

/** What `--date=<mode>` prints. */
export function dateFormatter(mode: string): (when: When) => string {
  const [, plain = mode, zone] = /^(.*?)-?(local)?$/.exec(mode) ?? [];
  const local = zone !== undefined;
  const name = plain === '' && local ? 'default' : (OTHER_NAMES[plain] ?? plain);
  const form = Object.hasOwn(FORMS, name) ? FORMS[name] : undefined;
  if (form) return (when) => form(local ? { ...when, timezoneOffset: 0 } : when, local);
  if (/^(human|auto:|format)/.test(plain)) {
    throw new NotImplementedError(`git.date=${plain.replace(/:.*/s, '')}`);
  }
  throw new GitUsageError(`unknown date format ${mode}`, 128);
}
