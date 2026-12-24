/**
 * `git branch` beside the host's git: the same line in both, then git reads both results back.
 * RIFTY_BRANCH_SEED / RIFTY_BRANCH_RUNS choose the generated part.
 */
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { syncMirror } from '@riftydev/vfs';
import { installMemoryFs, resetSyncMirror } from '@riftydev/vfs/internal';
import { beforeAll, expect, it, vi } from 'vitest';
import { Shell } from '../src/index.ts';
import { ENV, Repo, base, both, load, native, root, save, state, typed } from './_host-git.ts';

const commit = (r: Repo, message: string) =>
  r.write('f', message).git('add', 'f').git('commit', '-qm', message);

beforeAll(() => {
  mkdirSync(base);
  const r = new Repo(base)
    .git('init', '-q', '-b', 'main')
    // HOME of git here: no work in the background, whose lock file goes while a row copies `base`.
    .write('../.gitconfig', '[maintenance]\n\tauto = false\n')
    // rifty writes no reflog; without one git says `(no branch)` too.
    .git('config', 'core.logAllRefUpdates', 'false');
  commit(r, 'one').git('branch', 'old').git('branch', 'nest/a').git('checkout', '-qb', 'side');
  commit(r, 'side\nwith a second line\n\nand a body').git('checkout', '-q', 'main');
  commit(r, 'two').git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  commit(r, 'three')
    .git('tag', 'light', 'old')
    .git('tag', '-a', '-m', 'note', 'noted', 'old')
    .git('tag', 'tree', 'HEAD^{tree}')
    .git('update-ref', 'refs/remotes/origin/side', 'old')
    .git('update-ref', 'refs/remotes/origin/far', 'side')
    .git('update-ref', 'refs/remotes/up/main', 'old')
    .git('symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main')
    .git('config', 'remote.origin.url', 'http://127.0.0.1:1/x')
    .git('config', 'remote.origin.fetch', '+refs/heads/*:refs/remotes/origin/*')
    .git('pack-refs', '--all')
    .git('branch', 'loose', 'side')
    .git('branch', '-q', '--set-upstream-to=origin/main', 'main')
    .git('branch', '-q', '--set-upstream-to=origin/side', 'side')
    .git('branch', '-q', '--set-upstream-to=main', 'old')
    .git('config', 'branch.side.description', 'my words')
    .git('config', 'user.name', 'T');
});

/** Keys of a section stand in another order after isomorphic-git writes one. */
const byKey = <T extends { config: string }>(at: T): T => ({
  ...at,
  config: at.config.split('\n').sort().join('\n'),
});
type Side = { code: number | null; out: string; err: string };
/**
 * rifty does not warn of an ambiguous name, the advice is reworded between versions of git, the directory is each side's own, and git says
 * `cannot lock ref` over a loose branch in the way, not over a packed one.
 */
const plain = <T extends Side>(side: T): T => ({
  ...side,
  err: side.err
    .replace(/^hint:.*\n|^warning: refname '.*' is ambiguous\.\n/gm, '')
    .replace(/worktree at '.*'/, "worktree at '<dir>'")
    .replace(/cannot lock ref '.*?': /, ''),
});
/** Before the first commit git 2.56 no longer warns that a branch is not merged to HEAD; 2.53 does. */
const withoutHeadWarning = <T extends Side>(side: T): T => ({
  ...side,
  err: side.err.replace(/^warning: deleting branch .*\n.*not yet merged to HEAD\n/gm, ''),
});
/** git 2.56 has a line more on a lost start commit than 2.53. */
const withoutReadError = <T extends Side>(side: T): T => ({
  ...side,
  err: side.err.replace(/^error: Could not read [0-9a-f]{40}\n(?=fatal: not a valid branch)/, ''),
});
async function same(line: string, setup: (r: Repo) => void = () => {}) {
  const pair = await both(setup, line);
  const born = setup !== unborn;
  const git = born ? pair.git : withoutHeadWarning(pair.git);
  const rifty = born ? pair.rifty : withoutHeadWarning(pair.rifty);
  expect(byKey(plain(rifty))).toEqual(byKey(plain(withoutReadError(git))));
  return { git, rifty };
}

const detach = (r: Repo) => r.git('checkout', '-q', '--detach');
const dotted = (r: Repo) => r.git('branch', 'v2./x', 'side');
const PULLS = '+refs/pull/*/head:refs/remotes/origin/*';
const twice = (r: Repo) =>
  r
    .git('config', 'remote.two.url', 'x')
    .git('config', 'remote.two.fetch', '+refs/heads/*:refs/remotes/origin/*');
const unborn = (r: Repo) => r.git('checkout', '-q', '--orphan', 'fresh');
const STATES = { '': () => {}, detached: detach, unborn } as const;

