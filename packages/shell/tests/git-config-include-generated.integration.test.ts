import { fileURLToPath } from 'node:url';
/**
 * Generated trees of included config files beside git 2.53: nesting, cycles, missing files, every
 * kind of `includeIf`, repeated keys, subsections, case, quotes and escapes in paths. What
 * `config --list --show-origin`, `--get` and `--get-all` print, and their status, is git's.
 * A red names its seed: `INCLUDE_SEED=<n> INCLUDE_TREES=1` runs that tree alone.
 */
import { expect, it } from 'vitest';
import { type Repo, both, recordIn } from './_git-include-pair.ts';

recordIn(fileURLToPath(new URL('fixtures/git-config-include-generated.json', import.meta.url)));

const FIRST = Number(process.env.INCLUDE_SEED ?? 1);
const TREES = Number(process.env.INCLUDE_TREES ?? 60);

function randomOf(seed: number): () => number {
  let a = Math.imul(seed, 2654435761);
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** The files a tree may have; `.git/config` is git's own with lines after it. */
const FILES = ['.git/config', '.git/a', '.git/sub/b', 'c', '~/h', 'abs'];
/** How a directive names a file: relative ones resolve from where they stand, or are missing. */
const PATHS = [
  'a',
  'sub/b',
  '../c',
  '../.git/a',
  'b',
  '../../c',
  'config',
  'nope',
  '@R@/.git/a',
  '@R@/abs',
  '~/h',
  '"sub/b"',
  'a # comment',
  '"su\\b/b"',
  'sub/./b',
  '.git/sub/b',
];
const CONDITIONS = [
  'gitdir:**',
  'gitdir:.git',
  'gitdir/i:**/.GIT',
  'gitdir:@R@/',
  'gitdir:elsewhere/',
  'gitdir:./',
  'gitdir:~/',
  'onbranch:main',
  'onbranch:m*',
  'onbranch:feat/',
  'onbranch:other',
  'hasconfig:remote.*.url:https://e.com/**',
  'hasconfig:remote.*.url:nothing',
  'foo:bar',
];
const HEADERS = ['[k]', '[k "Sub"]', '[K "sub"]', '[k.Old]', '[k "a\\"b"]'];
const KEYS = ['v', 'V', 'w'];
const VALUES = ['1', 'two words', '"quoted # not a comment"', 'x\\ty', 'last ; comment', ''];

function generate(seed: number) {
  const random = randomOf(seed);
  const pick = <T>(list: readonly T[]): T => list[Math.floor(random() * list.length)] as T;
  const files: Record<string, string> = {};
  for (const file of FILES) {
    if (file !== '.git/config' && random() < 0.2) continue;
    let text = '';
    for (let n = 1 + Math.floor(random() * 6); n > 0; n--) {
      const roll = random();
      if (roll < 0.3) text += `[include]\n\tpath = ${pick(PATHS)}\n`;
      else if (roll < 0.55) text += `[includeIf "${pick(CONDITIONS)}"]\n\tpath = ${pick(PATHS)}\n`;
      else if (roll < 0.6) text += '[remote "o"]\n\turl = https://e.com/x\n';
      else text += `${pick(HEADERS)}\n\t${pick(KEYS)} = ${pick(VALUES)}\n`;
    }
    files[file] = text;
  }
  const branch = random() < 0.5 ? 'main' : 'feat/x';
  return { files, branch };
}

const LINES = [
  ['config', '--list', '--show-origin'],
  ['config', '--get', 'k.v'],
  ['config', '--get-all', 'k.Sub.v'],
  ['config', '--show-origin', '--get-all', 'k.old.w'],
  ['config', '--get', 'k.sub.V'],
];
/** The forms git starts a pager for. */
const PAGED = new Set([0, 2, 3].map((at) => JSON.stringify(LINES[at])));
const paged = (line: readonly string[]) => PAGED.has(JSON.stringify(line));

/** Seeds of 5000 that found a defect: a fatal of hasconfig: git meets after a cycle before it. */
const FOUND = [217, 289, 427, 760, 798, 807, 1133, 1527, 1756];
const seeds = [
  ...Array.from({ length: TREES }, (_, n) => FIRST + n),
  ...(process.env.INCLUDE_SEED ? [] : FOUND),
];
it.each(seeds)('seed %i', async (seed) => {
  const { files, branch } = generate(seed);
  const { '.git/config': own = '', ...rest } = files;
  // The repository's own lines first, as git's init wrote them.
  const head = '[core]\n\trepositoryformatversion = 0\n\tfilemode = true\n\tbare = false\n';
  const setup = (r: Repo) => {
    if (branch !== 'main') r.git('checkout', '-q', '-b', branch);
    r.write('.git/config', head + own);
  };
  const { git, rifty } = await both({ setup, files: rest, lines: LINES });
  const tree = JSON.stringify(files);
  // git 2.53 reads for its pager first, with `onbranch:` false, and the ref store it asks later reads
  // the config again: of a tree that stops git on `onbranch:`'s side, a paged form can print lines,
  // another path or nothing. rifty stops at the fatal every other read of git gives.
  const get = git.said[1] as { code: number; err: string };
  if (
    /onbranch:/.test(tree) &&
    get.code === 128 &&
    /^fatal: (exceeded|remote URLs)/.test(get.err)
  ) {
    const stopped = { code: 128, out: '', err: get.err };
    const mine = rifty.said.map(({ line, ...rest }) =>
      paged(line) ? { line, ...stopped } : { line, ...rest },
    );
    expect(rifty.said, tree).toEqual(mine);
    expect(
      git.said.filter(({ code, line }) => paged(line) && code !== 128),
      tree,
    ).toEqual([]);
    expect(
      rifty.said.filter(({ line }) => !paged(line)),
      tree,
    ).toEqual(git.said.filter(({ line }) => !paged(line)));
    return;
  }
  expect(rifty.said, tree).toEqual(git.said);
});
