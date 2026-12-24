/**
 * Faults: storage read failures under shell `git` probes (quota-perm-fail /
 * provenance-lie at the facade→CLI boundary). The facade surfaces the exact
 * `VfsError` (ADR-0357); the command layer must not re-collapse it into a
 * native-looking diagnostic ("nothing to amend", a fabricated branch name,
 * "pathspec did not match") — absence classifies TYPE-first (a `VfsError` is
 * never absence even when its message mimics "could not find"), storage
 * failures rethrow to the shell's loud generic path, and every failing command
 * leaves the repository byte-identical.
 */
import { VfsError, asyncVfs, syncMirror } from '@riftydev/vfs';
import { installMemoryFs, resetSyncMirror } from '@riftydev/vfs/internal';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { git } from '../src/commands/git.ts';
import { makeCtx } from './_ctx.ts';

const ENV: Record<string, string> = {
  GIT_AUTHOR_NAME: 'rifty',
  GIT_AUTHOR_EMAIL: 'rifty@localhost',
  GIT_AUTHOR_DATE: '1600000000',
  GIT_COMMITTER_NAME: 'rifty',
  GIT_COMMITTER_EMAIL: 'rifty@localhost',
  GIT_COMMITTER_DATE: '1600000000',
};

type Vfs = NonNullable<ReturnType<typeof asyncVfs>>;

function vfsOrThrow(): Vfs {
  const vfs = asyncVfs();
  if (!vfs) throw new Error('no async vfs after installMemoryFs');
  return vfs;
}

async function run(args: string[]): Promise<number | unknown> {
  return git([...args], makeCtx({ cwd: '/repo', env: ENV }).ctx);
}

async function seedCommittedRepo(): Promise<void> {
  const vfs = vfsOrThrow();
  await vfs.mkdir('/repo', { recursive: true });
  await vfs.writeFile('/repo/a.txt', 'one\n');
  await run(['init']);
  await run(['add', 'a.txt']);
  if ((await run(['commit', '-m', 'one'])) !== 0) throw new Error('seed commit failed');
}

/** main at commit2, feature-x at commit1 (DIVERGENT), worktree at "two". */
async function seedDivergentRepo(): Promise<void> {
  await seedCommittedRepo();
  const vfs = vfsOrThrow();
  if ((await run(['checkout', '-b', 'feature-x'])) !== 0) throw new Error('seed branch failed');
  if ((await run(['checkout', 'main'])) !== 0) throw new Error('seed switch-back failed');
  if (!(await vfs.exists('/repo/.git/refs/heads/feature-x')))
    throw new Error('seed branch ref missing');
  await vfs.writeFile('/repo/a.txt', 'two\n');
  await run(['add', 'a.txt']);
  if ((await run(['commit', '-m', 'two'])) !== 0) throw new Error('seed second commit failed');
}

/** Byte-exact recursive snapshot of the WHOLE repo (worktree + .git). */
async function snapshotRepo(vfs: Vfs): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  const walk = async (dir: string): Promise<void> => {
    for (const entry of await vfs.readdir(dir)) {
      const path = `${dir}/${entry.name}`;
      if (entry.isDirectory) await walk(path);
      else out[path] = Array.from(await vfs.readFile(path)).join(',');
    }
  };
  await walk('/repo');
  return out;
}

/** Distinguishes a resolve from a rejection whose VALUE is the exact failure. */
async function settlement(run: Promise<unknown>): Promise<{ rejected: boolean; value: unknown }> {
  return run.then(
    (value) => ({ rejected: false, value }),
    (value: unknown) => ({ rejected: true, value }),
  );
}

/** Shell git reads through the sync namespace view (ADR-0596). */
function failReads(when: (path: string) => boolean, failure: VfsError): void {
  const fs = syncMirror();
  const readFile = fs.readFileBytesSync.bind(fs);
  vi.spyOn(fs, 'readFileBytesSync').mockImplementation((path) => {
    if (when(path)) throw failure;
    return readFile(path);
  });
}

function failReadsOf(failure: VfsError): void {
  failReads((path) => path === failure.path, failure);
}

async function headOid(vfs: Vfs): Promise<string> {
  return (await vfs.readFileText('/repo/.git/refs/heads/main')).trim();
}

beforeEach(() => {
  installMemoryFs();
});
afterEach(() => {
  vi.restoreAllMocks();
  resetSyncMirror();
});

