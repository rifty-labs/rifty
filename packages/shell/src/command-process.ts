/**
 * A command of this shell that is a program elsewhere (`git`, `ls`, `sleep`): a signal of its line's
 * foreground ends it as it ends a `sh` here (runForegroundSh), whatever its programs make of it.
 * Dead, it writes nothing more, to its output or its files.
 */
import type { FsSync } from '@riftydev/vfs';
import { untilClosed } from './fds.ts';
import { runForegroundSh } from './foreground-sh.ts';
import type { CommandContext, ShellCommand, ShellCommandResult } from './types.ts';

/** Their own rule: a shell's trap, a program taking their place (`env`, `npx`), `timeout`, `xargs`. */
const OWN = new Set(['sh', 'bash', 'env', 'npx', 'timeout', 'xargs']);

/** Each of `commands` but those; `deaf`: its shell ignores INT, and so does the command. */
export function asProcesses(
  commands: Map<string, ShellCommand>,
  deaf: (ctx: CommandContext) => boolean,
): void {
  for (const [name, command] of commands)
    if (!OWN.has(name)) commands.set(name, asProcess(command, deaf));
}

function asProcess(command: ShellCommand, deaf: (ctx: CommandContext) => boolean): ShellCommand {
  return async (args, ctx) => {
    if (!ctx.foreground || deaf(ctx)) return command(args, ctx);
    let own: ShellCommandResult = 0;
    const exit = await runForegroundSh(ctx, async ({ signal, foreground }, died) => {
      const open = untilClosed(died);
      try {
        own = await command(args, {
          ...ctx,
          signal,
          foreground,
          stdout: open(ctx.stdout),
          stderr: open(ctx.stderr),
          ...(ctx.fileSystem && { fileSystem: mortal(ctx.fileSystem, died) }),
        });
      } catch (error) {
        // What a dead command throws, of its own end or not, nobody is told.
        if (!died()) throw error;
      }
      return typeof own === 'number' ? { code: own, signal: null } : own;
    });
    return typeof own === 'number' && exit.signal === null && exit.code === own ? own : exit;
  };
}

/** `fs` until `died`; then each call throws. */
function mortal(fs: FsSync, died: () => boolean): FsSync {
  const bound = new Map<PropertyKey, unknown>();
  return new Proxy(fs, {
    get(target, key) {
      const value: unknown = Reflect.get(target, key);
      if (typeof value !== 'function') return value;
      if (!bound.has(key))
        bound.set(key, (...args: unknown[]) => {
          if (died()) throw new Error('the command died of a signal');
          return Reflect.apply(value, target, args);
        });
      return bound.get(key);
    },
  });
}
