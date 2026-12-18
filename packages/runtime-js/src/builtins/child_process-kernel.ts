/**
 * `child_process` over kernel Workers: an async `node` child in its own Worker, and the handler that
 * answers a child's blocked `execSync`. They come with the node-entry worker URL
 * (`kernel-workers.ts`).
 */

import {
  type ProcessHandle,
  type SpawnWorkerSpec,
  type SyncRpcHandler,
  getKernelDispatcher,
  globalProcessManager,
} from '@riftydev/kernel';
import { buildChildExecutionPlan } from '../internal/node-entry-path.ts';
import { installRuntimeJsExecSyncHandler, runtimeJsExecSyncHandler } from '../ipc/handlers.ts';
import {
  type SpawnWorkerChildOptions,
  activeChildProcessContext,
  snapshotChildEnvironment,
} from './child_process-worker.ts';
import { syncMirror } from './fs-sync-mirror.ts';
import {
  buildConfiguredNodeEntryWorkerEntry,
  nodeChildSpawnOptions,
} from './node-entry-runtime-config.ts';
import { NODE_PROCESS_IDENTITY } from './process-identity.ts';

// ADR-0011 phase 3 / ADR-0039: the runtime-js `'execSync'` handler. Kernel ships
// no default handlers after ADR-0039 — execSync is Node-API knowledge and lives
// here. Resolver reads from the VFS sync mirror so the SAB path and in-realm
// fallback share one source of truth; `null` for a missing script lets the
// handler surface a proper `ENOENT`.
//
// #26 PART B (perf): install is deferred out of the module body into a function
// invoked by the `child_process` builtin factory (groups/child-process.ts), so cold
// start does no `getKernelDispatcher()` / `register` / runner-alloc work for
// programs that never require child_process. Safe because execSync (the only
// dispatch site, child_process-sync.ts) is reachable ONLY via this module's
// exports, so first-require install always precedes any execSync() call. Runs
// once because `loadBuiltin` caches the factory result; if the builtin is
// re-registered against a fresh dispatcher it reinstalls there — `register` is
// idempotent (replaces), preserving the old "install when the module comes up".

/** Install the runtime-js `'execSync'` handler on the current kernel dispatcher
 * (idempotent; for a host that does not require `child_process`). */
export function ensureExecSyncHandlerInstalled(): void {
  installRuntimeJsExecSyncHandler(getKernelDispatcher(), readScript);
}

/** What the builtin's registration answers with (`groups/child-process.ts`). */
export const answerExecSync: SyncRpcHandler = (payload, caller) =>
  runtimeJsExecSyncHandler(readScript)(payload, caller);

function readScript(path: string): Uint8Array | null {
  const mirror = syncMirror();
  if (!mirror.existsSync(path)) return null;
  return mirror.readFileBytesSync(path);
}

const FILE_STDOUT_TERMINAL = {
  stdinIsTTY: false,
  stdoutIsTTY: false,
  stdoutIsFile: true,
  stderrIsTTY: false,
  cols: 80,
  rows: 24,
} as const;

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
      ...(options.stdoutIsFile ? { terminal: FILE_STDOUT_TERMINAL } : {}),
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
      nodeChildSpawnOptions(cwd, parent.federated),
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
    ...(options.stdoutIsFile ? { terminal: FILE_STDOUT_TERMINAL } : {}),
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
  return globalProcessManager.spawnWorker(
    command,
    spec,
    parent.pid,
    nodeChildSpawnOptions(plan.cwd, parent.federated),
  );
}
