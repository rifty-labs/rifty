/** Patterns beside `git check-ignore`, each in a directory of its own: one git answers for all. */
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { VfsError } from '@riftydev/vfs';
import { MemoryFsSync, linkView } from '@riftydev/vfs/internal';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { IgnoreRules } from '../src/ignore-rules.ts';
import { vfsToGitFs } from '../src/index.ts';

const root = mkdtempSync(join(tmpdir(), 'rifty-ignore-patterns-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const env = { PATH: process.env.PATH, HOME: root, GIT_CONFIG_NOSYSTEM: '1', LC_ALL: 'C' };
let made = 0;

function memory(files: Readonly<Record<string, string>>) {
  const disk = linkView(new MemoryFsSync());
  for (const [path, text] of Object.entries(files)) {
    disk.mkdirSync(join('/r', path, '..'), { recursive: true });
    disk.writeFileSync(join('/r', path), new TextEncoder().encode(text));
  }
  return { disk, rules: new IgnoreRules({ fs: vfsToGitFs(disk), dir: '/r', gitdir: '/r/.git' }) };
}

/** `rules[i]` is the `.gitignore` of directory `i`; `names` are asked in each, a `/` ends a directory. */
async function same(rules: readonly string[], names: readonly string[], ignorecase = false) {
  const cwd = join(root, String(made++));
  const config = `[core]\n\tignorecase = ${ignorecase}\n`;
  const files: Record<string, string> = { '.git/config': config };
  const asked: string[] = [];
  mkdirSync(cwd);
  spawnSync('git', ['init', '-q'], { cwd, env });
  writeFileSync(join(cwd, '.git/config'), config);
  for (const [i, text] of rules.entries()) {
    files[`${i}/.gitignore`] = text;
    mkdirSync(join(cwd, String(i)));
    writeFileSync(join(cwd, `${i}/.gitignore`), text);
    for (const name of names) {
      asked.push(`${i}/${name}`);
      if (name.endsWith('/')) mkdirSync(join(cwd, String(i), name));
    }
  }
  const input = `${asked.map((path) => path.replace(/\/$/, '')).join('\0')}\0`;
  const args = ['check-ignore', '--no-index', '-z', '--stdin'];
  const git = spawnSync('git', args, { cwd, env, input, encoding: 'utf8', maxBuffer: 1 << 28 });
  if (git.status !== 0 && git.status !== 1) throw new Error(git.stderr);
  const theirs = new Set(git.stdout.split('\0'));
  const { rules: ours } = memory(files);
  const wrong: string[] = [];
  for (const path of asked) {
    const bare = path.replace(/\/$/, '');
    const answer = await ours.cover(bare, path.endsWith('/'));
    const [, at, name] = /^(\d+)\/(.*)$/s.exec(path) as unknown as [string, string, string];
    if (answer !== theirs.has(bare)) {
      wrong.push(`${JSON.stringify(rules[Number(at)])} ${JSON.stringify(name)}: rifty ${answer}`);
    }
  }
  expect(wrong).toEqual([]);
  return theirs.size;
}

const NAMES = [
  ...['a', 'b', 'c', 'e', 'z', 'A', 'B', 'C', 'é', 'É', '0', '5', '-', '_', ']', '[', ':', '!'],
  ...['^', '\\', '*', '#', '\t', ' ', 'ab', 'aa', 'ax', 'xa', 'a-', 'a]', '[]', '[a]', ':]', 'a '],
  ...[
    'b ',
    'c ',
    'a  ',
    'd  e',
    'f\t',
    'c\r',
    'a.js',
    '#b',
    '!c',
    'a*',
    'a*b',
    'axb',
    'x]',
    'bone',
  ],
  ...['a b', 'a\tb', 'a\vb', 'a\fb', 'a_b', 'a1b', 'gone', 'd/', 'x/a', 'x/b', 'x/y/a', 'x/y/b'],
  ...['x/a/f', 'x/y/z/a', 'd/-', 'd/a/b', 'd/x/b', 'd/x/y/b', 'dx/b', 'A/a', 'd/A'],
];
const LINES = [
  ...['[!g]one\n[^g]one', '?', '??', '[é]', '\ufeffa\nb\r\nc\r\r', '#a\n\\#b\n\\!c\n!\n/', '//a'],
  ...['a  \nb\\ \nc\\  \nd \\ e\nf\t', 'a\\\\ ', '\\  ', './b', 'c//', 'x/a', 'x/a/', '/a', 'a/'],
  ...['**/a', 'd/**', 'd/**/b', 'd**b', 'd**/b', 'd/**b', '***/a', 'd/***', 'd/***/b', '**/**/a'],
  ...['d/**/**/b', '**\n!a', '/**', '**/', 'd/*', 'd*/b', '*/b', '*.js\n!a.js', '*\n!*/\n!*.js'],
  ...[
    'x\n!x/a',
    'x/*\n!x/a',
    '[a-c]',
    '[a-]',
    '[-a]',
    '[c-a]',
    '[]a]',
    '[!]a]',
    '[]-a]',
    '[a-c-e]',
  ],
  ...[
    '[\\]]\n[\\\\]',
    '[a-\\]]',
    '[a\\-c]',
    '[ab',
    '[]',
    'd[/]a',
    'd[!x]a',
    '[[:alpha:]]',
    '[[-a]',
  ],
  ...['[[:nope:]]', '[[::]]', '[[:alpha]', '[[:]x', '[a[:digit:]-z]', '[a-[:alpha:]]', '[[:a:]b]'],
  ...['a[[:space:]]b', 'a[[:punct:]]b', '\\a\\*', 'a\\', 'x\\/a', 'x/**\\/a', '**\\/a', 'a\0b'],
  ...['A\n[B]\n\\C', 'a\n[b]', '[A-C]\n[[:upper:]]x', '[[:lower:]]x', '[C-A]', '[c-A]', 'É'],
];
describe.each([false, true])('ignorecase = %s', (ignorecase) => {
  it('lines of every kind', async () => {
    expect(await same(LINES, NAMES, ignorecase)).toBeGreaterThan(LINES.length);
  });

  it('random sets, stars and escapes', async () => {
    let state = ignorecase ? 20_261 : 20_260;
    const pick = (from: readonly string[]): string => {
      state = (Math.imul(state ^ (state >>> 15), 0x2c1b3c6d) + 0x6d2b79f5) >>> 0;
      return from[((state ^ (state >>> 13)) >>> 0) % from.length] as string;
    };
    const some = (counts: string, make: () => string): string =>
      Array.from({ length: Number(pick([...counts])) }, make).join('');
    const members = [
      ...['a', 'b', 'c', 'A', 'z', '0', '5', '-', '-', '-', ']', '[', '[:', ':]', ':', '!', '^'],
      ...[
        '\\',
        '\\]',
        '\\-',
        '[:alpha:]',
        '[:digit:]',
        '[:upper:]',
        '[:x:]',
        '[:punct:]',
        ' ',
        '/',
      ],
    ];
    const set = (): string =>
      `[${pick(['', '', '!', '^'])}${some('123456', () => pick(members))}${pick([']', ']', ']', ']', ''])}`;
    const pieces = [
      ...['*', '*', '**', '***', '?', 'a', 'b', 'A', '\\', '\\*', '\\A', '/', '/', '**/', '/**'],
      ...[' ', '\\ ', '\t', '\r', '!', '#', 'é', '['],
    ];
    const piece = (): string => {
      const text = pick(pieces);
      return text === '[' ? set() : text;
    };
    const lines = Array.from({ length: 1500 }, (_, i) =>
      i % 2
        ? some('1234567', piece)
        : `${pick(['', '', 'x', '*', 'd/'])}${set()}${some('01', piece)}`,
    );
    expect(await same(lines, NAMES, ignorecase)).toBeGreaterThan(lines.length);
  });
});

it('each file is read once, also by questions side by side', async () => {
  const { disk, rules } = memory({
    '.git/config': '',
    '.gitignore': 'a',
    'd/.gitignore': 'b',
    'e/.gitignore': 'c',
  });
  const read = vi.spyOn(disk, 'readFileBytesSync');
  await Promise.all(Array.from({ length: 50 }, (_, i) => rules.cover(`d/f/${i}`, false)));
  expect(read.mock.calls.map(([path]) => path).sort()).toEqual([
    '/r/.git/config',
    '/r/.gitignore',
    '/r/d/.gitignore',
  ]);
});

it('.git/info/exclude is read only where no .gitignore decides', async () => {
  const { disk, rules } = memory({ '.gitignore': 'a\nd/*', '.git/info/exclude': '!a\nb' });
  const read = vi.spyOn(disk, 'readFileBytesSync');
  expect(await rules.cover('a', false)).toBe(true);
  expect(read).not.toHaveBeenCalledWith('/r/.git/info/exclude');
  expect(await rules.cover('b', false)).toBe(true);
  expect(read).toHaveBeenCalledWith('/r/.git/info/exclude');
});

// ENOENT: the file goes away after it was seen; its rules are not known to be none.
const FILES = ['.gitignore', 'd/.gitignore', '.git/info/exclude', '.git/config'];
it.each([
  ...FILES.map((file) => ['EIO', file] as const),
  ...FILES.slice(0, 3).map((file) => ['ENOENT', file] as const),
])('%s of %s is no answer', async (code, broken) => {
  const text = {
    '.gitignore': '',
    'd/.gitignore': '',
    '.git/info/exclude': '',
    '.git/config': '',
  };
  const { disk, rules } = memory(text);
  const real = disk.readFileBytesSync.bind(disk);
  vi.spyOn(disk, 'readFileBytesSync').mockImplementation((path) => {
    if (path === `/r/${broken}`) throw new VfsError(code, path, 'injected');
    return real(path);
  });
  await expect(rules.cover('d/a', false)).rejects.toThrow('injected');
});

// Tried one after another these would outlast any timeout.
it('many * and sets on a long name', async () => {
  const { rules } = memory({
    '.gitignore': `${'*a'.repeat(40)}*b\n${'**/a/'.repeat(30)}b\n${'[ab]*'.repeat(40)}c\n`,
  });
  expect(await rules.cover('a'.repeat(250), false)).toBe(false);
  expect(await rules.cover(`${'a/'.repeat(300)}c/d`, false)).toBe(false);
});
