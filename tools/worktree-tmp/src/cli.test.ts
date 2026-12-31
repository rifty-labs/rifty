/** The temp folder lives as long as its worktree; what only a copy inside it holds outlives both. */
import { execFile, execFileSync, spawn } from 'node:child_process';
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { afterEach, beforeEach, expect, it } from 'vitest';

const script = fileURLToPath(new URL('./cli.mjs', import.meta.url));
const cli = readFileSync(script, 'utf8');
let dir: string;
let main: string;
let cacheHome: string;

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], {
    cwd,
    encoding: 'utf8',
  }).trim();
/** As T3 runs it: main's text on stdin, in the worktree. */
const run = (cwd: string, ...args: string[]) =>
  execFileSync(process.execPath, ['--input-type=module', '-', ...args], {
    cwd,
    input: cli,
    encoding: 'utf8',
    env: { ...process.env, HOME: join(dir, 'home'), XDG_CACHE_HOME: cacheHome },
  }).trim();
const runs = (cwd: string, ...args: string[]) => {
  const env = { ...process.env, XDG_CACHE_HOME: cacheHome };
  return promisify(execFile)(process.execPath, [script, ...args], { cwd, env }).catch(
    (failed: { stdout: string; stderr: string }) => failed,
  );
};
const worktree = (name: string, at = join(dir, 'worktrees', name)) => {
  git(main, 'worktree', 'add', '-q', '--detach', at);
  return at;
};

beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'worktree-tmp-')));
  main = join(dir, 'main');
  cacheHome = join(dir, 'cache');
  mkdirSync(main);
  git(main, 'init', '-q', '-b', 'main');
  writeFileSync(join(main, 'package.json'), '{}');
  writeFileSync(join(main, '.gitignore'), 'node_modules\n');
  git(main, 'add', '-A');
  git(main, 'commit', '-qm', 'one');
  // Old: a saved commit takes its date, so a retry makes the same commit.
  execFileSync(
    'git',
    ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--amend', '--no-edit'],
    {
      cwd: main,
      env: { ...process.env, GIT_COMMITTER_DATE: '2020-01-01T00:00:00Z' },
    },
  );
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

it('one folder per worktree, outside every checkout; the same on every call', () => {
  const [a, b] = [worktree('a'), worktree('b')];
  const folder = run(a);
  writeFileSync(join(folder, 'kept-between-calls'), '');
  expect(run(a)).toBe(folder);
  expect(existsSync(join(folder, 'kept-between-calls'))).toBe(true);
  expect(run(b)).not.toBe(folder);
  // npm's own answer: no checkout's package.json above it.
  const { npm_config_local_prefix: _, ...env } = process.env;
  expect(execFileSync('npm', ['prefix'], { cwd: folder, encoding: 'utf8', env }).trim()).toBe(
    folder,
  );
});

it('without an absolute XDG_CACHE_HOME the folder is in ~/.cache', () => {
  const a = worktree('a');
  for (cacheHome of ['', '.cache']) {
    expect(run(a).startsWith(join(dir, 'home/.cache/rifty/tmp/a-'))).toBe(true);
  }
});

it('first calls made at once all name the folder', async () => {
  const a = worktree('a');
  const calls = Array.from({ length: 12 }, () => runs(a));
  const folders = (await Promise.all(calls)).map(({ stdout }) => stdout.trim());
  expect(new Set(folders)).toEqual(new Set([run(a)]));
});

it('close deletes its own folder, leaves a living worktree its own, and a new one can be made', () => {
  const [a, b] = [worktree('a'), worktree('b')];
  const [mine, other] = [run(a), run(b)];
  mkdirSync(join(mine, 'locked/inner'), { recursive: true });
  chmodSync(join(mine, 'locked'), 0o500);
  symlinkSync(b, join(mine, 'link'));
  run(a, 'close');
  expect([existsSync(mine), existsSync(other), existsSync(join(b, 'package.json'))]).toEqual([
    false,
    true,
    true,
  ]);
  expect(run(a)).toBe(mine);
  expect(existsSync(mine)).toBe(true);
});

it('a folder whose worktree went without a close goes at the next close; an unowned one stays', () => {
  const [a, b] = [worktree('a'), worktree('b')];
  const orphan = run(b);
  const unowned = join(dir, 'cache/rifty/tmp/by-hand');
  mkdirSync(unowned);
  git(main, 'worktree', 'remove', b);
  run(a, 'close');
  expect([existsSync(orphan), existsSync(unowned)]).toEqual([false, true]);
});

