import { NotImplementedError } from '@riftydev/io/internal/primitives';
import type { ShellCommand } from '../types.ts';
import { turns } from './_records.ts';
import { enc } from './_shared.ts';
import { parse } from './_small.ts';

const bytes = Array.from({ length: 256 }, (_, i) => i);
const classes: Record<string, RegExp> = {
  lower: /[a-z]/,
  upper: /[A-Z]/,
  space: /[ \t-\r]/,
  digit: /[0-9]/,
  alnum: /[0-9a-zA-Z]/,
};
const escapes: Record<string, number> = { a: 7, b: 8, f: 12, n: 10, r: 13, t: 9, v: 11, '\\': 92 };

function expand(text: string) {
  if (/\[(?:=|(?:\\[0-7]{1,3}|\\.|.)\*)/.test(text))
    throw new NotImplementedError('shell.tr.set', text);
  const set: number[] = [];
  const positions = new Map<number, string>();
  const data = enc.encode(text);
  let at = 0;
  function byte() {
    const b = data[at++]!;
    if (b !== 92) return b;
    const ch = String.fromCharCode(data[at++]!);
    if (Object.hasOwn(escapes, ch)) return escapes[ch]!;
    if (!/[0-7]/.test(ch)) throw new NotImplementedError('shell.tr.escape');
    let value = Number(ch);
    for (let i = 0; i < 2 && data[at]! >= 48 && data[at]! <= 55; i++)
      value = value * 8 + data[at++]! - 48;
    if (value > 255) throw new NotImplementedError('shell.tr.octal');
    return value;
  }
  while (at < data.length) {
    if (data[at] === 91 && data[at + 1] === 58) {
      const end = data.indexOf(93, at + 2);
      const name = new TextDecoder().decode(data.subarray(at + 2, end - 1));
      if (end < 0 || data[end - 1] !== 58 || !Object.hasOwn(classes, name))
        throw new NotImplementedError('shell.tr.class', name);
      positions.set(set.length, name);
      set.push(...bytes.filter((b) => classes[name]!.test(String.fromCharCode(b))));
      at = end + 1;
    } else {
      const low = byte();
      if (data[at] === 45 && at + 1 < data.length) {
        at++;
        const high = byte();
        if (high < low)
          return `range-endpoints of '${String.fromCharCode(low)}-${String.fromCharCode(high)}' are in reverse collating sequence order`;
        for (let b = low; b <= high; b++) set.push(b);
      } else set.push(low);
    }
  }
  return { set, positions };
}

export const tr: ShellCommand = async (args, ctx) => {
  const opts = parse('tr', args, 'cCds', ctx, {
    complement: 'c',
    delete: 'd',
    'squeeze-repeats': 's',
  });
  if (!opts) return 1;
  const { flags, operands, fail, quote } = opts;
  const remove = flags.has('d');
  const squeeze = flags.has('s');
  const complement = flags.has('c') || flags.has('C');
  const [first, second] = operands;
  if (first === undefined) return fail('missing operand', true);
  if (second === undefined && remove === squeeze)
    return fail(
      `missing operand after ${quote(first)}\nTwo strings must be given when ${remove ? 'both deleting and squeezing repeats.' : 'translating.'}`,
      true,
    );
  const extra = remove && !squeeze ? second : operands[2];
  if (extra !== undefined)
    return fail(
      `extra operand ${quote(extra)}${
        remove && !squeeze
          ? '\nOnly one string may be given when deleting without squeezing repeats.'
          : ''
      }`,
      true,
    );
  const a = expand(first);
  if (typeof a === 'string') return fail(a);
  const b = expand(second ?? '');
  if (typeof b === 'string') return fail(b);
  const source = new Set(a.set);
  const from = complement ? bytes.filter((n) => !source.has(n)) : a.set;
  const map = Int16Array.from(bytes);
  if (remove) {
    for (const n of from) map[n] = -1;
  } else if (second !== undefined) {
    for (const [at, name] of b.positions) {
      if (!['upper', 'lower'].includes(name))
        return fail(
          "when translating, the only character classes that may appear in\nstring2 are 'upper' and 'lower'",
        );
      if (!['upper', 'lower'].includes(a.positions.get(at) ?? ''))
        return fail('misaligned [:upper:] and/or [:lower:] construct');
    }
    if (from.length && !b.set.length)
      return fail('when not truncating set1, string2 must be non-empty');
    if (complement && a.positions.size && new Set(b.set).size > 1)
      return fail(
        'when translating with complemented character classes,\nstring2 must map all characters in the domain to one',
      );
    for (const [i, n] of from.entries()) map[n] = b.set[Math.min(i, b.set.length - 1)]!;
  }
  const repeats = new Set(second === undefined ? from : b.set);
  if (!ctx.stdin) throw new NotImplementedError('shell.tr.stdin');
  const turn = turns(ctx.signal);
  let last = -1;
  for (;;) {
    await turn();
    const chunk = await ctx.stdin.read();
    if (chunk === null) return 0;
    const out = new Uint8Array(chunk.length);
    let count = 0;
    for (const byte of chunk) {
      const n = map[byte]!;
      if (n < 0 || (squeeze && last === n && repeats.has(n))) continue;
      out[count++] = last = n;
    }
    if (count) ctx.stdout.write(out.subarray(0, count));
  }
};
