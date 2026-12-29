/**
 * `spawnSync`, `execFileSync`, `execSync` as Node 24.16.0's `lib/child_process.js` layers them:
 * one spawn, through `process.binding('spawn_sync')`, the exec forms check its result. The realm that answers this blocked process's ring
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
import { invalidArgType, invalidArgTypeMessage } from '../internal/node-received.ts';
import { giveSpawnMethod, spawnSyncBinding } from '../internal/spawn-methods.ts';
import { FS_RPC_CHUNK } from '../ipc/fs-rpc-protocol.ts';
import {
  SYNC_CHILD,
  type SyncChildEnd,
  type SyncChildOutput,
  type SyncChildRequest,
  decodeSyncChildFrame,
} from '../ipc/sync-child-frame.ts';
import {
  commandErrno,
  commandErrorCode,
  commandStartError,
  cwdStartFailure,
  endedCommand,
  lookupChildCommand,
} from './child_process-commands.ts';
import { normalizeExecFileArguments } from './child_process-exec-file-args.ts';
import { accountStartFailure, validateChildString } from './child_process-options.ts';
import { normalizeSpawnCall } from './child_process-spawn-arguments.ts';
import {
  type ProcessSpawnOptions,
  environmentOf,
  spawnOptions,
} from './child_process-spawn-options.ts';
import {
  type SpawnStdio,
  type WorkerStdioPlan,
  activeChildProcessContext,
  activeGuestCwd,
  activeProcessStdio,
  childTerminalOf,
  resolveWorkerStdio,
} from './child_process-worker.ts';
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

type FailureCode = NonNullable<SyncChildEnd['error']> | 'ENOTDIR' | 'EPERM' | 'EINVAL';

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

/** Node's `sanitizeKillSignal`: a name in any case or a number, one the kernel delivers. */
function killSignalNumber(signal: unknown): number | undefined {
  if (signal == null) return undefined;
  if (typeof signal !== 'string' && typeof signal !== 'number') {
    throw invalidArgType('"options.killSignal" property', 'one of type string or number', signal);
  }
  const name = typeof signal === 'number' ? signalName(signal) : signal.toUpperCase();
  if (!isSignalName(name)) throw unknownSignal(signal);
  deliverableSignal(SIGNALS[name], 'child_process.spawnSync.killSignal');
  return SIGNALS[name];
}

/** An fd of the child as Node's binding takes it. */
interface SyncStdio {
  readonly type: string;
  readonly readable?: boolean;
  readonly writable?: boolean;
  readonly fd?: number;
  readonly input?: unknown;
}

/** What the program gave for an entry, and how it is shown: a stream has no fd to show. */
const givenStdio = new WeakMap<object, { readonly given: unknown; readonly shown: SyncStdio }>();

/** Node's `getValidStdio(stdio, true)`. */
function syncStdio(stdio: unknown): SyncStdio[] {
  if (Array.isArray(stdio) && stdio.includes('ipc')) {
    throw Object.assign(new Error('IPC cannot be used with synchronous forks'), {
      code: 'ERR_IPC_SYNC_FORK',
    });
  }
  const given = stdio || 'pipe';
  stdioPlan(given);
  const entries: unknown[] = Array.isArray(given) ? given.slice() : [given, given, given];
  while (entries.length < 3) entries.push(undefined);
  const all: SyncStdio[] = [];
  // Node skips a hole, and the entries behind it move up.
  entries.forEach((entry, fd) => {
    const named = entry ?? (fd < 3 ? 'pipe' : 'ignore');
    const own = typeof named === 'number' ? named : (named as { fd?: unknown }).fd;
    const shown: SyncStdio =
      named === 'ignore'
        ? { type: 'ignore' }
        : named === 'inherit'
          ? { type: 'inherit', fd }
          : typeof own === 'number'
            ? { type: 'fd', fd: own }
            : typeof named === 'string'
              ? { type: named, readable: fd === 0, writable: fd !== 0 }
              : { type: 'wrap' };
    givenStdio.set(shown, { given: named, shown: { ...shown } });
    all.push(shown);
  });
  return all;
}