it('a worktree moved, or away for now, keeps its folder', () => {
  const [a, b, c] = [worktree('a'), worktree('b'), worktree('c')];
  const [moved, away] = [run(b), run(c)];
  git(main, 'worktree', 'move', b, `${b}-moved`);
  renameSync(c, `${c}-away`);
  run(a, 'close');
  expect([existsSync(moved), existsSync(away)]).toEqual([true, true]);
  expect(run(`${b}-moved`)).toBe(moved);
});

it("another clone's worktrees are not this one's orphans", () => {
  const a = worktree('a');
  const clone = join(dir, 'clone');
  git(dir, 'clone', '-q', main, clone);
  const folder = run(clone);
  rmSync(clone, { recursive: true });
  run(a, 'close');
  expect(existsSync(folder)).toBe(true);
});

/** `refs/closed-tmp` by copy name: every file of the saved commit and its history's subjects. */
const saved = () =>
  Object.fromEntries(
    git(main, 'for-each-ref', '--format=%(refname)', 'refs/closed-tmp')
      .split('\n')
      .filter((ref) => ref !== '')
      .map((ref) => {
        const names = git(main, 'ls-tree', '-r', '--name-only', ref).split('\n');
        const files = names.map((name) => [name, git(main, 'show', `${ref}:${name}`)]);
        return [ref.split('/').slice(3, -1).join('/'), { ref, files: Object.fromEntries(files) }];
      }),
  );

it.each([['cache'], ['cache behind a link']])(
  'what only a copy inside the folder holds is saved as a ref, the copies are gone (%s)',
  (cache) => {
    if (cache !== 'cache') {
      mkdirSync(join(dir, 'disk'));
      symlinkSync(join(dir, 'disk'), join(dir, 'cache'));
    }
    const base = { '.gitignore': 'node_modules', 'package.json': '{}' };
    const a = worktree('a');
    const folder = run(a);
    const at = (name: string) => worktree(name, join(folder, name));
    const [, dirty, committed, staged, flagged, moving] = [
      at('clean'),
      at('x/dirty'),
      at('committed'),
      at('staged'),
      at('flagged'),
      at('moving'),
    ];
    const [left, sparse, linked] = [at('left'), at('sparse'), at('linked')];
    writeFileSync(join(left, 'l.txt'), 'l');
    git(left, 'add', '-A');
    git(left, 'commit', '-qm', 'left behind');
    const behind = git(left, 'rev-parse', 'HEAD');
    git(left, 'checkout', '-q', '--detach', 'main');
    git(main, 'config', 'extensions.worktreeConfig', 'true');
    git(sparse, 'sparse-checkout', 'set', '--no-cone', '/.gitignore');
    writeFileSync(join(sparse, 'package.json'), '"sparse"');
    // The repo was reached through a link when this copy was made.
    symlinkSync(main, join(dir, 'main-link'));
    const pointer = readFileSync(join(linked, '.git'), 'utf8');
    writeFileSync(join(linked, '.git'), pointer.replace(main, join(dir, 'main-link')));
    writeFileSync(join(linked, 'via.txt'), 'via');
    // A test's own repository with a worktree: nobody's edits.
    git(folder, 'init', '-q', 'fixture');
    git(join(folder, 'fixture'), 'commit', '-qm', 'f', '--allow-empty');
    git(join(folder, 'fixture'), 'worktree', 'add', '-q', '--detach', '../fixture-tree');
    writeFileSync(join(folder, 'fixture-tree/f.txt'), 'f');
    git(flagged, 'update-index', '--skip-worktree', 'package.json');
    writeFileSync(join(flagged, 'package.json'), '[]');
    writeFileSync(join(moving, 'm.txt'), 'm');
    renameSync(moving, join(folder, 'moved'));
    // A copy of the living worktree itself: git's record is that worktree's.
    cpSync(a, join(folder, 'copied'), { recursive: true });
    writeFileSync(join(folder, 'copied/k.txt'), 'k');
    mkdirSync(join(dirty, 'unreadable'));
    writeFileSync(join(dirty, 'unreadable/u.txt'), 'u');
    chmodSync(join(dirty, 'unreadable'), 0);
    expect(run(dirty)).toBe(folder);
    git(dirty, 'config', 'status.showUntrackedFiles', 'no');
    writeFileSync(join(dirty, 'package.json'), '{"edited":true}');
    writeFileSync(join(dirty, 'new.txt'), 'new');
    mkdirSync(join(dirty, 'node_modules'));
    writeFileSync(join(dirty, 'node_modules/big'), 'ignored');
    writeFileSync(join(committed, 'c.txt'), 'c');
    git(committed, 'add', '-A');
    git(committed, 'commit', '-qm', 'detached');
    writeFileSync(join(staged, 's.txt'), 'only in the index');
    git(staged, 'add', '-A');
    rmSync(join(staged, 's.txt'));
    const head = git(committed, 'rev-parse', 'HEAD');
    run(a, 'close');
    expect(existsSync(folder)).toBe(false);
    const list = git(main, 'worktree', 'list');
    expect(list).not.toContain(folder);
    expect(list).toContain(a);
    expect(git(a, 'status', '--porcelain')).toBe('');
    expect(readdirSync(git(a, 'rev-parse', '--absolute-git-dir'))).not.toContainEqual(
      expect.stringMatching(/^close-/),
    );
    const refs = saved();
    expect(Object.keys(refs)).toEqual([
      'committed',
      'copied',
      'flagged',
      'left',
      'linked',
      'moved',
      'sparse',
      'staged',
      'x/dirty',
    ]);
    expect(git(main, 'rev-parse', refs.committed!.ref)).toBe(head);
    expect(refs['x/dirty']!.files).toEqual({
      ...base,
      'package.json': '{"edited":true}',
      'new.txt': 'new',
      'unreadable/u.txt': 'u',
    });
    expect(refs.flagged!.files).toEqual({ ...base, 'package.json': '[]' });
    expect(git(main, 'rev-parse', `${refs.left!.ref}^2`)).toBe(behind);
    expect(refs.sparse!.files).toEqual({ ...base, 'package.json': '"sparse"' });
    expect(refs.linked!.files).toEqual({ ...base, 'via.txt': 'via' });
    expect(refs.moved!.files).toEqual({ ...base, 'm.txt': 'm' });
    expect(refs.copied!.files).toEqual({ ...base, 'k.txt': 'k' });
    expect(git(main, 'rev-parse', `${refs['x/dirty']!.ref}~1`)).toBe(
      git(main, 'rev-parse', 'main'),
    );
    expect(git(main, 'show', '-s', '--format=%as %cs', refs.staged!.ref)).toBe(
      '2020-01-01 2020-01-01',
    );
    expect(refs.staged!.files).toEqual(base);
    expect(git(main, 'show', `${refs.staged!.ref}~1:s.txt`)).toBe('only in the index');
  },
);

