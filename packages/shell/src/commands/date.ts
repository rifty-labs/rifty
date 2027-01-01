import { NotImplementedError } from '@riftydev/io/internal/primitives';
import type { ShellCommand } from '../types.ts';
import { parse } from './_small.ts';

const days = 'Sunday Monday Tuesday Wednesday Thursday Friday Saturday'.split(' ');
const months =
  'January February March April May June July August September October November December'.split(
    ' ',
  );

function zoneName(now: Date): string {
  for (const locale of ['en-GB', 'en-US']) {
    const name = new Intl.DateTimeFormat(locale, { timeZoneName: 'short' })
      .formatToParts(now)
      .find((p) => p.type === 'timeZoneName')?.value;
    if (name && !/^GMT[+-]/.test(name)) return name;
  }
  throw new NotImplementedError('shell.date.%Z', Intl.DateTimeFormat().resolvedOptions().timeZone);
}

export const date: ShellCommand = async (args, ctx) => {
  const opts = parse('date', args, 'uI::', ctx, { utc: 'u', universal: 'u', 'iso-8601': 'I::' });
  if (!opts) return 1;
  const { operands, flags, fail, quote } = opts;
  const [arg, extra] = operands;
  if (extra !== undefined) return fail(`extra operand ${quote(extra)}`, true);
  if (arg !== undefined && !arg.startsWith('+')) throw new NotImplementedError('shell.date.set');
  const iso = flags.get('I');
  if (iso !== undefined && (arg !== undefined || opts.options.filter((k) => k === 'I').length > 1))
    return fail('multiple output formats specified');
  if (iso && iso !== 'date') throw new NotImplementedError(`shell.date.-I${iso}`);
  const fmt = iso !== undefined ? '%F' : (arg?.slice(1) ?? '%a %b %e %T %Z %Y');
  const now = new Date();
  const utc = flags.has('u');
  const offset = utc ? 0 : -now.getTimezoneOffset();
  const local = new Date(now.getTime() + offset * 60000);
  const pad = (n: number) => String(n).padStart(2, '0');
  const y = local.getUTCFullYear();
  const m = local.getUTCMonth();
  const d = local.getUTCDate();
  const w = local.getUTCDay();
  const h = local.getUTCHours();
  const min = pad(local.getUTCMinutes());
  const sec = pad(local.getUTCSeconds());
  const month = months[m]!;
  const day = days[w]!;
  const year = String(y).slice(-2);
  const zone =
    (offset < 0 ? '-' : '+') + pad(Math.floor(Math.abs(offset) / 60)) + pad(Math.abs(offset) % 60);
  const fields: Record<string, string> = {
    '%': '%',
    n: '\n',
    t: '\t',
    Y: String(y),
    y: year,
    m: pad(m + 1),
    d: pad(d),
    e: String(d).padStart(2),
    H: pad(h),
    M: min,
    S: sec,
    I: pad(h % 12 || 12),
    p: h < 12 ? 'AM' : 'PM',
    a: day.slice(0, 3),
    A: day,
    b: month.slice(0, 3),
    B: month,
    h: month.slice(0, 3),
    u: String(w || 7),
    w: String(w),
    s: String(Math.floor(now.getTime() / 1000)),
    z: zone,
    T: `${pad(h)}:${min}:${sec}`,
    R: `${pad(h)}:${min}`,
    F: `${y}-${pad(m + 1)}-${pad(d)}`,
    D: `${pad(m + 1)}/${pad(d)}/${year}`,
    j: String(Math.floor((local.getTime() - Date.UTC(y, 0, 1)) / 86400000) + 1).padStart(3, '0'),
  };
  const output = fmt.replace(/%([\s\S]|$)/g, (token: string, key: string) => {
    if (key === 'Z') return utc ? 'UTC' : zoneName(now);
    if (!Object.hasOwn(fields, key)) throw new NotImplementedError(`shell.date.${token}`);
    return fields[key]!;
  });
  ctx.stdout.write(`${output}\n`);
  return 0;
};
