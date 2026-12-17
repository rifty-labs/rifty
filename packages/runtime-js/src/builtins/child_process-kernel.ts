/**
 * `child_process` over kernel Workers: an async `node` child in its own Worker, a blocking
 * `spawnSync` on the caller's descriptors, and the handler that answers a blocked `execSync`. They
 * need SharedArrayBuffer and come with the node-entry worker URL (`kernel-workers.ts`).
 */

import {
  type ProcessHandle,
  type SpawnWorkerSpec,
  type SyncRpcHandler,
  getKernelDispatcher,
  globalProcessManager,
  isSabIpcSupported,
  readKernelSyncApi,
} from '@riftydev/kernel';
import { buildChildExecutionPlan } from '../internal/node-entry-path.ts';
import { installRuntimeJsExecSyncHandler, runtimeJsExecSyncHandler } from '../ipc/handlers.ts';
import { classifyNodeInvocation } from '../node-cli-invocation.ts';
import type { SpawnSyncOptions, SyncCommand } from './child_process-spawn-sync.ts';
import {
  type SpawnWorkerChildOptions,
  activeChildProcessContext,
  snapshotChildEnvironment,
} from './child_process-worker.ts';
import { syncMirror } from './fs-sync-mirror.ts';
import {
  buildConfiguredNodeEntryWorkerEntry,
  nodeChildSpawnOptions,
  readNodeEntryBootstrapIfPresent,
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

export interface InheritedResult {
  readonly status: number | null;
  readonly signal: string | null;
  readonly output: [null, null, null];
  readonly pid: number;
  readonly stdout: null;
  readonly stderr: null;
}

function inheritsAll(stdio: unknown): boolean {
  return (
    stdio === 'inherit' ||
    (Array.isArray(stdio) &&
      stdio.length === 3 &&
      stdio[0] === 'inherit' &&
      stdio[1] === 'inherit' &&
      stdio[2] === 'inherit')
  );
}

function inheritedResult(raw: unknown): InheritedResult {
  const { status, signal, pid } = raw as InheritedResult;
  if (
    !Number.isSafeInteger(pid) ||
    pid <= 0 ||
    !(
      (Number.isInteger(status) && signal === null) ||
      (status === null && typeof signal === 'string')
    )
  ) {
    throw new TypeError('spawnSync: invalid child outcome');
  }
  return { status, signal, output: [null, null, null], pid, stdout: null, stderr: null };
}

function supportsInheritance(opts: SpawnSyncOptions): boolean {
  const { stdio, timeout, maxBuffer, killSignal } = opts;
  return (
    inheritsAll(stdio) &&
    opts.input === undefined &&
    (timeout === undefined || timeout === 0) &&
    (killSignal === undefined || killSignal === 'SIGTERM' || killSignal === 15) &&
    !opts.detached &&
    opts.argv0 === undefined &&
    opts.uid === undefined &&
    opts.gid === undefined &&
    (maxBuffer === undefined || (typeof maxBuffer === 'number' && maxBuffer >= 0))
  );
}

/** `node <script>` on the blocked caller's own stdio, or `undefined`: this form has no child here. */
export function spawnInheritedSync(
  { cwd, env, argv }: SyncCommand,
  options: SpawnSyncOptions,
): InheritedResult | undefined {
  if (!argv || !supportsInheritance(options)) return undefined;
  const invocation = classifyNodeInvocation(argv);
  const api = readKernelSyncApi();
  const launch = readNodeEntryBootstrapIfPresent()?.launch;
  if (
    invocation.kind !== 'entry' ||
    invocation.arg === '-' ||
    !api ||
    !isSabIpcSupported() ||
    !launch?.remoteFsRoot ||
    launch.kind === 'worker-thread'
  ) {
    return undefined;
  }
  const { entryPath } = buildChildExecutionPlan(cwd, undefined, invocation.arg);
  return inheritedResult(
    api.call('spawnSync', {
      cwd,
      env,
      entryPath,
      args: invocation.scriptArgs,
      execArgv: invocation.execArgv ?? [],
    }),
  );
}