it.each<[string, (copy: string) => void, RegExp]>([
  [
    'a rebase stopped halfway',
    (copy) => {
      for (const text of ['one', 'two']) {
        writeFileSync(join(copy, 'package.json'), text);
        git(copy, 'commit', '-qam', text);
      }
      expect(() => git(copy, 'rebase', '-q', '--onto', 'main', 'HEAD~1')).toThrow();
    },
    /rebase-merge/,
  ],
  [
    'a merge not committed',
    (copy) => {
      writeFileSync(join(copy, 'side'), '');
      git(copy, 'add', 'side');
      git(copy, 'commit', '-qm', 'side');
      git(copy, 'branch', 'side');
      git(copy, 'reset', '-q', '--hard', 'HEAD~1');
      git(copy, 'merge', '-q', '--no-ff', '--no-commit', 'side');
    },
    /MERGE_HEAD/,
  ],
  [
    'a repository inside the copy',
    (copy) => {
      git(copy, 'init', '-q', 'inner');
      git(join(copy, 'inner'), 'commit', '-qm', 'inner', '--allow-empty');
    },
    /a repository inside it/,
  ],
  [
    // Git keeps pkg/file as a file of the copy: no gitlink tells of the history in pkg/.git.
    'a repository in a directory the copy tracks',
    (copy) => {
      mkdirSync(join(copy, 'pkg'));
      writeFileSync(join(copy, 'pkg/file'), 'one');
      git(copy, 'add', '-A');
      git(copy, 'commit', '-qm', 'pkg');
      git(join(copy, 'pkg'), 'init', '-q');
      writeFileSync(join(copy, 'pkg/file'), 'nested');
      git(join(copy, 'pkg'), 'add', '-A');
      git(join(copy, 'pkg'), 'commit', '-qm', 'nested');
      writeFileSync(join(copy, 'pkg/file'), 'one');
    },
    /a repository inside it/,
  ],
  [
    // Its .git names the repository from where it was made.
    'a copy made with relative paths, moved deeper',
    (copy) => {
      const made = join(dirname(copy), 'relative');
      git(main, 'worktree', 'add', '-q', '--relative-paths', '--detach', made);
      writeFileSync(join(made, 'new.txt'), 'mine');
      mkdirSync(join(dirname(copy), 'deeper'));
      renameSync(made, join(dirname(copy), 'deeper/relative'));
    },
    /deeper\/relative: no repository where its \.git points/,
  ],
  [
    'a rebase --apply stopped halfway',
    (copy) => {
      for (const text of ['one', 'two']) {
        writeFileSync(join(copy, 'package.json'), text);
        git(copy, 'commit', '-qam', text);
      }
      expect(() => git(copy, 'rebase', '-q', '--apply', '--onto', 'main', 'HEAD~1')).toThrow();
      git(copy, 'checkout', '-q', 'main', '--', 'package.json');
    },
    /rebase-apply/,
  ],
  [
    'a cherry-pick with commits still to pick',
    (copy) => {
      const picks = ['one', 'two'].map((text) => {
        writeFileSync(join(copy, 'package.json'), text);
        git(copy, 'commit', '-qam', text);
        return git(copy, 'rev-parse', 'HEAD');
      });
      git(copy, 'checkout', '-q', '--detach', 'main');
      writeFileSync(join(copy, 'package.json'), 'other');
      git(copy, 'commit', '-qam', 'other');
      expect(() => git(copy, 'cherry-pick', ...picks)).toThrow();
      git(copy, 'commit', '-qam', 'resolved');
    },
    /sequencer/,
  ],
  ...(['cherry-pick', 'revert'] as const).map(
    (command): [string, (copy: string) => void, RegExp] => [
      `a ${command} not committed`,
      (copy) => {
        for (const text of ['one', 'two']) {
          writeFileSync(join(copy, 'package.json'), text);
          git(copy, 'commit', '-qam', text);
        }
        const commit = git(copy, 'rev-parse', command === 'revert' ? 'HEAD~1' : 'HEAD');
        if (command === 'cherry-pick') git(copy, 'reset', '-q', '--hard', 'main');
        expect(() => git(copy, command, commit)).toThrow();
        git(copy, 'add', '-A');
      },
      command === 'revert' ? /REVERT_HEAD/ : /CHERRY_PICK_HEAD/,
    ],
  ),
  ['a bisect', (copy) => git(copy, 'bisect', 'start'), /BISECT_LOG/],
  ['no commit yet', (copy) => git(copy, 'checkout', '-q', '--orphan', 'unborn'), /HEAD/],
  ['a locked copy', (copy) => git(main, 'worktree', 'lock', copy), /locked/],
])(
  '%s: the folder stays with the reason, the thread gets another, the next close retries',
  async (_, make, why) => {
    const a = worktree('a');
    const folder = run(a);
    const siblings = ['1', '2', '3', '4', '5'].map((name) => worktree(name, join(folder, name)));
    for (const sibling of siblings) writeFileSync(join(sibling, 'new'), sibling);
    const copy = worktree('copy', join(folder, 'copy'));
    make(copy);
    writeFileSync(join(copy, 'edit'), 'mine');
    const before = git(copy, 'status', '--porcelain');
    expect(() => run(a, 'close')).toThrow(/^kept /m);
    expect(readFileSync(join(folder, '.closing'), 'utf8')).toMatch(why);
    expect(readFileSync(join(copy, 'edit'), 'utf8')).toBe('mine');
    expect(git(copy, 'status', '--porcelain')).toBe(before);
    const next = run(a);
    expect(next).toBe(`${folder}-2`);
    // Another thread's close: not into a living worktree's folder, on to the next orphan past a bad one.
    const [b, bad, good] = [worktree('b'), worktree('bad'), worktree('good')];
    const orphans = [run(bad), run(good)];
    git(worktree('stuck', join(orphans[0]!, 'stuck')), 'checkout', '-q', '--orphan', 'none');
    for (const gone of [bad, good]) git(main, 'worktree', 'remove', gone);
    const closed = await runs(b, 'close');
    expect(closed.stderr).toContain(`kept ${orphans[0]}: `);
    expect(closed.stderr).not.toContain(folder);
    expect(orphans.map((orphan) => existsSync(orphan))).toEqual([true, false]);
    expect(readFileSync(join(folder, '.closing'), 'utf8')).toMatch(why);
    const refs = git(main, 'for-each-ref', 'refs/closed-tmp');
    expect(() => run(a, 'close')).toThrow(/^kept /m);
    expect(git(main, 'for-each-ref', 'refs/closed-tmp')).toBe(refs);
    expect(existsSync(next)).toBe(false);
    for (const sibling of siblings) expect(existsSync(join(sibling, 'new'))).toBe(true);
  },
);

