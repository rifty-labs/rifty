/** Validated Worker launch and stdio plan shared by child_process adapters. */

import { NotImplementedError, type Readable, type Writable } from '@riftydev/io';
import { type ProcessHandle, type SpawnWorkerSpec, globalProcessManager } from '@riftydev/kernel';
import { buildChildExecutionPlan } from '../internal/node-entry-path.ts';
import type { NodeIpcSerialization } from '../internal/node-ipc-serialization.ts';
import { compileNodeStartupOptions } from '../internal/node-startup-options.ts';
import type { ChildTerminal } from './child_process-terminal.ts';
import {
  type NodeEntryTerminalBootstrap,
  buildConfiguredNodeEntryWorkerEntry,
  nodeChildSpawnOptions,
  readNodeEntryBootstrapIfPresent,
} from './node-entry-runtime-config.ts';
import {
  readActiveNodeProcessBootstrap,
  readNodeProcessBootstrapIdentity,
} from './process-bootstrap-identity.ts';
import { NODE_PROCESS_IDENTITY } from './process-identity.ts';
import { publicNodeProcess } from './process-public.ts';
import { ownForwardedStdin, stdinInheritHook } from './process-stdin-inherit.ts';
import { refuseRawMode } from './process-stdin-reader.ts';
import { type OutputFdSource, PROCESS_FDS, type ProcessFdSources } from './stdio-fd-source.ts';
import { TTY_FDS, TTY_MODE, type TtyModePost } from './tty-classes.ts';

type Listener = (...args: unknown[]) => void;

export interface ReadableSource {
  on(event: string | symbol, listener: Listener): unknown;
  off?(event: string | symbol, listener: Listener): unknown;
  removeListener?(event: string | symbol, listener: Listener): unknown;
}

export interface WritableTarget {
  readonly isFile?: boolean;
  write(chunk: unknown): unknown;
  end?(): unknown;
}

export type SpawnStdioEntry = string | number | ReadableSource | WritableTarget | null | undefined;
export type SpawnStdio = string | readonly SpawnStdioEntry[];

export interface ParentStdio {
  readonly stdin?: ReadableSource;
  readonly stdout?: WritableTarget;
  readonly stderr?: WritableTarget;
}

export interface WorkerStdioPlan {
  readonly ipc: boolean;
  readonly expose: readonly [boolean, boolean, boolean];
  readonly slots: number;
  readonly stdin?: ReadableSource;
  readonly stdout?: WritableTarget;
  readonly stderr?: WritableTarget;
}

interface ActiveProcess {
  readonly execArgv?: unknown;
  readonly pid?: unknown;
  readonly argv?: unknown;
  readonly cwd?: unknown;
  readonly env?: unknown;
  readonly stdin?: unknown;
  readonly stdout?: unknown;
  readonly stderr?: unknown;
}

export interface ActiveChildProcessContext {
  readonly pid: number;
  readonly federated: boolean;
  readonly cwd: string;
  readonly env: Record<string, string>;
  readonly entryPath?: string;
}

function activeProcess(): ActiveProcess | undefined {
  const active = readActiveNodeProcessBootstrap()?.process;
  if (active !== undefined) return active as ActiveProcess;
  const value = (globalThis as { process?: unknown }).process;
  return typeof value === 'object' && value !== null ? (value as ActiveProcess) : undefined;
}

function readable(value: unknown): ReadableSource | undefined {
  if ((typeof value !== 'object' || value === null) && typeof value !== 'function')
    return undefined;
  return typeof (value as { on?: unknown }).on === 'function'
    ? (value as ReadableSource)
    : undefined;
}

function writable(value: unknown): WritableTarget | undefined {
  if ((typeof value !== 'object' || value === null) && typeof value !== 'function')
    return undefined;
  return typeof (value as { write?: unknown }).write === 'function'
    ? (value as WritableTarget)
    : undefined;
}

function stringEnv(value: unknown): Record<string, string> {
  if (typeof value !== 'object' || value === null) return {};
  const result: Record<string, string> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (typeof entry === 'string') result[key] = entry;
  }
  return result;
}