it('[fault: quota-perm-fail][fault: provenance-lie] commit --amend surfaces a commit-object read failure instead of "nothing to amend"', async () => {
  await seedCommittedRepo();
  const vfs = vfsOrThrow();
  const before = await snapshotRepo(vfs);
  const head = await headOid(vfs);
  const failure = new VfsError(
    'EIO',
    `/repo/.git/objects/${head.slice(0, 2)}/${head.slice(2)}`,
    'injected amend object read failure',
  );
  failReadsOf(failure);

  const amend = makeCtx({ cwd: '/repo', env: ENV });
  const outcome = await settlement(git(['commit', '--amend', '-m', 'two'], amend.ctx));
  vi.restoreAllMocks();

  // Settlement captured FIRST: every assertion executes on the defect too.
  const after = await snapshotRepo(vfs);
  expect.soft(outcome.rejected).toBe(true);
  expect.soft(outcome.value).toBe(failure);
  // Emit-then-rethrow is still a lie: the command layer writes NOTHING.
  expect.soft(amend.out()).toBe('');
  expect.soft(amend.err()).toBe('');
  expect(after).toEqual(before);
});

it('[fault: quota-perm-fail][fault: provenance-lie] log on an unborn branch surfaces a HEAD read failure instead of fabricating the branch name', async () => {
  const vfs = vfsOrThrow();
  await vfs.mkdir('/repo', { recursive: true });
  await run(['init']);
  const before = await snapshotRepo(vfs);
  const failure = new VfsError('EIO', '/repo/.git/HEAD', 'injected HEAD read failure');
  let headReads = 0;
  // Read #1 (g.log's unborn resolveRef) stays a PROVEN absence; the secondary
  // currentBranch lookup for the diagnostic hits the storage failure.
  failReads((path) => path === failure.path && ++headReads >= 2, failure);

  const log = makeCtx({ cwd: '/repo', env: ENV });
  const outcome = await settlement(git(['log'], log.ctx));
  vi.restoreAllMocks();

  const after = await snapshotRepo(vfs);
  expect.soft(outcome.rejected).toBe(true);
  expect.soft(outcome.value).toBe(failure);
  expect.soft(log.out()).toBe('');
  expect.soft(log.err()).toBe('');
  expect(after).toEqual(before);
});

it('[fault: quota-perm-fail][fault: provenance-lie] reset surfaces an EXECUTION-stage index read failure instead of a semantic fatal', async () => {
  await seedDivergentRepo();
  const vfs = vfsOrThrow();
  const before = await snapshotRepo(vfs);
  // Skip the preflight's index read; the SECOND one belongs to g.reset's own
  // execution, where doReset's catch used to collapse the exact VfsError into
  // `fatal: <msg>` exit 128.
  const failure = new VfsError('EIO', '/repo/.git/index', 'injected reset index read failure');
  let indexReads = 0;
  failReads((path) => path === failure.path && ++indexReads >= 2, failure);

  const ctx = makeCtx({ cwd: '/repo', env: ENV });
  const outcome = await settlement(git(['reset', 'feature-x'], ctx.ctx));
  vi.restoreAllMocks();

  const after = await snapshotRepo(vfs);
  expect.soft(outcome.rejected).toBe(true);
  expect.soft(outcome.value).toBe(failure);
  expect.soft(ctx.out()).toBe('');
  expect.soft(ctx.err()).toBe('');
  expect(after).toEqual(before);
});

// Matrix: one INDEPENDENT case per absence-probe catch boundary. The injected
// message deliberately matches the /could not find/i heuristic: a storage
// failure must never be classified by TEXT into git absence, and the failing
// command must leave the repository byte-identical.
const PROBE_CASES = [
  { args: ['status'], target: 'head-object' },
  { args: ['log'], target: 'head-object' },
  { args: ['log', 'main'], target: '/repo/.git/refs/heads/main' },
  { args: ['diff', 'main'], target: '/repo/.git/refs/heads/main' },
  { args: ['reset', 'feature-x'], target: '/repo/.git/refs/heads/feature-x' },
  { args: ['checkout', 'feature-x'], target: '/repo/.git/refs/heads/feature-x' },
  { args: ['switch', 'feature-x'], target: '/repo/.git/refs/heads/feature-x' },
  { args: ['checkout', 'feature-x~1'], target: '/repo/.git/refs/heads/feature-x' },
  { args: ['checkout', 'main', '--'], target: '/repo/.git/refs/heads/main' },
] as const;
for (const scenario of PROBE_CASES) {
  it(`[fault: provenance-lie][fault: sibling-drift] git ${scenario.args.join(' ')} rejects exact over a storage failure whose text mimics absence`, async () => {
    await seedDivergentRepo();
    const vfs = vfsOrThrow();
    const before = await snapshotRepo(vfs);
    const path =
      scenario.target === 'head-object'
        ? `/repo/.git/objects/${(await headOid(vfs)).slice(0, 2)}/${(await headOid(vfs)).slice(2)}`
        : scenario.target;
    const failure = new VfsError('EIO', path, 'Could not find object — injected storage failure');
    failReadsOf(failure);

    const ctx = makeCtx({ cwd: '/repo', env: ENV });
    const outcome = await settlement(git([...scenario.args], ctx.ctx));
    vi.restoreAllMocks();

    // Settlement captured FIRST: state and output assertions execute on the
    // defect too; emit-then-rethrow would be caught by the empty-output pins.
    const after = await snapshotRepo(vfs);
    expect.soft(outcome.rejected).toBe(true);
    expect.soft(outcome.value).toBe(failure);
    expect.soft(ctx.out()).toBe('');
    expect.soft(ctx.err()).toBe('');
    expect(after).toEqual(before);
  });
}

