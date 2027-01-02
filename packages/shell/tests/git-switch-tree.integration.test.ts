/**
 * `git checkout` / `git switch` beside the host's git. git builds the repository and the local
 * state, the same command line runs in both, and git reads both results back: a path rifty
 * loses, keeps or stages otherwise is a red row.
 */
import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { makeGit, vfsToGitFs } from '@riftydev/git';
import { syncMirror } from '@riftydev/vfs';
import { installMemoryFs } from '@riftydev/vfs/internal';
import { beforeAll, expect, it } from 'vitest';
import { Repo, base, both, load, native, root, save, state } from './_host-git.ts';

beforeAll(() => {
  mkdirSync(base);
  new Repo(base)
    .git('init', '-q', '-b', 'main')
    .write('.gitignore', '*.log\n')
    .write('f', 'one\n')
    .write('same', 'same\n')
    .write('gone', 'gone\n')
    .write('sub/deep/gone', 'deep\n')
    .write('sub/two', 'two\n')
    .write('fd', 'a file here, a directory on main\n')
    .write('df/x', 'a directory here, a file on main\n')
    .write('run', 'run\n')
    .write('lnk', 'regular\n')
    .write('built.log', 'tracked at the start\n')
    .git('add', '-A', '-f')
    .git('commit', '-qm', 'first')
    .git('branch', 'other')
    .git('tag', 'light')
    .git('tag', '-a', '-m', 'note', 'noted')
    .git('update-ref', 'refs/remotes/origin/far', 'HEAD')
    .git('config', 'remote.origin.url', 'http://127.0.0.1:1/x')
    .git('config', 'remote.origin.fetch', '+refs/heads/*:refs/remotes/origin/*')
    .git('rm', '-q', '-r', 'gone', 'sub', 'fd', 'df', 'lnk', 'built.log')
    .write('f', 'two\n')
    .write('added', 'added\n')
    .write('fd/x', 'x\n')
    .write('df', 'df\n')
    .link('same', 'lnk')
    .chmod('run', 0o755)
    .git('add', '-A')
    .git('commit', '-qm', 'second');
});
const STATES: Record<string, (repo: Repo) => void> = {
  clean: () => {},
  'edit of a file the start changes': (r) => r.write('f', 'mine\n'),
  'staged edit of it': (r) => r.write('f', 'mine\n').git('add', 'f'),
  'staged edit of it, file as committed': (r) =>
    r.write('f', 'mine\n').git('add', 'f').write('f', 'two\n'),
  'staged edit of it, then another edit': (r) =>
    r.write('f', 'mine\n').git('add', 'f').write('f', 'more\n'),
  'edit to what the start has': (r) => r.write('f', 'one\n'),
  'staged edit to what the start has': (r) => r.write('f', 'one\n').git('add', 'f'),
  'staged to what the start has, then edited': (r) =>
    r.write('f', 'one\n').git('add', 'f').write('f', 'more\n'),
  'edit of a file both have': (r) => r.write('same', 'mine\n'),
  'staged edit of a file both have': (r) => r.write('same', 'mine\n').git('add', 'same'),
  'edit of a file the start lacks': (r) => r.write('added', 'mine\n'),
  'staged edit of a file the start lacks': (r) => r.write('added', 'mine\n').git('add', 'added'),
  'deleted file the start changes': (r) => r.rm('f'),
  'staged deletion of a file the start changes': (r) => r.git('rm', '-q', 'f'),
  'staged deletion of a file both have': (r) => r.git('rm', '-q', 'same'),
  'staged deletion of a file the start lacks': (r) => r.git('rm', '-q', 'added'),
  'deleted file the start lacks': (r) => r.rm('added'),
  'file taken out of the index, kept on disk': (r) => r.git('rm', '-q', '--cached', 'added'),
  'changed file out of the index, kept on disk': (r) => r.git('rm', '-q', '--cached', 'f'),
  'new staged file': (r) => r.write('mine', 'mine\n').git('add', 'mine'),
  'new staged file, gone from disk': (r) => r.write('mine', 'mine\n').git('add', 'mine').rm('mine'),
  'new staged file the start has, other text': (r) => r.write('gone', 'mine\n').git('add', 'gone'),
  'new staged file the start has, same text': (r) => r.write('gone', 'gone\n').git('add', 'gone'),
  'untracked file': (r) => r.write('notes', 'mine\n'),
  'untracked file the start has, other text': (r) => r.write('gone', 'mine\n'),
  'untracked file the start has, same text': (r) => r.write('gone', 'gone\n'),
  'untracked link the start has as a file': (r) => r.link('same', 'gone'),
  'untracked file where the start has a directory': (r) => r.write('sub', 'mine\n'),
  'untracked directory where the start has a file': (r) => r.write('gone/mine', 'mine\n'),
  'empty directory where the start has a file': (r) => r.mkdir('gone/empty'),
  'untracked file under a new directory of the start': (r) => r.write('sub/mine', 'mine\n'),
  'untracked file beside the start’s': (r) => r.write('sub/deep/mine', 'mine\n'),
  'untracked file in a directory that becomes a file': (r) => r.write('fd/mine', 'mine\n'),
  'edit in a directory that becomes a file': (r) => r.write('fd/x', 'mine\n'),
  'edit of a file that becomes a directory': (r) => r.write('df', 'mine\n'),
  'directory where a changed file was': (r) => r.rm('f').write('f/mine', 'mine\n'),
  'file where a tracked directory was': (r) => r.rm('fd').write('fd', 'mine\n'),
  'mode of a file the start changes': (r) => r.chmod('f', 0o755),
  'mode undone to the start’s': (r) => r.chmod('run', 0o644),
  'link pointed elsewhere': (r) => r.rm('lnk').link('f', 'lnk'),
  'link replaced by its text': (r) => r.rm('lnk').write('lnk', 'same'),
  'several at once': (r) =>
    r
      .write('f', 'mine\n')
      .write('added', 'mine\n')
      .git('add', 'added')
      .write('gone', 'mine\n')
      .write('sub/deep/gone', 'mine\n')
      .write('fd/mine', 'mine\n'),
};
const EVERY_STATE = ['checkout -b n other', 'checkout -f other'];
it.each(Object.keys(STATES).flatMap((name) => EVERY_STATE.map((form) => [form, name] as const)))(
  '%s: %s',
  async (form, name) => {
    const { git, rifty } = await both(STATES[name] as (repo: Repo) => void, form);
    expect(rifty).toEqual(git);
  },
);

/** One state per outcome, for the other spellings and start points of the same move. */
const OUTCOMES = [
  'clean',
  'edit of a file the start changes',
  'staged edit of it',
  'edit of a file both have',
  'new staged file',
  'untracked file the start has, other text',
];
const FORMS = [
  'checkout -B n other',
  'checkout -B main other',
  'checkout -f -b n other',
  'checkout other',
  'checkout --detach other',
  'switch -c n other',
  'switch -C n other',
  'switch -C main other',
  'switch other',
  'switch --detach other',
  'checkout -b n light',
  'checkout -b n noted',
  'checkout -b n HEAD~1',
  'checkout -b n <id>',
  'checkout -b n origin/far',
  'switch -c n origin/far',
  'checkout -B other main',
];
it.each(FORMS.flatMap((form) => OUTCOMES.map((name) => [form, name] as const)))(
  '%s: %s',
  async (form, name) => {
    const id = native(base, ['rev-parse', '--short', 'other']).out.trim();
    const { git, rifty } = await both(
      STATES[name] as (repo: Repo) => void,
      form.replace('<id>', id),
    );
    expect(rifty).toEqual(git);
  },
);