/** A host program's pid while it starts its own `node` child (child_process-commands.ts). */
let spawnParentPid: number | null = null;
/** That host program's terminal for this child: its stdio, not this process's, is the child's. */
let spawnParentTerminal: ChildTerminal | undefined;

/** Run `start` with `pid` (on `terminal`, if any) as the parent of the children it spawns. */
export function withChildParent<T>(pid: number, start: () => T, terminal?: ChildTerminal): T {
  const previous = [spawnParentPid, spawnParentTerminal] as const;
  spawnParentPid = pid;
  spawnParentTerminal = terminal;
  try {
    return start();
  } finally {
    [spawnParentPid, spawnParentTerminal] = previous;
  }
}

/**
 * The cwd the guest sees. A host that keeps its own `globalThis.process` (the parity
 * harness) holds the guest's cwd in the runtime's process, not in that one.
 */
export function activeGuestCwd(): string {
  const owner = (readActiveNodeProcessBootstrap()?.process ?? publicNodeProcess()) as ActiveProcess;
  const cwd = typeof owner.cwd === 'function' ? owner.cwd.call(owner) : undefined;
  return typeof cwd === 'string' ? cwd : '/workspace';
}

export function activeChildProcessContext(): ActiveChildProcessContext {
  const process = activeProcess();
  const active = readActiveNodeProcessBootstrap();
  const identity =
    active?.identity ?? (process === undefined ? null : readNodeProcessBootstrapIdentity(process));
  const cwd = typeof process?.cwd === 'function' ? process.cwd.call(process) : '/workspace';
  return {
    pid: spawnParentPid ?? identity?.pid ?? (typeof process?.pid === 'number' ? process.pid : 1),
    federated: active?.federated ?? false,
    cwd: typeof cwd === 'string' ? cwd : '/workspace',
    env: stringEnv(process?.env),
    ...(Array.isArray(process?.argv) && typeof process.argv[1] === 'string'
      ? { entryPath: process.argv[1] }
      : {}),
  };
}

/**
 * Node's env pairs, taken once per spawn before guest code runs again: `options.env ||
 * process.env`, each value as `${value}`, an `undefined` one left out.
 */
export function snapshotChildEnvironment(
  supplied: Readonly<Record<string, unknown>> | null | undefined,
  inherited: Record<string, string>,
): Record<string, string> {
  const pairs: [string, string][] = [];
  const env: Readonly<Record<string, unknown>> = supplied || inherited;
  // `for…in`: an inherited enumerable key is an entry too (Node's own loop).
  for (const key in env) {
    const value = env[key];
    if (value !== undefined) pairs.push([key, `${value as string}`]);
  }
  // Own data properties: a `__proto__` key is an entry, never the prototype setter.
  return Object.fromEntries(pairs);
}

/** This process's own fd 1/2 behind an inherited target: Node shares the fd itself. */
const OWN_FD = new WeakMap<object, 1 | 2>();

export function activeProcessStdio(): ParentStdio {
  const process = activeProcess();
  const sources = (process as { [PROCESS_FDS]?: ProcessFdSources } | undefined)?.[PROCESS_FDS];
  const rawOutput = (source: OutputFdSource, fd: 1 | 2): WritableTarget => {
    const target: WritableTarget = {
      isFile: source.isFile,
      write(chunk) {
        if (typeof chunk !== 'string' && !(chunk instanceof Uint8Array))
          throw new TypeError('stdio chunk must be bytes or string');
        source.write(typeof chunk === 'string' ? new TextEncoder().encode(chunk) : chunk);
      },
    };
    OWN_FD.set(target, fd);
    return target;
  };
  return {
    get stdin() {
      return readable(process?.stdin);
    },
    get stdout() {
      return sources?.stdout ? rawOutput(sources.stdout, 1) : writable(process?.stdout);
    },
    get stderr() {
      return sources?.stderr ? rawOutput(sources.stderr, 2) : writable(process?.stderr);
    },
  };
}

type TtyProcess = ActiveProcess & { readonly [TTY_FDS]?: readonly boolean[] };
interface TtyWriteStream {
  readonly columns?: unknown;
  readonly rows?: unknown;
  on?(event: 'resize', listener: () => void): unknown;
  off?(event: 'resize', listener: () => void): unknown;
}

