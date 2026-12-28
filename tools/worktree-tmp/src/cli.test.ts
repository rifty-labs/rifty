/** The temp folder lives as long as its worktree; what only a copy inside it holds outlives both. */
import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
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

it('close deletes its own folder, leaves a living worktree its own, and the folder can be made again', () => {
  const [a, b] = [worktree('a'), worktree('b')];
  const [mine, other] = [run(a), run(b)];
  mkdirSync(join(mine, 'locked/inner'), { recursive: true });
  chmodSync(join(mine, 'locked'), 0o500);
  run(a, 'close');
  expect([existsSync(mine), existsSync(other)]).toEqual([false, true]);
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

it("another clone's worktrees are not this one's orphans", () => {
  const a = worktree('a');
  const clone = join(dir, 'clone');
  git(dir, 'clone', '-q', main, clone);
  const folder = run(clone);
  rmSync(clone, { recursive: true });
  run(a, 'close');
  expect(existsSync(folder)).toBe(true);
});

it('edits and commits only a copy inside the folder holds are saved as refs, the copies are gone', () => {
  const a = worktree('a');
  const folder = run(a);
  const [clean, dirty, committed] = ['clean', 'x/dirty', 'committed'].map((name) =>
    worktree(name, join(folder, name)),
  ) as [string, string, string];
  expect(run(dirty)).toBe(folder);
  writeFileSync(join(dirty, 'package.json'), '{"edited":true}');
  writeFileSync(join(dirty, 'new.txt'), 'new');
  mkdirSync(join(dirty, 'node_modules'));
  writeFileSync(join(dirty, 'node_modules/big'), 'ignored');
  writeFileSync(join(committed, 'c.txt'), 'c');
  git(committed, 'add', '-A');
  git(committed, 'commit', '-qm', 'detached');
  run(a, 'close');
  expect(existsSync(folder)).toBe(false);
  expect(git(main, 'worktree', 'list')).not.toContain(clean);
  const refs = git(main, 'for-each-ref', '--format=%(refname)', 'refs/closed-tmp').split('\n');
  expect(refs).toHaveLength(2);
  const files = refs.map((ref) => git(main, 'ls-tree', '-r', '--name-only', ref).split('\n'));
  expect(files).toEqual([
    ['.gitignore', 'c.txt', 'package.json'],
    ['.gitignore', 'new.txt', 'package.json'],
  ]);
  expect(git(main, 'show', `${refs[1]}:package.json`)).toBe('{"edited":true}');
});

it('a copy that cannot be saved keeps the folder and says so', () => {
  const a = worktree('a');
  const folder = run(a);
  const copy = worktree('copy', join(folder, 'copy'));
  git(copy, 'checkout', '-q', '--orphan', 'unborn');
  expect(() => run(a, 'close')).toThrow(/^kept /m);
  expect(existsSync(join(copy, 'package.json'))).toBe(true);
});
