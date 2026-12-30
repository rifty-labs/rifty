/** `IgnoreRules` beside `git check-ignore`: random rules over random trees, and the rows that name what they are about. */
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { MemoryFsSync, linkView } from '@riftydev/vfs/internal';
import { afterAll, describe, expect, it } from 'vitest';
import { IgnoreRules } from '../src/ignore-rules.ts';
import { vfsToGitFs } from '../src/index.ts';

const root = mkdtempSync(join(tmpdir(), 'rifty-ignore-rules-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const env = { PATH: process.env.PATH, HOME: root, GIT_CONFIG_NOSYSTEM: '1', LC_ALL: 'C' };

/** A path ending in `/` is an empty directory, a value `{ link }` a symbolic link. */
type Tree = Readonly<Record<string, string | { readonly link: string }>>;
let made = 0;

/** What each side ignores of `tree`, directories with a `/` at the end. A string is a whole config. */
async function both(tree: Tree, ignorecase: boolean | string = false) {
  const cwd = join(root, String(made++));
  mkdirSync(cwd);
  execFileSync('git', ['init', '-q'], { cwd, env });
  const config =
    typeof ignorecase === 'string' ? ignorecase : `[core]\n\tignorecase = ${ignorecase}\n`;
  writeFileSync(join(cwd, '.git/config'), config);
  rmSync(join(cwd, '.git/info'), { recursive: true, force: true });
  const disk = linkView(new MemoryFsSync());
  disk.mkdirSync('/r/.git', { recursive: true });
  disk.writeFileSync('/r/.git/config', new TextEncoder().encode(config));
  const paths = new Set<string>();
  const directory = (path: string): void => {
    if (path === '.' || path === '') return;
    mkdirSync(join(cwd, path), { recursive: true });
    disk.mkdirSync(`/r/${path}`, { recursive: true });
    for (let at = path; at !== '.'; at = dirname(at))
      if (!at.startsWith('.git/')) paths.add(`${at}/`);
  };
  for (const [path, content] of Object.entries(tree)) {
    if (path.endsWith('/')) {
      directory(path.slice(0, -1));
      continue;
    }
    directory(dirname(path));
    if (typeof content === 'string') {
      writeFileSync(join(cwd, path), Buffer.from(content, 'latin1'));
      disk.writeFileSync(`/r/${path}`, Uint8Array.from(Buffer.from(content, 'latin1')));
    } else {
      symlinkSync(content.link, join(cwd, path));
      disk.symlinkSync(content.link, `/r/${path}`);
    }
    if (!path.startsWith('.git/')) paths.add(path);
  }
  paths.delete('.git/');
  const asked = [...paths].sort();
  const input = `${asked.map((path) => path.replace(/\/$/, '')).join('\0')}\0`;
  const args = ['check-ignore', '--no-index', '-z', '--stdin'];
  const native = spawnSync('git', args, { cwd, env, input, encoding: 'utf8' });
  if (native.status !== 0 && native.status !== 1) throw new Error(native.stderr);
  rmSync(cwd, { recursive: true });
  const theirs = new Set(native.stdout.split('\0'));
  const rules = new IgnoreRules({ fs: vfsToGitFs(disk), dir: '/r', gitdir: '/r/.git' });
  const ours: string[] = [];
  for (const path of asked) {
    if (await rules.cover(path.replace(/\/$/, ''), path.endsWith('/'))) ours.push(path);
  }
  return { git: asked.filter((path) => theirs.has(path.replace(/\/$/, ''))), rifty: ours };
}

const same = async (tree: Tree, ignorecase?: boolean | string): Promise<string[]> => {
  const { git, rifty } = await both(tree, ignorecase);
  expect(rifty, JSON.stringify({ tree, ignorecase })).toEqual(git);
  return git;
};

const PLACES: Tree = Object.fromEntries(
  [
    ...['gone', 'one', 'a', 'b', 'é', 'a b', 'a ', ']x', '-x', '^x', '!x', '#x', 'a\\', 'Az', '1z'],
    ...['d/a', 'd/b/c', 'd/b/a/c', 'd/e/', 'x/d/a', 'x/y/d/b', 'foo/bar', 'foo/x/bar', 'foox/bar'],
  ].map((path) => [path, '']),
);
const LINES = [
  ...['[!g]one', '[^g]one', '?', '??', '/a', 'a/', 'd/', '/d/a', 'd/a', 'd/*', 'd/**', '**/a', '*'],
  ...[
    'd/**/c',
    '/*/a',
    '**',
    '**/',
    'foo**/bar',
    'foo**bar',
    '**/d/*',
    '/',
    '//',
    '!',
    '!a',
    'a\\',
  ],
  ...[
    '[]-]x',
    '[]x',
    '[a-c]',
    '[c-a]',
    '[[:alpha:]]',
    '[[:nope:]]z',
    '[[:upper:]]z',
    '[[:digit:]z',
  ],
  ...[
    '[\\]]x',
    '\\!x',
    '\\#x',
    '#x',
    'a\\ ',
    'a ',
    'a\\ b  ',
    'a\t',
    'a\r',
    '\xef\xbb\xbfa',
    'a\0b',
  ],
  ...[
    '[^]x',
    '[!]x',
    '[a-]',
    '[-a]x',
    '[+--]x',
    'x/[/]d',
    'd[/]a',
    'd\\/a',
    '**\\/a',
    'x**\\/a',
    '\xc3\xa9',
    '\xc3?',
    'AZ',
  ],
];

describe('one line', () => {
  it.each(LINES.map((line) => [line]))('%j', async (line) => {
    await same({ ...PLACES, '.gitignore': line });
    await same({ ...PLACES, '.git/info/exclude': `${line}\r\n!nothing` });
    await same({ ...PLACES, 'd/.gitignore': line }, true);
  });
});

const CLASSES = [
  ...['alnum', 'alpha', 'blank', 'cntrl', 'digit', 'graph', 'lower', 'print', 'punct', 'space'],
  ...['upper', 'xdigit'],
];
it.each(CLASSES)('[:%s:] holds the bytes git puts in it', async (name) => {
  const names = Array.from({ length: 127 }, (_, i) => `x${String.fromCharCode(i + 1)}`);
  const tree = Object.fromEntries(names.filter((path) => path !== 'x/').map((path) => [path, '']));
  for (const ignorecase of [false, true]) {
    await same({ ...tree, '.gitignore': `x[[:${name}:]]\n` }, ignorecase);
    await same({ ...tree, '.gitignore': `x[![:${name}:]]\n` }, ignorecase);
  }
});

it('core.ignorecase leaves an escaped letter as it is written', async () => {
  expect(await same({ '.gitignore': '\\A\nB\n', a: '', b: '' }, true)).toEqual(['b']);
});

describe('core.ignorecase in .git/config', () => {
  const tree: Tree = { '.gitignore': 'GONE\n', gone: '' };
  it.each([
    ...['', '[core]\nbare = false', '[core]\n# ignorecase = true', '[core]\nignorecase = false'],
    ...[
      '[core]\nignoreCase = true\nIGNORECASE = no',
      '[core]\nignorecase =',
      '[core]\nignorecase=0',
    ],
    ...['[core]\nignorecase = "off" ; on', '[remote "ignorecase"]\nurl = /ignorecase'],
    ...[
      '[tool]\nignorecase = true',
      '[core "x"]\nignorecase = true',
      '[core.x]\nignorecase = true',
    ],
    ...['[core]\neditor = vi \\\nignorecase = true', '[core] # ] ignorecase = true'],
    ...[
      '[alias]\nignorecase = config core.ignorecase',
      '[core]\neditor = "\\"\\\nignorecase = true"',
    ],
  ])('%j is false', async (config) => {
    expect(await same(tree, config)).toEqual([]);
  });
  it.each([
    ...[
      '[core]\nignorecase = true',
      '[core]\nignoreCase = TRUE',
      '[core]\nignorecase\t=\tyes\t# c',
    ],
    ...['[core]\nignorecase', '[core] ignorecase = on', '[CORE] # c\r\nignorecase = "1"\r\n'],
    ...['[core]\nignorecase = false\n[core]\nignorecase = 1', '[core]\nignorecase = t\\\nrue'],
    ...['[core]\nignorecase = 1\n[tool]\nignorecase = false\n[core "x"]\nignorecase = no'],
  ])('%j is true', async (config) => {
    expect(await same(tree, config)).toEqual(['gone']);
  });
  it.each([
    'bad',
    '+1',
    '01',
    '0x1',
    '1k',
    '2147483648',
    '" true"',
    '"true',
    'bad\nignorecase = true',
  ])('refuses %j: a wrong guess loses a file', async (value) => {
    const disk = linkView(new MemoryFsSync());
    disk.mkdirSync('/r/.git', { recursive: true });
    const put = (path: string, text: string) =>
      disk.writeFileSync(path, new TextEncoder().encode(text));
    put('/r/.gitignore', 'GONE\n');
    put('/r/.git/config', `[core]\n\tignoreCase = ${value}\n`);
    const rules = new IgnoreRules({ fs: vfsToGitFs(disk), dir: '/r', gitdir: '/r/.git' });
    // An open quote is git's own refusal of the line; the others are values rifty does not take.
    const words =
      value === '"true' ? 'bad config line 2 in file .git/config' : 'Not implemented: git.config';
    await expect(rules.cover('gone', false)).rejects.toThrow(words);
  });
});

it('a long run of **/ is one', async () => {
  // No git beside it: its own time grows with the run.
  const disk = linkView(new MemoryFsSync());
  disk.mkdirSync('/r/.git', { recursive: true });
  disk.writeFileSync('/r/.gitignore', new TextEncoder().encode(`${'**/'.repeat(20_000)}gone`));
  const rules = new IgnoreRules({ fs: vfsToGitFs(disk), dir: '/r', gitdir: '/r/.git' });
  expect(await rules.cover('a/b/gone', false)).toBe(true);
  expect(await rules.cover('a/b/kept', false)).toBe(false);
});

describe('files of rules', () => {
  const rows: Record<string, [tree: Tree, ignored: string[]]> = {
    'a directory brought back brings back its files': [
      { '.gitignore': 'gone\n!gone/\n', 'gone/f': '' },
      [],
    ],
    'nothing comes back from an ignored directory': [
      { '.gitignore': 'build/\n!build/x\n', 'build/.gitignore': '!x\n', 'build/x': '' },
      ['build/', 'build/.gitignore', 'build/x'],
    ],
    'a file below brings a directory back': [
      { '.gitignore': '*.log/\n', 'src/.gitignore': '!keep.log/\n', 'src/keep.log/v': '' },
      [],
    ],
    '.gitignore is stronger than info/exclude': [
      { '.git/info/exclude': '*.txt\n', '.gitignore': '!a.txt\n', 'a.txt': '', 'b.txt': '' },
      ['b.txt'],
    ],
    'a pattern with a slash holds from its own file': [
      { 'd/.gitignore': '/a\nb/c\n', 'd/a': '', 'd/x/a': '', 'd/b/c': '', 'd/x/b/c': '' },
      ['d/a', 'd/b/c'],
    ],
    'a link to a directory is no directory': [
      { '.gitignore': 'out/\nto\n', out: { link: 'real' }, to: { link: 'real' }, 'real/': '' },
      ['to'],
    ],
    'a linked .gitignore gives no rules': [
      { rules: 'a\n', 'd/.gitignore': { link: '../rules' }, 'd/a': '' },
      [],
    ],
    'nor does one at the top': [{ rules: 'a\n', '.gitignore': { link: 'rules' }, a: '' }, []],
    'a linked info/exclude gives its rules': [
      { rules: 'a\n', '.git/info/exclude': { link: '../../rules' }, a: '' },
      ['a'],
    ],
    'a directory named .gitignore gives no rules': [{ '.gitignore/a': '', a: '' }, []],
  };
  it.each(Object.keys(rows))('%s', async (name) => {
    const [tree, ignored] = rows[name] as (typeof rows)[string];
    expect(await same(tree)).toEqual(ignored);
  });
});

/** A red names its seed: `IGNORE_SEED=<n> IGNORE_TREES=1` runs that tree alone. */
const FIRST = Number(process.env.IGNORE_SEED ?? 1);
const TREES = Number(process.env.IGNORE_TREES ?? 400);
it(`${TREES} random trees from seed ${FIRST}`, async () => {
  let ignored = 0;
  for (let seed = FIRST; seed < FIRST + TREES; seed++) {
    let state = Math.imul(seed, 0x9e3779b9) >>> 0;
    const below = (n: number): number => {
      state = (Math.imul(state ^ (state >>> 15), 0x2c1b3c6d) + 0x6d2b79f5) >>> 0;
      return ((state ^ (state >>> 13)) >>> 0) % n;
    };
    const pick = <T>(from: readonly T[]): T => from[below(from.length)] as T;
    const many = (max: number, make: () => string): string =>
      Array.from({ length: 1 + below(max) }, make).join('');
    const NAMES = [
      'a',
      'b',
      'ab',
      'ba',
      'A',
      'a.b',
      'é',
      'a-b',
      'b]',
      '[a',
      '!a',
      '#a',
      'a ',
      'a\\b',
    ];
    const name = () => (below(3) ? pick(NAMES) : many(3, () => pick([...'abAB.-]!^ '])));
    const path = (): string =>
      Array.from({ length: 1 + below(3) }, name)
        .map((part) => (part === '.' || part === '..' ? 'a' : part))
        .join('/');
    const set = () =>
      `[${pick(['', '!', '^', ']'])}${many(3, () => pick(['a', 'b', 'A', 'a-b', 'A-B', '.-]', '[:lower:]', '[:upper:]', '[:punct:]', '\\]', '\\a', '-', '[', '/']))}${below(12) ? ']' : ''}`;
    const piece = () =>
      pick([name, () => '*', () => '*', () => '**', () => '?', set, () => '\\*', () => '\\']);
    const pattern = (): string => {
      const parts = Array.from({ length: 1 + below(3) }, () =>
        below(4) ? many(2, () => piece()()) : pick(['**', '*', '***']),
      );
      const text = below(3) ? parts.join('/') : path();
      return `${below(4) ? '' : '!'}${below(4) ? '' : '/'}${text}${below(4) ? '' : '/'}${pick(['', '', '', ' ', '\r', '\\ '])}`;
    };
    const rules = () =>
      Buffer.from(Array.from({ length: 1 + below(4) }, pattern).join('\n')).toString('latin1');
    const tree: Record<string, string> = {};
    const taken = (at: string): boolean =>
      Object.keys(tree).some(
        (has) => has === at || has.startsWith(`${at}/`) || at.startsWith(`${has}/`),
      );
    const put = (at: string, content: string): void => {
      if (!taken(at)) tree[at] = content;
    };
    for (let i = 0; i < 9; i++) put(path(), '');
    put('.gitignore', rules());
    if (below(2)) tree['.git/info/exclude'] = rules();
    for (const at of Object.keys(tree)) {
      const over = dirname(at);
      if (over !== '.' && over !== '.git/info' && !below(3)) put(`${over}/.gitignore`, rules());
    }
    const { git, rifty } = await both(tree, below(4) === 0);
    ignored += git.length;
    expect(rifty, `seed ${seed}: ${JSON.stringify(tree)}`).toEqual(git);
  }
  // One tree run by its seed may ignore nothing.
  if (TREES >= 400) expect(ignored).toBeGreaterThan(TREES);
}, 120_000);
