import { type NextCommit, makeGit } from '@riftydev/git';
import { NotImplementedError } from '@riftydev/io';
import { guardVfsMutations, joinPath } from '@riftydev/vfs/internal';
import { alternate, checkIndex, reserveIndex } from '../index-lock.ts';
import type { CommandContext } from '../types.ts';
import { GitUsageError } from './_git-options.ts';
import { commandFileSystem, lstatOrNull } from './_shared.ts';
import { gitFs } from './_sync-vfs.ts';

export function commitIndex(ctx: CommandContext, root: string) {
  const fs = commandFileSystem(ctx);
  const repo = { fileSystem: fs, root };
  const inherited = ctx.env.GIT_INDEX_FILE?.split('/').at(-1);
  const parent = inherited && alternate.test(inherited) ? inherited : 'index';
  const gitdir = joinPath(root, '.git');
  const index = joinPath(gitdir, parent);
  const read = () => lstatOrNull(fs, index) && fs.readFileBytesSync(index);
  let before: Uint8Array | null;
  let release: (() => Promise<void>) | undefined;
  let file: string | undefined;
  let physical: string | undefined;
  return {
    get file() {
      return file;
    },
    async check() {
      if (!file) {
        if (!(await checkIndex(repo, parent))) throw new NotImplementedError('git.GIT_INDEX_FILE');
        return;
      }
      const now = read();
      if (
        before && now
          ? before.length !== now.length || !before.every((b, i) => now[i] === b)
          : before !== now
      )
        throw new GitUsageError('index changed while running a hook', 128);
      if (!lstatOrNull(fs, file)?.isFile || fs.realpathSync(file) !== physical)
        throw new GitUsageError('temporary index lost while running a hook', 128);
    },
    async start(next: NextCommit) {
      if (!next.hookIndex) return;
      before = read();
      const name = `next-index-${crypto.randomUUID()}.lock`;
      file = joinPath(gitdir, name);
      release = await reserveIndex(repo, parent, name);
      if (lstatOrNull(fs, file)) throw new GitUsageError('cannot create temporary index', 128);
      fs.writeFileSync(file, next.hookIndex);
      physical = joinPath(fs.realpathSync(gitdir), name);
    },
    async staged(g: ReturnType<typeof makeGit>, amend: boolean) {
      const client = file
        ? makeGit({ fs: gitFs({ ...ctx, env: { ...ctx.env, GIT_INDEX_FILE: file } }), dir: root })
        : g;
      return client.nextCommit({ take: [], only: false, amend });
    },
    result(next: NextCommit, only: boolean): NextCommit {
      return !file || only ? next : { ...next, index: fs.readFileBytesSync(file) };
    },
    async close(guarded: boolean) {
      if (!release || !file) return;
      const end = release;
      const path = file;
      release = undefined;
      file = undefined;
      const remove = () => {
        if (physical && lstatOrNull(fs, path)?.isFile && fs.realpathSync(path) === physical)
          fs.rmSync(path, {});
      };
      try {
        if (guarded) remove();
        else await guardVfsMutations(ctx.mutationGuard, [{ kind: 'rm', path }], remove);
      } finally {
        await end();
      }
    },
  };
}
export type CommitIndex = ReturnType<typeof commitIndex>;
