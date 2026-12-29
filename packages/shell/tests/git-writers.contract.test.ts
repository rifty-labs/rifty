import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MemoryFsSync } from '@riftydev/vfs/internal';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { Shell } from '../src/index.ts';
import { startGitServer } from './_git-http-server.ts';

type Git = ReturnType<typeof import('@riftydev/git').makeGit>;

/**
 * Every call of the git library: it reads; or `line` makes it inside the repository's turn
 * (repository-lock.ts); or it writes `apart`, neither the index nor the config of a repository
 * others can know. A new method does not compile until it has its row.
 */
const CALLS: Record<keyof Git, 'reads' | { line: string } | { apart: string }> = {
  add: { line: 'git add a' },
  remove: { line: 'git rm --cached b' },
  unstage: { line: 'git reset a' },
  commit: { line: 'git checkout a && git revert HEAD' },
  nextCommit: { line: 'git commit -a -m two' },
  makeCommit: { line: 'git commit -m two a' },
  setConfig: { line: 'git config t.key 1' },
  setUpstream: { line: 'git push -u $SERVED main' },
  checkout: { line: 'git checkout side' },
  reset: { line: 'git reset --hard' },
  branch: { line: 'git branch two' },
  move: { line: 'git mv a moved' },
  createTag: { line: 'git tag two' },
  deleteTag: { line: 'git tag -d one' },
  addRemote: { line: 'git remote add other http://localhost:1/r' },
  deleteRemote: { line: 'git remote remove origin' },
  merge: { line: 'git merge side' },
  abortMerge: { line: 'git merge --abort' },
  cherryPick: { line: 'git cherry-pick side' },
  stash: { line: 'git stash' },
  pull: { line: 'git pull origin main' },
  init: { apart: 'git init' },
  clone: { apart: 'git clone http://localhost:1/r other' },
  fetch: { apart: 'git fetch origin' },
  push: { apart: 'git push origin main' },
  pushTarget: 'reads',
  status: 'reads',
  changedFiles: 'reads',
  log: 'reads',
  refs: 'reads',
  shortIds: 'reads',
  isShallow: 'reads',
  getConfig: 'reads',
  listConfig: 'reads',
  currentBranch: 'reads',
  guessRemoteBranch: 'reads',
  listBranches: 'reads',
  branches: 'reads',
  upstream: 'reads',
  resolveRef: 'reads',
  resolveRevision: 'reads',
  resolveObjectRevision: 'reads',
  hashBlob: 'reads',
  listFiles: 'reads',
  lsFiles: 'reads',
  listNamed: 'reads',
  unmergedPaths: 'reads',
  pendingOperation: 'reads',
  mergeBase: 'reads',
  mergeBases: 'reads',
  statusSkips: 'reads',
  ignored: 'reads',
  diff: 'reads',
  stagedNames: 'reads',
  worktreeNames: 'reads',
  show: 'reads',
  listTags: 'reads',
  listRemotes: 'reads',
  lsRemote: 'reads',
};

const seen = vi.hoisted(() => ({
  held: 0,
  calls: [] as { name: string; held: boolean }[],
}));
/** The real library; its calls are noted with whether the turn is held. */
vi.mock('@riftydev/git', async (original) => {
  const real = await original<typeof import('@riftydev/git')>();
  return {
    ...real,
    makeGit: (options: Parameters<typeof real.makeGit>[0]) =>
      new Proxy(real.makeGit(options), {
        get(git, name: keyof Git & string) {
          const method = git[name] as (...args: unknown[]) => unknown;
          return (...args: unknown[]) => {
            seen.calls.push({ name, held: seen.held > 0 });
            return method(...args);
          };
        },
      }),
  };
});
const request = navigator.locks.request.bind(navigator.locks) as (
  name: string,
  options: LockOptions,
  run: (lock: Lock | null) => Promise<unknown>,
) => Promise<unknown>;
vi.spyOn(navigator.locks, 'request').mockImplementation(((...args: Parameters<typeof request>) => {
  const [name, options, run] = args;
  // The git server's `listen` takes locks as well, `rifty:realm:…` for its realm's life: no turn.
  if (!name.startsWith('rifty:git:')) return request(...args);
  return request(name, options, async (lock) => {
    if (lock === null) return run(lock);
    seen.held++;
    try {
      return await run(lock);
    } finally {
      seen.held--;
    }
  });
}) as typeof navigator.locks.request);

