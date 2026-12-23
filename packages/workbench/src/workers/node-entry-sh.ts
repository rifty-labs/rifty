/**
 * A sh file's process (ADR-0618): the script runs in this Worker before any
 * Node program and starts no child, so the process's stdin stays untouched.
 * A top-level `exec` of node makes this same process (PID, ppid, stdio,
 * kernel handle) that program, as Linux `execve`; `exec` of another sh file
 * runs it in the same process.
 */
import { NotImplementedError } from '@riftydev/io';
import {
  classifyNodeInvocation,
  lookupChildCommand,
  nodeInfoText,
} from '@riftydev/runtime-js/internal';
import { execTarget, runShFile } from '@riftydev/shell/child-commands';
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

export async function runShProcess(proc: NodeProcess, zero: string): Promise<ShProcessEnd> {
  const stdout = { write: (chunk: string | Uint8Array) => void proc.stdout.write(chunk) };
  const stderr = { write: (chunk: string | Uint8Array) => void proc.stderr.write(chunk) };
  let [name, args]: [string, readonly string[]] = [zero, proc.argv.slice(2)];
  for (;;) {
    const env = proc.env as Record<string, string>;
    const end = await runShFile(name, args, {
      cwd: proc.cwd(),
      env,
      stdout,
      stderr,
    });
    if (end.kind === 'exit') return end;
    proc.env = { ...end.env };
    // chdir(2) + getcwd: the physical cwd, whatever spelling the process started with.
    proc.chdir(end.cwd);
    const line = `exec ${end.file} ${end.argv.join(' ')}`;
    // What `exec` reached runs (no second search); the caller's spelling is only what it sees.
    const found = execTarget(end, (file, argv, argv0) =>
      lookupChildCommand(file, argv, { cwd: end.cwd, env: end.env, argv0 }),
    );
    // Another sh file: this process stays a shell.
    if (found.kind === 'sh') {
      [name, args] = [found.argv[0]!, found.argv.slice(1)];
      continue;
    }
    // sh's or env's own diagnostic (a file it cannot open, a program it cannot find).
    if (found.kind === 'program') {
      const exit = await found.run({
        cwd: end.cwd,
        env: end.env,
        stdout,
        stderr,
        programs: [],
        spawn: () => Promise.reject(new NotImplementedError('child_process.sh.exec', line)),
      });
      if (exit.signal === null) return { kind: 'exit', code: exit.code };
    }
    const argv =
      found.kind === 'node'
        ? found.argv
        : found.kind === 'machine' && found.name === 'node'
          ? end.argv
          : undefined;
    const invocation = argv && classifyNodeInvocation(argv);
    if (invocation?.kind === 'version' || invocation?.kind === 'v8Options') {
      stdout.write(await nodeInfoText(invocation.kind));
      return { kind: 'exit', code: 0 };
    }
    if (invocation?.kind === 'usageError') {
      stderr.write(invocation.message);
      return { kind: 'exit', code: 9 };
    }
    if (invocation?.kind !== 'entry')
      throw new NotImplementedError(
        'child_process.sh.exec',
        `${line}: becomes 'node <file>' or a sh file only`,
      );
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