/** Same commit: nothing moves, whatever is staged or edited. */
const local = (r: Repo) =>
  r.write('f', 'mine\n').git('add', 'f').write('same', 'mine\n').write('notes', 'mine\n');
it.each([
  'checkout -b n',
  'checkout -b n HEAD',
  'checkout -b n main',
  'checkout -B n',
  'checkout -B main',
  'checkout -B other',
  'checkout -f -b n',
  'checkout main',
  'checkout -f main',
  'checkout HEAD',
  'checkout -f HEAD',
  'checkout --detach',
  'switch -c n',
  'switch -C main',
  'switch main',
  'switch --detach',
  // Refused by name before anything moves.
  'checkout -b other light',
  'checkout -b other nope',
  'checkout -b n nope',
  'checkout -b a..b light',
  'checkout -B a.lock light',
  'checkout --detach nope',
  'switch -c n nope',
  'switch -c other light',
  'switch --detach nope',
  'switch nope',
  // Refused by the command line.
  'checkout -f -B n other -- f',
  'checkout -f -b n -- f',
  'checkout -f -B n -b m other',
  'checkout -b n --detach other',
  'checkout -b n -- other',
  'checkout -f --detach other -- f',
  'switch -c m -C n other',
  'switch -c n --detach other',
])('%s, with local changes', async (form) => {
  const { git, rifty } = await both(local, form);
  expect(rifty).toEqual(git);
});

/** `main` tracks `docs/a` and `docs/b`; `next` changes only the first. */
const docs = (r: Repo) =>
  r
    .write('docs/a', 'a\n')
    .write('docs/b', 'b\n')
    .git('add', 'docs')
    .git('commit', '-qm', 'docs')
    .git('checkout', '-q', '-b', 'next')
    .write('docs/a', 'more\n')
    .git('commit', '-qam', 'next')
    .git('checkout', '-q', 'main');
const linkOverSubmodule = (r: Repo) =>
  r
    .git('checkout', '-q', '-b', 'sub')
    .git('update-index', '--add', '--cacheinfo', `160000,${'1'.repeat(40)},x/lib`)
    .git('commit', '-qm', 'sub')
    .git('checkout', '-q', 'main')
    .write('mine/lib/f', 'mine\n')
    .link('mine', 'x');
/** `x` is a link to `m`, which gives its files until the branch `t` changes `m`. */
const linkToTracked = (r: Repo, change: (r: Repo) => Repo) =>
  change(
    r
      .write('x/lib', 'lib\n')
      .write('m/lib', 'lib\n')
      .git('add', 'x', 'm')
      .git('commit', '-qm', 'both')
      .git('checkout', '-q', '-b', 't'),
  )
    .git('commit', '-qam', 't')
    .git('checkout', '-q', 'main')
    .rm('x')
    .link('m', 'x');
const linkToSame = (r: Repo) =>
  r
    .write('x/lib', 'lib\n')
    .git('add', 'x')
    .git('commit', '-qm', 'lib')
    .git('branch', 'same')
    .move('x', 'mine')
    .link('mine', 'x');
const unmerged = (r: Repo) =>
  r
    .git('checkout', '-q', '-b', 'side', 'other')
    .write('f', 'side\n')
    .git('commit', '-qam', 'side')
    .git('checkout', '-q', 'main')
    .fails('merge', 'side');

