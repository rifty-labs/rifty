/** `configEntries` beside `git config --list`: random texts of the pieces a config is made of. */
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { expect, it } from 'vitest';
import { configEntries } from '../src/config-text.ts';

/** `undefined`: git calls the text bad. */
function native(config: string): string[] | undefined {
  const args = ['config', '--file', '-', '--null', '--list'];
  const env = { PATH: process.env.PATH, HOME: tmpdir(), GIT_CONFIG_NOSYSTEM: '1' };
  const { status, stdout } = spawnSync('git', args, { env, input: config, encoding: 'utf8' });
  return status === 0 ? stdout.split('\0').slice(0, -1) : undefined;
}
function rifty(config: string): string[] | undefined {
  try {
    return configEntries(config).map(({ section, subsection, name, value }) => {
      const key = [section, ...(subsection === undefined ? [] : [subsection]), name].join('.');
      return value === undefined ? key : `${key}\n${value}`;
    });
  } catch {
    return undefined;
  }
}

const HEADERS = [
  ...['[core]', '[Core]', '[a.b]', '[a-1]', '[remote "Or/i.gin"]', '[a  "q\\"\\\\\\x"]', '[a ""]'],
  ...['[ core]', '[core ]', '[core', '[a "b]', '[a_b]', '[a "b" ]', '[]', '[a "]"]'],
];
const NAMES = ['name', 'Name', 'n-1', 'n', '1n', 'n_1', '-n', ''];
const VALUES = [
  ...['true', '', 'a b', ' a ', '"a"', '" a "', 'a" # "b # c', 'a;b', '"a;b"', '\\"a\\"', 'a\\\\'],
  ...[
    'a\\tb\\nc',
    'a\\\n  b',
    '"a\\\nb"',
    '"a',
    'a"',
    'a \\\n',
    'a\u00a0',
    'a\u2028b = c',
    'é',
    '[x]',
  ],
  ...['a = b', '+refs/heads/*:refs/remotes/origin/*', '# c', '\\\nname = x', 'a\\\\\\\nb'],
];
const COMMENTS = ['# c', '; name = x', '  # [x]', '#', '# a\\', '# a\u2028[x]'];

it('1000 random texts', () => {
  let state = 1;
  const pick = <T>(from: readonly T[]): T => {
    state = (Math.imul(state ^ (state >>> 15), 0x2c1b3c6d) + 0x6d2b79f5) >>> 0;
    return from[((state ^ (state >>> 13)) >>> 0) % from.length] as T;
  };
  // A bad piece ends the text for git, so most of them are good ones.
  const header = () => (pick([1, 2, 3, 4, 5, 6]) === 1 ? pick(HEADERS) : pick(HEADERS.slice(0, 7)));
  const name = () => (pick([1, 2, 3, 4, 5, 6]) === 1 ? pick(NAMES) : pick(NAMES.slice(0, 4)));
  const setting = () => `${name()}${pick([' = ', '=', '\t=\t', ' =', '', ' '])}${pick(VALUES)}`;
  const line = () =>
    pick([
      setting,
      setting,
      header,
      () => `${header()} ${setting()}`,
      name,
      () => pick(COMMENTS),
    ])();
  let good = 0;
  for (let i = 0; i < 1000; i++) {
    const lines = Array.from({ length: pick([1, 2, 3, 4]) }, line);
    const text =
      ['[first]', ...lines].join(pick(['\n', '\n', '\r\n', '\n\n\t'])) + pick(['', '\n']);
    const expected = native(text);
    if (expected) good++;
    expect(rifty(text), JSON.stringify(text)).toEqual(expected);
  }
  expect(good).toBeGreaterThan(300);
}, 60_000);

it('a value `git config` wrote here without escapes is read as written', () => {
  const [entry] = configEntries('[alias]\n\tx = a\\d');
  expect(entry?.value).toBe('a\\d');
});
