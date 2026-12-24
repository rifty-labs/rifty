/**
 * `spawnSync`, `execFileSync`, `execSync` as Node 24.16.0's `lib/child_process.js` layers them:
 * one spawn, the exec forms check its result. The realm that answers this blocked process's ring
 * starts the child and sends its output, then its end (ADR-0595 §6).
 */

import {
  Buffer,
  NotImplementedError,
  SIGNALS,
  isSignalName,
  signalName,
  unpooledConcat,
} from '@riftydev/io';
import { getKernelWorkerUrl, isSabIpcSupported, readKernelSyncApi } from '@riftydev/kernel';
import { assertGuestAlive } from '@riftydev/kernel/internal';
import { buildChildExecutionPlan } from '../internal/node-entry-path.ts';
import {
  invalidArgType,
  invalidArgTypeMessage,
  invalidArgValue,
} from '../internal/node-received.ts';
import { FS_RPC_CHUNK } from '../ipc/fs-rpc-protocol.ts';
import {
  SYNC_CHILD,
  type SyncChildEnd,
  type SyncChildOutput,
  type SyncChildRequest,
  decodeSyncChildFrame,
} from '../ipc/sync-child-frame.ts';
import {
  commandStartError,
  cwdStartFailure,
  lookupChildCommand,
} from './child_process-commands.ts';
import { normalizeExecFileArguments } from './child_process-exec-file-args.ts';
import { normalizeSpawnCall } from './child_process-spawn-arguments.ts';
import {
  type SpawnStdio,
  type WorkerStdioPlan,
  activeChildProcessContext,
  activeGuestCwd,
  activeProcessStdio,
  childTerminalOf,
  resolveWorkerStdio,
  snapshotChildEnvironment,
} from './child_process-worker.ts';
import { validatedPath } from './fs-arguments.ts';
import { deliverableSignal, unknownSignal } from './process-kill.ts';
import { publicNodeProcess } from './process-public.ts';
import { inheritedStdin } from './process-stdin-inherit.ts';

const MAX_BUFFER = 1024 * 1024;

export interface SpawnSyncOptions {
  readonly cwd?: string | URL | Uint8Array;
  readonly env?: Record<string, string>;
  readonly shell?: boolean | string;
  readonly stdio?: unknown;
  readonly input?: unknown;
  readonly encoding?: string | null;
  readonly timeout?: unknown;
  readonly maxBuffer?: unknown;
  readonly killSignal?: unknown;
  readonly argv0?: unknown;
  readonly uid?: unknown;
  readonly gid?: unknown;
}

type Output = string | Buffer | null;

export interface SpawnSyncResult {
  error?: Error;
  status: number | null;
  signal: string | null;
  output: Output[] | null;
  pid: number;
  stdout: Output | undefined;
  stderr: Output | undefined;
}

type FailureCode = NonNullable<SyncChildEnd['error']> | 'ENOTDIR';

function validateFile(file: unknown, name: string): asserts file is string {
  if (typeof file !== 'string') throw invalidArgType(`"${name}" argument`, 'of type string', file);
  if (file.length === 0) throw invalidArgValue('file', file, 'cannot be empty');
  if (file.includes('\0')) throw invalidArgValue(name, file, 'must be a string without null bytes');
}

/** Node prints any value of a wrong type here, a string quoted. */
function outOfRange(name: string, expected: string, value: unknown): RangeError {
  const shown = typeof value === 'string' ? `'${value}'` : String(value);
  return Object.assign(
    new RangeError(
      `The value of "${name}" is out of range. It must be ${expected}. Received ${shown}`,
    ),
    { code: 'ERR_OUT_OF_RANGE' },
  );
}

function validateLimits(timeout: unknown, maxBuffer: unknown): void {
  if (timeout != null && !(Number.isInteger(timeout) && (timeout as number) >= 0))
    throw outOfRange('timeout', 'an unsigned integer', timeout);
  if (maxBuffer != null && !(typeof maxBuffer === 'number' && maxBuffer >= 0))
    throw outOfRange('options.maxBuffer', 'a positive number', maxBuffer);
}