const LINES = [
  // list
  'branch',
  'branch --list',
  'branch -l',
  'branch -r',
  'branch -a',
  'branch --all',
  'branch -v',
  'branch -vv',
  'branch -av',
  'branch -avv',
  'branch -rv',
  'branch -f',
  'branch --no-color',
  'branch --no-column',
  'branch --sort=refname',
  'branch -a --no-color',
  'branch --list s*',
  'branch --list s* old',
  'branch --list nest',
  'branch --list n*a',
  'branch --list [ms]*',
  'branch --list [!fms]*',
  'branch --list ?????',
  'branch --list nope',
  'branch --list HEAD',
  'branch -r --list origin/*',
  'branch -a --list *main',
  'branch -a --list origin/main',
  'branch -v --list side',
  'branch --show-current',
  'branch --show-current x',
  // formatted
  'branch --format=%(refname:short)',
  'branch -r --format=%(refname:short)',
  'branch -a --format=%(refname:short)',
  'branch -a --format=%(refname)|%(refname:)|%(refname:lstrip=1)|%(refname:strip=3)|%(refname:lstrip=-1)|%(refname:lstrip=-9)|%(refname:lstrip=0)',
  'branch --format=%(refname:short)@{%(upstream)}',
  'branch -a --format=%(upstream)|',
  'branch -r --format %(refname:strip=3) --list */f*',
  'branch --format=x',
  'branch --format=',
  'branch --format=x new',
  'branch --format',
  'branch --format=%%a%41%zz%09b%',
  'branch --format=a --format=%(refname)',
  'branch -vv --format=%(refname:short) --list s*',
  'branch --format=%(refname:short) --show-current',
  'branch --format=%(refname:short) -D side',
  // with a commit
  'branch --contains',
  'branch --contains old',
  'branch --contains=side',
  'branch -a --contains side',
  'branch --remotes --contains side --format=%(refname:lstrip=2)',
  'branch --contains side s*',
  'branch -vv --contains old',
  'branch --contains side --contains main',
  'branch --contains noted -l nest/*',
  'branch --contains HEAD~1',
  'branch --contains @',
  'branch --contains @~1 --contains @^2',
  'branch --contains nope',
  'branch --contains tree',
  'branch --contains -a',
  'branch --contains -- side',
  'branch --contains 0123456789012345678901234567890123456789',
  'branch --contains side --track new origin/far',
  // follow
  'branch -u origin/far',
  'branch -uorigin/far old',
  'branch -qu origin/far old',
  'branch --set-upstream-to=origin/far old',
  'branch --set-upstream-to origin/far old',
  'branch -u main side',
  'branch -u refs/heads/main side',
  'branch -u refs/remotes/origin/far side',
  'branch -u origin side',
  'branch -u HEAD side',
  'branch -u side side',
  'branch -u old',
  'branch -u origin/side side',
  'branch -u origin/main main',
  'branch -u old HEAD',
  'branch -u origin/far fresh',
  'branch -u nope side',
  'branch -u nope nope',
  'branch -u light side',
  'branch -u tree side',
  'branch -u main~1 side',
  'branch -u up/main side',
  'branch -u old a b',
  'branch -u side -u main old',
  'branch -u old -r side',
  'branch -u',
  'branch --set-upstream-to',
  'branch --track',
  'branch --track new',
  'branch -t new main',
  'branch -qt new origin/far',
  'branch --track new origin/far',
  'branch --track new HEAD',
  'branch --track new origin',
  'branch --track new light',
  'branch --track new tree',
  'branch --track new main~1',
  'branch --track new nope',
  'branch --track side origin/far',
  'branch --track -f side origin/far',
  'branch --track -f side side',
  'branch --track a..b nope',
  'branch --track -d side',
  'branch -tD side',
  'branch -tf side main',
  'branch -tM old new',
  'branch -qtf side main',
  'branch -tu main side',
  'branch -tt new main',
  'branch -t=direct new main',
  'branch --track= new main',
  'branch --track=x new main',
  // create
  'branch new',
  'branch -- new',
  'branch -q new',
  'branch -v new',
  'branch new old',
  'branch new HEAD~1',
  'branch new HEAD',
  'branch new light',
  'branch new noted',
  'branch new tree',
  'branch new nope',
  'branch new origin/far',
  'branch -q new origin/far',
  'branch new origin/HEAD',
  'branch new up/main',
  'branch new refs/heads/side',
  'branch a/b/c',
  'branch side',
  'branch side old',
  'branch main',
  'branch -f side old',
  'branch -f side',
  'branch -f side nope',
  'branch --force side origin/far',
  'branch -f main old',
  'branch -f new',
  'branch a..b',
  'branch a..b nope',
  'branch HEAD',
  'branch nest',
  'branch nest/a/b',
  'branch -f nest',
  'branch -r foo',
  'branch -a foo',
  'branch -ar',
  'branch -ra',
  // delete
  'branch -d',
  'branch -d old',
  'branch -d nest/a',
  'branch -d side',
  'branch -D side',
  'branch -df side',
  'branch -aD side',
  'branch -raD side',
  'branch -arD origin/far',
  'branch --delete --force loose',
  'branch -d loose',
  'branch -D loose nope old',
  'branch -d nope',
  'branch -d nope old',
  'branch -d main',
  'branch -D main',
  'branch -qD side',
  'branch -q -d old',
  'branch -d -r origin/side',
  'branch -d --remote origin/side',
  'branch -dr origin/HEAD',
  'branch -dr origin/nope',
  'branch -r -d origin/main origin/far',
  // rename
  'branch -m',
  'branch -m new',
  'branch -m side new',
  'branch -m side',
  'branch -m side side',
  'branch -m main',
  'branch -m side nest',
  'branch -m side nest/a/b',
  'branch -m old side',
  'branch -M old side',
  'branch -m -f old side',
  'branch -M old main',
  'branch -M side',
  'branch -M mine',
  'branch --move loose moved',
  'branch -m nope new',
  'branch -m side a..b',
  'branch -m nope a..b',
  'branch -m a b c',
];
it.each(
  Object.entries(STATES).flatMap(([at, setup]) => LINES.map((line) => [line, at, setup] as const)),
)('%s %s', async (line, _, setup) => {
  await same(line, setup);
});

