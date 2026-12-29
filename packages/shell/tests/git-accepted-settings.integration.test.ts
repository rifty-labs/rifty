import { beforeAll, expect, it } from 'vitest';
import { ACCEPTED } from '../src/commands/_git-settings.ts';
import { Repo, base, session } from './_host-git.ts';

/** Values of every key `-c` takes. A key that acts in one verb and is passed over in another is refused instead. */
const VALUES: Record<string, string[]> = {
  'user.name': ['Zed'],
  'user.email': ['z@example.invalid'],
  'core.abbrev': ['12', 'no'],
  'core.hookspath': ['/dev/null'],
  'core.quotepath': ['false'],
  'init.defaultbranch': ['trunk'],
  'advice.detachedhead': ['false'],
  'advice.ignoredhook': ['false'],
  'advice.nestedtag': ['false', '00', ''],
  'log.date': ['iso'],
  'log.decorate': ['short', 'full'],
  'log.abbrevcommit': ['true'],
  'diff.renames': ['false'],
  'diff.renamelimit': ['1'],
  'checkout.guess': ['false'],
  'push.default': ['nothing'],
  'push.autosetupremote': ['true'],
  'merge.ff': ['false', 'only'],
  'pull.ff': ['only'],
  'pull.rebase': ['false'],
  // rifty's own: the order of the proxies is in `git-proxy-order.integration.test.ts`.
  'http.corsproxy': ['http://127.0.0.1:9/p'],
  'apply.whitespace': ['nowarn', 'warn'],
  'color.ui': ['never', 'auto'],
  'branch.autosetupmerge': ['false', 'true', 'simple'],
  'submodule.recurse': ['false'],
  'core.autocrlf': ['false'],
  'core.filemode': ['true', 'false'],
  'core.fsmonitor': ['false'],
  'core.ignorecase': ['false'],
  'core.longpaths': ['true'],
  'core.pager': ['cat', ''],
  'safe.directory': ['*'],
  'credential.helper': [''],
  'commit.gpgsign': ['false'],
  'gc.auto': ['0'],
  'maintenance.auto': ['false'],
  'tag.gpgsign': ['false'],
  'tag.forcesignannotated': ['false'],
};

const LINES = [
  ['status'],
  ['status', '-s'],
  ['log', '-3'],
  ['log', '--oneline', '-3'],
  ['log', '-2', '--stat'],
  ['show'],
  ['diff'],
  ['diff', '--stat'],
  ['diff', '--cached', '--stat'],
  ['diff', '--cached', '--name-status'],
  ['diff', 'HEAD~1', 'HEAD', '--name-status'],
  ['branch'],
  ['rev-parse', '--short', 'HEAD'],
  ['push'],
  ['commit', '-m', 'one\n\n\n# two'],
  ['log', '-1', '--format=%an %ae %cn %ce %B'],
  ['commit', '-am', 'rest'],
  ['tag', '-a', 'nested', '-m', 'n', 'v1'],
  ['checkout', 'v1'],
  ['switch', '--detach', 'main'],
  ['checkout', 'only-remote'],
  ['checkout', '-b', 'here'],
  ['branch', 'there', 'main'],
  ['checkout', '-b', 'tracks', 'origin/only-remote'],
  ['checkout', 'main'],
  ['add', '.'],
  ['commit', '-qm', 'all'],
  ['cherry-pick', 'side'],
  ['revert', 'HEAD'],
  ['log', '-2', '--format=%H %an %cn %B'],
  ['reset', '--hard', 'HEAD~2'],
  ['merge', 'side'],
  ['branch', '-v'],
  ['log', '-9', '--format=%H %an %cn %B'],
  ['init', '-q', 'new'],
  ['-C', 'new', 'branch', '--show-current'],
];

