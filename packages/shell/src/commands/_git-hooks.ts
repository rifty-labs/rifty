import {
  type GitIdentity,
  type PushTarget,
  type PushedRef,
  configBoolean,
  type makeGit,
} from '@riftydev/git';
import { NotImplementedError, SIGNALS, type SignalName, shellCommandExitCode } from '@riftydev/io';
import { joinPath } from '@riftydev/vfs/internal';
import { executable, lacksInterpreter } from '../executable-file.ts';
import { textFd } from '../fds.ts';
import { inGroup } from '../foreground-sh.ts';
import { runFile } from '../sh-file.ts';
import type { CommandContext } from '../types.ts';
import { dateFormatter } from './_git-date.ts';
import { commandFileSystem, isWalkErrno } from './_shared.ts';
import type { EnvPrograms } from './env.ts';

type Git = ReturnType<typeof makeGit>;
const COMMIT = ['post-index-change', 'reference-transaction'];
const HOOKS = {
  commit: COMMIT,
  amend: [...COMMIT, 'post-rewrite'],
} as const;

/** Look up each executable at its turn. A hook can install the next one. */
async function hooks(g: Git, root: string, ctx: CommandContext) {
  const dir = (await g.getConfig('core.hooksPath')) ?? '.git/hooks';
  const base = dir.startsWith('~/') ? joinPath(ctx.env.HOME ?? '/', dir.slice(2)) : dir;
  const fs = commandFileSystem(ctx);
  const find = (name: string, advise: boolean | 'probe' = false) => {
    if (!dir) return;
    const spelled = `${base.replace(/\/+$/, '')}/${name}`;
    const path = spelled.startsWith('/') ? spelled : joinPath(root, spelled);
    try {
      const stat = fs.statSync(path);
      if (!stat.isFile) return;
      if (executable(stat) || advise === 'probe') return { path, spelled };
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
): Promise<void> {
  const { dir, find } = await hooks(g, root, ctx);
  const skipped = HOOKS[verb].filter((name) => find(name));
  if (skipped.length === 0) return;
  ctx.stderr.write(`warning: rifty does not run these git hooks: ${skipped.join(', ')} (${dir})\n`);
}

type Hook = (index?: string) => Promise<boolean>;
export async function commitHooks(
  g: Git,
  root: string,
  ctx: CommandContext,
  author: GitIdentity,
  programs?: EnvPrograms,
) {
  const { find } = await hooks(g, root, ctx);
  const advise = configBoolean((await g.getConfig('advice.ignoredHook')) ?? 'true') !== false;
  const hook = (name: string, ...args: string[]): Hook | undefined => {
    const file = find(name, advise);
    if (!file) return;
    return (index) =>
      runHook('commit', file, root, ctx, programs, args, '', {
        GIT_INDEX_FILE: index ?? ctx.env.GIT_INDEX_FILE ?? '.git/index',
        GIT_EDITOR: ':',
        GIT_AUTHOR_NAME: author.name,
        GIT_AUTHOR_EMAIL: author.email,
        GIT_AUTHOR_DATE: `@${dateFormatter('raw')(author)}`,
      });
  };
  return { hook, has: (name: string) => !!find(name) };
}

export async function prePushHook(
  g: Git,
  root: string,
  ctx: CommandContext,
  programs?: EnvPrograms,
) {
  const { find } = await hooks(g, root, ctx);
  // No hook file: keep the push in one owner turn. Give any hint only after discovery.
  if (!find('pre-push', 'probe')) return;
  const advise = configBoolean((await g.getConfig('advice.ignoredHook')) ?? 'true') !== false;
  return (to: PushTarget, refs: readonly PushedRef[]) => {
    const file = find('pre-push', advise);
    if (!file) return;
    const zero = '0'.repeat(40);
    const input = refs
      .filter((ref) => ref.status !== 'up-to-date' && ref.reason !== 'non-fast-forward')
      .map(
        ({ src, oid, dst, old }) => `${src ?? '(delete)'} ${oid ?? zero} ${dst} ${old ?? zero}\n`,
      )
      .join('');
    return runHook('push', file, root, ctx, programs, [to.remote ?? to.url, to.url], input, {});
  };
}

/** git's `wait_or_whine` tells of no death of these, `trap '' INT` or not. */
const UNTOLD: ReadonlySet<SignalName> = new Set<SignalName>(['SIGINT', 'SIGQUIT', 'SIGPIPE']);

/** git died of a signal: no verb tells of it or goes on. */
export class Killed extends Error {
  constructor(readonly signal: SignalName) {
    super(`git died of ${signal}`);
  }
}

async function runHook(
  verb: 'commit' | 'push',
  file: { spelled: string; path: string },
  root: string,
  ctx: CommandContext,
  programs: EnvPrograms | undefined,
  args: string[],
  input: string,
  extra: Record<string, string>,
) {
  if (!programs) throw new NotImplementedError(`git.${verb}.hook-executor`);
  const fs = commandFileSystem(ctx);
  const { spelled, path } = file;
  if (lacksInterpreter(fs, path)) {
    ctx.stderr.write(`fatal: cannot exec '${spelled}': No such file or directory\n`);
    return false;
  }
  const env = {
    ...ctx.env,
    PWD: root,
    GIT_PREFIX: ctx.cwd === root ? '' : `${ctx.cwd.slice(root === '/' ? 1 : root.length + 1)}/`,
    ...extra,
  };
  const io: CommandContext = {
    ...ctx,
    cwd: root,
    env,
    argv0: spelled,
    replaces: undefined,
    stdin: textFd(input).reader,
    terminalInput: undefined,
    ...(verb === 'commit'
      ? {
          stdout: ctx.stderr,
          isTTY: ctx.stderrIsTTY,
          outputs: ctx.outputs && ([ctx.outputs[1], ctx.outputs[1]] as const),
        }
      : {}),
  };
  programs.assertCommand?.(spelled, args);
  const node = programs.host('node') ?? programs.shell('node');
  const sh = programs.shell('sh')!;
  const execBin =
    programs.execBin ??
    (async () => {
      throw new NotImplementedError(`git.${verb}.node-hook`);
    });
  const start = (io: CommandContext) =>
    runFile(
      fs,
      execBin,
      programs.execSh,
      { node, sh, bash: programs.shell('bash')! },
      spelled,
      file,
      args,
      io,
      !programs.shell('npx'),
    );
  const { result, died } = await inGroup(
    io,
    start,
    ctx.ignoresInt ? ['SIGINT'] : [],
    `git ${verb}`,
  );
  if (died) throw new Killed(died);
  const signal = typeof result === 'number' ? null : result.signal;
  if (signal && !UNTOLD.has(signal))
    ctx.stderr.write(`error: ${spelled} died of signal ${SIGNALS[signal]}\n`);
  return shellCommandExitCode(result) === 0;
}