/**
 * The terminal a Worker child takes from `plan` (ADR-0619): an fd is the terminal when
 * it is this process's own terminal fd, as Node's inherited fd; `undefined` when none is
 * and stdout is no file.
 */
export function childTerminalOf(plan: WorkerStdioPlan): ChildTerminal | undefined {
  if (spawnParentPid !== null) return spawnParentTerminal;
  const process = activeProcess() as TtyProcess | undefined;
  const fds = process?.[TTY_FDS] ?? [];
  const fdOf = (target: WritableTarget | undefined): number | undefined => {
    if (target === undefined) return undefined;
    if (target === process?.stdout) return 1;
    if (target === process?.stderr) return 2;
    return OWN_FD.get(target);
  };
  const stdinIsTTY = plan.stdin !== undefined && plan.stdin === process?.stdin && fds[0] === true;
  const stdoutFd = fdOf(plan.stdout);
  const stderrFd = fdOf(plan.stderr);
  const stdoutIsTTY = stdoutFd !== undefined && fds[stdoutFd] === true;
  const stderrIsTTY = stderrFd !== undefined && fds[stderrFd] === true;
  const stdoutIsFile = plan.stdout?.isFile === true;
  if (!stdinIsTTY && !stdoutIsTTY && !stderrIsTTY && !stdoutIsFile) return undefined;
  const screen = (fds[1] ? process?.stdout : fds[2] ? process?.stderr : undefined) as
    | TtyWriteStream
    | undefined;
  const size = (key: 'columns' | 'rows', fallback: number): number => {
    const value = screen?.[key];
    return typeof value === 'number' && value > 0 ? value : fallback;
  };
  const mode = stdinIsTTY
    ? (process?.stdin as { [TTY_MODE]?: TtyModePost } | undefined)?.[TTY_MODE]
    : undefined;
  const rawModeRefused = mode === refuseRawMode;
  const post = rawModeRefused ? undefined : mode;
  return {
    bootstrap: {
      stdinIsTTY,
      stdoutIsTTY,
      ...(stdoutIsFile ? { stdoutIsFile } : {}),
      stderrIsTTY,
      cols: size('columns', 80),
      rows: size('rows', 24),
      ...(rawModeRefused ? { rawModeRefused } : {}),
    },
    ...(post ? { post } : {}),
    ...((stdoutIsTTY || stderrIsTTY) && screen?.on && screen.off
      ? {
          onResize(listener: (cols: number, rows: number) => void) {
            const resized = (): void => listener(size('columns', 80), size('rows', 24));
            screen.on?.('resize', resized);
            return () => void screen.off?.('resize', resized);
          },
        }
      : {}),
  };
}

function invalidStdio(value: unknown, detail = ''): never {
  const error = new TypeError(
    `The argument 'stdio' is invalid${detail === '' ? '' : ` (${detail})`}. Received ${String(value)}`,
  );
  throw Object.assign(error, { code: 'ERR_INVALID_ARG_VALUE' });
}

function unsupportedStdio(value: unknown, fd?: number): never {
  throw new NotImplementedError(
    'child_process.spawn.stdio',
    `stdio mode ${String(value)}${fd === undefined ? '' : ` at fd ${fd}`} is valid in Node but is not wired`,
  );
}

function inheritedReadable(value: ReadableSource | undefined, fd: number): ReadableSource {
  if (value) return value;
  throw new NotImplementedError(
    'child_process.spawn.stdio.inherit',
    `cannot inherit fd ${fd}: current process has no readable stdin`,
  );
}

function inheritedWritable(value: WritableTarget | undefined, fd: number): WritableTarget {
  if (value) return value;
  throw new NotImplementedError(
    'child_process.spawn.stdio.inherit',
    `cannot inherit fd ${fd}: current process has no writable stream`,
  );
}