const elsewhere = (r: Repo) => r.git('worktree', 'add', '-q', `${r.dir}-linked`, 'side');
const SETUPS: Record<string, [line: string, setup: (r: Repo) => void]> = {
  'a branch another worktree is on, -D': ['branch -D side', elsewhere],
  'a branch another worktree is on, -f': ['branch -f side old', elsewhere],
  'a branch another worktree is on, -M onto it': ['branch -M main side', elsewhere],
  'the first of two is the upstream of the second': [
    'branch -d old copy',
    (r) => r.git('branch', 'copy').git('branch', '-q', '--set-upstream-to=old', 'copy'),
  ],
  'the remote itself as a start': ['branch new origin', () => {}],
  'the remote itself as a start of checkout -b': ['checkout -b new origin', () => {}],
  'a start that is a branch and a remote': [
    'branch -f side origin',
    (r) => r.git('branch', 'origin'),
  ],
  'the branch HEAD names before its first commit, -f': ['branch -f fresh old', unborn],
  'the branch HEAD names before its first commit, -M': ['branch -M side fresh', unborn],
  'the upstream is gone, -vv': [
    'branch -vv',
    (r) => r.git('update-ref', '-d', 'refs/remotes/origin/side'),
  ],
  'the upstream is gone, -v': [
    'branch -v',
    (r) => r.git('update-ref', '-d', 'refs/remotes/origin/side'),
  ],
  'merged to HEAD, not to the upstream': [
    'branch -d loose',
    (r) =>
      r
        .git('branch', '-f', 'loose', 'main')
        .git('config', 'branch.loose.remote', 'origin')
        .git('config', 'branch.loose.merge', 'refs/heads/side'),
  ],
  'merged to the upstream, not to HEAD': [
    'branch -d side',
    (r) => r.git('update-ref', 'refs/remotes/origin/side', 'side'),
  ],
  'a branch both loose and packed': ['branch -D side', (r) => r.git('branch', '-f', 'side', 'old')],
  'tracking always': ['branch new old', (r) => r.git('config', 'branch.autoSetupMerge', 'always')],
  'tracking always, from the current branch': [
    'branch new',
    (r) => r.git('config', 'branch.autoSetupMerge', 'always'),
  ],
  'a remote branch deleted, a local one of that name': [
    'branch -dr origin/far',
    (r) => r.git('branch', 'origin/far', 'origin/far'),
  ],
  'tracking off': [
    'branch new origin/far',
    (r) => r.git('config', 'branch.autoSetupMerge', 'false'),
  ],
  'a start that is a branch here and at a remote': [
    'branch new origin/far',
    (r) => r.git('branch', 'origin/far', 'old'),
  ],
  'the same start for checkout -b': [
    'checkout -b new same',
    (r) => r.git('branch', 'same').git('tag', 'same'),
  ],
  'a branch renamed onto one with an upstream': [
    'branch -vv',
    (r) => r.git('branch', '-M', 'main', 'side'),
  ],
  'an empty directory where the branch goes': ['branch x', (r) => r.mkdir('.git/refs/heads/x/y')],
  'a packed branch whose name is another and a blank git takes': [
    'branch -D gone',
    (r) => r.git('branch', 'gone').git('branch', 'gone\u00a0', 'side').git('pack-refs', '--all'),
  ],
  'a start whose commit is lost': [
    'branch -f side main~1',
    (r) => {
      const oid = native(r.dir, ['rev-parse', 'main~1']).out.trim();
      r.rm(`.git/objects/${oid.slice(0, 2)}/${oid.slice(2)}`);
    },
  ],
  'a link to nothing among the refs': [
    'branch loose',
    (r) => r.link('missing', '.git/refs/heads/stale'),
  ],
  'follow a ref two remotes fetch, one from outside refs/heads': [
    'branch -u origin/far side',
    (r) => r.git('config', 'remote.two.url', 'x').git('config', 'remote.two.fetch', PULLS),
  ],
  'a format with the text of a field, in a config rifty does not read': [
    'branch --format=%%(upstream)',
    (r) => r.git('config', 'include.path', 'more'),
  ],
  'a switch to a branch isomorphic-git would not name': ['switch v2./x', dotted],
  'a list with a branch isomorphic-git would not name': ['branch -av', dotted],
  'merged to a branch isomorphic-git would not name': [
    'branch -d loose',
    (r) => dotted(r).git('checkout', '-q', 'v2./x'),
  ],
  'HEAD on a branch whose name is another and a blank git takes': [
    'branch -d side',
    (r) => r.git('checkout', '-qb', 'side\u00a0').git('config', '--unset', 'branch.side.merge'),
  ],
  'names git sorts by bytes': [
    'branch',
    (r) =>
      r
        .git('branch', '\u{1f600}')
        .git('branch', '\uffee')
        .git('branch', 'nest-b')
        .git('branch', 'Z'),
  ],
  'the short name of a remote HEAD, a branch in its way': [
    'branch -a --format=%(refname:short)',
    (r) => r.git('branch', 'origin').git('tag', 'main'),
  ],
  'the short name of a remote branch, a branch and a tag in its way': [
    'branch -a --format=%(refname:short)',
    (r) => r.git('branch', 'origin/far').git('tag', 'origin/main'),
  ],
  'the short name of a branch HEAD': [
    'branch -a --format=%(refname:short)',
    (r) => r.git('update-ref', 'refs/heads/HEAD', 'old'),
  ],
  'the short name of the HEAD of a remote HEAD': [
    'branch -a --format=%(refname:short)',
    (r) => r.git('update-ref', 'refs/remotes/HEAD/HEAD', 'old'),
  ],
  'follow with the setting off': [
    'branch --track new origin/far',
    (r) => r.git('config', 'branch.autoSetupMerge', 'false'),
  ],
  'follow with the setting simple': [
    'branch --track new origin/far',
    (r) => r.git('config', 'branch.autoSetupMerge', 'simple'),
  ],
  'the setting always and HEAD as the start': [
    'branch new HEAD',
    (r) => r.git('config', 'branch.autoSetupMerge', 'always'),
  ],
  'follow a ref no remote fetches': [
    'branch -u origin/far side',
    (r) => r.git('config', 'remote.origin.fetch', '+refs/heads/x:refs/remotes/origin/x'),
  ],
  'follow a name two refs answer to': ['branch -u main side', (r) => r.git('tag', 'main')],
  'follow HEAD beside a remote branch of that name': [
    'branch --track new HEAD',
    (r) => r.git('update-ref', 'refs/remotes/HEAD', 'side'),
  ],
  'an upstream by HEAD beside a remote branch of that name': [
    'branch -u HEAD side',
    (r) => r.git('update-ref', 'refs/remotes/HEAD', 'side'),
  ],
  'follow a remote branch that two lines of the remote fetch': [
    'branch --track new origin/far',
    (r) =>
      r.git('config', '--add', 'remote.origin.fetch', '+refs/pull/*/head:refs/remotes/origin/*'),
  ],
  'a commit behind the edge of a shallow clone': [
    'branch --contains old',
    (r) => r.write('.git/shallow', native(r.dir, ['rev-parse', 'main~1']).out),
  ],
  'follow a ref two remotes fetch': ['branch -u origin/far side', twice],
  'a new branch at a ref two remotes fetch': ['branch -f side origin/far', twice],
  'an upstream that is gone, beside a branch of its name': [
    'branch -vv',
    (r) => r.git('branch', 'origin/none').git('config', 'branch.side.merge', 'refs/heads/none'),
  ],
  'an upstream whose short name is a branch here': [
    'branch -vv',
    (r) => r.git('branch', 'origin/side', 'old'),
  ],
  'wide names in columns': ['branch -v', (r) => r.git('branch', 'ветка')],
  'a rename keeps keys isomorphic-git does not know': ['branch -m side x', () => {}],
  'edits in the way of nothing': [
    'branch -M mine',
    (r) => r.write('f', 'mine\n').write('n', 'n\n'),
  ],
};
it.each(Object.keys(SETUPS))('%s', async (name) => {
  const [line, setup] = SETUPS[name] as (typeof SETUPS)[string];
  await same(line, setup);
});

