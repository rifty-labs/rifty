import { inspect } from 'node:util';
import { expect, it } from 'vitest';
import { urlContext } from './url-inspect.ts';

const pick = (parts: readonly string[], seed: number): string =>
  parts[seed % parts.length] as string;

it('URLContext holds the offsets of Node’s parser', () => {
  const schemes = ['http:', 'https:', 'ws:', 'wss:', 'ftp:', 'file:', 'foo:', 'mailto:', 'data:'];
  const users = ['', 'u@', 'u:p@', ':p@', 'u:@', 'ü%40:é?@'];
  const hosts = ['', 'a.b', 'a.b:81', 'a.b:80', '[::1]:8080', 'xn--e1a', '1.2.3.4'];
  const paths = ['', '/', '/c/d', '/.//e', '//f//g', 'x@y', '/é ?'];
  const tails = ['', '?', '#', '?#', '?q=1', '#h?i', '?q#h?i#j', '?é#ü'];
  let compared = 0;
  for (let seed = 0; seed < schemes.length * users.length * 7 * 7 * 8 * 2; seed++) {
    let left = seed;
    const next = (parts: readonly string[]): string => {
      const part = pick(parts, left);
      left = Math.floor(left / parts.length);
      return part;
    };
    const scheme = next(schemes);
    const text = `${scheme}${next(['//', ''])}${next(users)}${next(hosts)}${next(paths)}${next(tails)}`;
    if (!URL.canParse(text)) continue;
    const url = new URL(text);
    // Node shows its context in the printed text only.
    const options = { showHidden: true, breakLength: Number.POSITIVE_INFINITY, depth: 1 };
    const shown = (value: unknown): string =>
      /URLContext \{[^{}]*\}/.exec(inspect(value, options))?.[0] ?? '';
    expect(shown(urlContext(url)), text).toBe(shown(url).replaceAll('\n  ', '\n'));
    compared++;
  }
  expect(compared).toBeGreaterThan(5000);
});