it.each([['at it'], ['gone from it']])(
  "a commit only the copy's own refs hold is saved: they go with the copy (HEAD %s)",
  (head) => {
    const a = worktree('a');
    const folder = run(a);
    const copy = worktree('copy', join(folder, 'copy'));
    writeFileSync(join(copy, 'work.txt'), 'work');
    git(copy, 'add', '-A');
    git(copy, 'commit', '-qm', 'work');
    const work = git(copy, 'rev-parse', 'HEAD');
    git(copy, 'update-ref', 'refs/worktree/checkpoint', 'HEAD');
    if (head !== 'at it') git(copy, 'checkout', '-q', '--detach', 'main');
    run(a, 'close');
    expect(existsSync(folder)).toBe(false);
    expect(git(main, 'for-each-ref', '--format=%(refname)', '--contains', work)).toMatch(
      /^refs\/closed-tmp\/[^/]+\/copy\//m,
    );
  },
);

it('a repository in what a copy ignores, and a copy of a repository gone, go with the folder', () => {
  const a = worktree('a');
  const folder = run(a);
  const copy = worktree('copy', join(folder, 'copy'));
  const dep = join(copy, 'node_modules/dep');
  mkdirSync(dep, { recursive: true });
  git(dep, 'init', '-q');
  git(dep, 'commit', '-qm', 'dep', '--allow-empty');
  git(folder, 'init', '-q', 'gone');
  git(join(folder, 'gone'), 'commit', '-qm', 'g', '--allow-empty');
  git(join(folder, 'gone'), 'worktree', 'add', '-q', '--detach', '../gone-tree');
  rmSync(join(folder, 'gone'), { recursive: true });
  run(a, 'close');
  expect([existsSync(folder), saved()]).toEqual([false, {}]);
});