beforeAll(() => {
  new Repo(base)
    .mkdir('.')
    .git('init', '-q', '-b', 'main')
    .git('config', 'user.name', 'Local')
    .git('config', 'user.email', 'local@example.invalid')
    .write('a.js', 'one\n')
    .git('add', '.')
    .git('commit', '-qm', 'base')
    .git('checkout', '-qb', 'side')
    .write('side.txt', 's')
    .git('add', '.')
    .git('commit', '-qm', 'side')
    .git('checkout', '-q', 'main')
    .write('жук.txt', 'q\n')
    .write('gone.txt', '1\n2\n3\n')
    .write('crlf.txt', 'a\r\nb\r\n')
    .git('add', '.')
    .git('commit', '-qm', 'three')
    .git('tag', '-a', 'v1', '-m', 'v1')
    .git('config', 'remote.origin.url', 'http://127.0.0.1:9/none')
    .git('config', 'remote.origin.fetch', '+refs/heads/*:refs/remotes/origin/*')
    .git('update-ref', 'refs/remotes/origin/only-remote', 'HEAD')
    .write('.git/hooks/pre-commit', '#!/bin/sh\necho hook\n')
    .chmod('.git/hooks/pre-commit', 0o755)
    .write('.git/hooks/post-commit', '#!/bin/sh\n')
    .git('mv', 'gone.txt', 'new.txt')
    .write('g3.txt', '5\n')
    .git('add', '-A')
    .write('a.js', 'edit\n')
    .write('crlf.txt', 'a\r\nb\r\nc\r\n')
    .write('u/one', '1')
    .write('u/two', '2');
});

const NOBODY = {
  GIT_AUTHOR_NAME: undefined,
  GIT_AUTHOR_EMAIL: undefined,
  GIT_COMMITTER_NAME: undefined,
  GIT_COMMITTER_EMAIL: undefined,
};
type Said = { code: number; out: string; err: string };
async function answers(setting: string[]) {
  const { git, rifty } = await session(
    () => {},
    LINES.map((line) => [...setting, ...line]),
    '',
    NOBODY,
  );
  const plain = (said: unknown[]) =>
    (said as Said[]).map(({ code, out, err }) => ({ code, out, err }));
  return { git: plain(git.said), rifty: plain(rifty.said) };
}

it('every accepted key has its values here', () => {
  expect(Object.keys(VALUES).sort()).toEqual([...ACCEPTED].sort());
});

/** Declared in compat git.md: 7 digits in these verbs; no `index` line and no quoted name in a patch; no hook but of a plain
 * `commit`. The words for a server that is not there are rifty's own. */
const DECLARED: Record<string, RegExp> = {
  'core.abbrev': /^(diff|show|checkout|switch|tag|merge|branch|revert|reset|cherry-pick)\b/,
  'core.quotepath': /^show$/,
  'advice.ignoredhook': /^(commit -a|revert|cherry-pick)/,
  'core.hookspath': /^(revert|cherry-pick)/,
  'push.autosetupremote': /^push$/,
};
it(
  'a setting changes the answer of a verb where it changes that of git',
  { timeout: 60_000 },
  async () => {
    const before = await answers([]);
    const wrong: string[] = [];
    for (const [key, values] of Object.entries(VALUES))
      for (const value of values) {
        const after = await answers(['-c', `${key}=${value}`]);
        for (const [i, words] of LINES.entries()) {
          const line = words.join(' ');
          const changed = (who: 'git' | 'rifty') =>
            JSON.stringify(before[who][i]) !== JSON.stringify(after[who][i]);
          const same = (at: typeof after) =>
            JSON.stringify(at.git[i]) === JSON.stringify(at.rifty[i]);
          // Where the two differ anyway, both change or neither does.
          if (same(after) || (!same(before) && changed('git') === changed('rifty'))) continue;
          if (DECLARED[key]?.test(line)) continue;
          wrong.push(
            `-c ${key}=${value} ${line}: ${JSON.stringify([after.git[i], after.rifty[i]])}`,
          );
        }
      }
    expect(wrong).toEqual([]);
  },
);
