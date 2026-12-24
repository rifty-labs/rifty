import { isGitNotFound, type makeGit } from '@riftydev/git';
import { NotImplementedError } from '@riftydev/io';
import type { CommandContext } from '../types.ts';

type Git = ReturnType<typeof makeGit>;

/** The forms that ask for a list; each gets the local branches. */
const LISTS = /^(-[alrv]+|--(all|list|remotes|verbose|show-current))$/;

/** `git branch`: the list of local branches. Anything that would write is refused. */
export async function doBranch(g: Git, args: string[], ctx: CommandContext): Promise<number> {
  // TODO(backlog: shell/git-branch-create-silently-ignored)
  const other = args.slice(1).find((arg) => !LISTS.test(arg));
  if (other !== undefined) {
    // `git branch -M main` on main, as GitHub's lines for a new repository have it.
    const own = /^-[mM]$/.test(other) && args.length === 3 && args[2] === (await g.currentBranch());
    if (own) return 0;
    const flag = /^--?(\w[\w-]*)/.exec(other)?.[1];
    const error =
      flag === undefined
        ? new NotImplementedError(
            'git.branch.create',
            'a branch is made by `git checkout -b <name> [<start>]`',
          )
        : new NotImplementedError(`git.branch.${flag}`);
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