const ODD: Record<string, [setup: (repo: Repo) => void, args?: string, cwd?: string]> = {
  'the way back': [(r) => r.git('checkout', '-q', 'other'), 'checkout -b n main'],
  'the way back, forced': [(r) => r.git('checkout', '-q', 'other'), 'checkout -f main'],
  'untracked files the start has and lacks': [
    (r) => r.write('gone', 'mine\n').git('rm', '-q', '--cached', 'added'),
  ],
  'new staged file where the start has a directory': [
    (r) => r.write('sub', 'mine\n').git('add', 'sub'),
  ],
  'staged, then edited in a directory that becomes a file': [
    (r) => r.write('fd/mine', 'mine\n').git('add', 'fd/mine').write('fd/mine', 'more\n'),
  ],
  'untracked link where the start has a directory': [(r) => r.link('fd', 'sub')],
  'tracked directory now a link': [
    (r) => r.git('mv', 'fd', 'moved').link('moved', 'fd').git('reset', '-q'),
  ],
  'repository where the start has a file': [(r) => r.mkdir('gone').git('init', '-q', 'gone')],
  'file deep in a directory where the start has a file': [(r) => r.write('gone/a/b/c', 'mine\n')],
  'directories alone where the start has a file': [(r) => r.mkdir('gone/a/b').mkdir('gone/c')],
  'changed file in a directory that becomes a file, the caller in it': [
    (r) => r.write('fd/x', 'mine\n'),
    'checkout -b n other',
    'fd',
  ],
  'changed file and a new one in a directory that becomes a file': [
    (r) => r.write('fd/x', 'mine\n').write('fd/mine', 'mine\n'),
  ],
  'changed file whose name begins as that of a directory in the way': [
    (r) => r.write('gone-b', 'b\n').git('add', 'gone-b').write('gone-b', 'mine\n').mkdir('gone/in'),
  ],
  'empty .git in a directory where the start has a file': [(r) => r.mkdir('gone/in/.git')],
  'directories in the place of a file out of the index, the caller below': [
    (r) => r.git('rm', '-q', 'added').mkdir('added/in'),
    'checkout -b n other',
    'added/in',
  ],
  'directories in the place of a file out of the index, the caller there': [
    (r) => r.git('rm', '-q', 'added').mkdir('added/in'),
    'checkout -b n other',
    'added',
  ],
  'unfinished merge': [unmerged],
  'unfinished merge, dropped': [unmerged, 'checkout -f main'],
  'unfinished merge, dropped for another branch': [unmerged, 'checkout -f other'],
  'file where a tracked directory was, one file in it changes': [
    (r) => docs(r).rm('docs').write('docs', 'mine\n'),
    'checkout next',
  ],
  'ignored file where a tracked directory was': [
    (r) => docs(r).rm('docs').write('docs', 'mine\n').write('.git/info/exclude', 'docs\n'),
    'checkout next',
  ],
  'link to nowhere where a tracked directory was': [
    (r) => docs(r).rm('docs').link('nowhere', 'docs'),
    'checkout next',
  ],
  'link to a directory without these files where a tracked directory was': [
    (r) => docs(r).rm('docs').link('fd', 'docs'),
    'checkout next',
  ],
  'link to a directory with other files where a tracked directory was': [
    (r) => docs(r).rm('docs').write('mine/a', 'mine\n').link('mine', 'docs'),
    'checkout next',
  ],
  'link to a directory with a file for a directory where a tracked directory was': [
    (r) =>
      r.git('checkout', '-q', 'other').rm('sub').write('mine/deep', 'mine\n').link('mine', 'sub'),
    'checkout main',
  ],
  'link to a directory where the start has a submodule below': [linkOverSubmodule, 'checkout sub'],
  'the same link, staged': [(r) => linkOverSubmodule(r).git('add', 'x'), 'checkout sub'],
  'link to the same files where a tracked directory was, forced': [linkToSame, 'checkout -f'],
  'the same, forced to a branch that has them too': [linkToSame, 'checkout -f same'],
  'the same, forced to a branch without them': [linkToSame, 'checkout -f other'],
  'link to files the branch deletes, where a tracked directory was, forced': [
    (r) => linkToTracked(r, (at) => at.git('rm', '-q', '-r', 'm')),
    'checkout -f t',
  ],
  'link to files the branch changes, where a tracked directory was, forced': [
    (r) => linkToTracked(r, (at) => at.write('m/lib', 'other\n')),
    'checkout -f t',
  ],
  'link through a link to files the branch deletes, forced': [
    (r) =>
      r
        .write('b/keep', 'keep\n')
        .write('c/lib', 'lib\n')
        .write('m/keep', 'keep\n')
        .write('m/lib', 'lib\n')
        .git('add', 'b', 'c', 'm')
        .git('commit', '-qm', 'all')
        .git('checkout', '-q', '-b', 't')
        .git('rm', '-q', 'm/lib')
        .git('commit', '-qm', 't')
        .git('checkout', '-q', 'main')
        .rm('b')
        .rm('c')
        .link('m', 'c')
        .link('c', 'b'),
    'checkout -f t',
  ],
  'files of the start staged where a file was': [
    (r) => r.git('rm', '-q', 'df').git('checkout', 'other', '--', 'df'),
  ],
  'new staged file where the start has a directory, gone from disk': [
    (r) => r.write('sub', 'mine\n').git('add', 'sub').rm('sub'),
  ],
  'carried-over changes in the order of names': [
    (r) => r.write('a.x', 'mine\n').write('a/x', 'mine\n').git('add', 'a.x', 'a/x'),
  ],
  'link to itself where a tracked directory was': [
    (r) => r.rm('fd').link('fd', 'fd'),
    'checkout -f HEAD',
  ],
  'link to itself where a tracked directory was, one file in it changes': [
    (r) => docs(r).rm('docs').link('docs', 'docs'),
    'checkout next',
  ],
  'ignore rule with a negated class': [
    (r) => r.write('.git/info/exclude', '[!g]one\n').write('gone', 'mine\n'),
  ],
  'ignore rule taken back for directories': [
    (r) => r.write('.git/info/exclude', 'gone\n!gone/\n').write('gone/keep', 'mine\n'),
  ],
  'ignore rule in another case': [
    (r) => r.write('.git/info/exclude', 'GONE\n').write('gone', 'mine\n'),
  ],
  'directory ignored above and taken back below': [
    (r) =>
      r
        .write('.git/info/exclude', 'sub/deep/\n')
        .write('sub/.gitignore', '!deep/\n')
        .write('sub/deep/gone', 'mine\n'),
  ],
  'tracking off by another word': [
    (r) => r.git('config', 'branch.autoSetupMerge', 'no'),
    'checkout -b n origin/far',
  ],
  'tracking of the same name only, another name': [
    (r) => r.git('config', 'branch.autoSetupMerge', 'simple'),
    'checkout -b n origin/far',
  ],
  'tracking of the same name only, the same name': [
    (r) => r.git('config', 'branch.autoSetupMerge', 'simple'),
    'checkout -b far origin/far',
  ],
  'remote branch with @ in its name': [
    (r) => r.git('update-ref', 'refs/remotes/origin/x@y', 'other'),
    'checkout -b n origin/x@y',
  ],
  'new staged file where a directory was, and the start has nothing': [
    (r) =>
      r
        .git('checkout', '-q', '-b', 'bare')
        .git('rm', '-q', '-r', 'fd')
        .git('commit', '-qm', 'bare')
        .git('checkout', '-q', 'main')
        .git('rm', '-q', '-r', 'fd')
        .write('fd', 'mine\n')
        .git('add', 'fd'),
    'checkout bare',
  ],
  'staged edit of a file that becomes a directory': [
    (r) => r.write('df', 'mine\n').git('add', 'df'),
  ],
  'files left in the directory of a submodule the start has': [
    (r) =>
      r
        .git('checkout', '-q', '-b', 'with')
        .git('update-index', '--add', '--cacheinfo', `160000,${'1'.repeat(40)},vendor`)
        .git('commit', '-qm', 'vendor')
        .git('checkout', '-q', 'main')
        .write('vendor/x', 'x\n'),
    'checkout with',
  ],
  'file that becomes a submodule': [
    (r) =>
      r
        .write('lib', 'lib\n')
        .git('add', 'lib')
        .git('commit', '-qm', 'file')
        .git('checkout', '-q', '-b', 'sub')
        .git('rm', '-q', 'lib')
        .git('update-index', '--add', '--cacheinfo', `160000,${'1'.repeat(40)},lib`)
        .git('commit', '-qm', 'submodule')
        .git('checkout', '-q', 'main'),
    'checkout sub',
  ],
  'submodule out of the index, its files kept, the caller in it': [
    (r) =>
      r
        .git('update-index', '--add', '--cacheinfo', `160000,${'1'.repeat(40)},vendor`)
        .git('commit', '-qm', 'vendor')
        .git('rm', '-q', '--cached', 'vendor')
        .write('vendor/x', 'x\n'),
    'checkout -b n other',
    'vendor',
  ],
  'local changes dropped, no branch named': [local, 'checkout -f'],
  'local changes dropped, no branch named, --': [local, 'checkout -f --'],
  'empty directory where the branch goes': [
    (r) => r.mkdir('.git/refs/heads/n/deep'),
    'checkout -b n other',
  ],
  'empty directory where a packed branch is reset': [
    (r) => r.git('branch', 'n').git('pack-refs', '--all').mkdir('.git/refs/heads/n/deep'),
    'checkout -B n other',
  ],
  'branch told from a path': [() => {}, 'checkout other --'],
  'no such branch, told from a path': [() => {}, 'checkout nope --'],
  'modes not tracked': [(r) => r.git('config', 'core.filemode', 'false').chmod('f', 0o755)],
  'emptied directory of the caller': [
    (r) => r.git('checkout', '-q', 'other'),
    'checkout -b n main',
    'sub/deep',
  ],
  'directory of the caller that becomes a file': [() => {}, 'checkout -b n other', 'fd'],
  'submodule the start has': [
    (r) =>
      r
        .git('update-index', '--add', '--cacheinfo', `160000,${'1'.repeat(40)},vendor`)
        .git('commit', '-qm', 'vendor')
        .mkdir('vendor')
        .git('branch', 'with')
        .git('reset', '-q', '--hard', 'HEAD~1'),
    'checkout -b n with',
  ],
  'packed objects and refs': [(r) => r.git('gc', '-q')],
  'unborn branch': [(r) => r.git('switch', '-q', '--orphan', 'empty'), 'checkout -b n'],
  'unborn branch, start named': [
    (r) => r.git('switch', '-q', '--orphan', 'empty'),
    'checkout -b n other',
  ],
  'unborn branch, file in the way': [
    (r) => r.git('switch', '-q', '--orphan', 'empty').write('f', 'mine\n'),
    'checkout -b n other',
  ],
  'tracking off': [
    (r) => r.git('config', 'branch.autoSetupMerge', 'false'),
    'checkout -b n origin/far',
  ],
};
it.each(Object.keys(ODD))('%s', async (name) => {
  const [setup, args = 'checkout -b n other', cwd] = ODD[name] as (typeof ODD)[string];
  const { git, rifty } = await both(setup, args, cwd);
  expect(rifty).toEqual(git);
});