function input(
  entry: SpawnStdioEntry,
  inherited: ParentStdio,
): { expose: boolean; source?: ReadableSource } {
  if (entry == null || entry === 'pipe') return { expose: true };
  if (entry === 'inherit') return { expose: false, source: inheritedReadable(inherited.stdin, 0) };
  if (entry === 'ignore') return { expose: false };
  if (entry === 'ipc' || entry === 'overlapped' || typeof entry === 'number') {
    return unsupportedStdio(entry, 0);
  }
  if (typeof entry === 'string') return invalidStdio(entry, 'fd 0');
  const source = readable(entry);
  if (!source) return invalidStdio(entry, 'fd 0 requires a readable stream');
  return { expose: false, source };
}

function output(
  entry: SpawnStdioEntry,
  inherited: WritableTarget | undefined,
  fd: 1 | 2,
): { expose: boolean; target?: WritableTarget } {
  if (entry == null || entry === 'pipe') return { expose: true };
  if (entry === 'inherit') return { expose: false, target: inheritedWritable(inherited, fd) };
  if (entry === 'ignore') return { expose: false };
  if (entry === 'ipc' || entry === 'overlapped' || typeof entry === 'number') {
    return unsupportedStdio(entry, fd);
  }
  if (typeof entry === 'string') return invalidStdio(entry, `fd ${fd}`);
  const target = writable(entry);
  if (!target) return invalidStdio(entry, `fd ${fd} requires a writable stream`);
  return { expose: false, target };
}

function missingForkIpc(): never {
  const error = new TypeError(
    "Forked processes must have an IPC channel, missing value 'ipc' in options.stdio",
  );
  throw Object.assign(error, { code: 'ERR_CHILD_PROCESS_IPC_REQUIRED' });
}

/** Validate the complete stdio/IPC request before PID allocation. */
export function resolveWorkerStdio(
  stdio: SpawnStdio | undefined,
  inherited: ParentStdio,
  forkMode: boolean,
  silent: boolean,
): WorkerStdioPlan {
  if (stdio === undefined) {
    if (forkMode && !silent) {
      return {
        ipc: true,
        expose: [false, false, false],
        slots: 4,
        stdin: inheritedReadable(inherited.stdin, 0),
        stdout: inheritedWritable(inherited.stdout, 1),
        stderr: inheritedWritable(inherited.stderr, 2),
      };
    }
    return { ipc: forkMode, expose: [true, true, true], slots: forkMode ? 4 : 3 };
  }
  if (stdio === 'pipe') {
    return { ipc: forkMode, expose: [true, true, true], slots: forkMode ? 4 : 3 };
  }
  if (stdio === 'inherit') {
    return {
      ipc: forkMode,
      expose: [false, false, false],
      slots: forkMode ? 4 : 3,
      stdin: inheritedReadable(inherited.stdin, 0),
      stdout: inheritedWritable(inherited.stdout, 1),
      stderr: inheritedWritable(inherited.stderr, 2),
    };
  }
  if (stdio === 'ignore') {
    return {
      ipc: forkMode,
      expose: [false, false, false],
      slots: forkMode ? 4 : 3,
    };
  }
  if (!Array.isArray(stdio)) return unsupportedStdio(stdio);

  const inPlan = input(stdio[0], inherited);
  const outPlan = output(stdio[1], inherited.stdout, 1);
  const errPlan = output(stdio[2], inherited.stderr, 2);
  let ipc = false;
  for (let fd = 3; fd < stdio.length; fd += 1) {
    const entry = stdio[fd];
    if (entry == null) continue;
    if (entry === 'ipc') {
      if (!forkMode) unsupportedStdio(entry, fd);
      if (ipc) invalidStdio(entry, 'only one IPC pipe is allowed');
      ipc = true;
      continue;
    }
    if (
      typeof entry === 'string' ||
      typeof entry === 'number' ||
      readable(entry) ||
      writable(entry)
    ) {
      unsupportedStdio(entry, fd);
    }
    invalidStdio(entry, `fd ${fd}`);
  }
  if (forkMode && !ipc) missingForkIpc();
  return {
    ipc,
    expose: [inPlan.expose, outPlan.expose, errPlan.expose],
    slots: Math.max(3, stdio.length),
    ...(inPlan.source === undefined ? {} : { stdin: inPlan.source }),
    ...(outPlan.target === undefined ? {} : { stdout: outPlan.target }),
    ...(errPlan.target === undefined ? {} : { stderr: errPlan.target }),
  };
}