/** Node's `sanitizeKillSignal`: a name in any case or a number, as the kernel delivers it. */
function killSignalName(signal: unknown): string {
  if (signal == null) return 'SIGTERM';
  if (typeof signal !== 'string' && typeof signal !== 'number') {
    throw invalidArgType('"options.killSignal" property', 'one of type string or number', signal);
  }
  const name = typeof signal === 'number' ? signalName(signal) : signal.toUpperCase();
  if (!isSignalName(name)) throw unknownSignal(signal);
  return deliverableSignal(SIGNALS[name], 'child_process.spawnSync.killSignal');
}

/** The stdio plan of `spawn`; a number names this process's own fd. */
function stdioPlan(stdio: unknown): WorkerStdioPlan {
  const own = activeProcessStdio();
  let entries = stdio;
  if (Array.isArray(stdio)) {
    if (stdio.includes('ipc')) {
      throw Object.assign(new Error('IPC cannot be used with synchronous forks'), {
        code: 'ERR_IPC_SYNC_FORK',
      });
    }
    entries = stdio.map((entry: unknown, fd) => {
      if (entry === 0 && fd === 0) return 'inherit';
      return fd > 0 && entry === 1 ? own.stdout : fd > 0 && entry === 2 ? own.stderr : entry;
    });
  }
  const plan = resolveWorkerStdio((entries || 'pipe') as SpawnStdio, own, false, false);
  if (plan.stdin && !inheritedStdin(plan.stdin)) {
    throw new NotImplementedError(
      'child_process.spawnSync.stdio',
      'fd 0 of a synchronous child is a pipe (`input`), ignored or this process’s own fd 0',
    );
  }
  return plan;
}

function inputBytes(input: unknown, encoding: string | null | undefined): Uint8Array | null {
  if (!input) return null;
  if (typeof input === 'string') return Buffer.from(input, encoding as BufferEncoding);
  if (ArrayBuffer.isView(input))
    return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  throw Object.assign(
    new TypeError(
      invalidArgTypeMessage(
        'options.stdio[0]',
        ['Buffer', 'TypedArray', 'DataView', 'string'],
        input,
      ),
    ),
    { code: 'ERR_INVALID_ARG_TYPE' },
  );
}

/** Node's result, keys in its order. */
function resultOf(
  file: string,
  args: readonly string[],
  end: Omit<SyncChildEnd, 'error'> & { readonly error?: FailureCode },
  output: Output[] | null,
): SpawnSyncResult {
  const { error, status, signal, pid } = end;
  return {
    ...(error === undefined ? {} : { error: commandStartError('spawnSync', file, args, error) }),
    status,
    signal,
    output,
    pid,
    stdout: output?.[1],
    stderr: output?.[2],
  };
}

