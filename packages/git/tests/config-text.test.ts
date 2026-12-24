/** `configEntries` beside `git config --list`: random texts of the pieces a config is made of. */
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { expect, it } from 'vitest';
import { configEntries } from '../src/config-text.ts';
import { makeGit } from '../src/git.ts';
import { gitFsOf, memoryVfs } from './memory-fs.ts';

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

it('setConfig writes any value so that git and getConfig read it back', async () => {
  const vfs = memoryVfs();
  const g = makeGit({ fs: gitFsOf(vfs), dir: '/r' });
  await g.init();
  // No CR: isomorphic-git does not find a line with one when it is set again.
  const pieces = ['a', ' ', '\\', '"', '#', ';', '\n', '\t', '=', '[x]', 'é', "'", '$&'];
  let state = 7;
  const below = (n: number): number => {
    state = (Math.imul(state ^ (state >>> 15), 0x2c1b3c6d) + 0x6d2b79f5) >>> 0;
    return ((state ^ (state >>> 13)) >>> 0) % n;
  };
  const some = (from: readonly string[]) =>
    Array.from({ length: below(5) }, () => from[below(from.length)]).join('');
  const written = new Map<string, string>();
  for (let i = 0; i < 300; i++) {
    // No line break in a subsection: git has no way to write one.
    const sub = some(['a', ' ', '\\', '"', '#', ']', '.', '$&']);
    const key = below(2) ? `gui.${'abcdefgh'[below(8)]}` : `branch.x${sub}.description`;
    const value = some(pieces);
    await g.setConfig(key, value);
    written.set(key, value);
    expect(await g.getConfig(key), JSON.stringify({ key, value })).toBe(value);
  }
  const listed = native(await vfs.readFileText('/r/.git/config'));
  for (const [key, value] of written) expect(listed, key).toContain(`${key}\n${value}`);
});

it('what stands at the end of the file ends there', () => {
  for (const end of ['x = ping\\', 'x = "a" \\', '# c\\']) {
    expect(rifty(`[a]\n${end}`), end).toEqual(native(`[a]\n${end}`));
  }
});

it('a long run of blanks is passed once', () => {
  // Looked at again from every blank it takes most of a minute, past the time a test has.
  expect(configEntries(`[a]\nx =${' '.repeat(200_000)}b${' '.repeat(200_000)}c`)).toHaveLength(1);
});

it('a `\\` before no escape is kept, as older texts have it', () => {
  const [entry] = configEntries('[alias]\n\tx = a\\d');
  expect(entry?.value).toBe('a\\d');
});
