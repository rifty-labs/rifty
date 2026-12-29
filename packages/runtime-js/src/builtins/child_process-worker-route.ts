/**
 * The COI Worker route's child: a node entry, or a sh file (ADR-0618) whose
 * top-level `exec` becomes that same process's program.
 */
import { type ProcessHandle, getKernelWorkerUrl, isSabIpcSupported } from '@riftydev/kernel';
import { kernelWorkers } from '../internal/group-hooks.ts';
import type { NodeIpcSerialization } from '../internal/node-ipc-serialization.ts';
import { type ChildProcess, childStart } from './child_process-child.ts';
import type { StartOptions } from './child_process-exec-file-args.ts';
import { type ChildTerminal, bindChildTerminal } from './child_process-terminal.ts';
import {
  childTerminalOf,
  forwardWorkerStdio,
  type resolveWorkerStdio,
} from './child_process-worker.ts';
import { getConfiguredNodeEntryWorkerUrl } from './node-entry-runtime-config.ts';

export function nodeWorkerRouteAvailable(): boolean {
  return (
    isSabIpcSupported() &&
    getKernelWorkerUrl() !== null &&
    getConfiguredNodeEntryWorkerUrl() !== null
  );
}

/** `child` gets its running process; 0, as Node's `spawn` answers. */
export function wrapWorkerChild(
  child: ChildProcess,
  handle: ProcessHandle,
  ipc: NodeIpcSerialization | null,
  stdio: ReturnType<typeof resolveWorkerStdio>,
  terminal: ChildTerminal | undefined,
): number {
  if (handle.kind !== 'worker') throw new Error('child_process.spawn: expected Worker handle');
  // First on the handle: Node's child resets the tty before its parent sees it exit.
  if (terminal) bindChildTerminal(handle, terminal);
  child[childStart](handle, ipc, {
    stdin: handle.stdin(),
    stdout: handle.stdout(),
    stderr: handle.stderr(),
    expose: stdio.expose,
    slots: stdio.slots,
  });
  forwardWorkerStdio(handle, stdio);
  return 0;
}

/** `sh <file> …args` (ADR-0618): a Worker runs the file; its top-level `exec` becomes that process's program. */
export function spawnShFile(
  child: ChildProcess,
  argv: readonly string[],
  opts: StartOptions,
  stdio: ReturnType<typeof resolveWorkerStdio>,
): number {
  // On the terminal as a node child is: its `exec`'d program is this process (ADR-0619).
  const terminal = childTerminalOf(stdio);
  const handle = kernelWorkers().spawnChild(['sh', ...argv].join(' '), argv, {
    cwd: opts.cwd,
    env: opts.env,
    ipc: 'none',
    sh: true,
    ...(terminal ? { terminal: { ...terminal.bootstrap, startAtExec: true } } : {}),
  });
  return wrapWorkerChild(child, handle, null, stdio, terminal);
}
