import { type NextCommit, isGitNotFound, makeGit } from '@riftydev/git';
import type { Vfs } from '@riftydev/vfs';
import { guardVfsMutations, joinPath } from '@riftydev/vfs/internal';
import { queuedRepositoryTurn, repositoryTurn, takeCommitLock } from '../repository-lock.ts';
import type { CommandContext } from '../types.ts';
import { findRepoRoot } from './_git-gitfile.ts';
import { hookIndex } from './_git-global.ts';
import { GitUsageError } from './_git-options.ts';
import { bytesEqual } from './_git-tree-entry.ts';
import { commandFileSystem, lstatOrNull } from './_shared.ts';
import { gitFs } from './_sync-vfs.ts';

type Git = ReturnType<typeof makeGit>;
const head = (g: Git) =>
  g.resolveRef('HEAD').catch((error) => {
    if (!isGitNotFound(error)) throw error;
    return undefined;
  });

/** An ordinary hook stages for real. -a/-i and partial commits publish only on success. */
export function commitIndex(g: Git, root: string, ctx: CommandContext) {
  const fs = commandFileSystem(ctx);
  const index = hookIndex(fs, root, ctx.env.GIT_INDEX_FILE) ?? joinPath(root, '.git/index');
  const read = () => lstatOrNull(fs, index) && fs.readFileBytesSync(index);
  let file: string | undefined;
  let before: Uint8Array | null;
  let tip: string | undefined;
  let client = g;
  let free: (() => void) | undefined;

  /**
   * Every commit passes here before it writes the message, one file for all. One with a scratch
   * index keeps the lock while its hooks run; a commit those start has that index.
   */
  const admit = async (keep: boolean) => {
    if (free || hookIndex(fs, root, ctx.env.GIT_INDEX_FILE)) return;
    free = await takeCommitLock({ fileSystem: fs, root });
    if (!free)
      throw new GitUsageError(
        'another git commit runs its hooks in this repository; try again when it ends',
        128,
      );
    if (keep) return;
    free();
    free = undefined;
  };

  return {
    admit,
    free: () => free?.(),
    get path() {
      return file ?? ctx.env.GIT_INDEX_FILE ?? '.git/index';
    },
    get client(): Git {
      return client;
    },
    async prepare(next: NextCommit, temporary: boolean) {
      tip = await head(g);
      if (!temporary) return;
      await admit(true);
      before = read();
      const bytes = next.hookIndex;
      if (!bytes) throw new Error('missing hook index');
      file = joinPath(root, `.git/next-index-${crypto.randomUUID()}.lock`);
      fs.writeFileSync(file, bytes);
      const env = { ...ctx.env, GIT_INDEX_FILE: file };
      client = makeGit({ fs: gitFs({ ...ctx, env }, root), dir: root });
    },
    async check(tree?: string) {
      const actual = await head(g);
      if (
        tip !== actual &&
        tree &&
        actual &&
        (await g.log({ ref: actual, depth: 1 }))[0]?.tree === tree
      )
        return false;
      if (tip !== actual)
        throw new GitUsageError(
          `cannot lock ref 'HEAD': is at ${actual ?? 'unborn'} but expected ${tip ?? 'unborn'}`,
          128,
        );
      if (!file) return true;
      const now = read();
      if (before && now ? !bytesEqual(before, now) : before !== now)
        throw new GitUsageError('index changed while running a hook', 128);
      return true;
    },
    result(next: NextCommit, only: boolean): NextCommit {
      return !file || only ? next : { ...next, index: fs.readFileBytesSync(file) };
    },
    async clear() {
      free?.();
      if (!file) return;
      const path = file;
      file = undefined;
      // A hook may have put another file there, or taken `.git` away.
      if (lstatOrNull(fs, path)?.isFile)
        await guardVfsMutations(ctx.mutationGuard, [{ kind: 'rm', path }], () =>
          fs.rmSync(path, { force: true }),
        );
    },
  };
}

export type Index = ReturnType<typeof commitIndex>;
export type CommitSteps = AsyncGenerator<
  () => Promise<boolean>,
  number | (() => Promise<number>),
  boolean
>;

/** Only the hook runs outside both the repository turn and the owner's queue. */
export async function commitTurns(
  steps: CommitSteps,
  index: Index,
  ctx: CommandContext,
  root: string,
  vfs: Vfs,
) {
  const fileSystem = commandFileSystem(ctx);
  const repo = { fileSystem, root };
  const path = joinPath(fileSystem.realpathSync(root), '.git');
  let passed = true;
  // A failure is a value inside the guard: the owner's makes another error of what it throws.
  const step = async () => {
    try {
      ctx.signal?.throwIfAborted();
      if ((await findRepoRoot(vfs, ctx.cwd)) !== root)
        throw new GitUsageError('repository root changed while waiting to commit', 128);
      const result = await steps.next(passed);
      // Inside the turn: the next commit must not find the lock of one that is over.
      if (result.done) index.free();
      return { result };
    } catch (error) {
      index.free();
      return { error };
    }
  };
  for (;;) {
    const turn = ctx.mutationGuard
      ? await queuedRepositoryTurn<Awaited<ReturnType<typeof step>>>(
          repo,
          async (admit) =>
            guardVfsMutations(ctx.mutationGuard, [{ kind: 'write', path }], () => admit(step)),
          ctx.signal,
        )
      : await repositoryTurn(repo, step, ctx.signal);
    if (!turn.result) throw turn.error;
    const { result } = turn;
    if (result.done) return typeof result.value === 'number' ? result.value : result.value();
    passed = await result.value();
  }
}