/**
 * Declared gap (backlog `shell/git-ignore-matching`): git overwrites a file its ignore rules cover.
 * `git` is the right answer, `rifty` the refusal until every command leaves the index as git does.
 */
const IGNORED: Record<string, { setup: (r: Repo) => void; git: string; rifty: string }> = {
  'ignored file the start has': {
    setup: (r) => r.write('built.log', 'mine\n'),
    git: 'built.log tracked at the start\n',
    rifty:
      'error: The following untracked working tree files would be overwritten by checkout:\n\tbuilt.log\nPlease move or remove them before you switch branches.\nAborting\n',
  },
  'ignored file in a directory that becomes a file': {
    setup: (r) => r.write('fd/my.log', 'mine\n'),
    git: 'fd a file here, a directory on main\n',
    rifty:
      'error: Updating the following directories would lose untracked files in them:\n\tfd\n\nAborting\n',
  },
  'ignored by .git/info/exclude': {
    setup: (r) => r.write('.git/info/exclude', '/gone\n').write('gone', 'mine\n'),
    git: 'gone gone\n',
    rifty:
      'error: The following untracked working tree files would be overwritten by checkout:\n\tgone\nPlease move or remove them before you switch branches.\nAborting\n',
  },
};
it.each<[string, (r: Repo) => void, cwd: string, err: string]>([
  [
    'a .git that is no repository, with a file, in a directory where the start has a file',
    (r) => r.write('gone/in/.git/mine', 'mine\n'),
    '',
    'error: Updating the following directories would lose untracked files in them:\n\tgone\n\nAborting\n',
  ],
  [
    'the caller below a directory where the start has a file',
    (r) => r.mkdir('gone/in'),
    'gone/in',
    'error: Refusing to remove the current working directory:\n\tgone/in\n\nAborting\n',
  ],
])('%s: git goes on, rifty refuses', async (_, setup, cwd, err) => {
  const { git, rifty } = await both(setup, 'checkout other', cwd);
  expect(git.code).toBe(0);
  expect([rifty.code, rifty.head, rifty.err]).toEqual([1, 'ref: refs/heads/main\n', err]);
});
/** `lib`, a submodule with a changed file, on main and `same`; `moved` has another commit of it, `none` lacks it. */
const submodule = (r: Repo) =>
  r
    .git('init', '-q', 'lib')
    .write('lib/m', 'm\n')
    .git('-C', 'lib', 'add', 'm')
    .git('-C', 'lib', 'commit', '-qm', 'lib')
    .git('branch', 'none')
    .git('add', 'lib')
    .git('commit', '-qm', 'submodule')
    .git('branch', 'moved')
    .git('checkout', '-q', '-b', 'same')
    .write('f', 'three\n')
    .git('commit', '-qam', 'f')
    .git('checkout', '-q', 'moved')
    .git('update-index', '--cacheinfo', `160000,${'1'.repeat(40)},lib`)
    .git('commit', '-qm', 'moved')
    .git('checkout', '-q', 'main')
    .write('lib/m', 'mine\n');