/** `feature`: the method a program called, for its refusal without a ring to wait on. */
function runSync(
  feature: string,
  file: string,
  args: readonly string[],
  options: SpawnSyncOptions,
): SpawnSyncResult {
  assertGuestAlive();
  for (const name of ['argv0', 'uid', 'gid'] as const) {
    if (options[name] != null) throw new NotImplementedError(`child_process.${feature}.${name}`);
  }
  const { timeout, encoding } = options;
  const named = options.cwd == null ? undefined : validatedPath(options.cwd, 'options.cwd');
  const maxBuffer = 'maxBuffer' in options ? options.maxBuffer : MAX_BUFFER;
  validateLimits(timeout, maxBuffer);
  const killSignal = killSignalName(options.killSignal);
  const plan = stdioPlan(options.stdio);
  const input = inputBytes(options.input, encoding);

  const failed = (error: FailureCode): SpawnSyncResult =>
    resultOf(file, args, { pid: 0, status: null, signal: null, error }, null);
  if (named === '') return failed('ENOENT');
  const cwd = buildChildExecutionPlan(activeGuestCwd(), named).cwd;
  // Only a `cwd` it names is checked, as `spawn`'s.
  const unreachable = named === undefined ? null : cwdStartFailure(cwd);
  if (unreachable !== null) return failed(unreachable);
  const env = snapshotChildEnvironment(options.env, activeChildProcessContext().env);
  // A number is its text in the child's argv; `spawnargs` keeps what was given.
  const argv = Array.from(args, (arg) => `${arg}`);

  // Without the kernel Worker URL this child's sync API runs over the Service Worker.
  const api = isSabIpcSupported() && getKernelWorkerUrl() !== null ? readKernelSyncApi() : null;
  if (api === null) {
    const found = lookupChildCommand(file, argv, { cwd, env });
    if (found.kind === 'error') return failed(found.code);
    throw new NotImplementedError(
      `child_process.${feature}`,
      'a program blocks on its child in a cross-origin isolated kernel Worker only; use the async form',
    );
  }

  const targets = [undefined, plan.stdout, plan.stderr] as const;
  const collected: Uint8Array[][] = [[], [], []];
  const mode = (fd: 1 | 2): SyncChildOutput =>
    plan.expose[fd] ? 'pipe' : targets[fd] ? 'live' : 'ignore';
  const terminal = childTerminalOf(plan)?.bootstrap;
  let inputParts = 0;
  if (plan.expose[0] && input !== null) {
    for (let at = 0; at < input.length; at += FS_RPC_CHUNK) {
      api.callBinary(SYNC_CHILD, input.subarray(at, at + FS_RPC_CHUNK));
      inputParts += 1;
    }
  }
  let request: SyncChildRequest | null = {
    file,
    args: argv,
    cwd,
    env,
    stdin: plan.expose[0] ? 'input' : plan.stdin ? 'inherit' : 'ignore',
    inputParts,
    output: [mode(1), mode(2)],
    // No owner applies the mode of a terminal this process blocks on.
    ...(terminal === undefined
      ? {}
      : { terminal: terminal.stdinIsTTY ? { ...terminal, rawModeRefused: true } : terminal }),
    timeout: (timeout as number | null | undefined) ?? 0,
    maxBuffer: maxBuffer === Number.POSITIVE_INFINITY ? 0 : ((maxBuffer as number | null) ?? 0),
    killSignal,
  };
  for (;;) {
    const { chunks, end } = decodeSyncChildFrame(api.call(SYNC_CHILD, request));
    request = null;
    for (const { fd, bytes } of chunks) {
      const target = targets[fd];
      if (target) target.write(bytes);
      else collected[fd]?.push(bytes);
    }
    if (end === undefined) continue;
    if (end.pid === 0) return resultOf(file, args, end, null);
    const output = plan.expose.map((piped, fd): Output => {
      if (!piped || fd === 0) return null;
      const bytes = unpooledConcat(collected[fd] as Uint8Array[]);
      return encoding && encoding !== 'buffer' ? bytes.toString(encoding as BufferEncoding) : bytes;
    });
    return resultOf(file, args, end, output);
  }
}

function spawnSyncAs(
  feature: string,
  file: string,
  args: unknown,
  options: SpawnSyncOptions | undefined,
): SpawnSyncResult {
  validateFile(file, 'file');
  const call = normalizeSpawnCall(file, args, options);
  return runSync(feature, call.file, call.args, call.options);
}

export function spawnSync(file: string, args?: unknown, options?: unknown): SpawnSyncResult {
  return spawnSyncAs('spawnSync', file, args, options as SpawnSyncOptions | undefined);
}

/** Node's exec forms: a pipe's stderr reaches this process's when `stdio` was not named. */
function checked(result: SpawnSyncResult, options: SpawnSyncOptions, command: string): Output {
  if (!options.stdio && result.stderr) {
    (publicNodeProcess() as { stderr: { write(chunk: unknown): unknown } }).stderr.write(
      result.stderr,
    );
  }
  if (result.error) throw Object.assign(result.error, result);
  if (result.status !== 0) {
    const said = result.stderr?.length ? `\n${result.stderr.toString()}` : '';
    throw Object.assign(new Error(`Command failed: ${command}${said}`), result);
  }
  return result.stdout as Output;
}

export function execFileSync(file: string, argsOrOptions?: unknown, options?: unknown): Output {
  const call = normalizeExecFileArguments(
    argsOrOptions as string[],
    options as Record<string, never>,
    undefined,
  );
  const given = call.options as SpawnSyncOptions;
  const result = spawnSyncAs('execFileSync', file, call.args, given);
  return checked(result, given, [file, ...call.args].join(' '));
}

export function execSync(
  command: string,
  options?: (SpawnSyncOptions & { readonly encoding?: 'buffer' | null }) | null,
): Buffer;
export function execSync(command: string, options?: SpawnSyncOptions | null): Buffer | string;
export function execSync(command: string, options?: SpawnSyncOptions | null): Output {
  if (typeof command !== 'string')
    throw invalidArgType('"command" argument', 'of type string', command);
  const given = { ...options };
  const shell = typeof given.shell === 'string' ? given.shell : true;
  const result = spawnSyncAs('execSync', command, [], { ...given, shell });
  return checked(result, given, command);
}