const SIDE = '[branch "side"]\n\tremote = origin\n\tmerge = refs/heads/far\n';
it.each([
  ['a tab before =', SIDE.replace(' =', '\t=')],
  ['a tab after =', SIDE.replace('= ', '=\t')],
  ['a tab in the header', SIDE.replace(' "', '\t"')],
  ['a comment after the header', SIDE.replace(']', '] # mine')],
  ['a key after the header', SIDE.replace(']\n\t', '] ')],
  ['the old form of a section', SIDE.replace(' "side"', '.side')],
  ['a line that goes on', SIDE.replace('heads/', 'heads/\\\n')],
  ['a tab before a comment', SIDE.replace('origin', 'origin\t# mine')],
  ['a quote in a name', SIDE.replace('side', 'a\\"b')],
  ['a name in another file', '[include]\n\tpath = more\n'],
])('a config with %s: read as git does, or refused before a write', async (_, text) => {
  // Its own section would answer for `side`.
  const setup = (r: Repo) => {
    r.git('config', '--remove-section', 'branch.side').write('.git/more', SIDE);
    r.write('.git/config', readFileSync(join(r.dir, '.git/config'), 'utf8') + text);
  };
  const { git: before } = await both(setup, 'rev-parse HEAD');
  const lines = ['-d side', '-m side x', '-M side old', '-D side', '-f side origin/far', '-vv'];
  lines.push('-u origin/far side', '--track new origin/far', '-a --format=%(upstream)');
  for (const line of lines) {
    const { git, rifty } = await both(setup, `branch ${line}`);
    if (!rifty.err.startsWith('Not implemented: git.config ')) {
      expect([line, byKey(plain(rifty))]).toEqual([line, byKey(plain(git))]);
    } else expect([line, rifty]).toEqual([line, { ...before, code: 128, out: '', err: rifty.err }]);
  }
});
it.each(['refs', 'logs/refs'])(
  'a branch whose file under .git/%s is a link: refused before a write',
  async (under) => {
    const setup = (r: Repo) => {
      r.git('config', 'core.logAllRefUpdates', 'true').git('checkout', '-q', '-b', 'mine', 'side');
      r.git('checkout', '-q', 'main').write('f', 'mine\n');
      r.git('update-ref', 'refs/heads/sym', 'old');
      r.rm(`.git/${under}/heads/sym`).link(
        `${'../'.repeat(under.split('/').length + 2)}f`,
        `.git/${under}/heads/sym`,
      );
    };
    const { git: before } = await both(setup, 'rev-parse HEAD');
    const over = {
      refs: ['branch -f sym side', 'branch --track -f sym side', 'checkout -B sym side'],
      'logs/refs': ['branch -M sym new'],
    }[under] as string[];
    for (const line of ['branch -M mine sym', ...over]) {
      const { rifty } = await both(setup, line);
      const err = expect.stringContaining('Not implemented: git.refs.link ');
      expect([line, rifty]).toEqual([line, { ...before, code: 128, out: '', err }]);
      const link = syncMirror().lstatSync(`/r/.git/${under}/heads/sym`);
      expect([line, link.isSymbolicLink]).toEqual([line, true]);
    }
  },
);
it.each(['-u origin/far side', '--track new origin/far'])(
  'branch %s, the remote in another file: refused as a config that is not read',
  async (line) => {
    const setup = (r: Repo) => {
      r.git('config', '--remove-section', 'remote.origin').git('config', 'include.path', 'more');
      r.write('.git/more', '[remote "origin"]\n\tfetch = +refs/heads/*:refs/remotes/origin/*\n');
    };
    const { git: before } = await both(setup, 'rev-parse HEAD');
    const { git, rifty } = await both(setup, `branch ${line}`);
    expect(git.code).toBe(0);
    const err = expect.stringContaining('Not implemented: git.config ');
    expect(rifty).toEqual({ ...before, code: 128, out: '', err });
  },
);
it('a name .git/config cannot hold gets no upstream', async () => {
  cpSync(base, join(root, 'quote'), { recursive: true });
  new Repo(join(root, 'quote')).git('branch', 'a"b', 'old');
  installMemoryFs();
  load(join(root, 'quote'), '/r');
  const shell = new Shell({ cwd: '/r' });
  const config = syncMirror().readFileBytesSync('/r/.git/config');
  for (const line of [`-u main 'a"b'`, `-u 'a"b' side`, `--track 'c"d' main`]) {
    const { exitCode, stderr } = await shell.run(`git branch ${line}`);
    expect([line, exitCode, stderr]).toEqual([
      line,
      128,
      expect.stringContaining('Not implemented: git.config.quote'),
    ]);
  }
  expect(syncMirror().readFileBytesSync('/r/.git/config')).toEqual(config);
  expect(syncMirror().existsSync('/r/.git/refs/heads/c"d')).toBe(false);
});
it('a config with [Remote …]: read as git does, or refused before a write', async () => {
  const setup = (r: Repo) => {
    const path = join(r.dir, '.git/config');
    r.write('.git/config', readFileSync(path, 'utf8').replace('[remote ', '[Remote '));
    r.git('branch', '-f', 'side', 'main').git('config', 'branch.side.merge', 'refs/heads/side');
  };
  const { git, rifty } = await both(setup, 'branch -d side');
  expect([git.code, rifty.code, rifty.refs]).toEqual([1, 128, git.refs]);
});
it('digits, dots and comments in a config are read', async () => {
  const text = `[branch "v1.2"] \n\tremote = "origin" ; one\n\tgh-merge-base = main\n\n\tmerge=refs/heads/far # two\n`;
  const setup = (r: Repo) => {
    r.git('branch', 'v1.2');
    r.write('.git/config', readFileSync(join(r.dir, '.git/config'), 'utf8') + text);
  };
  for (const line of ['-vv', '-d v1.2', '-m v1.2 9', '-D v1.2'])
    await same(`branch ${line}`, setup);
});

