/** Validated Worker launch and stdio plan shared by child_process adapters. */

import { NotImplementedError, type Readable, type Writable } from '@riftydev/io';
import type { NodeIpcSerialization } from '../internal/node-ipc-serialization.ts';
import type { ChildCommandStdinReader } from './child_process-commands.ts';
import type { OutputKind, OutputKinds } from './child_process-output-kind.ts';
import type { ChildTerminal } from './child_process-terminal.ts';
import { writeBytesAt } from './fs-fd-sync.ts';
import { type FdRecord, fdTable, letGo, onHeldFile } from './fs-fd.ts';
import {
  type NodeEntryTerminalBootstrap,
  readNodeEntryBootstrapIfPresent,
} from './node-entry-runtime-config.ts';
import {
  readActiveNodeProcessBootstrap,
  readNodeProcessBootstrapIdentity,
} from './process-bootstrap-identity.ts';
import { publicNodeProcess } from './process-public.ts';
import {
  INHERIT_STDIN,
  type InheritedStdin,
  inheritedStdin,
  ownForwardedStdin,
} from './process-stdin-inherit.ts';
import { refusesRawMode } from './process-stdin-reader.ts';
import {
  NULL_DEVICE,
  OUTPUT_FD,
  type Output,
  type OutputFdSource,
  PROCESS_FDS,
  type ProcessFdSources,
  SOCKET,
  STDIN_FD,
  isFileOutput,
} from './stdio-fd-source.ts';
import { TTY_FDS, TTY_MODE, TTY_SCREEN, type TtyModePost, type TtyScreen } from './tty-classes.ts';

type Listener = (...args: unknown[]) => void;

export interface ReadableSource {
  on(event: string | symbol, listener: Listener): unknown;
  off?(event: string | symbol, listener: Listener): unknown;
  removeListener?(event: string | symbol, listener: Listener): unknown;
}