it.each(['same', 'moved', 'none'])('`submodule.recurse` does not stop checkout %s', async (to) => {
  const recursing = (r: Repo) => submodule(r).git('config', 'submodule.recurse', 'true');
  const { git, rifty: plain } = await both(submodule, `checkout ${to}`);
  const { rifty } = await both(recursing, `checkout ${to}`);
  // The index in `lib/.git` holds the time each repository was made.
  const own = ({ files }: { files: string[] }) => files.filter((f) => !f.startsWith('lib/.git/'));
  expect({ ...rifty, files: own(rifty) }).toEqual({
    ...plain,
    config: rifty.config,
    files: own(plain),
  });
  expect([plain.code, plain.head, plain.index, own(plain)]).toEqual([
    0,
    `ref: refs/heads/${to}\n`,
    git.index,
    own(git),
  ]);
  expect(plain.files).toContain('lib/m mine\n');
});
const RECURSE: readonly [config: string, on: boolean][] = [
  ['[submodule]\n\trecurse = true\n', true],
  ['[submodule]\n\trecurse\n', true],
  ['[submodule]\n\trecurse\t= 1\n', true],
  ['[Submodule] # mine\n\tRecurse = yes\n', true],
  ['[submodule] recurse = on\n', true],
  ['[submodule]\n\trecurse = false\n\trecurse\t= true\n', true],
  ['[submodule]\n\trecurse = true\n[submodule "recurse"]\n\turl = x\n', true],
  ['[include]\n\tpath = more\n', true],
  ['[includeIf "gitdir:**"]\n\tpath = more\n', true],
  ['[includeIf "gitdir:elsewhere/"]\n\tpath = more\n', false],
  ['[include]\n\tpath = none\n', false],
  ['[include]\n\tpath = more\n[submodule]\n\trecurse = no\n', false],
  ['', false],
  ['[submodule]\n\trecurse =\n', false],
  ['[submodule]\n\trecurse =\toff\n', false],
  ['[submodule]\n\trecurse = 0x0\n', false],
];
const changedSubmodule = (config: string) => (r: Repo) => {
  r.git('init', '-q', 'fd/in')
    .write('fd/in/m', 'm\n')
    .git('-C', 'fd/in', 'add', 'm')
    .git('-C', 'fd/in', 'commit', '-qm', 'in')
    .git('add', 'fd/in')
    .git('commit', '-qm', 'submodule')
    .git('config', '-f', '.gitmodules', 'submodule.fd/in.path', 'fd/in')
    .git('config', '-f', '.gitmodules', 'submodule.fd/in.url', './in')
    .git('add', '.gitmodules')
    .git('commit', '-qm', 'gitmodules')
    .git('submodule', '-q', 'absorbgitdirs')
    .git('config', 'submodule.fd/in.active', 'true')
    .write('.git/more', '[submodule]\n\trecurse = true\n')
    .write('fd/in/m', 'mine\n');
  const path = join(r.dir, '.git/config');
  writeFileSync(path, readFileSync(path, 'utf8') + config);
};
it.each(RECURSE)(
  'a changed submodule in a directory that becomes a file, %j: recursing %s',
  async (config, on) => {
    const setup = changedSubmodule(config);
    const { git, rifty } = await both(setup, 'checkout other');
    expect(git.code).toBe(on ? 1 : 0);
    // git also warns that it did not empty the submodule, and leaves nothing of it.
    const err = on
      ? 'Not implemented: git.submodule.recurse (a file takes the place of the submodule fd/in)\n'
      : "Switched to branch 'other'\n";
    expect(rifty).toEqual({ ...git, code: on ? 128 : 0, err });
  },
);
it.each<[string, git: number, rifty: number, change: (r: Repo) => void]>([
  ['with a staged change', 1, 128, (r) => r.git('-C', 'lib', 'add', 'm')],
  // The price: git would go on.
  ['with a change', 0, 128, () => {}],
  ['clean', 0, 128, (r) => r.git('-C', 'lib', 'checkout', '-q', 'm')],
  ['not checked out', 0, 0, (r) => r.rm('lib').mkdir('lib')],
])('`submodule.recurse`, a submodule %s that becomes a file', async (_, gits, riftys, change) => {
  const setup = (r: Repo) => {
    submodule(r)
      .git('config', 'submodule.recurse', 'true')
      .git('config', '-f', '.gitmodules', 'submodule.lib.path', 'lib')
      .git('config', '-f', '.gitmodules', 'submodule.lib.url', './lib')
      .git('config', 'submodule.lib.active', 'true');
    const { out } = native(r.dir, ['rev-parse', 'main:f']);
    r.git('checkout', '-q', '--detach');
    r.git('update-index', '--force-remove', 'lib');
    r.git('update-index', '--add', '--cacheinfo', `100644,${out.trim()},lib`);
    r.git('commit', '-qm', 'file').git('branch', 'file').git('reset', '-q', '--mixed', 'main');
    r.git('checkout', '-q', 'main');
    change(r);
  };
  const { git: before } = await both(setup, 'rev-parse HEAD');
  const { git, rifty } = await both(setup, 'checkout file');
  expect([git.code, rifty.code]).toEqual([gits, riftys]);
  const own = ({ files }: { files: string[] }) => files.filter((f) => !f.startsWith('lib/.git/'));
  const end = riftys === 0 ? git : before;
  expect([rifty.head, rifty.index, own(rifty)]).toEqual([end.head, end.index, own(end)]);
});
it('a changed submodule in a directory that becomes a file, `submodule.recurse` in config.worktree', async () => {
  const setup = (r: Repo) => {
    changedSubmodule('')(r);
    r.git('config', 'extensions.worktreeConfig', 'true');
    r.git('config', '--worktree', 'submodule.recurse', 'true');
  };
  const { git, rifty } = await both(setup, 'checkout other');
  expect([git.code, rifty.code]).toEqual([1, 128]);
  expect([rifty.head, rifty.index, rifty.files]).toEqual([git.head, git.index, git.files]);
});
const recursing = (value: boolean) => `[submodule]\n\trecurse = ${value}\n`;
const ON = '[extensions]\n\tworktreeConfig = true\n';
it.each<[string, config: string, own: string, on: boolean]>([
  // A03: git keeps the change, and so must rifty.
  ['off, false there', recursing(true), recursing(false), true],
  ['off, true there', recursing(false), recursing(true), false],
  ['off, an include there', '', '[include]\n\tpath = more\n', false],
  ['off by name', `${recursing(true)}${ON.replace('true', 'false')}`, recursing(false), true],
  ['on, false there', recursing(true) + ON, recursing(false), false],
  ['on, true there', recursing(false) + ON, recursing(true), true],
  ['on, nothing there', recursing(true) + ON, '', true],
])(
  'a changed submodule in a directory that becomes a file, extensions.worktreeConfig %s in config.worktree',
  async (_, config, own, on) => {
    const setup = (r: Repo) => {
      changedSubmodule(config)(r);
      r.write('.git/config.worktree', own);
    };
    const { git, rifty } = await both(setup, 'checkout other');
    expect([git.code, rifty.code]).toEqual(on ? [1, 128] : [0, 0]);
    expect([rifty.head, rifty.index, rifty.files]).toEqual([git.head, git.index, git.files]);
  },
);
// The shell refuses `-c submodule.recurse` by name; an embedder gives it as `commandConfig`.
it.each([true, false])(
  'a changed submodule in a directory that becomes a file, -c submodule.recurse=%s over both files',
  async (on) => {
    const host = join(root, `recurse-${on}`);
    cpSync(base, host, { recursive: true, verbatimSymlinks: true });
    changedSubmodule(recursing(!on) + ON)(new Repo(host));
    new Repo(host).write('.git/config.worktree', recursing(!on));
    installMemoryFs();
    load(host, '/r');
    const g = makeGit({ fs: vfsToGitFs(syncMirror()), dir: '/r', commandConfig: recursing(on) });
    const done = await g.checkout({ op: 'switch', ref: 'other' }).then(
      () => 0,
      (error: Error) => error.message,
    );
    const git = native(host, ['-c', `submodule.recurse=${on}`, 'checkout', 'other']);
    expect(git.code).toBe(on ? 1 : 0);
    if (on) expect(done).toContain('git.submodule.recurse');
    else expect(done).toBe(0);
    const back = `${host}-back`;
    save('/r', back);
    const [ours, theirs] = [state(back), state(host)];
    expect([ours.head, ours.index, ours.files]).toEqual([theirs.head, theirs.index, theirs.files]);
  },
);
it('`submodule.recurse` says nothing to a merge', async () => {
  const setup = (r: Repo) => {
    changedSubmodule('[submodule]\n\trecurse = true\n')(r);
    const { out } = native(r.dir, ['commit-tree', 'other^{tree}', '-p', 'main', '-m', 'next']);
    r.git('branch', 'next', out.trim());
  };
  const { git, rifty } = await both(setup, 'merge next');
  expect([git.code, rifty.code]).toEqual([0, 0]);
  expect([rifty.refs, rifty.index, rifty.files]).toEqual([git.refs, git.index, git.files]);
});
it('a changed file in a directory that becomes a file, the caller in it, beside fd-b: another reason than git', async () => {
  const setup = (r: Repo) => r.write('fd-b', 'b\n').git('add', 'fd-b').write('fd/x', 'mine\n');
  const { git, rifty } = await both(setup, 'checkout other', 'fd');
  expect(git.err).toBe(
    'error: Refusing to remove the current working directory:\n\tfd\n\nAborting\n',
  );
  expect(rifty).toEqual({
    ...git,
    err: 'error: Your local changes to the following files would be overwritten by checkout:\n\tfd/x\nPlease commit your changes or stash them before you switch branches.\nAborting\n',
  });
});

it.each(Object.keys(IGNORED))('%s: git overwrites it, rifty refuses for now', async (name) => {
  const row = IGNORED[name] as (typeof IGNORED)[string];
  const { git, rifty } = await both(row.setup, 'checkout -b n other');
  expect([git.code, git.head]).toEqual([0, 'ref: refs/heads/n\n']);
  expect(git.files).toContain(row.git);
  expect([rifty.code, rifty.head, rifty.err]).toEqual([1, 'ref: refs/heads/main\n', row.rifty]);
  const forced = await both(row.setup, 'checkout -f -b n other');
  expect(forced.git.files).toEqual(git.files);
  expect(forced.rifty).toEqual(forced.git);
});

it('a forced switch does not delete a file on behalf of a submodule', async () => {
  const { git, rifty } = await both(
    (r) =>
      r
        .git('update-index', '--add', '--cacheinfo', `160000,${'1'.repeat(40)},lib`)
        .git('commit', '-qm', 'lib')
        .write('lib', 'mine\n'),
    'checkout -f other',
  );
  expect(git.files).toContain('lib mine\n');
  // git also warns that it could not remove the directory `lib`.
  expect({ ...rifty, err: '' }).toEqual({ ...git, err: '' });
});

it('a forced switch keeps a link that gives the tracked files', async () => {
  // After `mv` alone git keeps the link too (rows above); after `reset` its index has forgotten
  // which files it wrote, and it puts the directory back.
  const { git, rifty } = await both(
    (r) => r.git('mv', 'fd', 'moved').git('reset', '-q').link('moved', 'fd'),
    'checkout -f HEAD',
  );
  expect(git.files).toContain('fd/');
  expect([rifty.code, rifty.err, rifty.index]).toEqual([git.code, git.err, git.index]);
  expect(rifty.files).toContain('fd -> moved');
  expect(rifty.files).toContain('moved/x x\n');
});

it('a forced switch keeps the directory of the caller and what is in it', async () => {
  const setup = (r: Repo) => r.write('fd/mine', 'mine\n');
  const { git, rifty } = await both(setup, 'checkout -f other', 'fd');
  expect([git.code, git.err]).toEqual([
    128,
    "error: Refusing to remove 'fd' since it is the current working directory.\n",
  ]);
  expect(rifty).toEqual(git);
});