it('the HEAD of another worktree follows a rename', async () => {
  const { native: host, rifty } = await played(elsewhere, ['branch -m side x/deep']);
  for (const at of [host, rifty]) {
    const [linked] = readdirSync(join(at, '.git/worktrees')) as [string];
    const head = readFileSync(join(at, '.git/worktrees', linked, 'HEAD'), 'utf8');
    expect(head).toBe('ref: refs/heads/x/deep\n');
  }
});

it('a parent past the end of a shallow clone is no start', async () => {
  const from = join(root, 'shallow');
  // Another branch is at that parent: its object is there.
  const full = join(root, 'full');
  cpSync(base, full, { recursive: true });
  new Repo(full).git('branch', 'parent', 'HEAD~1');
  new Repo(root).git('clone', '-q', '--depth=1', '--no-single-branch', `file://${full}`, from);
  new Repo(from).git('branch', 'x').git('config', 'core.logAllRefUpdates', 'false');
  for (const line of ['branch -f x HEAD~1', 'branch new HEAD^', 'branch new HEAD~2']) {
    const swap = ({ dir }: Repo) => {
      rmSync(dir, { recursive: true });
      cpSync(from, dir, { recursive: true });
    };
    await played(swap, [line]);
  }
});

it('a pack is read as often for forty branches as for one', async () => {
  const reads = async (branches: number, line: string) => {
    const dir = join(root, `packed-${branches}-${line.length}`);
    cpSync(base, dir, { recursive: true });
    const r = new Repo(dir);
    const { out: at } = native(dir, ['rev-parse', 'origin/far']);
    for (let i = 0; i < branches; i++) r.write(`.git/refs/heads/b${i}`, at);
    r.git('gc', '-q').git('checkout', '-q', '--detach', 'main~1');
    installMemoryFs();
    load(dir, '/r');
    const read = vi.spyOn(syncMirror(), 'readFileBytesSync');
    const { exitCode } = await new Shell({ cwd: '/r', env: ENV }).run(`git ${line}`);
    const packs = read.mock.calls.filter(([path]) => String(path).endsWith('.pack')).length;
    read.mockRestore();
    expect([exitCode, packs > 0]).toEqual([0, true]);
    return packs;
  };
  for (const line of ['branch -avv', 'checkout main', 'branch -d old']) {
    expect([line, await reads(40, line)]).toEqual([line, await reads(1, line)]);
  }
});

