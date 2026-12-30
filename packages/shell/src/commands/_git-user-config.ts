import { globalConfigPaths } from '@riftydev/git';
import { dirname, guardVfsMutations } from '@riftydev/vfs/internal';
import { queuedRepositoryTurn, repositoryTurn } from '../repository-lock.ts';
import type { CommandContext } from '../types.ts';
import { GitUsageError } from './_git-options.ts';
import { commandFileSystem, resolve } from './_shared.ts';

export function userFiles(ctx: CommandContext): string[] {
  const { HOME, XDG_CONFIG_HOME, GIT_CONFIG_GLOBAL } = ctx.env;
  if (GIT_CONFIG_GLOBAL === '') return [];
  const path = (p?: string) => (p ? resolve(ctx.cwd, p) : undefined);
  return globalConfigPaths(path(HOME), path(XDG_CONFIG_HOME), path(GIT_CONFIG_GLOBAL));
}

export function globalFile(ctx: CommandContext): string {
  if (ctx.env.GIT_CONFIG_GLOBAL === '') return '';
  const files = userFiles(ctx).reverse();
  if (!ctx.env.HOME && !ctx.env.GIT_CONFIG_GLOBAL) throw new GitUsageError('$HOME not set', 128);
  const fs = commandFileSystem(ctx);
  return files.find((file) => fs.statSyncOrNull(file) !== null) ?? files[0]!;
}

/** Different working trees share this file. The guard must see the same target as the writer. */
export async function writeGlobal(ctx: CommandContext, write: (path: string) => Promise<void>) {
  const target = () => commandFileSystem(ctx).canonical(globalFile(ctx), true, true);
  const path = target();
  const fs = commandFileSystem(ctx);
  const parent = dirname(path);
  const home = ctx.env.HOME && fs.canonical(resolve(ctx.cwd, ctx.env.HOME), true, true);
  // The SDK has no login directory on a fresh disk. A read must leave it that way.
  const createHome = home === parent && !fs.statSyncOrNull(parent);
  const apply = async () => {
    if (target() !== path)
      throw new GitUsageError('global config file changed while waiting for a writer', 128);
    if (createHome) fs.mkdirSync(parent, { recursive: true });
    await write(path);
  };
  const key = { fileSystem: fs, root: ctx.cwd, configFile: path };
  if (!ctx.mutationGuard) return repositoryTurn(key, apply, ctx.signal);
  return queuedRepositoryTurn<void>(
    key,
    async (admit) =>
      guardVfsMutations(
        ctx.mutationGuard,
        [{ kind: 'write', path: createHome ? parent : path }],
        () => admit(apply),
      ),
    ctx.signal,
  );
}