it('a branch name under another branch is refused as by git, and here the files stay', async () => {
  const before = await both(() => {}, 'status --short');
  const { git, rifty } = await both(() => {}, 'checkout -b other/x light');
  expect([rifty.code, rifty.err]).toEqual([git.code, git.err]);
  // git has moved the files by then and leaves them so.
  expect([git.head, git.status]).toEqual([before.git.head, expect.stringContaining('M  f')]);
  expect([rifty.head, rifty.index, rifty.files]).toEqual([
    before.git.head,
    before.git.index,
    before.git.files,
  ]);
});

const twoRemotes = (r: Repo) =>
  r
    .git('config', 'remote.up.url', 'http://127.0.0.1:1/y')
    .git('config', 'remote.up.fetch', '+refs/heads/*:refs/remotes/up/*')
    .git('update-ref', 'refs/remotes/up/far', 'main');
const detached = (r: Repo, commits: number) => {
  r.git('checkout', '-q', 'other');
  r.git('checkout', '-q', '--detach');
  for (let i = 1; i <= commits; i++) r.git('commit', '-q', '--allow-empty', '-m', `loose ${i}`);
  return r;
};
const oid = (r: Repo, rev: string) => native(r.dir, ['rev-parse', rev]).out.trim();
/** A commit dated `at` seconds after the first one. */
const commitAt = (r: Repo, at: number, ...parents: string[]): string => {
  const who = `T <t@example.com> ${1600000000 + at} +0000`;
  const lines = [`tree ${oid(r, 'other^{tree}')}`, ...parents.map((parent) => `parent ${parent}`)];
  r.write(
    '.git/new',
    `${[...lines, `author ${who}`, `committer ${who}`, '', `at ${at}`].join('\n')}\n`,
  );
  const made = native(r.dir, ['hash-object', '-t', 'commit', '-w', '.git/new']).out.trim();
  r.rm('.git/new');
  return made;
};
const withoutObject = (r: Repo, id: string) =>
  r.rm(`.git/objects/${id.slice(0, 2)}/${id.slice(2)}`);
const unborn = (r: Repo, name: string) =>
  r.git('checkout', '-q', '--orphan', name).git('rm', '-q', '-r', '-f', '.');
const REMOTE_CONFIG =
  '[core]\n\tbare = false\n[remote "origin"]\n\turl = u\n\tfetch = +refs/heads/*:refs/remotes/origin/*\n';