it.each([
  ['nest/a', 'nest'],
  ['side', 'side/deep'],
])('%s to %s: the way round it that the refusal names', async (from, to) => {
  const taken = (r: Repo) => r.git('branch', 'side-tmp/x').git('branch', 'side-tmp-tmp');
  const { rifty } = await both(taken, `branch -m ${from} ${to}`);
  const way = /\((git branch .*), then (git branch .*)\)\n$/.exec(rifty.err)?.slice(1) ?? [];
  expect(way).toHaveLength(2);
  const { rifty: back } = await played(
    taken,
    way.map((line) => line.slice('git '.length)),
  );
  const { git } = await both(taken, `branch -m ${from} ${to}`);
  expect(byKey(state(back))).toEqual(byKey({ ...state(back), refs: git.refs, config: git.config }));
});

it('a branch behind a link to a directory of refs is not written over', async () => {
  const setup = (r: Repo) => {
    commit(r.git('checkout', '-qb', 'dir/sub'), 'unique').git('checkout', '-q', 'main');
    r.link('dir', '.git/refs/heads/alias');
  };
  const { git: before } = await both(setup, 'rev-parse HEAD');
  for (const line of ['branch alias/sub', 'checkout -b alias/sub']) {
    const { git, rifty } = await both(setup, line);
    expect([git.code, rifty.code, rifty.refs]).toEqual([128, 128, before.refs]);
  }
});

it('a branch named as a key of another one does not take its upstream', async () => {
  const none = () => {};
  const theirs = (r: Repo) =>
    r.git('branch', '-q', 'x.remote', 'origin/far').git('branch', '-q', 'y.merge', 'origin/far');
  for (const [setup, line] of [
    [none, 'branch main.remote origin/far'],
    [none, 'checkout -b main.merge origin/far'],
    [theirs, 'branch x origin/far'],
    [theirs, 'switch -c y origin/far'],
  ] as const) {
    const { git, rifty } = await both(setup, line);
    expect(rifty.err).toMatch(/^Not implemented: git\.config/);
    const { git: before } = await both(setup, 'rev-parse HEAD');
    expect(git.code).toBe(0);
    expect(byKey(rifty)).toMatchObject({
      code: 128,
      config: byKey(before).config,
      refs: before.refs,
    });
  }
});

