/**
 * The COI Worker route's child: a node entry, or a sh file (ADR-0618) whose
 * top-level `exec` becomes that same process's program.
 */
import { NotImplementedError } from '@riftydev/io';
import { type ProcessHandle, getKernelWorkerUrl, isSabIpcSupported } from '@riftydev/kernel';
import { kernelWorkers } from '../internal/group-hooks.ts';
import type { NodeIpcSerialization } from '../internal/node-ipc-serialization.ts';
import { isSandboxToolchainRealm } from '../internal/sandbox-toolchain-realm.ts';
import { ChildProcess, childStart } from './child_process-child.ts';
import type { SpawnOptions } from './child_process-exec-file-args.ts';
import { forwardWorkerStdio, type resolveWorkerStdio } from './child_process-worker.ts';
import { getConfiguredNodeEntryWorkerUrl } from './node-entry-runtime-config.ts';

export function nodeWorkerRouteAvailable(): boolean {
  return (
    isSabIpcSupported() &&
    getKernelWorkerUrl() !== null &&
    getConfiguredNodeEntryWorkerUrl() !== null
  );
}

export function wrapWorkerChild(
  handle: ProcessHandle,
  ipc: NodeIpcSerialization | null,
  stdio: ReturnType<typeof resolveWorkerStdio>,
): ChildProcess {
  if (handle.kind !== 'worker') throw new Error('child_process.spawn: expected Worker handle');
  const child = new ChildProcess(childStart, handle, ipc, {
    stdin: handle.stdin(),
    stdout: handle.stdout(),
    stderr: handle.stderr(),
    expose: stdio.expose,
    slots: stdio.slots,
  });
  forwardWorkerStdio(handle, stdio);
  return child;
}

/** `sh <file> …args` (ADR-0618): a Worker runs the file; its top-level `exec` becomes that process's program. */
export function spawnShFile(
  argv: readonly string[],
  opts: SpawnOptions,
  stdio: ReturnType<typeof resolveWorkerStdio>,
  ipc: NodeIpcSerialization | null,
): ChildProcess {
  if (ipc !== null || isSandboxToolchainRealm() || !nodeWorkerRouteAvailable()) {
    throw new NotImplementedError(
      'child_process.sh.script-file',
      `sh ${argv.join(' ')}: a sh file runs in a COI Worker only, without an IPC channel`,
    );
  }
  const handle = kernelWorkers().spawnChild('sh', argv, {
    cwd: opts.cwd,
    env: opts.env,
    ipc: 'none',
    sh: true,
    stdoutIsFile: stdio.stdout?.isFile,
  });
  return wrapWorkerChild(handle, null, stdio);
}