it('[fault: quota-perm-fail][fault: provenance-lie] checkout -b <name> <start> that cannot read a local file changes nothing', async () => {
  await seedDivergentRepo();
  const vfs = vfsOrThrow();
  await vfs.writeFile('/repo/a.txt', 'mine\n');
  const before = await snapshotRepo(vfs);
  const failure = new VfsError('EIO', '/repo/a.txt');
  failReads((path) => path === '/repo/a.txt', failure);
  const outcome = await settlement(run(['checkout', '-b', 'n', 'feature-x']));
  vi.restoreAllMocks();
  expect(outcome).toEqual({ rejected: true, value: failure });
  expect(await snapshotRepo(vfs)).toEqual(before);
});

it('[fault: quota-perm-fail] checkout -b <name> <start> that cannot write a file leaves HEAD and creates no branch', async () => {
  await seedDivergentRepo();
  const vfs = vfsOrThrow();
  const before = await snapshotRepo(vfs);
  const failure = new VfsError('EDQUOT', '/repo/a.txt');
  const fs = syncMirror();
  const writeFile = fs.writeFileSync.bind(fs);
  vi.spyOn(fs, 'writeFileSync').mockImplementation((path, ...rest) => {
    if (path === '/repo/a.txt') throw failure;
    return writeFile(path, ...rest);
  });
  const outcome = await settlement(run(['checkout', '-b', 'n', 'feature-x']));
  vi.restoreAllMocks();
  expect(outcome).toEqual({ rejected: true, value: failure });
  expect(await snapshotRepo(vfs)).toEqual(before);
});

it.each([
  ['checkout', 'feature-x'],
  ['checkout', '-f', 'feature-x'],
])('[fault: provenance-lie] switch with a missing object changes nothing: %j', async (...args) => {
  await seedDivergentRepo();
  const vfs = vfsOrThrow();
  // `one\n`, the text of a.txt on feature-x.
  await vfs.rm('/repo/.git/objects/56/26abf0f72e58d7a153368ba57db4c673c0e171');
  await vfs.writeFile('/repo/aa.txt', 'staged after a.txt\n');
  await run(['add', 'aa.txt']);
  const before = await snapshotRepo(vfs);
  expect(await run(args.filter(Boolean))).toBe(128);
  expect(await snapshotRepo(vfs)).toEqual(before);
});

it.each([[['checkout', '-b', 'n']], [['switch', '-c', 'n']]])(
  '[fault: provenance-lie] a new branch on a missing commit is not made: %j',
  async (args) => {
    await seedDivergentRepo();
    const vfs = vfsOrThrow();
    const oid = await headOid(vfs);
    await vfs.rm(`/repo/.git/objects/${oid.slice(0, 2)}/${oid.slice(2)}`);
    const before = await snapshotRepo(vfs);
    expect(await run(args)).toBe(128);
    expect(await snapshotRepo(vfs)).toEqual(before);
  },
);

/** From the n-th call on `.git` the store's `name` fails for that path, or for every path. */
function failFrom(name: 'readFileBytesSync' | 'writeFileSync', n: number, every: boolean) {
  const fs = syncMirror();
  const seen = { calls: 0, written: false };
  let broken: string | undefined;
  for (const op of ['writeFileSync', 'rmSync', name] as const) {
    const real = fs[op].bind(fs) as (...args: unknown[]) => unknown;
    vi.spyOn(fs, op).mockImplementation(((path: string, ...rest: unknown[]) => {
      if (op === name && path.startsWith('/repo/.git') && ++seen.calls >= n) {
        broken ??= path;
        if (every || path === broken) throw new VfsError('EDQUOT', path, `injected ${name}`);
      }
      if (op !== 'readFileBytesSync' && broken === undefined) seen.written = true;
      return real(path, ...rest);
    }) as never);
  }
  return seen;
}

/** The commits that branches, or a ref that holds one while its branch moves, lead to. */
async function named(vfs: Vfs): Promise<Set<string>> {
  const refs = Object.entries(await snapshotRepo(vfs)).filter(([path]) => path.includes('/refs/'));
  return new Set(refs.map(([, bytes]) => bytes));
}