const env = { GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@example.invalid', SERVED: '' };
const root = mkdtempSync(join(tmpdir(), 'rifty-git-writers-'));
let served: Awaited<ReturnType<typeof startGitServer>>;
beforeAll(async () => {
  const bare = join(root, 'up.git');
  execFileSync('git', ['init', '-q', '--bare', bare]);
  execFileSync('git', ['-C', bare, 'config', 'http.receivepack', 'true']);
  served = await startGitServer(root);
  env.SERVED = `http://localhost:${served.port}/up.git`;
});
afterAll(async () => {
  await new Promise<void>((resolve) => served.server.close(() => resolve()));
  rmSync(root, { recursive: true, force: true });
});
const enc = new TextEncoder();

async function repo() {
  const fs = new MemoryFsSync();
  fs.mkdirSync('/repo', { recursive: true });
  const unheld: string[] = [];
  const watched = new Proxy(fs, {
    get(target, key) {
      const value: unknown = Reflect.get(target, key, target);
      if (typeof value !== 'function') return value;
      return (...args: unknown[]) => {
        const reads = /^(read|stat|lstat|exists|canonical|realpath|readlink|access)/i;
        const file = args.find((arg) => /^\/repo\/\.git\/(index|config)$/.test(String(arg)));
        if (file && !reads.test(String(key)) && seen.held === 0)
          unheld.push(`${String(key)} ${file}`);
        return Reflect.apply(value, target, args);
      };
    },
  });
  const run = (line: string) => new Shell({ cwd: '/repo', env, fileSystem: watched }).run(line);
  for (const name of ['a', 'b']) fs.writeFileSync(`/repo/${name}`, enc.encode(name));
  for (const line of [
    'git init',
    'git remote add origin http://localhost:1/r',
    'git add a b',
    'git commit -m one',
    'git tag one',
    'git checkout -b side',
    'git rm b',
    'git commit -m side',
    'git checkout main',
  ]) {
    const { exitCode, stderr } = await run(line);
    expect(exitCode, `${line}: ${stderr}`).toBe(0);
  }
  fs.writeFileSync('/repo/a', enc.encode('changed'));
  unheld.length = 0;
  seen.calls.length = 0;
  return { run, unheld, fs, watched };
}

/** By its row: one line may make calls of both kinds. */
const inTurn = (name: string): boolean => {
  const call = CALLS[name as keyof Git];
  return call !== 'reads' && 'line' in call;
};
const writers = Object.entries(CALLS).flatMap(([name, call]) =>
  call === 'reads'
    ? []
    : [{ name, held: inTurn(name), line: 'line' in call ? call.line : call.apart }],
);
it.each(writers)('$name writes in its turn: $held', async ({ name, line }) => {
  const { run, unheld } = await repo();
  await run(line);
  const writes = seen.calls.filter((call) => CALLS[call.name as keyof Git] !== 'reads');
  expect(writes.map((call) => call.name)).toContain(name);
  expect(writes.filter((call) => call.held !== inTurn(call.name))).toEqual([]);
  if (name !== 'init') expect(unheld).toEqual([]);
});

// All in-turn writers need the index except these ref/config operations.
const otherWriters = new Set<keyof Git>([
  'setConfig',
  'setUpstream',
  'branch',
  'createTag',
  'deleteTag',
  'addRemote',
  'deleteRemote',
]);
it('index writers refuse before touching the repository during a commit hook [fault: concurrent-same-key]', async () => {
  const { run, fs, watched } = await repo();
  const outer = new Shell({ cwd: '/repo', env, fileSystem: watched });
  fs.mkdirSync('/repo/.git/hooks', { recursive: true });
  fs.writeFileSync('/repo/.git/hooks/pre-commit', enc.encode('#!/bin/sh\ncheckpoint\n'), 0o755);
  const results = new Map<string, number>();
  outer.registerCommand('checkpoint', async () => {
    for (const { name, line, held } of writers) {
      if (!held || otherWriters.has(name as keyof Git)) continue;
      seen.calls.length = 0;
      const result = await run(line);
      results.set(name, result.exitCode);
      expect.soft(result.stderr, line).toContain('/repo/.git/index.lock');
      expect
        .soft(
          seen.calls.filter((call) => inTurn(call.name)),
          line,
        )
        .toEqual([]);
    }
    return 0;
  });
  const commit = await outer.run('git commit -qam test');
  expect(commit.exitCode, commit.stderr).toBe(0);
  for (const { name, held } of writers)
    if (held && !otherWriters.has(name as keyof Git))
      expect(results.get(name), name).toBe(name === 'stash' ? 1 : 128);
});
