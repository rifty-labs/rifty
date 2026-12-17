/**
 * `spawnSync` / `execFileSync`: a command this machine lacks is decided
 * synchronously (the executor's lookup), so Node's result — `error` ENOENT,
 * `status`/`signal`/`output` null, `pid` 0 — or Node's throw is exact. A
 * command that exists needs a synchronous child (ADR-0595 §sync).
 */

import { NotImplementedError } from '@riftydev/io';
import { readKernelSyncApi } from '@riftydev/kernel';
import { groupHooks, kernelWorkers } from '../internal/group-hooks.ts';
import { buildChildExecutionPlan } from '../internal/node-entry-path.ts';
import {
  commandStartError,
  cwdStartFailure,
  lookupChildCommand,
} from './child_process-commands.ts';
import type { InheritedResult } from './child_process-kernel.ts';
import { normalizeSpawnCall } from './child_process-spawn-arguments.ts';
import {
  activeChildProcessContext,
  activeGuestCwd,
  snapshotChildEnvironment,
} from './child_process-worker.ts';
import { NODE_PROCESS_IDENTITY } from './process-identity.ts';

export interface SpawnSyncOptions {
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

export type SpawnSyncResult = StartFailure | InheritedResult;

/** A command this machine has; `argv` when it is `node`. */
export interface SyncCommand {
  readonly cwd: string;
  readonly env: Record<string, string>;
  readonly argv: readonly string[] | undefined;
}

function resolveCommand(
  file: string,
  args: string[],
  opts: SpawnSyncOptions,
): StartFailure | SyncCommand {
  const parent = activeChildProcessContext();
  const cwd = buildChildExecutionPlan(activeGuestCwd(), opts.cwd).cwd;
  // A `cwd` it cannot enter: Node's ENOENT / ENOTDIR result for the command.
  if (opts.cwd !== undefined) {
    const failure = cwdStartFailure(cwd);
    if (failure !== null) return startFailure(file, args, failure);
  }
  const env = snapshotChildEnvironment(opts.env, parent.env);
  let argv: readonly string[] | undefined;
  if (file === NODE_PROCESS_IDENTITY.execPath) argv = args;
  else {
    const found = lookupChildCommand(file, args, { cwd, env });
    if (found.kind === 'error') return startFailure(file, args, found.code);
    if (found.kind === 'node') argv = found.argv;
    if (found.kind === 'machine' && found.name === 'node') argv = args;
  }
  return { cwd, env, argv };
}

export function spawnSync(
  file: string,
  argsOrOptions?: unknown,
  options?: unknown,
): SpawnSyncResult {
  const call = normalizeSpawnCall(file, argsOrOptions, options as SpawnSyncOptions | undefined);
  const command = resolveCommand(call.file, call.args, call.options);
  if ('error' in command) return command;
  const workers = readKernelSyncApi() === null ? groupHooks.kernelWorkers : kernelWorkers();
  const child = workers?.spawnSync(command, call.options);
  if (child !== undefined) return child;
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