it.each(
  [
    'branch new feature-x',
    'branch -f feature-x main',
    'branch -m feature-x moved',
    'branch -m feature-x feature-x/deep',
    'branch -m main/deep',
    'branch -M main feature-x',
    'branch -D feature-x',
    'branch -d merged',
  ].flatMap((line) => [
    [line, 'a read', 'readFileBytesSync', false] as const,
    // A loose branch is deleted without a write.
    ...(/-[dD] /.test(line)
      ? []
      : ([
          [line, 'a write', 'writeFileSync', false],
          [line, 'every write', 'writeFileSync', true],
        ] as const)),
  ]),
)(
  '[fault: quota-perm-fail] git %s, %s fails from any point on: told, and no commit is left without a name',
  async (line, _, op, every) => {
    for (let n = 1; ; n++) {
      installMemoryFs();
      await seedDivergentRepo();
      await run(['branch', 'merged']);
      const vfs = vfsOrThrow();
      const [before, names] = [await snapshotRepo(vfs), await named(vfs)];
      const seen = failFrom(op, n, every);
      const done = makeCtx({ cwd: '/repo', env: ENV });
      const outcome = await settlement(git(line.split(' '), done.ctx));
      vi.restoreAllMocks();
      if (seen.calls < n) {
        expect([n > 1, outcome]).toEqual([true, { rejected: false, value: 0 }]);
        break;
      }
      expect.soft([n, outcome.rejected, done.out(), done.err()]).toEqual([n, true, '', '']);
      expect.soft(outcome.value).toBeInstanceOf(VfsError);
      const after = await named(vfs);
      if (!seen.written) expect.soft([n, await snapshotRepo(vfs)]).toEqual([n, before]);
      if (/-[fD] /.test(line)) continue;
      // A name more is no loss.
      expect.soft([n, [...names].filter((oid) => !after.has(oid))]).toEqual([n, []]);
    }
  },
);

it('[fault: quota-perm-fail] a commit held by a rename that failed outlives the next rename', async () => {
  await seedDivergentRepo();
  const vfs = vfsOrThrow();
  await run(['checkout', 'feature-x']);
  await run(['commit', '--allow-empty', '-m', 'only here']);
  await run(['checkout', 'main']);
  const names = await named(vfs);
  const fs = syncMirror();
  const write = fs.writeFileSync.bind(fs) as (...args: unknown[]) => unknown;
  vi.spyOn(fs, 'writeFileSync').mockImplementation(((path: string, ...rest: unknown[]) => {
    if (path.includes('/refs/heads/')) throw new VfsError('EDQUOT', path, 'injected');
    return write(path, ...rest);
  }) as never);
  const failed = makeCtx({ cwd: '/repo', env: ENV });
  const outcome = await settlement(
    git(['branch', '-m', 'feature-x', 'feature-x/deep'], failed.ctx),
  );
  vi.restoreAllMocks();
  expect(outcome.rejected).toBe(true);
  expect(await run(['branch', 'feature-x', 'main'])).toBe(0);
  expect(await run(['branch', '-m', 'feature-x', 'feature-x/again'])).toBe(0);
  const after = await named(vfs);
  expect([...names].filter((oid) => !after.has(oid))).toEqual([]);
});

it.each(['-d', '-D'])(
  '[fault: quota-perm-fail] git branch %s, packed-refs cannot be written: the branch is where it was',
  async (flag) => {
    await seedDivergentRepo();
    const vfs = vfsOrThrow();
    const old = new TextDecoder().decode(await vfs.readFile('/repo/.git/refs/heads/feature-x'));
    // The branch was packed at the first commit and has moved on since.
    await vfs.writeFile('/repo/.git/packed-refs', `${old.trim()} refs/heads/feature-x\n`);
    expect(await run(['branch', '-f', 'feature-x', 'main'])).toBe(0);
    const before = await snapshotRepo(vfs);
    const fs = syncMirror();
    const write = fs.writeFileSync.bind(fs) as (...args: unknown[]) => unknown;
    vi.spyOn(fs, 'writeFileSync').mockImplementation(((path: string, ...rest: unknown[]) => {
      if (path.includes('packed-refs')) throw new VfsError('EDQUOT', path, 'injected');
      return write(path, ...rest);
    }) as never);
    const failed = makeCtx({ cwd: '/repo', env: ENV });
    const outcome = await settlement(git(['branch', flag, 'feature-x'], failed.ctx));
    vi.restoreAllMocks();
    expect(outcome.rejected).toBe(true);
    expect(await snapshotRepo(vfs)).toEqual(before);
  },
);
