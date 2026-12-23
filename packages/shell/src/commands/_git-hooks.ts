/**
 * Git hooks do not run here. A commit or push that git would have run one for says so: a check a
 * project relies on (husky's `pre-commit`) must not be skipped in silence.
 */
import type { makeGit } from '@riftydev/git';
import { joinPath } from '@riftydev/vfs/internal';
import type { CommandContext } from '../types.ts';
import { commandFileSystem, isWalkErrno } from './_shared.ts';

type Git = ReturnType<typeof makeGit>;

const HOOKS = {
  commit: ['pre-commit', 'prepare-commit-msg', 'commit-msg', 'post-commit'],
  push: ['pre-push'],
} as const;

/** `core.hooksPath` is read from the worktree's root (`~/` from HOME), as git runs a hook there. */
export async function warnSkippedHooks(
  verb: keyof typeof HOOKS,
  g: Git,
  root: string,
  ctx: CommandContext,
): Promise<void> {
  const dir = (await g.getConfig('core.hooksPath')) || '.git/hooks';
  const base = dir.startsWith('~/')
    ? joinPath(ctx.env.HOME ?? '/', dir.slice(2))
    : dir.startsWith('/')
      ? dir
      : joinPath(root, dir);
  const fs = commandFileSystem(ctx);
  // git ignores a file without the executable bit.
  const runs = (name: string): boolean => {
    try {
      const { isFile, mode = 0 } = fs.statSync(joinPath(base, name));
      return isFile && (mode & 0o111) !== 0;
    } catch (error) {
      if (isWalkErrno(error)) return false;
      throw error;
    }
  };
  const skipped = HOOKS[verb].filter(runs);
  if (skipped.length > 0)
    ctx.stderr.write(
      `warning: git hooks do not run in rifty: skipped ${skipped.join(', ')} (${dir})\n`,
    );
}
