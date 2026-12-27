import { type GitIdentity, configBoolean, type makeGit } from '@riftydev/git';
import { NotImplementedError, SIGNALS, shellCommandExitCode } from '@riftydev/io';
import { joinPath } from '@riftydev/vfs/internal';
import { lacksInterpreter } from '../executable-file.ts';
import { runFile } from '../sh-file.ts';
import type { CommandContext } from '../types.ts';
import { dateFormatter } from './_git-date.ts';
import { commandFileSystem, isWalkErrno } from './_shared.ts';
import type { EnvPrograms } from './env.ts';

type Git = ReturnType<typeof makeGit>;
const RUN = ['pre-commit', 'prepare-commit-msg', 'commit-msg', 'post-commit'];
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

/** Look up each executable at its turn. A hook can install the next one. */
async function hooks(g: Git, root: string, ctx: CommandContext) {
  const dir = (await g.getConfig('core.hooksPath')) ?? '.git/hooks';
  const base = dir.startsWith('~/') ? joinPath(ctx.env.HOME ?? '/', dir.slice(2)) : dir;
  const fs = commandFileSystem(ctx);
  const find = (name: string, advise = false) => {
    if (!dir) return;
    const spelled = `${base.replace(/\/+$/, '')}/${name}`;
    const path = spelled.startsWith('/') ? spelled : joinPath(root, spelled);
    try {
      const { isFile, mode = 0 } = fs.statSync(path);
      if (!isFile) return;
      if (mode & 0o111) return { path, spelled };
      if (advise)
        ctx.stderr.write(
          `hint: The '${spelled}' hook was ignored because it's not set as executable.\nhint: You can disable this warning with \`git config set advice.ignoredHook false\`.\n`,
        );
    } catch (error) {
      if (!isWalkErrno(error)) throw error;
    }
  };
  return { dir, find };
}

/** A check a project relies on is not skipped in silence. A verb that failed names none. */
export async function warnSkippedHooks(
  verb: keyof typeof HOOKS,
  g: Git,
  root: string,
  ctx: CommandContext,
  /** `ran`: the commit ran its own hooks. Without `verify` git runs neither of the two checks. */
  { ran = false, verify = true } = {},
): Promise<void> {
  const { dir, find } = await hooks(g, root, ctx);
  const skipped = HOOKS[verb]
    .filter((name) => !(ran && RUN.includes(name)))
    .filter((name) => verify || (name !== 'pre-commit' && name !== 'commit-msg'))
    .filter((name) => find(name));
  if (skipped.length === 0) return;
  const what = ran
    ? 'rifty does not run these git hooks:'
    : 'git hooks do not run in rifty: skipped';
  ctx.stderr.write(`warning: ${what} ${skipped.join(', ')} (${dir})\n`);
}

type Hook = () => Promise<boolean>;
export async function commitHooks(
  g: Git,
  root: string,
  ctx: CommandContext,
  author: GitIdentity,
  programs?: EnvPrograms,
) {
  const { find } = await hooks(g, root, ctx);
  const advise = configBoolean((await g.getConfig('advice.ignoredHook')) ?? 'true') !== false;
  const fs = commandFileSystem(ctx);
  return (name: string, ...args: string[]): Hook | undefined => {
    const file = find(name, advise);
    if (!file) return;
    return async () => {
      if (!programs) throw new NotImplementedError('git.commit.hook-executor');
      const { spelled, path } = file;
      if (lacksInterpreter(fs, path)) {
        ctx.stderr.write(`fatal: cannot exec '${spelled}': No such file or directory\n`);
        return false;
      }
      const env = {
        ...ctx.env,
        PWD: root,
        GIT_INDEX_FILE: ctx.env.GIT_INDEX_FILE ?? '.git/index',
        GIT_EDITOR: ':',
        GIT_PREFIX: ctx.cwd === root ? '' : `${ctx.cwd.slice(root === '/' ? 1 : root.length + 1)}/`,
        GIT_AUTHOR_NAME: author.name,
        GIT_AUTHOR_EMAIL: author.email,
        GIT_AUTHOR_DATE: `@${dateFormatter('raw')(author)}`,
      };
      const io: CommandContext = {
        ...ctx,
        cwd: root,
        env,
        argv0: spelled,
        replaces: undefined,
        stdin: { read: async () => null, ready: () => 'end' },
        terminalInput: undefined,
        stdout: ctx.stderr,
        isTTY: ctx.stderrIsTTY,
        outputs: ctx.outputs && [ctx.outputs[1], ctx.outputs[1]],
      };
      programs.assertCommand?.(spelled, args);
      const node = programs.host('node') ?? programs.shell('node');
      const sh = programs.shell('sh')!;
      const execBin =
        programs.execBin ??
        (async () => {
          throw new NotImplementedError('git.commit.node-hook');
        });
      const result = await runFile(
        fs,
        execBin,
        programs.execSh,
        { node, sh },
        spelled,
        file,
        args,
        io,
        !programs.shell('npx'),
      );
      if (typeof result !== 'number' && result.signal)
        ctx.stderr.write(`error: ${spelled} died of signal ${SIGNALS[result.signal]}\n`);
      return shellCommandExitCode(result) === 0;
    };
  };
}