it('the advice under a refused delete and a refused name', async () => {
  const kept = await both(() => {}, 'branch -d loose');
  expect(kept.rifty.err).toBe(`error: the branch 'loose' is not fully merged
hint: If you are sure you want to delete it, run 'git branch -D loose'
hint: Disable this message with "git config set advice.forceDeleteBranch false"
`);
});

it('the reflog git wrote goes with the branch', async () => {
  const log = '.git/logs/refs/heads';
  const setup = (r: Repo) => r.write(`${log}/side`, 'a line\n').write(`${log}/old`, 'a line\n');
  for (const [line, there] of [
    ['branch -m side x/deep', 'x/deep'],
    ['branch -D side', undefined],
  ] as const) {
    const { native: host, rifty } = await played(setup, [line]);
    for (const at of [host, rifty]) {
      expect(existsSync(join(at, log, there ?? 'side'))).toBe(there !== undefined);
      if (there) expect(readFileSync(join(at, log, there), 'utf8')).toMatch(/^a line\n/);
    }
  }
});

it.each(['refs/heads/old', 'packed-refs'])(
  'where git holds %s.lock none of the branches goes',
  async (path) => {
    for (const line of ['branch -D side old', 'branch -d nest/a old']) {
      const { git, rifty } = await both((r) => r.write(`.git/${path}.lock`, ''), line);
      const { err, ...rest } = git;
      expect([err.split(':')[0], rest.code, rest.out]).toEqual(['error', 1, '']);
      expect(byKey(rifty)).toEqual({
        ...byKey(rest as typeof git),
        err: expect.stringContaining(`${path}.lock`),
      });
    }
  },
);

it('the reflog of a remote branch goes with it, not that of a local one of its name', async () => {
  const setup = (r: Repo) => {
    r.git('branch', 'origin/far', 'old');
    for (const of of ['heads', 'remotes']) r.write(`.git/logs/refs/${of}/origin/far`, 'a line\n');
  };
  const { native: host, rifty } = await played(setup, ['branch -dr origin/far']);
  for (const at of [host, rifty]) {
    const there = ['heads', 'remotes'].filter((of) =>
      existsSync(join(at, '.git/logs/refs', of, 'origin/far')),
    );
    expect(there).toEqual(['heads']);
  }
});

it.each([
  'branch --unset-upstream',
  'branch --track=inherit new origin/far',
  'branch -tinherit new origin/far',
  'branch -qtdirect new origin/far',
  'branch -u origin/far --list',
  'branch -m side side/deeper',
  'branch -M nest/a nest',
  'branch --no-track new origin/far',
  'branch -c side copy',
  'branch --merged',
  'branch --no-contains HEAD',
  'branch --sort=-committerdate',
  'branch --format=%(objectname)',
  'branch --format=%(refname',
  'branch --format=%(refname:lstrip=x)',
  'branch --format=%ff',
  'branch --edit-description',
  'branch -i --list S*',
  'branch --color',
  'branch -d -m side',
  'branch a b c',
  'branch -d old old',
  "branch --list '[z-a]'",
  'branch new\u00a0',
  'branch -m side new\u00a0',
  'checkout -b new\u00a0',
  'switch -c side\u00a0 old',
  "branch --list '[a\\-z]*'",
  "branch --list 'x[[:alpha:]]'",
])('%s is refused by name and changes nothing', async (line) => {
  const { rifty } = await both(() => {}, line);
  const { git: before } = await both(() => {}, 'rev-parse HEAD');
  const err = expect.stringMatching(/^Not implemented: git\.branch\.\w/);
  expect(rifty).toEqual({ ...before, code: 128, out: '', err });
});

/** Lines one after another in one repository; every answer and every state beside git's. */
let serial = 0;
async function played(setup: (r: Repo) => void, lines: readonly string[]) {
  const dir = join(root, `p${serial++}`);
  const host = join(dir, 'host');
  cpSync(base, host, { recursive: true, verbatimSymlinks: true });
  setup(new Repo(host));
  installMemoryFs();
  load(host, '/r');
  const shell = new Shell({ cwd: '/r', env: ENV });
  let back = '';
  for (const [i, line] of lines.entries()) {
    const res = await shell.run(`git ${typed(line)}`);
    const git = native(host, line.split(' '));
    if (back) rmSync(back, { recursive: true, force: true });
    back = join(dir, `back${i}`);
    save('/r', back);
    // Two upstreams, left by `-M`: git adds to them (backlog git-branch-other-forms).
    if (git.err.includes('has multiple values')) break;
    // `a` to `a/b` (backlog git-branch-other-forms).
    if (res.stderr.includes('git.branch.nested-rename')) break;
    // Where a branch is in the way of a new one, `switch -c` in git has moved the files by then.
    if (line.startsWith('switch') && git.code !== 0) {
      expect([line, res.exitCode]).toEqual([line, git.code]);
      break;
    }
    const said = lines.slice(0, i + 1).join('\n');
    const answer = plain({ code: res.exitCode, out: res.stdout, err: res.stderr });
    // What a switch says is git-switch-tree's.
    const theirs = line.startsWith('branch') ? plain(git) : { ...answer, code: git.code };
    expect({ said, ...answer, ...byKey(state(back)) }).toEqual({
      said,
      ...theirs,
      ...byKey(state(host)),
    });
  }
  resetSyncMirror();
  return { native: host, rifty: back };
}