/** What a target of ours is open on; a program's own stream has none. */
const OPEN_ON = Symbol();
export interface WritableTarget {
  readonly [OPEN_ON]?: Output;
  write(chunk: unknown): unknown;
  end?(): unknown;
  /** Keeps it open for a child, whoever else closes it; returns the release. */
  hold?(): () => void;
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
  readonly outputs: OutputKinds;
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
/** That host program's stdin, as the child's inherited fd 0 (`undefined`: none, EOF). */
let spawnParentStdin: ReadableSource | undefined;

/** A host program's stdin reader as an inherited fd 0: its child reads it on its own demand. */
function inheritable(reader: ChildCommandStdinReader): ReadableSource {
  const hook: InheritedStdin = {
    read: (signal, length) => reader.read(signal, length),
    ready: reader.ready && (() => reader.ready!()),
  };
  // `on`: a readable source by shape; the hook, never a listener, carries its bytes.
  return { [INHERIT_STDIN]: hook, on() {} } as ReadableSource;
}

/**
 * Run `start` with `pid` (on `terminal`, if any) as the parent of the children it spawns; their
 * inherited fd 0 is `stdin`.
 */
export function withChildParent<T>(
  pid: number,
  start: () => T,
  terminal?: ChildTerminal,
  stdin?: ChildCommandStdinReader,
): T {
  const previous = [spawnParentPid, spawnParentTerminal, spawnParentStdin] as const;
  spawnParentPid = pid;
  spawnParentTerminal = terminal;
  spawnParentStdin = stdin && inheritable(stdin);
  try {
    return start();
  } finally {
    [spawnParentPid, spawnParentTerminal, spawnParentStdin] = previous;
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

function chunkBytes(chunk: unknown): Uint8Array {
  if (typeof chunk === 'string') return new TextEncoder().encode(chunk);
  if (chunk instanceof Uint8Array) return chunk;
  throw new TypeError('stdio chunk must be bytes or string');
}

/** A fd of this process as a child's: Node shares the fd itself, this program's stream is no part. */
function sharedOutput(source: OutputFdSource): WritableTarget {
  const target: WritableTarget & { readonly [OUTPUT_FD]: OutputFdSource } = {
    [OUTPUT_FD]: source,
    [OPEN_ON]: source.on,
    write: (chunk) => source.write(chunkBytes(chunk)),
  };
  return target;
}

export function activeProcessStdio(): ParentStdio {
  const process = activeProcess();
  const sources = (process as { [PROCESS_FDS]?: ProcessFdSources } | undefined)?.[PROCESS_FDS];
  return {
    get stdin() {
      return spawnParentPid === null ? readable(process?.stdin) : spawnParentStdin;
    },
    get stdout() {
      return sources?.stdout ? sharedOutput(sources.stdout) : writable(process?.stdout);
    },
    get stderr() {
      return sources?.stderr ? sharedOutput(sources.stderr) : writable(process?.stderr);
    },
  };
}

type TtyProcess = ActiveProcess & {
  readonly [TTY_FDS]?: readonly boolean[];
  readonly [TTY_MODE]?: TtyModePost;
  readonly [TTY_SCREEN]?: TtyScreen;
  readonly [PROCESS_FDS]?: ProcessFdSources;
};

/**
 * The terminal a Worker child takes from `plan` (ADR-0619): an fd is the terminal when
 * it is this process's own terminal fd, as Node's inherited fd; `undefined` when none is
 * and both outputs are `child_process` pipes.
 */
export function childTerminalOf(plan: WorkerStdioPlan): ChildTerminal | undefined {
  if (spawnParentPid !== null) return spawnParentTerminal;
  const process = activeProcess() as TtyProcess | undefined;
  const fds = process?.[TTY_FDS] ?? [];
  const sources = process?.[PROCESS_FDS];
  // By fd, as Node's: never through the process's stream getters (a file stdout stays lazy).
  const onTty = (target: WritableTarget | undefined): boolean => {
    if (target === undefined) return false;
    const source = (target as { [OUTPUT_FD]?: OutputFdSource })[OUTPUT_FD];
    if (source === undefined) return false;
    const fd = source === sources?.stdout ? 1 : source === sources?.stderr ? 2 : undefined;
    return fd !== undefined && fds[fd] === true;
  };
  const input = (plan.stdin as { [STDIN_FD]?: unknown } | undefined)?.[STDIN_FD];
  const stdinIsTTY = fds[0] === true && input !== undefined && input === sources?.stdin;
  const stdoutIsTTY = onTty(plan.stdout);
  const stderrIsTTY = onTty(plan.stderr);
  // Neither exposed nor given: 'ignore'.
  const on = (fd: 1 | 2, target: WritableTarget | undefined): Output =>
    target ? (target[OPEN_ON] ?? 0) : plan.expose[fd] ? SOCKET : NULL_DEVICE;
  const outputs = [on(1, plan.stdout), on(2, plan.stderr)] as const;
  if (!stdinIsTTY && !stdoutIsTTY && !stderrIsTTY && outputs.every((to) => to === SOCKET))
    return undefined;
  // The process's own size, as the tty's winsize: no stream is read on a spawn.
  const screen = process?.[TTY_SCREEN];
  // Any TTY fd: Node's child resets the tty through it at exit, and hears its resizes.
  const onTerminal = stdinIsTTY || stdoutIsTTY || stderrIsTTY;
  const mode = onTerminal ? process?.[TTY_MODE] : undefined;
  const refused = refusesRawMode(mode);
  const rawModeRefused = refused && stdinIsTTY;
  const post = refused ? undefined : mode;
  return {
    bootstrap: {
      stdinIsTTY,
      stdoutIsTTY,
      outputs,
      stderrIsTTY,
      cols: screen?.cols ?? 80,
      rows: screen?.rows ?? 24,
      ...(rawModeRefused ? { rawModeRefused } : {}),
    },
    ...(post ? { post } : {}),
    ...(onTerminal && screen ? { onResize: screen.onResize } : {}),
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
  if (entry === 'inherit' || entry === 0)
    return { expose: false, source: inheritedReadable(inherited.stdin, 0) };
  if (entry === 'ignore') return { expose: false };
  if (entry === 'ipc' || entry === 'overlapped' || typeof entry === 'number') {
    return unsupportedStdio(entry, 0);
  }
  if (typeof entry === 'string') return invalidStdio(entry, 'fd 0');
  const source = readable(entry);
  if (!source) return invalidStdio(entry, 'fd 0 requires a readable stream');
  return { expose: false, source };
}

interface OutputPlan {
  readonly expose: boolean;
  readonly kind: OutputKind;
  readonly target?: WritableTarget;
}

/** An output of this process as a child's. */
function handedOn(target: WritableTarget): OutputPlan {
  const source = (target as { [OUTPUT_FD]?: OutputFdSource })[OUTPUT_FD];
  const file = source && isFileOutput(source);
  const kind = !source ? 'stream' : file === undefined ? 'unknown' : file ? 'file' : 'fd';
  return { expose: false, kind, target };
}

function output(entry: SpawnStdioEntry, inherited: ParentStdio, fd: 1 | 2): OutputPlan {
  if (entry == null || entry === 'pipe') return { expose: true, kind: 'pipe' };
  const from = entry === 'inherit' ? fd : entry;
  if (from === 1 || from === 2) {
    return handedOn(inheritedWritable(from === 1 ? inherited.stdout : inherited.stderr, from));
  }
  if (typeof entry === 'number' && entry > 2) {
    const file = fdTable.get(entry);
    if (file?.writable) return { expose: false, kind: 'file', target: sharedFile(file) };
  }
  if (entry === 'ignore') return { expose: false, kind: 'ignore' };
  if (entry === 'ipc' || entry === 'overlapped' || typeof entry === 'number') {
    return unsupportedStdio(entry, fd);
  }
  if (typeof entry === 'string') return invalidStdio(entry, `fd ${fd}`);
  const target = writable(entry);
  if (!target) return invalidStdio(entry, `fd ${fd} requires a writable stream`);
  const source = (entry as { [OUTPUT_FD]?: OutputFdSource })[OUTPUT_FD];
  if (source) return handedOn(sharedOutput(source));
  const file = fdTable.get((entry as { fd?: unknown }).fd as number);
  return file
    ? { expose: false, kind: 'file', target: sharedFile(file) }
    : { expose: false, kind: 'stream', target };
}

/** An fd or a `fs.WriteStream` as a child’s: its open file, at its offset, also when this program is dead. */
function sharedFile(file: FdRecord): WritableTarget {
  const path = file.file.pathSync();
  return {
    [OPEN_ON]: path === null ? 0 : [path, file.file.ino],
    write: (chunk) => writeBytesAt(file, chunkBytes(chunk), null, onHeldFile),
    hold() {
      file.holders++;
      return () => letGo(file);
    },
  };
}

function missingForkIpc(): never {
  const error = new TypeError(
    "Forked processes must have an IPC channel, missing value 'ipc' in options.stdio",
  );
  throw Object.assign(error, { code: 'ERR_CHILD_PROCESS_IPC_REQUIRED' });
}

/** Validate the complete stdio/IPC request before PID allocation. */
export function resolveWorkerStdio(
  requested: SpawnStdio | undefined,
  inherited: ParentStdio,
  forkMode: boolean,
): WorkerStdioPlan {
  let stdio = requested === undefined ? (forkMode ? 'inherit' : 'pipe') : requested;
  if (stdio === 'pipe' || stdio === 'ignore' || stdio === 'inherit') {
    stdio = forkMode ? [stdio, stdio, stdio, 'ipc'] : [stdio, stdio, stdio];
  }
  if (!Array.isArray(stdio)) return unsupportedStdio(stdio);

  const ipcFd = stdio.indexOf('ipc');
  if (ipcFd !== stdio.lastIndexOf('ipc')) {
    throw Object.assign(new Error('Child process can have only one IPC pipe'), {
      code: 'ERR_IPC_ONE_PIPE',
    });
  }
  // Node skips holes but hands the child the uncompacted fd.
  for (let fd = 0; fd < ipcFd; fd++) if (!(fd in stdio)) unsupportedStdio('ipc', ipcFd);
  const inPlan = input(stdio[0], inherited);
  const outPlan = output(stdio[1], inherited, 1);
  const errPlan = output(stdio[2], inherited, 2);
  const ipc = ipcFd !== -1;
  for (let fd = 3; fd < stdio.length; fd += 1) {
    const entry = stdio[fd];
    if (entry == null || entry === 'ignore' || entry === 'ipc') continue;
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
    outputs: { stdout: outPlan.kind, stderr: errPlan.kind },
    // Node skips holes.
    slots: Math.max(3, stdio.filter(() => true).length),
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
  /** Its stdin pipe; absent: it reads its inherited fd 0 itself (a host program). */
  stdin?(): Writable;
  /** fd 0 reads `source` on the child's demand (kernel `attachStdin`); a pull input only. */
  attachStdin?(source: InheritedStdin, fail: (error: unknown) => void): () => void;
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
  const inherited = inheritedStdin(source);
  if (!handle.stdin) return;
  const pipe = handle.stdin();
  if (inherited && handle.attachStdin) {
    // Bytes move on the child's reads only; its end withdraws a read in flight. The parent's fd
    // failing (closed: EBADF) ends the child's input — declared: Node's child keeps its own fd 0.
    const detach = handle.attachStdin(inherited, () => pipe.end());
    handle.once('exit', detach);
    handle.once('close', detach);
    return;
  }
  let stopped = false;
  const stopping = new AbortController();
  let unsubscribe: (() => void) | undefined;
  const stop = (): void => {
    if (stopped) return;
    stopped = true;
    stopping.abort();
    unsubscribe?.();
    unsubscribe = undefined;
  };
  const input = ownForwardedStdin(pipe, stop);
  if (!source) {
    // 'ignore' is /dev/null: a poll refuses it as a file, a read is EOF at once (a kernel pipe's
    // `end()` waits for a turn of this loop).
    if (handle.attachStdin) {
      handle.attachStdin({ read: async () => null, file: true }, () => {});
      pipe.destroy();
    } else input.end();
    return;
  }
  handle.once('exit', stop);
  handle.once('close', stop);
  if (inherited) {
    // Declared copy (no-COI: a port, no read demand): the parent's input moves ahead of the child.
    void (async () => {
      for (;;) {
        const chunk = await inherited.read(stopping.signal, 64 * 1024).catch(() => null);
        if (stopped) return;
        if (chunk === null) return input.end();
        input.write(chunk);
      }
    })();
    return;
  }
  unsubscribe = forward(source, input, true);
  // A synchronous data listener can kill the child during subscription.
  if (stopped) unsubscribe();
}

export function forwardWorkerStdio(handle: StdioHandle, plan: WorkerStdioPlan): void {
  if (!plan.expose[0]) forwardStdin(plan.stdin, handle);
  for (const [source, target] of [
    [handle.stdout, plan.stdout],
    [handle.stderr, plan.stderr],
  ] as const) {
    if (!target) continue;
    handle.once('close', forward(source.call(handle), target, false));
    if (target.hold) handle.once('close', target.hold());
  }
}

/**
 * fork's startup tokens (ADR-0449 §3): Node's `options.execArgv || process.execArgv`;
 * when that is the public array itself, the launch's eval pair is removed from a copy.
 */
export function forkExecArgv(value: unknown): readonly string[] {
  const publicArgv = (publicNodeProcess() as ActiveProcess).execArgv;
  let execArgv = value || publicArgv || [];
  const launch = readNodeEntryBootstrapIfPresent()?.launch;
  if (execArgv === publicArgv && Array.isArray(execArgv) && launch?.kind === 'eval') {
    const index = execArgv.lastIndexOf(launch.source);
    if (index > 0) execArgv = [...execArgv.slice(0, index - 1), ...execArgv.slice(index + 1)];
  }
  // Node spreads execArgv before spawn validates it; preserve its iterable TypeError.
  const tokens = [...(execArgv as Iterable<unknown>)];
  const foreign =
    typeof execArgv === 'string' ? execArgv : tokens.find((t) => typeof t !== 'string');
  if (foreign !== undefined)
    throw new NotImplementedError(
      'child_process.fork.execArgv',
      `'${String(foreign)}' is no array of option strings`,
    );
  return tokens as string[];
}

/** A `node` child in its own Worker, whichever tier starts it. */
export interface SpawnWorkerChildOptions {
  /** The fds it shares with this process's terminal (`childTerminalOf`). */
  readonly terminal?: NodeEntryTerminalBootstrap;
  /** `args[0]` is a sh file (`$0` as spelled): the Worker runs it before any Node program. */
  readonly sh?: boolean;
  readonly cwd?: string;
  readonly env?: Record<string, string>;
  /** The child's public IPC lane (`serialization`); `none` for a plain spawn. */
  readonly ipc: 'none' | NodeIpcSerialization;
  /** A fork's exact startup tokens (ADR-0449). */
  readonly execArgv?: readonly string[];
  /** `node -e/-p`: an eval launch; `args` are then the script arguments. */
  readonly eval?: {
    readonly source: string;
    readonly fromStdin?: true;
    readonly print: boolean;
    readonly execArgv: readonly string[];
  };
}
