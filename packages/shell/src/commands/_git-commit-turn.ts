import { isGitNotFound, type makeGit } from '@riftydev/git';
import type { Vfs } from '@riftydev/vfs';
import { guardVfsMutations, joinPath } from '@riftydev/vfs/internal';
import { queuedRepositoryTurn, repositoryTurn } from '../repository-lock.ts';
import type { CommandContext } from '../types.ts';
import type { CommitIndex } from './_git-commit-index.ts';
import { findRepoRoot } from './_git-gitfile.ts';
import { GitUsageError } from './_git-options.ts';
import { commandFileSystem } from './_shared.ts';

type Git = ReturnType<typeof makeGit>;
const head = (g: Git) =>
  g.resolveRef('HEAD').catch((error) => {
    if (!isGitNotFound(error)) throw error;
    return undefined;
  });

/** For after a hook: refuses a HEAD that moved; false when it moved to a commit of just `tree`. */
export async function watchHead(g: Git): Promise<(tree?: string) => Promise<boolean>> {
  const tip = await head(g);
  return async (tree) => {
    const actual = await head(g);
    if (tip === actual) return true;
    if (tree && actual && (await g.log({ ref: actual, depth: 1 }))[0]?.tree === tree) return false;
    throw new GitUsageError(
      `cannot lock ref 'HEAD': is at ${actual ?? 'unborn'} but expected ${tip ?? 'unborn'}`,
      128,
    );
  };
}

export type CommitSteps = AsyncGenerator<
  () => Promise<boolean>,
  number | (() => Promise<number>),
  boolean
>;

/** Only the hook runs outside both the repository turn and the owner's queue. */
export async function commitTurns(
  steps: CommitSteps,
  ctx: CommandContext,
  root: string,
  vfs: Vfs,
  index: CommitIndex,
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
      if (result.done) await index.close(true);
      return { result };
    } catch (error) {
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
