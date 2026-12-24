import { MemoryFsSync } from '@riftydev/vfs/internal';
import { expect, it, vi } from 'vitest';
import { Shell } from '../src/index.ts';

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
  checkout: { line: 'git checkout side' },
  reset: { line: 'git reset --hard' },
  branch: { line: 'git branch two' },
  createTag: { line: 'git tag two' },
  deleteTag: { line: 'git tag -d one' },
  addRemote: { line: 'git remote add other http://localhost:1/r' },
  deleteRemote: { line: 'git remote remove origin' },
  merge: { line: 'git merge side' },
  cherryPick: { line: 'git cherry-pick side' },
  stash: { line: 'git stash' },
  pull: { line: 'git pull origin main' },
  init: { apart: 'git init' },
  clone: { apart: 'git clone http://localhost:1/r other' },
  fetch: { apart: 'git fetch origin' },
  push: { apart: 'git push origin main' },
  status: 'reads',
  commitStat: 'reads',
  log: 'reads',
  getConfig: 'reads',
  currentBranch: 'reads',
  guessRemoteBranch: 'reads',
  listBranches: 'reads',
  branches: 'reads',
  resolveRef: 'reads',
  resolveRevision: 'reads',
  hashBlob: 'reads',
  listFiles: 'reads',
  statusSkips: 'reads',
  diff: 'reads',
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
vi.spyOn(navigator.locks, 'request').mockImplementation(((
  name: string,
  options: LockOptions,
  run: (lock: Lock | null) => Promise<unknown>,
) =>
  request(name, options, async (lock) => {
    if (lock === null) return run(lock);
    seen.held++;
    try {
      return await run(lock);
    } finally {
      seen.held--;
    }
  })) as typeof navigator.locks.request);

const env = { GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@example.invalid' };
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
  return { run, unheld };
}

const writers = Object.entries(CALLS).flatMap(([name, call]) =>
  call === 'reads'
    ? []
    : [{ name, held: 'line' in call, line: 'line' in call ? call.line : call.apart }],
);
it.each(writers)('$name writes in its turn: $held', async ({ name, held, line }) => {
  const { run, unheld } = await repo();
  await run(line);
  const writes = seen.calls.filter((call) => CALLS[call.name as keyof Git] !== 'reads');
  expect(writes.map((call) => call.name)).toContain(name);
  expect(writes.filter((call) => call.held !== held)).toEqual([]);
  if (name !== 'init') expect(unheld).toEqual([]);
});
