import { type NextCommit, makeGit } from '@riftydev/git';
import { NotImplementedError } from '@riftydev/io';
import { guardVfsMutations, joinPath } from '@riftydev/vfs/internal';
import { checkIndex, prefix } from '../index-lock.ts';
import type { Repository } from '../repository-lock.ts';
import type { CommandContext } from '../types.ts';
import { GitUsageError } from './_git-options.ts';
import { commandFileSystem, lstatOrNull } from './_shared.ts';
import { alternate, gitFs } from './_sync-vfs.ts';

/** Once per commit, inside a turn after checkIndex. The owner releases it before post-commit; an
 * abort does at once, for the hook may go on. A commit already being written holds the turn. */
async function reserveIndex(repo: Repository, parent: string, name: string, signal?: AbortSignal) {
  let release!: () => void;
  const done = new Promise<void>((resolve) => {
    release = resolve;
  });
  let entered!: () => void;
  const ready = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const exited = navigator.locks.request(`${prefix(repo)}${parent}:${name}`, {}, () => {
    entered();
    return done;
  });
  signal?.addEventListener('abort', release, { once: true });
  if (signal?.aborted) release();
  await Promise.race([ready, exited]);
  return async () => {
    signal?.removeEventListener('abort', release);
    release();
    await exited;
  };
}

export function commitIndex(ctx: CommandContext, root: string) {
  const fs = commandFileSystem(ctx);
  const repo = { fileSystem: fs, root };
  const inherited = ctx.env.GIT_INDEX_FILE?.split('/').at(-1);
  const parent = inherited && alternate.test(inherited) ? inherited : 'index';
  const gitdir = joinPath(root, '.git');
  let release: (() => Promise<void>) | undefined;
  let file: string | undefined;
  return {
    get file() {
      return file;
    },
    async admit() {
      if (!(await checkIndex(repo, parent))) throw new NotImplementedError('git.GIT_INDEX_FILE');
    },
    /** After a hook. A plain commit writes no index and asks no more, as in git. */
    check() {
      if (!file) return;
      if (!lstatOrNull(fs, file)?.isFile)
        throw new GitUsageError('temporary index lost while running a hook', 128);
    },
    async start(next: NextCommit) {
      if (!next.hookIndex) return;
      const name = `next-index-${crypto.randomUUID()}.lock`;
      file = joinPath(gitdir, name);
      release = await reserveIndex(repo, parent, name, ctx.signal);
      fs.writeFileSync(file, next.hookIndex);
    },
    async staged(g: ReturnType<typeof makeGit>, amend: boolean) {
      const client = file
        ? makeGit({
            fs: gitFs({ ...ctx, env: { ...ctx.env, GIT_INDEX_FILE: file } }),
            dir: root,
            home: ctx.env.HOME,
            pwd: ctx.env.PWD,
          })
        : g;
      return client.nextCommit({ take: [], only: false, amend });
    },
    result(next: NextCommit, only: boolean): NextCommit {
      return !file || only ? next : { ...next, index: fs.readFileBytesSync(file) };
    },
    /** Never fails: a file left behind is inactive, and the commit has its own result. */
    async close(guarded: boolean) {
      if (!release || !file) return;
      const end = release;
      const path = file;
      release = undefined;
      file = undefined;
      const remove = () => {
        if (lstatOrNull(fs, path)?.isFile) fs.rmSync(path, {});
      };
      try {
        if (guarded) remove();
        else await guardVfsMutations(ctx.mutationGuard, [{ kind: 'rm', path }], remove);
      } catch {
      } finally {
        await end();
      }
    },
  };
}
export type CommitIndex = ReturnType<typeof commitIndex>;
