/**
 * `child_process` over kernel Workers: a `node` child in its own Worker. It comes with the
 * node-entry worker URL (`kernel-workers.ts`).
 */

import { type ProcessHandle, type SpawnWorkerSpec, globalProcessManager } from '@riftydev/kernel';
import { buildChildExecutionPlan } from '../internal/node-entry-path.ts';
import {
  type SpawnWorkerChildOptions,
  activeChildProcessContext,
  snapshotChildEnvironment,
} from './child_process-worker.ts';
import {
  buildConfiguredNodeEntryWorkerEntry,
  nodeChildSpawnOptions,
} from './node-entry-runtime-config.ts';
import { NODE_PROCESS_IDENTITY } from './process-identity.ts';

/** Translate a validated `node <script>` / `node -e` launch to one real remote-FS Worker. */
export function spawnWorkerChild(
  command: string,
  args: readonly string[],
  options: SpawnWorkerChildOptions,
): ProcessHandle {
  const parent = activeChildProcessContext();
  if (options.eval !== undefined) {
    const cwd = buildChildExecutionPlan(parent.cwd, options.cwd).cwd;
    const entry = buildConfiguredNodeEntryWorkerEntry({
      kind: 'eval',
      ...options.eval,
      remoteFs: true,
      ...(options.terminal ? { terminal: options.terminal } : {}),
    });
    return globalProcessManager.spawnWorker(
      command,
      {
        stdinMode: 'pull',
        entry,
        argv: [NODE_PROCESS_IDENTITY.execPath, ...args],
        env: snapshotChildEnvironment(options.env, parent.env),
        cwd,
        serve: true,
      },
      parent.pid,
      { ...nodeChildSpawnOptions(cwd, parent.federated), forCaller: options.forCaller },
    );
  }
  const plan = buildChildExecutionPlan(parent.cwd, options.cwd, args[0]);
  if (plan.entryPath === undefined) throw new Error('child_process.spawn: missing Node entry path');
  const entryPath = plan.entryPath;
  const entry = buildConfiguredNodeEntryWorkerEntry({
    kind: 'program',
    ...(options.sh ? { sh: args[0] } : {}),
    bin: false,
    remoteFs: true,
    ipc: options.ipc,
    nodeServe: true,
    ...(options.terminal ? { terminal: options.terminal } : {}),
    ...(options.execArgv === undefined || options.execArgv.length === 0
      ? {}
      : { execArgv: options.execArgv }),
  });
  const spec: SpawnWorkerSpec = {
    stdinMode: 'pull',
    entry,
    argv: ['rifty', entryPath, ...args.slice(1)],
    env: snapshotChildEnvironment(options.env, parent.env),
    cwd: plan.cwd,
    serve: true,
  };
  return globalProcessManager.spawnWorker(command, spec, parent.pid, {
    ...nodeChildSpawnOptions(plan.cwd, parent.federated),
    forCaller: options.forCaller,
  });
}
