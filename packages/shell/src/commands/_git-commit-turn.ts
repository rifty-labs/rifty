import { type NextCommit, isGitNotFound, makeGit } from '@riftydev/git';
import type { OpenFile, Vfs } from '@riftydev/vfs';
import { guardVfsMutations, joinPath } from '@riftydev/vfs/internal';
import { queuedRepositoryTurn, repositoryTurn } from '../repository-lock.ts';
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
  let scratch: OpenFile | undefined;
  let file: string | undefined;
  let before: Uint8Array | null;
  let tip: string | undefined;
  let branch: string | undefined;
  let client = g;

  return {
    get path() {
      return file ?? ctx.env.GIT_INDEX_FILE ?? '.git/index';
    },
    get client(): Git {
      return client;
    },
    async prepare(next: NextCommit, temporary: boolean) {
      tip = await head(g);
      branch = await g.currentBranch();
      if (!temporary) return;
      before = read();
      const bytes = next.hookIndex;
      if (!bytes) throw new Error('missing hook index');
      file = joinPath(root, `.git/next-index-${crypto.randomUUID()}.lock`);
      if (
        lstatOrNull(fs, file) ||
        fs.realpathSync(joinPath(root, '.git')) !== joinPath(root, '.git')
      )
        throw new GitUsageError('cannot create temporary index', 128);
      fs.writeFileSync(file, bytes);
      scratch = fs.openFileSync(file);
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
      if (branch !== (await g.currentBranch()))
        throw new GitUsageError('HEAD changed while running a hook', 128);
      if (!file) return true;
      const now = read();
      if (
        (before && now ? !bytesEqual(before, now) : before !== now) ||
        scratch?.pathSync() !== file
      )
        throw new GitUsageError('index changed while running a hook', 128);
      return true;
    },
    result(next: NextCommit, only: boolean): NextCommit {
      return !file || only ? next : { ...next, index: fs.readFileBytesSync(file) };
    },
    async clear() {
      if (!scratch || !file) return;
      const open = scratch;
      scratch = undefined;
      const name = file;
      file = undefined;
      try {
        const path = open.pathSync();
        if (path?.endsWith(`/${name.split('/').at(-1)}`))
          await guardVfsMutations(ctx.mutationGuard, [{ kind: 'rm', path }], () => {
            if (open.pathSync() === path) fs.rmSync(path, {});
          });
      } finally {
        open.closeSync();
      }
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
export async function commitTurns(steps: CommitSteps, ctx: CommandContext, root: string, vfs: Vfs) {
  const fileSystem = commandFileSystem(ctx);
  const repo = { fileSystem, root };
  const path = joinPath(fileSystem.realpathSync(root), '.git');
  const ino = fileSystem.statSync(path).metadata?.ino;
  let passed = true;
  const step = async () => {
    ctx.signal?.throwIfAborted();
    if (
      (await findRepoRoot(vfs, ctx.cwd)) !== root ||
      joinPath(fileSystem.realpathSync(root), '.git') !== path ||
      fileSystem.statSync(path).metadata?.ino !== ino
    )
      throw new GitUsageError('repository root changed while waiting to commit', 128);
    return steps.next(passed);
  };
  for (;;) {
    const result = ctx.mutationGuard
      ? await queuedRepositoryTurn<Awaited<ReturnType<typeof step>>>(
          repo,
          async (admit) =>
            guardVfsMutations(ctx.mutationGuard, [{ kind: 'write', path }], () => admit(step)),
          ctx.signal,
        )
      : await repositoryTurn(repo, step, ctx.signal);
    if (result.done) return typeof result.value === 'number' ? result.value : result.value();
    passed = await result.value();
  }
}