const REMOTE: Record<string, [form: string, setup?: (repo: Repo) => void]> = {
  'checkout of a branch only the remote has': ['checkout far'],
  'the same with --': ['checkout far --'],
  'the same, forced': ['checkout -f far', (r) => r.write('f', 'mine\n')],
  'switch to a branch only the remote has': ['switch far'],
  'a local change in its way': ['checkout far', (r) => r.write('f', 'mine\n').git('add', 'f')],
  'an untracked file in its way': ['switch far', (r) => r.write('gone', 'mine\n')],
  'a local change carried along': ['checkout far', (r) => r.write('same', 'mine\n')],
  'a file of that name': ['checkout far', (r) => r.write('far', 'mine\n')],
  'a file of that name, with --': ['checkout far --', (r) => r.write('far', 'mine\n')],
  'a file of that name, switch': ['switch far', (r) => r.write('far', 'mine\n')],
  'two remotes, one preferred': [
    'checkout far',
    (r) => twoRemotes(r).git('config', 'checkout.defaultRemote', 'up'),
  ],
  'guessing off': ['checkout far', (r) => r.git('config', 'checkout.guess', 'false')],
  'guessing set to nothing': ['checkout far', (r) => r.git('config', 'checkout.guess', '')],
  'guessing set to no boolean': [
    'checkout -f far',
    (r) => r.write('f', 'mine\n').git('config', 'checkout.guess', 'oops'),
  ],
  'tracking set to no boolean': [
    'checkout -f far',
    (r) => r.write('f', 'mine\n').git('config', 'branch.autoSetupMerge', 'oops'),
  ],
  'a remote that fetches one branch': [
    'checkout -f far',
    (r) =>
      r
        .write('f', 'mine\n')
        .git('config', 'remote.origin.fetch', '+refs/heads/main:refs/remotes/origin/main'),
  ],
  'a remote that fetches one branch, this one': [
    'checkout far',
    (r) => r.git('config', 'remote.origin.fetch', '+refs/heads/far:refs/remotes/origin/far'),
  ],
  'a remote that keeps its branches elsewhere': [
    'checkout far',
    (r) =>
      r
        .git('config', 'remote.origin.fetch', '+refs/heads/*:refs/its/*')
        .git('update-ref', 'refs/its/far', 'other'),
  ],
  'a file a remote keeps under another name': [
    'checkout f',
    (r) =>
      r
        .write('f', 'mine\n')
        .git('config', 'remote.origin.fetch', '+refs/heads/f:refs/remotes/origin/far'),
  ],
  'one remote named as the start of another': [
    'checkout b/far',
    (r) =>
      r
        .git('config', 'remote.a.url', 'http://127.0.0.1:1/a')
        .git('config', 'remote.a.fetch', '+refs/heads/*:refs/remotes/a/*')
        .git('update-ref', 'refs/remotes/a/b/far', 'other'),
  ],
  'a branch named as a short id, there already': [
    'checkout 1234',
    (r) => r.git('update-ref', 'refs/remotes/origin/1234', 'main').git('branch', '1234', 'other'),
  ],
  'a remote that fetches names with a start, this one the shortest': [
    'checkout f',
    (r) =>
      r
        .write('f', 'mine\n')
        .git('update-ref', 'refs/remotes/origin/f', 'other')
        .git('config', 'remote.origin.fetch', '+refs/heads/f*:refs/remotes/origin/f*'),
  ],
  'a remote whose first matching line leads nowhere': [
    'checkout -f far',
    (r) =>
      r
        .write('f', 'mine\n')
        .git('config', 'remote.origin.fetch', '+refs/heads/*:refs/remotes/origin/gone/*')
        .git('config', '--add', 'remote.origin.fetch', '+refs/heads/*:refs/remotes/origin/*'),
  ],
  'a tag of a tree': [
    'checkout -f far',
    (r) => r.git('tag', 'far', 'HEAD^{tree}').write('f', 'mine\n'),
  ],
  'a tag of a tree, a changed file of its name': [
    'checkout f',
    (r) =>
      r
        .git('tag', 'f', 'HEAD^{tree}')
        .write('f', 'mine\n')
        .git('update-ref', 'refs/remotes/origin/f', 'other'),
  ],
  'a short id in capitals': ['checkout 434466E'],
  'a tag of a tree, detached': ['checkout --detach far', (r) => r.git('tag', 'far', 'HEAD^{tree}')],
  'a tag of a tree, detached, switch': [
    'switch --detach far',
    (r) => r.git('tag', 'far', 'HEAD^{tree}'),
  ],
  'a branch the other remote leaves out': [
    'checkout far',
    (r) =>
      twoRemotes(r)
        .git('config', '--add', 'remote.up.fetch', '^refs/heads/far')
        .git('config', 'checkout.defaultRemote', 'origin'),
  ],
  // GitHub's lines for a new repository have it.
  'the current branch renamed to its own name': ['branch -M main'],
  'the same on an unborn branch': ['branch -m far', (r) => unborn(r, 'far')],
  'tracking off': ['checkout far', (r) => r.git('config', 'branch.autoSetupMerge', 'false')],
  'guessing off, switch': ['switch far', (r) => r.git('config', 'checkout.guess', 'false')],
  'a name nobody has': ['checkout nope'],
  'a name nobody has, switch': ['switch nope'],
  'a name nobody has, with --': ['checkout nope --'],
  'a local branch with --': ['checkout other --'],
  'HEAD with --': ['checkout HEAD --', (r) => r.write('same', 'mine\n')],
  'from a detached HEAD': ['checkout main', (r) => detached(r, 0)],
  'from a detached HEAD to its own commit': ['checkout other', (r) => detached(r, 0)],
  'from a detached HEAD to another commit': ['checkout main~0', (r) => detached(r, 0)],
  'from a detached HEAD to the commit it is on': ['checkout HEAD~0', (r) => detached(r, 0)],
  'one loose commit': ['checkout main', (r) => detached(r, 1)],
  'one loose commit, switch': ['switch far', (r) => detached(r, 1)],
  'four loose commits': ['checkout -b n main', (r) => detached(r, 4)],
  'five loose commits': ['checkout main', (r) => detached(r, 5)],
  'six loose commits': ['checkout main', (r) => detached(r, 6)],
  // `git rebase` gives the commits it writes one second.
  'back to a branch from below its tip, commits of one second': [
    'checkout topic',
    (r) => detached(r, 6).git('branch', 'topic').git('checkout', '-q', 'HEAD~3'),
  ],
  'a loose commit on a branch of one second': [
    'checkout main',
    (r) =>
      detached(r, 10)
        .git('branch', 'topic')
        .git('checkout', '-q', 'HEAD~4')
        .git('commit', '-q', '--allow-empty', '-m', 'mine'),
  ],
  'a loose commit whose parent an older-dated branch holds': [
    'checkout main',
    (r) => {
      const held = commitAt(r, 500, commitAt(r, 10, oid(r, 'other')));
      r.git('update-ref', 'refs/heads/older', commitAt(r, -900, held));
      r.git('checkout', '-q', commitAt(r, 900, held));
    },
  ],
  'loose commits of a merge': [
    'checkout main',
    (r) => {
      const from = oid(r, 'other');
      r.git('checkout', '-q', commitAt(r, 30, commitAt(r, 10, from), commitAt(r, 20, from)));
    },
  ],
  'loose commits the reset branch held': [
    'checkout -B n main',
    (r) => detached(r, 2).git('branch', 'n'),
  ],
  'a loose commit an old value of a packed tag holds': [
    'checkout main',
    (r) =>
      detached(r, 1)
        .git('tag', '-a', '-m', 'x', 'moved')
        .git('pack-refs', '--all')
        .git('tag', '-f', 'moved', 'main'),
  ],
  'a loose commit beside files that are no refs': [
    'checkout main',
    (r) =>
      detached(r, 1)
        .write('.git/refs/heads/.DS_Store', 'x\n')
        .write('.git/refs/heads/main.lock', `${oid(r, 'HEAD')}\n`),
  ],
  'a loose commit beside a branch with a commit missing': [
    'checkout main',
    (r) => {
      detached(r, 1);
      const lost = commitAt(r, 10, oid(r, 'other'));
      r.git('update-ref', 'refs/heads/torn', commitAt(r, 20, lost));
      withoutObject(r, lost);
    },
  ],
  'the unborn branch, which the remote has': ['checkout far', (r) => unborn(r, 'far')],
  'the same, switch': ['switch far', (r) => unborn(r, 'far')],
  'the same, -b': ['checkout -b far origin/far', (r) => unborn(r, 'far')],
  'the same, -B': ['checkout -B far origin/far', (r) => unborn(r, 'far')],
  'a path nobody has, a remote branch of the name': ['checkout ./far'],
  'the same path, switch': ['switch ./far'],
  'back along loose commits': ['checkout HEAD~2', (r) => detached(r, 6)],
  'loose commits under a tag': [
    'checkout main',
    (r) => detached(r, 2).git('tag', '-a', '-m', 'x', 'v1'),
  ],
  // As `git fetch --depth 1` of a commit leaves it: its parent is named and absent.
  'a loose commit whose parent was not fetched': [
    'checkout main',
    (r) => {
      const parent = oid(detached(r, 2), 'HEAD~1');
      withoutObject(r.write('.git/shallow', `${oid(r, 'HEAD')}\n`), parent);
    },
  ],
  // `git fetch --prune` after the remote renamed its default branch.
  'a loose commit beside an origin/HEAD that names no branch': [
    'checkout main',
    (r) => detached(r, 1).write('.git/refs/remotes/origin/HEAD', 'ref: refs/remotes/origin/old\n'),
  ],
  'loose commits under a remote branch': [
    'checkout main',
    (r) => detached(r, 2).git('update-ref', 'refs/remotes/origin/loose', 'HEAD'),
  ],
  'settings without a value under commented headers': [
    'checkout far',
    (r) =>
      r.write(
        '.git/config',
        `${REMOTE_CONFIG}[checkout] # c\n\tguess\n[branch] # c\n\tautoSetupMerge\n`,
      ),
  ],
  'an empty branch.autoSetupMerge': [
    'checkout far',
    (r) => r.write('.git/config', `${REMOTE_CONFIG}[branch]\n\tautoSetupMerge =\n`),
  ],
  'guessing off under a commented header': [
    'checkout far',
    (r) => r.write('.git/config', `${REMOTE_CONFIG}[checkout] # c\n\tguess = false\n`),
  ],
  'loose commits taken by a new branch': ['checkout -b n', (r) => detached(r, 2)],
};
it.each(Object.keys(REMOTE))('%s', async (name) => {
  const [form, setup = () => {}] = REMOTE[name] as (typeof REMOTE)[string];
  const { git, rifty } = await both(setup, form);
  expect(rifty).toEqual(git);
});

it('checkout of a remote branch with a quote in its name', async () => {
  const setup = (r: Repo) => r.git('update-ref', 'refs/remotes/origin/a"b', 'other');
  // The harness gives git the quotes too: here git has the name from the setup.
  const { rifty } = await both(setup, `checkout 'a"b'`);
  const { git } = await both((r) => setup(r).git('checkout', '-q', 'a"b'), 'rev-parse HEAD');
  const out = `branch 'a"b' set up to track 'origin/a"b'.\n`;
  expect(rifty).toEqual({ ...git, code: 0, out, err: `Switched to a new branch 'a"b'\n` });
});

it('a clock set back: git lists a commit main has, rifty does not', async () => {
  // `held` at 5000 s, then an hour back and twelve commits more on main; another branch between.
  const setup = (r: Repo) => {
    r.git('branch', 'release', commitAt(r, 3000, oid(r, 'main')));
    const held = commitAt(r, 5000, oid(r, 'main'));
    let tip = held;
    for (let i = 0; i < 12; i++) tip = commitAt(r, 1400 + i, tip);
    r.git('checkout', '-q', '--detach')
      .git('branch', '-f', 'main', tip)
      .git('checkout', '-q', held);
  };
  const { git, rifty } = await both(setup, 'checkout main');
  expect(git.err).toMatch(/^Warning: you are leaving 1 commit behind/);
  expect(rifty.err).toMatch(/^Previous HEAD position was [0-9a-f]{7} at 5000\n/);
  expect({ ...rifty, err: '' }).toEqual({ ...git, err: '' });
});

