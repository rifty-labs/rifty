/** rifty's own npm inside the npm process of a guest: its scripts start as npm starts them. */
import { loadBuiltin } from '@riftydev/io';
import { refreshRuntimeJsProcessBuiltin } from '@riftydev/runtime-js/internal/builtins/base';
import type { ProcessExit } from '@riftydev/shell';
import { isAbsolute, joinPath } from '@riftydev/vfs/internal';
import { createNpmScriptShellCommand } from '../glue/npm-scripts.ts';
import { SyncMirrorVfs } from '../glue/sync-mirror-vfs.ts';
import { type NpmInstallCall, installInOwner } from './npm-install-route.ts';

/** What is used of the guest's own `child_process`. */
interface ScriptChild {
  kill(signal: string): boolean;
  once(event: 'error', listener: (error: Error) => void): this;
  once(event: 'exit', listener: (code: number | null, signal: string | null) => void): this;
}
type Spawn = (
  file: string,
  args: readonly string[],
  options: { cwd: string; env: Record<string, string>; stdio: 'inherit' },
) => ScriptChild;

const FORWARDED = ['SIGINT', 'SIGTERM'] as const;

/** `sh -c <line>` on this process's stdio; SIGINT and SIGTERM go to it (@npmcli/run-script). */
function runLine(
  line: string,
  cwd: string,
  env: Record<string, string>,
  proc: NodeJS.Process,
): Promise<ProcessExit> {
  const { spawn } = loadBuiltin('child_process') as { spawn: Spawn };
  return new Promise((resolve, reject) => {
    const child = spawn('sh', ['-c', line], { cwd, env, stdio: 'inherit' });
    const forward = (signal: NodeJS.Signals) => void child.kill(signal);
    for (const signal of FORWARDED) proc.on(signal, forward);
    const settled = () => {
      for (const signal of FORWARDED) proc.removeListener(signal, forward);
    };
    child.once('error', (error) => {
      settled();
      reject(error);
    });
    child.once('exit', (code, signal) => {
      settled();
      resolve((signal === null ? { code, signal } : { code: null, signal }) as ProcessExit);
    });
  });
}

/** The exit code; a script a signal ended ends this process by the same signal. */
export async function runNpmHere(
  args: readonly string[],
  proc: NodeJS.Process,
  owner: NpmInstallCall,
): Promise<number> {
  // As `node` does before a program, which this npm comes before: its stdout may be a file.
  refreshRuntimeJsProcessBuiltin();
  // As a Node process at its start: a script may run in another directory.
  const { NODE_V8_COVERAGE: coverage } = proc.env;
  if (coverage)
    proc.env.NODE_V8_COVERAGE = isAbsolute(coverage) ? coverage : joinPath(proc.cwd(), coverage);
  const given = { cwd: proc.cwd(), env: { ...(proc.env as Record<string, string>) } };
  const npm = createNpmScriptShellCommand(
    {
      vfs: new SyncMirrorVfs(),
      runScript: (_name, line, ctx) => runLine(line, ctx.cwd, { ...ctx.env }, proc),
    },
    // The owner reads what this npm was given, as a typed one.
    () => installInOwner({ args, cwd: given.cwd, env: given.env }, proc, owner),
  );
  const exit = await npm([...args], {
    ...given,
    stdout: { write: (chunk) => void proc.stdout.write(chunk) },
    stderr: { write: (chunk) => void proc.stderr.write(chunk) },
  });
  if (typeof exit === 'number') return exit;
  if (exit.signal === null) return exit.code;
  proc.kill(proc.pid, exit.signal);
  return await new Promise<never>(() => {});
}
