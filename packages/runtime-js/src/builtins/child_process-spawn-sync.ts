/**
 * `spawnSync` / `execFileSync`: a command this machine lacks is decided
 * synchronously (the executor's lookup), so Node's result — `error` ENOENT,
 * `status`/`signal`/`output` null, `pid` 0 — or Node's throw is exact. A
 * command that exists needs a synchronous child (ADR-0595 §sync).
 */

import { NotImplementedError } from '@riftydev/io';
import { isSabIpcSupported, readKernelSyncApi } from '@riftydev/kernel';
import { assertGuestAlive } from '@riftydev/kernel/internal';
import { buildChildExecutionPlan } from '../internal/node-entry-path.ts';
import { classifyNodeInvocation } from '../node-cli-invocation.ts';
import {
  commandStartError,
  cwdStartFailure,
  lookupChildCommand,
} from './child_process-commands.ts';
import { normalizeSpawnCall } from './child_process-spawn-arguments.ts';
import {
  activeChildProcessContext,
  activeGuestCwd,
  snapshotChildEnvironment,
} from './child_process-worker.ts';
import { readNodeEntryBootstrapIfPresent } from './node-entry-runtime-config.ts';
import { NODE_PROCESS_IDENTITY } from './process-identity.ts';

interface SpawnSyncOptions {
  readonly cwd?: string;
  readonly env?: Record<string, string>;
  readonly shell?: boolean | string;
  readonly stdio?: unknown;
  readonly input?: unknown;
  readonly timeout?: number;
  readonly killSignal?: unknown;
  readonly detached?: boolean;
  readonly argv0?: string;
  readonly uid?: number;
  readonly gid?: number;
  readonly maxBuffer?: number;
}

interface StartFailure {
  readonly pid: number;
  readonly output: null;
  readonly stdout?: undefined;
  readonly stderr?: undefined;
  readonly status: null;
  readonly signal: null;
  readonly error: Error;
}

function startFailure(
  file: string,
  args: string[],
  code: 'ENOENT' | 'ENOTDIR' | 'EACCES',
): StartFailure {
  // Node's key order: `{ error, status, signal, output, pid, stdout, stderr }`.
  return {
    error: commandStartError('spawnSync', file, args, code),
    status: null,
    signal: null,
    output: null,
    pid: 0,
    stdout: undefined,
    stderr: undefined,
  };
}

interface InheritedResult {
  readonly status: number | null;
  readonly signal: string | null;
  readonly output: [null, null, null];
  readonly pid: number;
  readonly stdout: null;
  readonly stderr: null;
}
export type SpawnSyncResult = StartFailure | InheritedResult;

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

function resolveCommand(file: string, args: string[], opts: SpawnSyncOptions) {
  assertGuestAlive();
  const parent = activeChildProcessContext();
  const cwd = buildChildExecutionPlan(activeGuestCwd(), opts.cwd).cwd;
  // A `cwd` it cannot enter: Node's ENOENT / ENOTDIR result for the command.
  if (opts.cwd !== undefined) {
    const failure = cwdStartFailure(cwd);
    if (failure !== null) return startFailure(file, args, failure);
  }
  const env = snapshotChildEnvironment(opts.env, parent.env);
  let argv: readonly string[] | undefined;
  if (file === NODE_PROCESS_IDENTITY.execPath) return { cwd, env, argv: args };
  const found = lookupChildCommand(file, args, { cwd, env });
  if (found.kind === 'error') return startFailure(file, args, found.code);
  if (found.kind === 'node') return { cwd: found.cwd, env, argv: found.argv };
  if (found.kind === 'machine' && found.name === 'node') argv = args;
  return { cwd, env, argv };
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

export function spawnSync(
  file: string,
  argsOrOptions?: unknown,
  options?: unknown,
): SpawnSyncResult {
  const call = normalizeSpawnCall(file, argsOrOptions, options as SpawnSyncOptions | undefined);
  const command = resolveCommand(call.file, call.args, call.options);
  if ('error' in command) return command;
  const { cwd, env, argv } = command;
  if (argv && supportsInheritance(call.options)) {
    const invocation = classifyNodeInvocation(argv);
    const api = readKernelSyncApi();
    const launch = readNodeEntryBootstrapIfPresent()?.launch;
    if (
      invocation.kind === 'entry' &&
      api &&
      isSabIpcSupported() &&
      launch?.remoteFsRoot &&
      launch.kind !== 'worker-thread'
    ) {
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
  }
  throw new NotImplementedError(
    'child_process.spawnSync',
    'supports COI Node programs with inherited stdio; use async spawn for other forms',
  );
}

export function execFileSync(file: string, argsOrOptions?: unknown, options?: unknown): never {
  const call = normalizeSpawnCall(file, argsOrOptions, options as SpawnSyncOptions | undefined);
  const result = resolveCommand(call.file, call.args, call.options);
  // Node: the start error carries the whole result (`checkExecSyncError`).
  if ('error' in result) throw Object.assign(result.error, result);
  throw new NotImplementedError('child_process.execFileSync', 'use async execFile');
}