it.each<[string, string, (repo: Repo) => void]>([
  // The commit is on no branch: its id leads to a file.
  ['a short id of a file', 'f719', (r) => r.git('update-ref', 'refs/remotes/origin/f719', 'other')],
  ['a name isomorphic-git does not write', 'v2./topic', () => {}],
])('checkout -f of %s changes nothing', async (_, name, setup) => {
  const start = (r: Repo) => {
    setup(r);
    r.write('f', 'mine\n').git('update-ref', `refs/remotes/origin/${name}`, 'other');
  };
  const { rifty } = await both(start, `checkout -f '${name}'`);
  const { git: before } = await both(start, 'rev-parse HEAD');
  expect(rifty).toEqual({
    ...before,
    code: name === 'v2./topic' ? 1 : 128,
    out: '',
    err: expect.stringMatching(/./),
  });
});

it.each([
  '+refs/heads/*:refs/remotes/origin/far',
  '+refs/heads/far:refs/remotes/origin/*',
  '+refs/heads/*',
  '+refs/heads/*/*:refs/remotes/origin/*/*',
  '+refs/heads/*:refs/remotes/origin/*:x',
  '+refs/heads/a..b:refs/remotes/origin/far',
  '^refs/heads/other:',
  '^',
  '^1111111111111111111111111111111111111111',
  'refs/heads/other:@',
])('a fetch line git cannot read, %s: refused as by git, the files stay', async (line) => {
  for (const form of ['checkout -f far', 'checkout f', 'switch far']) {
    const { git, rifty } = await both(
      (r) => r.write('f', 'mine\n').git('config', '--add', 'remote.origin.fetch', line),
      form,
    );
    expect(git.err, form).toBe(`fatal: invalid refspec '${line}'\n`);
    expect(rifty, form).toEqual(git);
  }
});

it.each([
  '+refs/heads/v2./x:refs/remotes/origin/v2./x',
  '+refs/pull/*/head:refs/remotes/origin/pr/*',
  '+refs/tags/*:refs/tags/*',
  'refs/heads/main',
  'HEAD:refs/remotes/origin/HEAD',
  '+HEAD',
  'main:refs/remotes/origin/main',
  '+refs/heads/rel-*-x:refs/remotes/origin/rel-*-x',
  '^refs/heads/dependabot/*',
])('a fetch line %s beside the usual one is no obstacle', async (line) => {
  for (const form of ['checkout far', 'checkout nope']) {
    const { git, rifty } = await both(
      (r) => r.git('config', '--add', 'remote.origin.fetch', line),
      form,
    );
    expect(rifty, form).toEqual(git);
  }
});

it('a branch a ^ line leaves out is refused by name; other names go as in git', async () => {
  const without = (r: Repo) =>
    r.write('f', 'mine\n').git('config', '--add', 'remote.origin.fetch', '^refs/heads/fa*');
  const { rifty } = await both(without, 'checkout -f far');
  const { git: before } = await both(without, 'rev-parse HEAD');
  expect(rifty).toEqual({
    ...before,
    code: 128,
    out: '',
    err: expect.stringMatching(/^Not implemented: git\.fetch\.negative-refspec .*'far'/),
  });
  const near = await both(
    (r) =>
      without(r)
        .rm('f')
        .git('checkout', '-q', 'f')
        .git('update-ref', 'refs/remotes/origin/near', 'main'),
    'checkout near',
  );
  expect(near.rifty).toEqual(near.git);
});

it('checkout of a file and paths where the first leads to a file by its id changes nothing', async () => {
  const start = (r: Repo) =>
    r.git('tag', 'same', 'other:f').write('same', 'mine\n').write('f', 'mine\n');
  const { git, rifty } = await both(start, 'checkout same f');
  expect(git.code).toBe(128);
  expect({ ...rifty, err: '' }).toEqual({ ...git, err: '' });
});

it('checkout ./same restores the file, whatever branch a remote has', async () => {
  const { git, rifty } = await both(
    (r) => r.git('update-ref', 'refs/remotes/origin/same', 'main').write('same', 'mine\n'),
    'checkout ./same',
  );
  // git counts the paths on stderr; rifty restores in silence.
  expect(git.err).toBe('Updated 1 path from the index\n');
  expect({ ...rifty, err: git.err }).toEqual(git);
});

it.each<[string, (repo: Repo) => void]>([
  [
    'a branch that names no object',
    (r) => detached(r, 1).write('.git/refs/heads/bad', `${'1'.repeat(40)}\n`),
  ],
  ['a loose commit whose parent is lost', (r) => withoutObject(detached(r, 2), oid(r, 'HEAD~1'))],
])('from a detached HEAD, %s: refused as by git, and here the files stay', async (_, setup) => {
  const { git, rifty } = await both(setup, 'checkout main');
  const before = await both(setup, 'rev-parse HEAD');
  expect({ code: rifty.code, out: rifty.out, head: rifty.head }).toEqual({
    code: git.code,
    out: git.out,
    head: git.head,
  });
  expect(git.code).toBe(128);
  const { refs, index, files, status } = before.git;
  expect(rifty).toMatchObject({ refs, index, files, status });
});

it.each(['checkout far', 'switch far'])('%s, two remotes have it', async (form) => {
  const { git, rifty } = await both(twoRemotes, form);
  // The advice was reworded between git 2.53 and 2.56; everything else is the host git's.
  const plain = (err: string) => err.replace(/^hint:.*\n/gm, '');
  expect({ ...rifty, err: plain(rifty.err) }).toEqual({ ...git, err: plain(git.err) });
  // git 2.56.1, CI run 51500733437.
  expect(rifty.err).toBe(`hint: Branch name 'far' appears in multiple remotes:
hint:   origin
hint:   up
hint: If you meant to check out a remote tracking branch on <remote>,
hint: you can do so by fully qualifying the name with the --track option:
hint:
hint:     git checkout --track <remote>/far
hint:
hint: If you'd like to always have checkouts of an ambiguous name prefer
hint: one remote, e.g. the 'origin' remote, consider setting
hint: checkout.defaultRemote=origin in your config.
fatal: 'far' matched multiple (2) remote tracking branches
`);
});

it.each([
  ['alone', () => {}],
  // With a name between `tool` and `tool/` in the index git keeps the file and drops `tool`.
  ['beside tool.js', (r: Repo) => r.write('tool.js', 'js\n').git('add', 'tool.js')],
] as const)(
  'a new staged file in a directory that becomes a file is never lost, %s',
  async (_, beside) => {
    const { git, rifty } = await both((r) => {
      beside(r);
      r.git('commit', '-qm', 'tools', '--allow-empty')
        .git('checkout', '-q', '-b', 'next')
        .write('tool', 'tool\n')
        .git('add', 'tool')
        .git('commit', '-qm', 'next')
        .git('checkout', '-q', 'main')
        .write('tool/mine', 'mine\n')
        .git('add', 'tool');
    }, 'checkout next');
    expect(git.code).toBe(0);
    expect([rifty.code, rifty.err]).toEqual([
      1,
      'error: Your local changes to the following files would be overwritten by checkout:\n\ttool/mine\nPlease commit your changes or stash them before you switch branches.\nAborting\n',
    ]);
    expect(rifty.status).toBe('A  tool/mine\n');
    expect(rifty.files).toContain('tool/mine mine\n');
  },
);
