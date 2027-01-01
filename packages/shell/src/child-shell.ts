/** The shell process's side of ADR-0595. Loaded only after lookup has selected a command. */
import { isSignalName } from '@riftydev/io';
import {
  type ChildCommandExit,
  type ChildCommandFound,
  type ChildCommandIo,
  type ChildCommandStdio,
  Replaced,
} from './exec-commands.ts';
import { machineOf } from './processes.ts';
import type { CommandContext, ProcessExit } from './types.ts';
export { Shell, ownProcesses } from './shell.ts';
export { bashInvocation } from './bash-program.ts';

/** A child's exit as the shell sees it. */
function shellExit(exit: ChildCommandExit): ProcessExit {
  if (exit.signal !== null && !isSignalName(exit.signal))
    throw new Error(`unknown child signal ${exit.signal}`);
  return exit as ProcessExit;
}

function stdioOf(ctx: CommandContext): ChildCommandStdio {
  return {
    cwd: ctx.cwd,
    env: ctx.env,
    ...(ctx.stdin === undefined ? {} : { stdin: ctx.stdin }),
    stdout: ctx.stdout,
    stderr: ctx.stderr,
    ...(ctx.signal === undefined ? {} : { signal: ctx.signal }),
    ...(ctx.foreground === undefined ? {} : { foreground: ctx.foreground }),
    ...(ctx.replaces ? { replaces: true } : {}),
    ...(ctx.isTTY && ctx.terminal ? { terminal: ctx.terminal } : {}),
    stderrIsTTY: ctx.stderrIsTTY === true,
    outputs: ctx.outputs,
    ...(ctx.terminalInput ? { terminalInput: ctx.terminalInput } : {}),
  };
}

/** A child of `io`'s process, as this sh found it; with `exec` in the process itself, that process. */
export async function start(
  io: ChildCommandIo,
  name: string,
  argv: readonly string[],
  found: ChildCommandFound,
  ctx: CommandContext,
  becomes?: (argv: readonly string[]) => boolean,
): Promise<ProcessExit> {
  const node = found.kind === 'node' ? found.argv : /(?:^|\/)node$/u.test(name) ? argv : undefined;
  if (ctx.replaces === 'process' && (found.kind === 'sh' || (node && becomes?.(node))))
    throw new Replaced(found, node ?? argv, { cwd: ctx.cwd, env: ctx.env });
  const stdio = stdioOf(ctx);
  if (!io.command || !ctx.process) return shellExit(await io.spawn(name, argv, found, stdio));
  // Under the machine's process it runs in; an `exec` of a shell that is none takes no place there.
  const parent = machineOf(ctx.process);
  const replaces = stdio.replaces === true && ctx.process.machine === undefined;
  return shellExit(await io.spawn(name, argv, found, { ...stdio, parent, replaces }));
}
