/** The reader and the writer beside `git config`: random texts of the pieces a config is made of. */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, onTestFinished } from 'vitest';
import {
  configEntries,
  configValue,
  configWith,
  configWithout,
  linkEntries,
} from '../src/config-text.ts';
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
      // Above the first header there is no section.
      const parts = section === '' ? [name] : [section, subsection, name];
      const key = parts.filter((part) => part !== undefined).join('.');
      return value === undefined ? key : `${key}\n${value}`;
    });
  } catch {
    return undefined;
  }
}

function random(seed: number) {
  let state = seed;
  const below = (n: number): number => {
    state = (Math.imul(state ^ (state >>> 15), 0x2c1b3c6d) + 0x6d2b79f5) >>> 0;
    return ((state ^ (state >>> 13)) >>> 0) % n;
  };
  return { below, pick: <T>(from: readonly T[]): T => from[below(from.length)] as T };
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
  const { pick } = random(1);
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

it('300 random texts after `git config <key> <value>`', () => {
  const home = mkdtempSync(join(tmpdir(), 'rifty-config-'));
  onTestFinished(() => rmSync(home, { recursive: true }));
  const file = join(home, 'config');
  const set = (text: string, key: string, value: string): string | undefined => {
    writeFileSync(file, text);
    const args = ['config', '--file', file, key, value];
    const env = { PATH: process.env.PATH, HOME: home, GIT_CONFIG_NOSYSTEM: '1' };
    return spawnSync('git', args, { env }).status === 0 ? readFileSync(file, 'utf8') : undefined;
  };
  const { below, pick } = random(7);
  const some = (from: readonly string[]) =>
    Array.from({ length: below(5) }, () => pick(from)).join('');
  const lines = [
    ...['[gui]', '[GUI]', '[gui] # c', '[gui "l1"]', '[gui.l1]', '[branch  "a\\"b"] ; c', '[x]'],
    ...['name = old', ' Name\t= old # c', 'name', 'l1 = a \\\n  b', 'l1 = "a;b"', '# c', '; name'],
    ...['[gui] name = old', '', 'other = 1', '[gui][x]', '[x][gui]', 'other = a\\'],
  ];
  const keys = ['gui.name', 'Gui.NAME', 'gui.l1', 'gui.l1.name', 'branch.a"b.l1'];
  const wrong = ['name', 'gui.', '.name', 'gui.a_b', 'gui.1l', 'g_i.name', 'gui.a\nb.name'];
  // Beside a header isomorphic-git does not know the setting gets a section of its own; git uses the old one.
  const byKey = (list?: string[]) =>
    list
      ?.map((entry) => ({ entry, name: entry.split('\n')[0] ?? '' }))
      .sort((a, b) => (a.name < b.name ? -1 : Number(a.name > b.name)))
      .map(({ entry }) => entry);
  let written = 0;
  for (let i = 0; i < 300; i++) {
    const text =
      Array.from({ length: below(7) }, () => pick(lines)).join(pick(['\n', '\n', '\r\n'])) +
      pick(['', '\n']);
    const sub = some(['a', ' ', '\\', '"', '#', ']', '.', '$&']);
    const key = pick([() => pick(keys), () => `branch.x${sub}.merge`, () => pick(wrong)])();
    const value = some(['a', ' ', '\\', '"', '#', ';', '\n', '\t', '\r', '=', '[x]', 'é', '$&']);
    const label = JSON.stringify({ text, key, value });
    const expected = set(text, key, value);
    if (expected === undefined) {
      // Of several values git replaces none; here the last one goes.
      const [listed, asked] = [native(text), key.toLowerCase()];
      const several = listed?.filter((entry) => entry.split('\n')[0]?.toLowerCase() === asked);
      if (listed && (several?.length ?? 0) < 2) {
        expect(() => configWith(text, key, value), label).toThrow('invalid key');
      }
      continue;
    }
    written++;
    const ours = configWith(text, key, value);
    expect(rifty(ours), label).toEqual(native(ours));
    // A `\` at the end of the file takes git's new line into its own value.
    if (/\\\n?$/.test(text)) continue;
    expect(configValue(ours, key), label).toBe(value);
    expect(byKey(native(ours)), label).toEqual(byKey(native(expected)));
  }
  expect(written).toBeGreaterThan(120);
}, 60_000);

it('the last of several values counts, and is the one replaced', () => {
  const text = '[a]\n\tx = 1\n\tx = 2\n';
  expect(configValue(text, 'a.x')).toBe('2');
  expect(configWith(text, 'a.x', '3')).toBe('[a]\n\tx = 1\n\tx = 3\n');
});

it('a new setting goes last in its section: git has pairs of keys where the later one counts', () => {
  const text = '[core]\n\tcommentChar = !\n[x]\n';
  const expected = '[core]\n\tcommentChar = !\n\tcommentString = "#"\n[x]\n';
  expect(configWith(text, 'core.commentString', '#')).toBe(expected);
});

it('beside a header isomorphic-git does not know the setting goes under one of its own', () => {
  const set = (text: string) => configWith(text, 'core.x', '1');
  const own = '[core]\n\tx = 1\n';
  // Nothing else comes into its sight.
  expect(set('[core] # c\n\ty = 2\n')).toBe(`[core] # c\n\ty = 2\n${own}`);
  expect(set('[core] # c\r\n\tx = 2\r\n\ty = 2\r\n')).toBe(`[core] # c\r\n\ty = 2\r\n${own}`);
  expect(set('[core] x = 2\n\ty = 2')).toBe(`[core] \n\ty = 2\n${own}`);
});

it('a section goes from its header to the next one, by the case it is written in, as in git', () => {
  const home = mkdtempSync(join(tmpdir(), 'rifty-config-'));
  onTestFinished(() => rmSync(home, { recursive: true }));
  const file = join(home, 'config');
  const others = [
    '[Remote "o"]',
    '[remote.O]',
    '[remote "O"]',
    '[core] # c',
    '[user]\t; c',
    '# [x]',
  ];
  const same = ['[remote.o]', '[remote  "o"] # c', '[remote\t"o"]'];
  for (const below of [...others, ...same]) {
    const text = `[a]\n\tx = 1\n[remote "o"] # c\n\turl = u \\\n  v\n${below}\n\ty = 2\n`;
    writeFileSync(file, text);
    spawnSync('git', ['config', '--file', file, '--remove-section', 'remote.o']);
    expect(native(configWithout(text, 'remote.o')), below).toEqual(
      native(readFileSync(file, 'utf8')),
    );
  }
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

it('git and rifty read the address of a remote as it was given', async () => {
  const pieces = ['"', '#', ';', ' ', '\\', 'a'];
  const urls = pieces.flatMap((a) => pieces.flatMap((b) => pieces.map((c) => `${a}${b}x:${c}`)));
  const vfs = memoryVfs();
  const git = makeGit({ fs: gitFsOf(vfs), dir: '/r' });
  await git.init();
  for (const [i, url] of urls.entries()) {
    await git.addRemote(`r${i}`, url);
    const config = await vfs.readFileText('/r/.git/config');
    expect(configValue(config, `remote.r${i}.url`), url).toBe(url);
  }
  expect(native(await vfs.readFileText('/r/.git/config'))).toEqual(
    expect.arrayContaining(urls.map((url, i) => `remote.r${i}.url\n${url}`)),
  );
});

it('a file that is not .git/config: an escape git does not know is a bad line, others are not', () => {
  const pieces = ['\\', '\\\\', '\\"', '"', '\\t', '\\q', '\\\n', '\\\r\n', '\\\rx', 'a', ' ', '#'];
  const { below, pick } = random(7);
  let refused = 0;
  const texts = Array.from(
    { length: 300 },
    () => `[a]\nx = ${Array.from({ length: 1 + below(5) }, () => pick(pieces)).join('')}\ny = z\n`,
  );
  for (const text of texts) {
    const read = () => linkEntries(text, 'config.worktree').map(({ value }) => value);
    const real = native(text)?.map((entry) => /\n(.*)/s.exec(entry)?.[1]);
    if (real) expect(read(), text).toEqual(real);
    else {
      refused++;
      expect(read, text).toThrow('in file config.worktree');
    }
  }
  expect(refused).toBeGreaterThan(50);
  expect(refused).toBeLessThan(250);
});