it("a copy made with relative paths leaves git's list too: its branch is free", () => {
  const a = worktree('a');
  const folder = run(a);
  const copy = join(folder, 'copy');
  git(main, 'worktree', 'add', '-q', '--relative-paths', '-b', 'experiment', copy);
  writeFileSync(join(copy, 'package.json'), '"edited"');
  run(a, 'close');
  expect(existsSync(folder)).toBe(false);
  expect(git(main, 'worktree', 'list', '--porcelain')).not.toContain(folder);
  git(main, 'switch', '-q', 'experiment');
  expect(saved().copy!.files).toEqual({ '.gitignore': 'node_modules', 'package.json': '"edited"' });
});

it('a folder is marked before anything in it is read, and until nothing in it is left', async () => {
  const a = worktree('a');
  const folder = run(a);
  const copy = worktree('copy', join(folder, 'copy'));
  // A clean filter runs while the edit is being saved.
  const log = join(dir, 'log');
  git(main, 'config', 'filter.spy.clean', `ls -A '${folder}' >> '${log}'; cat`);
  writeFileSync(join(main, '.git/info/attributes'), 'edit filter=spy\n');
  writeFileSync(join(copy, 'edit'), 'mine');
  const parts = Array.from({ length: 30 }, (_, n) => join(folder, `part-${n}`));
  for (const part of parts) {
    mkdirSync(part);
    for (let n = 0; n < 200; n++) writeFileSync(join(part, `${n}`), '');
  }
  const child = spawn(process.execPath, ['--input-type=module', '-', 'close'], {
    cwd: a,
    env: { ...process.env, XDG_CACHE_HOME: join(dir, 'cache') },
  });
  const exit = new Promise((done) => child.on('exit', done));
  child.stdin.end(cli);
  let unmarked = 0;
  let marked = false;
  for (let open = true; open; await new Promise((turn) => setImmediate(turn))) {
    let left: string[] = [];
    try {
      left = readdirSync(folder);
    } catch {
      open = false; // deleted
    }
    marked ||= left.includes('.closing');
    if (marked && !left.includes('.closing') && left.some((name) => name.startsWith('part-'))) {
      unmarked++;
    }
  }
  expect(await exit).toBe(0);
  expect([marked, unmarked]).toEqual([true, 0]);
  expect(readFileSync(log, 'utf8')).toContain('.closing');
});