it('a revision a long way back reads the index of its pack once', async () => {
  const dir = join(root, 'far');
  mkdirSync(dir);
  const r = new Repo(dir).git('init', '-q', '-b', 'main');
  for (let i = 0; i < 9; i++) commit(r, `${i}`);
  r.git('repack', '-adq');
  installMemoryFs();
  load(dir, '/r');
  const read = vi.spyOn(syncMirror(), 'readFileBytesSync');
  const reads = async (line: string) => {
    read.mockClear();
    expect(await new Shell({ cwd: '/r' }).run(line)).toMatchObject({ exitCode: 0 });
    return read.mock.calls.filter(([path]) => String(path).endsWith('.idx')).length;
  };
  expect(await reads('git branch --contains main~8')).toBe(
    await reads('git branch --contains main~1'),
  );
});

// Of the first forty seeds, those whose dates mislead a walk bounded by date the most.
it.each([19, 28, 34])(
  '--contains over a history with merges and dates in no order, %i',
  async (seed) => {
    const next = random(seed);
    const below = (n: number) => Math.floor(next() * n);
    const commits = Array.from({ length: 30 }, (_, i) => {
      const named = Array.from({ length: 2 }, () =>
        i === 0 ? 'refs/heads/main^0' : `:${1 + below(i)}`,
      );
      const [from, merge] = named;
      return [
        `commit refs/heads/b${i}`,
        `mark :${i + 1}`,
        `committer T <t@example.com> ${1_600_000_000 + below(1000)} +0000`,
        `data 1\nx\nfrom ${from}`,
        ...(merge === from ? [] : [`merge ${merge}`]),
      ];
    });
    const setup = (r: Repo) => {
      const input = `${commits.flat().join('\n')}\n`;
      const run = spawnSync('git', ['fast-import', '--quiet'], { cwd: r.dir, input });
      expect(String(run.stderr)).toBe('');
    };
    const lines = commits.map((_, i) => `branch --contains b${i}`);
    await played(setup, [...lines, 'branch -a --contains b1 --contains b9']);
  },
  // Sixty runs of git and as many of rifty, on a loaded machine.
  20_000,
);

const SEED = Number(process.env.RIFTY_BRANCH_SEED ?? 1);
const RUNS = Number(process.env.RIFTY_BRANCH_RUNS ?? 24);
const NAMES = [
  'main',
  'side',
  'old',
  'loose',
  'nest',
  'nest/a',
  'nest/a/b',
  'x',
  'x/y',
  'origin/far',
];
const STARTS = [
  ...NAMES,
  'HEAD',
  'HEAD~1',
  'light',
  'noted',
  'origin/main',
  'origin/side',
  'up/main',
];
const FORMS = [
  'branch N',
  'branch N S',
  'branch N S',
  'branch -f N S',
  'branch -d N',
  'branch -d N N',
  'branch -D N',
  'branch -m N',
  'branch -m N N',
  'branch -m N N',
  'branch -M N N',
  'branch -vv',
  'branch -av',
  'branch -u S',
  'branch -u S N',
  'branch --track N S',
  'branch --track -f N S',
  'branch -a --contains S',
  'branch -a --format=%(refname:short)|%(refname:strip=2)|%(upstream)',
  'branch --show-current',
  'branch -dr S',
  'checkout N',
  'checkout --detach S',
  'switch -c N S',
];
function random(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
it.each(Array.from({ length: RUNS }, (_, i) => SEED * 1000 + i))(
  'generated lines, %i',
  async (seed) => {
    const next = random(seed);
    const one = (list: readonly string[]) => list[Math.floor(next() * list.length)] as string;
    const lines = Array.from({ length: 10 }, () =>
      one(FORMS)
        .replace(/\bN\b/g, () => one(NAMES))
        .replace(/\bS\b/g, () => one(STARTS))
        // The same name twice is refused by name.
        .replace(/^(branch -d \S+) \S+$/, (both, first) =>
          both === `${first} ${first.slice(10)}` ? first : both,
        ),
    );
    await played(() => {}, lines);
  },
);
