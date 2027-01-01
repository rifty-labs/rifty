/**
 * A program elsewhere that is a command of this shell (`git`, `ls`, `sleep`): a signal of its line's
 * foreground ends it as it ends a `sh` here (runForegroundSh), whatever its programs make of it.
 * Dead, it says nothing more; its programs do, on the descriptors they inherited.
 */
import { runsProgram } from './command-names.ts';
import { handed, ownEnd } from './fds.ts';
import { runForegroundSh } from './foreground-sh.ts';
import { isShellCommandLifecycleFailure } from './lifecycle-error.ts';
import { startedDeaf } from './shell-state.ts';
import type { ShellCommand, ShellCommandResult } from './types.ts';

/** Their own rule: a shell's trap, a program taking their place (`env`), `timeout`, `xargs`. */
const OWN = new Set(['sh', 'bash', 'env', 'timeout', 'xargs']);

/** Each of `commands` that is one. A builtin (`cd`, `echo`) is the shell itself. */
export function asProcesses(commands: Map<string, ShellCommand>): void {
  for (const [name, command] of commands)
    if (runsProgram([name]) && !OWN.has(name)) commands.set(name, asProcess(command));
}

function asProcess(command: ShellCommand): ShellCommand {
  return async (args, ctx) => {
    if (!ctx.foreground) return command(args, ctx);
    let own: ShellCommandResult = 0;
    const run: Parameters<typeof runForegroundSh>[1] = async ({ signal, foreground }, died) => {
      const { stdout, stderr } = handed(ctx);
      try {
        own = await command(args, {
          ...ctx,
          signal,
          foreground,
          stdout: ownEnd(stdout, died),
          stderr: ownEnd(stderr, died),
        });
      } catch (error) {
        // What a dead command throws nobody is told; that its end is not known is the host's.
        if (!died() || isShellCommandLifecycleFailure(error)) throw error;
      }
      return typeof own === 'number' ? { code: own, signal: null } : own;
    };
    const exit = await runForegroundSh(ctx, run, startedDeaf(ctx));
    return typeof own === 'number' && exit.signal === null && exit.code === own ? own : exit;
  };
}