/** The binding's entries as `spawn` takes them; one the program made or changed is read by its type. */
const spawnStdio = (stdio: readonly SyncStdio[]): unknown[] =>
  stdio.map((entry) => {
    const { type, fd } = entry;
    const { given, shown } = givenStdio.get(entry) ?? {};
    if (shown?.type === type && shown.fd === fd) return given;
    return type === 'inherit' || type === 'fd' ? fd : type;
  });

/** The stdio plan of `spawn`; a number names this process's own fd. */
function stdioPlan(stdio: unknown): WorkerStdioPlan {
  const plan = resolveWorkerStdio(stdio as SpawnStdio, activeProcessStdio(), false);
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

interface SyncSpawnOptions extends ProcessSpawnOptions {
  readonly timeout?: number | null;
  readonly maxBuffer?: number | null;
  readonly killSignal?: number;
  readonly stdio: SyncStdio[];
  readonly uid?: unknown;
  readonly gid?: unknown;
}

/** What the binding answers: `error` an errno, `output` by fd, a pipe's bytes. */
interface SyncSpawnResult {
  error?: number;
  status: number | null;
  signal: string | null;
  output: Output[] | null;
  pid: number;
}

/** The method a program called, for its refusal without a ring to wait on. */
const features = new WeakMap<object, string>();

/** Node's binding: it reads these options alone, as a program that replaced it may have changed them. */
function bindingSpawn(options: SyncSpawnOptions): SyncSpawnResult {
  const feature = features.get(options) ?? 'spawnSync';
  const { file, cwd: named, timeout, maxBuffer, stdio } = options;
  const plan = stdioPlan(spawnStdio(stdio));
  const given = stdio[0]?.input as ArrayBufferView | undefined;
  const input = given ? new Uint8Array(given.buffer, given.byteOffset, given.byteLength) : null;

  const failed = (error: FailureCode): SyncSpawnResult => ({
    error: commandErrno(error),
    status: null,
    signal: null,
    output: null,
    pid: 0,
  });
  if (named === '') return failed('ENOENT');
  const cwd = buildChildExecutionPlan(activeGuestCwd(), named).cwd;
  // Only a `cwd` it names is checked, as `spawn`'s.
  const unreachable = named === undefined ? null : cwdStartFailure(cwd);
  if (unreachable !== null) return failed(unreachable);
  const refused = accountStartFailure(options);
  if (refused !== null) return failed(refused);
  const env = environmentOf(options.envPairs) ?? { ...activeChildProcessContext().env };
  // A number is its text in the child's argv; `spawnargs` keeps what was given.
  const argv = Array.from((options.args ?? []).slice(1), (arg) => `${arg}`);

  // Without the kernel Worker URL this child's sync API runs over the Service Worker.
  const api = isSabIpcSupported() && getKernelWorkerUrl() !== null ? readKernelSyncApi() : null;
  if (api === null) {
    const found = lookupChildCommand(file, argv, { cwd, env });
    if (found.kind === 'error') return failed(found.code);
    const miss = found.kind === 'program' ? found.miss?.() : undefined;
    if (miss) {
      const said = Buffer.from(miss.stderr);
      plan.stderr?.write(said);
      const piped = [null, Buffer.alloc(0), said];
      return {
        status: miss.code,
        signal: null,
        output: Array.from({ length: plan.slots }, (_, fd) =>
          plan.expose[fd] ? (piped[fd] ?? null) : null,
        ),
        pid: endedCommand([file, ...argv].join(' '), miss.code, cwd, activeChildProcessContext()),
      };
    }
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
    timeout: timeout ?? 0,
    maxBuffer: maxBuffer === Number.POSITIVE_INFINITY ? 0 : (maxBuffer ?? 0),
    killSignal: signalName(options.killSignal || SIGNALS.SIGTERM) as string,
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
    const { error, status, signal, pid } = end;
    return {
      ...(error === undefined ? {} : { error: commandErrno(error) }),
      status,
      signal,
      output:
        pid === 0
          ? null
          : Array.from({ length: plan.slots }, (_, fd) =>
              plan.expose[fd] && fd !== 0 ? unpooledConcat(collected[fd] as Uint8Array[]) : null,
            ),
      pid,
    };
  }
}
giveSpawnMethod(spawnSyncBinding, {
  spawn(...[options]: [SyncSpawnOptions]): SyncSpawnResult {
    return bindingSpawn(options);
  },
});

/** `feature`: the method a program called. */
function spawnSyncAs(
  feature: string,
  given: string,
  givenArgs: unknown,
  givenOptions: SpawnSyncOptions | undefined,
): SpawnSyncResult {
  const call = normalizeSpawnCall(given, givenArgs, givenOptions, true);
  assertGuestAlive();
  // Backlog runtime-js/child-process-spawn-argv0.
  if (call.options.argv0 != null) throw new NotImplementedError(`child_process.${feature}.argv0`);
  const { env } = activeChildProcessContext();
  const options = {
    maxBuffer: MAX_BUFFER,
    ...spawnOptions(call.file, call.args, call.options, env),
  } as unknown as ProcessSpawnOptions & {
    stdio: SyncStdio[];
    killSignal?: number | undefined;
    input?: unknown;
    encoding?: string | null;
  };
  // From the copy: an accessor of the program's is asked once.
  const { input, encoding } = options;
  validateLimits(options.timeout, options.maxBuffer);
  options.killSignal = killSignalNumber(options.killSignal);
  options.stdio = syncStdio(options.stdio);
  const bytes = inputBytes(input, encoding);
  if (bytes) options.stdio[0] = { ...(options.stdio[0] as SyncStdio), input: bytes };
  features.set(options, feature);

  const { error, ...result } = spawnSyncBinding.spawn(options) as SyncSpawnResult;
  const { output } = result;
  const { encoding: read } = options;
  if (output && read && read !== 'buffer') {
    for (const [fd, piped] of output.entries())
      if (piped) output[fd] = piped.toString(read as BufferEncoding);
  }
  const { file, args = [] } = options;
  // Node's result, keys in its order.
  return {
    ...(error
      ? { error: commandStartError('spawnSync', file, args.slice(1), commandErrorCode(error)) }
      : {}),
    ...result,
    stdout: output?.[1],
    stderr: output?.[2],
  };
}

export function spawnSync(file: string, args?: unknown, options?: unknown): SpawnSyncResult {
  return spawnSyncAs('spawnSync', file, args, options as SpawnSyncOptions | undefined);
}

/** Node's exec forms: a pipe's stderr reaches this process's when `stdio` was not named. */
function checked(
  result: SpawnSyncResult,
  options: SpawnSyncOptions,
  command: () => string,
): Output {
  if (!options.stdio && result.stderr) {
    (publicNodeProcess() as { stderr: { write(chunk: unknown): unknown } }).stderr.write(
      result.stderr,
    );
  }
  if (result.error) throw Object.assign(result.error, result);
  if (result.status !== 0) {
    const said = result.stderr?.length ? `\n${result.stderr.toString()}` : '';
    throw Object.assign(new Error(`Command failed: ${command()}${said}`), result);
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
  return checked(result, given, () => [file, ...call.args].join(' '));
}

export function execSync(
  command: string,
  options?: (SpawnSyncOptions & { readonly encoding?: 'buffer' | null }) | null,
): Buffer;
export function execSync(command: string, options?: SpawnSyncOptions | null): Buffer | string;
export function execSync(command: string, options?: SpawnSyncOptions | null): Output {
  validateChildString(command, 'command');
  const given = { ...options };
  const shell = typeof given.shell === 'string' ? given.shell : true;
  const result = spawnSyncAs('execSync', command, [], { ...given, shell });
  return checked(result, given, () => command);
}
