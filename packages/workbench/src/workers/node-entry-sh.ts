/**
 * A sh file's process (ADR-0618): the script runs in this Worker before any
 * Node program, on the process's own stdio; its programs are its children.
 * `exec` of node in the script's own shell makes this same process (PID, ppid,
 * stdio, kernel handle) that program, as Linux `execve`; `exec` of another sh
 * file runs it in the same process.
 */
import { classifyNodeInvocation, groupHooks } from '@riftydev/runtime-js/internal';
import { type ShellChildCommandOptions, runShFile } from '@riftydev/shell/child-commands';
import { joinPath, normalizePath } from '@riftydev/vfs/internal';

type NodeProcess = typeof globalThis.process;

export type ShProcessEnd =
  | { readonly kind: 'exit'; readonly code: number }
  /** Continue this Worker as `node <execArgv> <entry> <args>`. */
  | {
      readonly kind: 'node';
      readonly entry: string;
      readonly args: readonly string[];
      readonly execArgv: readonly string[];
    };

export async function runShProcess(
  proc: NodeProcess,
  zero: string,
  options: ShellChildCommandOptions,
): Promise<ShProcessEnd> {
  let argv: readonly string[] = [zero, ...proc.argv.slice(2)];
  for (;;) {
    const end = await runShFile(argv, options, groupHooks.childProcess!.commandIo(), becomes);
    if ('code' in end) return { kind: 'exit', code: end.code ?? 1 };
    proc.env = { ...end.at.env };
    // chdir(2) + getcwd: the physical cwd, whatever spelling the process started with.
    proc.chdir(end.at.cwd);
    // Another sh file: this process stays a shell.
    if (end.program.kind === 'sh') {
      argv = end.program.argv;
      continue;
    }
    const invocation = classifyNodeInvocation([...end.argv]);
    if (invocation.kind !== 'entry') throw new Error(`exec node ${end.argv.join(' ')}`);
    // Relative to node's cwd (physical, above), not the logical PWD.
    const entry = normalizePath(
      invocation.arg.startsWith('/') ? invocation.arg : joinPath(proc.cwd(), invocation.arg),
    );
    return {
      kind: 'node',
      entry,
      args: invocation.scriptArgs,
      execArgv: invocation.execArgv ?? [],
    };
  }
}

/** node of a file; any other form (`-e`, `-v`) runs as the script's child. */
function becomes(argv: readonly string[]): boolean {
  return classifyNodeInvocation([...argv]).kind === 'entry';
}
