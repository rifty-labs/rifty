/**
 * Git hooks do not run here. A commit made or a push sent says which of them git would have run: a
 * check a project relies on (husky's `pre-commit`) must not be skipped in silence. A verb that
 * failed names none: it got past no check, and tools read its stderr as the reason.
 */
import type { makeGit } from '@riftydev/git';
import { joinPath } from '@riftydev/vfs/internal';
import type { CommandContext } from '../types.ts';
import { commandFileSystem, isWalkErrno } from './_shared.ts';

type Git = ReturnType<typeof makeGit>;

const COMMIT = [
  'post-index-change',
  'pre-commit',
  'prepare-commit-msg',
  'commit-msg',
  'reference-transaction',
  'post-commit',
];
const HOOKS = {
  commit: COMMIT,
  amend: [...COMMIT, 'post-rewrite'],
  push: ['pre-push'], // `reference-transaction` too when a remote-tracking ref moves: compat git.md
} as const;

/** `core.hooksPath` is read from the worktree's root (`~/` from HOME), as git runs a hook there. */
export async function warnSkippedHooks(
  verb: keyof typeof HOOKS,
  g: Git,
  root: string,
  ctx: CommandContext,
  /** `--no-verify`: git runs neither of these then. */
  verify = true,
): Promise<void> {
  const dir = (await g.getConfig('core.hooksPath')) ?? '.git/hooks';
  if (dir === '') return; // git's way to run none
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
  const skipped = HOOKS[verb]
    .filter((name) => verify || (name !== 'pre-commit' && name !== 'commit-msg'))
    .filter(runs);
  if (skipped.length > 0)
    ctx.stderr.write(
      `warning: git hooks do not run in rifty: skipped ${skipped.join(', ')} (${dir})\n`,
    );
}
