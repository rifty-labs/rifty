import { isGitNotFound, type makeGit } from '@riftydev/git';
import { NotImplementedError } from '@riftydev/io';
import type { CommandContext } from '../types.ts';

type Git = ReturnType<typeof makeGit>;

/** `git branch`: the list of local branches. Anything that takes a name is refused. */
export async function doBranch(g: Git, args: string[], ctx: CommandContext): Promise<number> {
  // TODO(backlog: shell/git-branch-create-silently-ignored)
  if (args.slice(1).some((arg) => !arg.startsWith('-'))) {
    const flag = args[1]?.startsWith('-') ? args[1].replace(/^-+/, '') : 'create';
    const error = new NotImplementedError(
      `git.branch.${flag}`,
      'a branch is made by `git checkout -b <name> [<start>]`',
    );
    ctx.stderr.write(`${error.message}\n`);
    return 128;
  }
  try {
    const [branches, current] = await Promise.all([g.listBranches(), g.currentBranch()]);
    for (const b of branches) {
      ctx.stdout.write(`${b === current ? '* ' : '  '}${b}\n`);
    }
    return 0;
  } catch (e) {
    // Defense-in-depth (corrupt repo): map iso-git NotFoundError to fatal 128
    // rather than leak it as the shell's generic exit-1.
    if (isGitNotFound(e)) {
      ctx.stderr.write(`fatal: ${e instanceof Error ? e.message : String(e)}\n`);
      return 128;
    }
    throw e;
  }
}
