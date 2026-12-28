/** The temp folder lives as long as its worktree; what only a copy inside it holds outlives both. */
import { execFileSync, spawn } from 'node:child_process';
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
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, expect, it } from 'vitest';

const cli = readFileSync(fileURLToPath(new URL('./cli.mjs', import.meta.url)), 'utf8');
let dir: string;
let main: string;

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
    env: { ...process.env, XDG_CACHE_HOME: join(dir, 'cache') },
  }).trim();
const worktree = (name: string, at = join(dir, 'worktrees', name)) => {
  git(main, 'worktree', 'add', '-q', '--detach', at);
  return at;
};

beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'worktree-tmp-')));
  main = join(dir, 'main');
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
    const refs = saved();
    expect(Object.keys(refs)).toEqual([
      'committed',
      'copied',
      'flagged',
      'moved',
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
  ['no commit yet', (copy) => git(copy, 'checkout', '-q', '--orphan', 'unborn'), /HEAD/],
  ['a locked copy', (copy) => git(main, 'worktree', 'lock', copy), /locked/],
])(
  '%s: the folder stays with the reason, the thread gets another, the next close retries',
  (_, make, why) => {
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
    const refs = git(main, 'for-each-ref', 'refs/closed-tmp');
    expect(() => run(worktree('b'), 'close')).toThrow(/^kept /m);
    expect(git(main, 'for-each-ref', 'refs/closed-tmp')).toBe(refs);
    for (const sibling of siblings) expect(existsSync(join(sibling, 'new'))).toBe(true);
    expect(existsSync(next)).toBe(true);
  },
);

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
    const left = existsSync(folder) ? readdirSync(folder) : [];
    marked ||= left.includes('.closing');
    if (marked && !left.includes('.closing') && left.some((name) => name.startsWith('part-'))) {
      unmarked++;
    }
    open = existsSync(folder);
  }
  expect(await exit).toBe(0);
  expect([marked, unmarked]).toEqual([true, 0]);
  expect(readFileSync(log, 'utf8')).toContain('.closing');
});