function detach(source: ReadableSource, event: string, listener: Listener): void {
  if (source.removeListener) source.removeListener(event, listener);
  else source.off?.(event, listener);
}

interface StdioHandle {
  stdout(): Readable;
  stderr(): Readable;
  stdin(): Writable;
  once(event: string | symbol, listener: Listener): unknown;
}

function forward(source: ReadableSource, target: WritableTarget, endTarget: boolean): () => void {
  const onData: Listener = (chunk) => {
    target.write(chunk);
  };
  const onEnd: Listener = () => {
    if (endTarget) target.end?.();
  };
  const cleanup = (): void => {
    detach(source, 'data', onData);
    detach(source, 'end', onEnd);
  };
  source.on('data', onData);
  source.on('end', onEnd);
  return cleanup;
}

/** Node's inherited fd: the child reads the parent's stdin, which stays unread and unheld. */
function forwardStdin(source: ReadableSource | undefined, handle: StdioHandle): void {
  let unsubscribe: (() => void) | undefined;
  let stopped = false;
  const stop = (): void => {
    if (stopped) return;
    stopped = true;
    unsubscribe?.();
    unsubscribe = undefined;
  };
  const input = ownForwardedStdin(handle.stdin(), stop);
  if (!source) {
    input.end(); // 'ignore' is immediate EOF.
    return;
  }
  handle.once('exit', stop);
  handle.once('close', stop);
  const inherit = stdinInheritHook(source);
  unsubscribe = inherit
    ? inherit({ data: input.write, end: input.end })
    : forward(source, input, true);
  // A synchronous data listener can kill the child during subscription.
  if (stopped) unsubscribe();
}

export function forwardWorkerStdio(handle: StdioHandle, plan: WorkerStdioPlan): void {
  if (!plan.expose[0]) forwardStdin(plan.stdin, handle);
  if (plan.stdout) handle.once('close', forward(handle.stdout(), plan.stdout, false));
  if (plan.stderr) handle.once('close', forward(handle.stderr(), plan.stderr, false));
}

/**
 * fork's startup tokens (ADR-0449 §3): Node's `options.execArgv || process.execArgv`;
 * when that is the public array itself, the launch's eval pair is removed from a copy.
 */
export function forkExecArgv(value: unknown): readonly string[] {
  const publicArgv = (publicNodeProcess() as ActiveProcess).execArgv;
  let tokens = value || publicArgv || [];
  const launch = readNodeEntryBootstrapIfPresent()?.launch;
  if (tokens === publicArgv && Array.isArray(tokens) && launch?.kind === 'eval') {
    const index = tokens.lastIndexOf(launch.source);
    if (index > 0) tokens = [...tokens.slice(0, index - 1), ...tokens.slice(index + 1)];
  }
  // Node spreads execArgv before spawn validates it; preserve its iterable TypeError.
  const execArgv = tokens as Iterable<unknown>;
  // String startup tokens remain the existing named ceiling.
  return compileNodeStartupOptions(
    typeof tokens === 'string' ? tokens : [...execArgv],
    'child_process.fork',
  ).execArgv;
}

export interface SpawnWorkerChildOptions {
  /** The fds it shares with this process's terminal (`childTerminalOf`). */
  readonly terminal?: NodeEntryTerminalBootstrap;
  readonly cwd?: string;
  readonly env?: Record<string, string>;
  /** The fork's public IPC lane (`serialization`); `none` for a plain spawn. */
  readonly ipc: 'none' | NodeIpcSerialization;
  /** A fork's exact startup tokens (ADR-0449). */
  readonly execArgv?: readonly string[];
  /** `node -e/-p`: an eval launch; `args` are then the script arguments. */
  readonly eval?: {
    readonly source: string;
    readonly print: boolean;
    readonly execArgv: readonly string[];
  };
}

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
  return globalProcessManager.spawnWorker(
    command,
    spec,
    parent.pid,
    nodeChildSpawnOptions(plan.cwd, parent.federated),
  );
}
