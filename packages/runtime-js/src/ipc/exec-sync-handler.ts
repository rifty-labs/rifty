/**
 * The realm that answers a blocked caller's ring runs its synchronous child (ADR-0595 §6). The
 * lookup, the programs and the Workers are the asynchronous launch's own; `startNode` is the host's
 * way to start a `node` Worker (the Workbench owner admits each against its package state).
 *
 * Public subpath: a page that serves kernel Workers itself registers it on its dispatcher.
 */
import { NotImplementedError, type SignalName, type StdinState } from '@riftydev/io';
import {
  type ProcessHandle,
  type SyncRpcCallerContext,
  type SyncRpcDispatcher,
  type SyncRpcHandler,
  type WorkerProcessHandle,
  globalProcessManager,
  observeProcessTerminalOutcome,
} from '@riftydev/kernel';
import { borrowWorkerInput } from '@riftydev/kernel/internal';
import {
  type ChildCommandExit,
  type ChildCommandFound,
  type ChildCommandProgram,
  type ChildCommandStdinReader,
  type ChildCommandStdio,
  commandStartError,
  lookupChildCommand,
  startHostProcess,
} from '../builtins/child_process-commands.ts';
import { machineProgram, nodeAnswer } from '../builtins/child_process-machine.ts';
import { type ChildTerminal, bindChildTerminal } from '../builtins/child_process-terminal.ts';
import {
  type SpawnWorkerChildOptions,
  activeChildProcessContext,
  withChildParent,
} from '../builtins/child_process-worker.ts';
import { NODE_PROCESS_IDENTITY } from '../builtins/process-identity.ts';
import { kernelWorkers } from '../internal/group-hooks.ts';
import { NODE_REPL_GAP, classifyNodeInvocation } from '../node-cli-invocation.ts';
import { FS_RPC_CHUNK } from './fs-rpc-protocol.ts';
import {
  SYNC_CHILD,
  type SyncChildEnd,
  type SyncChildFrame,
  type SyncChildRequest,
  encodeSyncChildFrame,
} from './sync-child-frame.ts';

/** `node <args>` (or, `sh`, a sh file) to start in its own Worker under `ppid`; `command`: its line. */
export type StartSyncNode = (
  command: string,
  args: readonly string[],
  options: SpawnWorkerChildOptions & { readonly cwd: string; readonly env: Record<string, string> },
  ppid: number,
) => WorkerProcessHandle | Promise<WorkerProcessHandle>;

const startHere: StartSyncNode = (command, args, options, ppid) => {
  const handle = withChildParent(ppid, () => kernelWorkers().spawnChild(command, args, options));
  if (handle.kind !== 'worker') throw new Error(`${SYNC_CHILD}: expected a Worker`);
  return handle;
};

// The host's, whatever the guest in this realm installs: a blocked caller's timeout holds no loop.
const hostSetTimeout = globalThis.setTimeout.bind(globalThis);
const hostClearTimeout = globalThis.clearTimeout.bind(globalThis);

/** What Node 24 on Linux writes to an fd 0 (a socket) nobody reads; more left unread is EPIPE. */
const STDIN_CAPACITY = 146_176;
/** libuv's read of a pipe: output past `maxBuffer` ends with the read that passed it. */
const PIPE_READ = 64 * 1024;
/** Room for one chunk's `[fd,length],` in a frame's head. */
const CHUNK_HEAD = 16;

interface RunningChild {
  readonly handle: ProcessHandle;
  readonly ended: Promise<ChildCommandExit>;
}

/** The process a blocked caller's child belongs to: the one place that names its parent. */
function parentPid(caller: SyncRpcCallerContext): number {
  return caller.callerPid ?? 1;
}

function ended(handle: ProcessHandle): Promise<ChildCommandExit> {
  return new Promise((resolve, reject) => {
    observeProcessTerminalOutcome(handle, (outcome) => {
      // Its output is complete at `'close'`.
      handle.once('close', () => {
        if (outcome.kind === 'peererror') reject(outcome.error);
        else resolve({ code: outcome.code, signal: outcome.signal } as ChildCommandExit);
      });
    });
  });
}

const DEV_NULL: ChildCommandStdinReader = { read: async () => null, ready: () => 'file' };

/** Start `file <args>` as found; a `sh` line's own commands come back here under its pid. */
async function start(
  startNode: StartSyncNode,
  ppid: number,
  file: string,
  args: readonly string[],
  found: Exclude<ChildCommandFound, { readonly kind: 'error' }>,
  stdio: ChildCommandStdio,
  terminal: ChildTerminal | undefined,
): Promise<RunningChild> {
  const stdin = stdio.stdin ?? DEV_NULL;
  const worker = async (
    command: string,
    argv: readonly string[],
    options: Partial<SpawnWorkerChildOptions>,
  ): Promise<RunningChild> => {
    const handle = await startNode(
      command,
      argv,
      {
        cwd: stdio.cwd,
        env: { ...stdio.env },
        ipc: 'none',
        ...options,
      } as Parameters<StartSyncNode>[2],
      ppid,
    );
    handle.attachStdin(
      {
        read: (signal, length) => stdin.read(signal, length),
        ready: stdin.ready && (() => stdin.ready!()),
      },
      () => {},
    );
    if (terminal) bindChildTerminal(handle, terminal);
    handle.stdout().on('data', (chunk) => stdio.stdout.write(chunk as Uint8Array));
    handle.stderr().on('data', (chunk) => stdio.stderr.write(chunk as Uint8Array));
    return { handle, ended: ended(handle) };
  };
  const program = (run: ChildCommandProgram, command = [file, ...args].join(' ')): RunningChild => {
    const handle = startHostProcess(
      command,
      run,
      {
        cwd: stdio.cwd,
        env: stdio.env,
        ppid,
        // A host with its own Worker start keeps the ledger of the programs it answers.
        federated: startNode === startHere && activeChildProcessContext().federated,
      },
      (pid, name, argv, child, childStdio, childTerminal) =>
        startUnder(startNode, pid, name, argv, child, childStdio, childTerminal),
      stdin,
      terminal,
    );
    handle.on('stdout', (chunk) => stdio.stdout.write(chunk as Uint8Array | string));
    handle.on('stderr', (chunk) => stdio.stderr.write(chunk as Uint8Array | string));
    return { handle, ended: ended(handle) };
  };
  const onTerminal = terminal ? { terminal: terminal.bootstrap } : {};

  if (found.kind === 'program') return program(found.run);
  if (found.kind === 'sh') {
    return worker(['sh', ...found.argv].join(' '), found.argv, {
      sh: true,
      ...(terminal ? { terminal: { ...terminal.bootstrap, startAtExec: true } } : {}),
    });
  }
  if (
    found.kind === 'machine' &&
    found.name !== 'node' &&
    found.name !== NODE_PROCESS_IDENTITY.execPath
  )
    return program(machineProgram(found.name, args));

  const argv = found.kind === 'node' ? found.argv : args;
  const cwd = found.kind === 'node' ? found.cwd : stdio.cwd;
  const command = ['node', ...argv].join(' ');
  const invocation = classifyNodeInvocation([...argv]);
  if (invocation.kind === 'entry') {
    const { arg, scriptArgs, execArgv = [] } = invocation;
    return worker(command, [arg, ...scriptArgs], { cwd, execArgv, ...onTerminal });
  }
  if (invocation.kind !== 'eval') return program(nodeAnswer(invocation), command);
  if (invocation.fromStdin && terminal?.bootstrap.stdinIsTTY)
    throw new NotImplementedError('child_process.spawn.node-repl', NODE_REPL_GAP);
  const { kind: _, scriptArgs, ...evaluation } = invocation;
  return worker(command, scriptArgs, { cwd, eval: evaluation, ...onTerminal });
}

/** A `sh` line's command: killed with the line, a missing one is the shell's 127. */
async function startUnder(
  startNode: StartSyncNode,
  ppid: number,
  file: string,
  args: readonly string[],
  found: ChildCommandFound,
  stdio: ChildCommandStdio,
  terminal: ChildTerminal | undefined,
): Promise<ChildCommandExit> {
  if (found.kind === 'error') {
    stdio.stderr.write(`${file}: ${commandStartError('spawn', file, args, found.code).message}\n`);
    return { code: 127, signal: null };
  }
  const child = await start(startNode, ppid, file, args, found, stdio, terminal);
  if (stdio.replaces) globalProcessManager.replaced(ppid, child.handle.pid);
  const kill = (): void => {
    // As `spawnUnder`: the line died of a signal its child has too.
    if (!globalProcessManager.signals.isDying(ppid)) child.handle.signal('SIGTERM');
  };
  stdio.signal?.addEventListener('abort', kill, { once: true });
  if (stdio.signal?.aborted) kill();
  return child.ended.finally(() => stdio.signal?.removeEventListener('abort', kill));
}

/** `input`, read by the child on demand; what it leaves decides EPIPE. */
class SyncChildInput implements ChildCommandStdinReader {
  readonly #chunks: Uint8Array[];
  constructor(chunks: Uint8Array[]) {
    this.#chunks = chunks;
  }
  get unread(): number {
    return this.#chunks.reduce((size, chunk) => size + chunk.length, 0);
  }
  async read(signal?: AbortSignal, length = Number.POSITIVE_INFINITY): Promise<Uint8Array | null> {
    const chunk = signal?.aborted ? undefined : this.#chunks.shift();
    if (chunk === undefined) return null;
    if (chunk.length > length) this.#chunks.unshift(chunk.subarray(length));
    return chunk.slice(0, length);
  }
  ready(): StdinState {
    if (this.#chunks.length === 0) return 'end';
    // The writer closes its end once all the rest fits there.
    return this.unread > STDIN_CAPACITY ? 'data' : 'last';
  }
}

/** One blocked caller's child: its output queued for the caller's next ask, then its end. */
class SyncChild {
  #chunks: { fd: 1 | 2; bytes: Uint8Array }[] = [];
  #queued = 0;
  #collected = 0;
  #error: SyncChildEnd['error'];
  #handle: ProcessHandle | undefined;
  #settled: { readonly end: SyncChildEnd } | { readonly failure: unknown } | undefined;
  #wake = (): void => {};
  #leave = (_end: ChildCommandExit): void => {};
  readonly #relayed: () => void;
  readonly #request: SyncChildRequest;

  constructor(
    request: SyncChildRequest,
    input: Uint8Array[],
    caller: SyncRpcCallerContext,
    startNode: StartSyncNode,
  ) {
    this.#request = request;
    this.#relayed = globalProcessManager.signals.relayedBy(caller);
    this.#run(input, caller, startNode).then(
      (end) => this.#settle({ end }),
      (failure: unknown) => this.#settle({ failure }),
    );
  }

  /** The next frame, once there is one to give. */
  async next(): Promise<SyncChildFrame> {
    while (!this.#ready()) {
      await new Promise<void>((resolve) => {
        this.#wake = resolve;
      });
    }
    const chunks: { fd: 1 | 2; bytes: Uint8Array }[] = [];
    let room = FS_RPC_CHUNK;
    let taken = 0;
    for (const { fd, bytes: whole } of this.#chunks) {
      if (room <= 0) break;
      const bytes = whole.subarray(0, room);
      chunks.push({ fd, bytes });
      this.#queued -= bytes.length;
      if (bytes.length < whole.length) {
        this.#chunks[taken] = { fd, bytes: whole.subarray(room) };
        break;
      }
      taken += 1;
      room -= bytes.length + CHUNK_HEAD;
    }
    this.#chunks.splice(0, taken);
    // Its end goes alone: a caller that asks for it has passed the output before it on.
    if (this.#settled === undefined || chunks.length > 0) return { chunks };
    this.#relayed();
    if ('failure' in this.#settled) throw this.#settled.failure;
    return { chunks, end: this.#settled.end };
  }

  #ready(): boolean {
    if (this.#settled !== undefined || this.#queued >= FS_RPC_CHUNK) return true;
    return this.#queued > 0 && this.#request.output.includes('live');
  }

  #settle(settled: { readonly end: SyncChildEnd } | { readonly failure: unknown }): void {
    this.#settled = settled;
    this.#wake();
  }

  async #run(
    chunks: Uint8Array[],
    caller: SyncRpcCallerContext,
    startNode: StartSyncNode,
  ): Promise<SyncChildEnd> {
    const { file, args, cwd, env, stdin, terminal, timeout } = this.#request;
    const found =
      file === NODE_PROCESS_IDENTITY.execPath
        ? ({ kind: 'machine', name: 'node' } as const)
        : lookupChildCommand(file, args, { cwd, env });
    if (found.kind === 'error') return { pid: 0, status: null, signal: null, error: found.code };

    const input = new SyncChildInput(chunks);
    const borrowed = stdin === 'inherit' ? borrowWorkerInput(caller) : null;
    let timer: ReturnType<typeof globalThis.setTimeout> | undefined;
    try {
      const child = await start(
        startNode,
        parentPid(caller),
        file,
        args,
        found,
        {
          cwd,
          env,
          stdin: borrowed ?? (stdin === 'ignore' ? DEV_NULL : input),
          stdout: { write: (chunk) => this.#output(1, chunk) },
          stderr: { write: (chunk) => this.#output(2, chunk) },
        },
        terminal && {
          bootstrap: terminal,
          onResize: (listener) => globalProcessManager.watchCallerSize(caller, listener),
        },
      );
      this.#handle = child.handle;
      // Too much output already, before the start came back.
      const left = new Promise<ChildCommandExit>((resolve) => {
        this.#leave = resolve;
      });
      if (this.#error !== undefined) this.#kill();
      if (timeout > 0) timer = hostSetTimeout(() => this.#fail('ETIMEDOUT'), timeout);
      const { code, signal } = await Promise.race([child.ended, left]);
      const unwritten = input.unread > STDIN_CAPACITY ? 'EPIPE' : undefined;
      const error = this.#error ?? unwritten;
      return {
        pid: child.handle.pid,
        status: code,
        signal,
        ...(error === undefined ? {} : { error }),
      };
    } finally {
      hostClearTimeout(timer);
      borrowed?.release();
    }
  }

  #output(fd: 1 | 2, chunk: string | Uint8Array): void {
    if (this.#settled !== undefined) return; // Of a program its dead `sh` left: nobody asks again.
    const mode = this.#request.output[fd - 1];
    // After a timeout or an overflow libuv has closed the pipes; an inherited fd stays open.
    if (mode === 'ignore' || (mode === 'pipe' && this.#error !== undefined)) return;
    const bytes = typeof chunk === 'string' ? new TextEncoder().encode(chunk) : chunk.slice();
    if (bytes.length === 0) return;
    const { maxBuffer } = this.#request;
    for (let at = 0; at < bytes.length; at += PIPE_READ) {
      const read = bytes.subarray(at, at + PIPE_READ);
      this.#chunks.push({ fd, bytes: read });
      this.#queued += read.length;
      if (mode !== 'pipe') continue;
      this.#collected += read.length;
      if (maxBuffer === 0 || this.#collected <= maxBuffer) continue;
      this.#fail('ENOBUFS');
      break;
    }
    this.#wake();
  }

  /** libuv's `Kill`: the child gets the signal, the caller waits for its end. */
  #fail(error: 'ETIMEDOUT' | 'ENOBUFS'): void {
    if (this.#error !== undefined) return;
    this.#error = error;
    this.#kill();
  }

  #kill(): void {
    const child = this.#handle;
    child?.signal(this.#request.killSignal as SignalName);
    // libuv has closed the pipes: what a dead `sh` leaves running does not hold the caller.
    if (child?.kind === 'same-realm' && child.signalCode !== null)
      this.#leave({ code: null, signal: child.signalCode });
  }
}

// The realm's, not a handler's: a first `require('child_process')` registers another one while a
// thread's call may be half answered.
const inputs = new WeakMap<SyncRpcCallerContext, Uint8Array[]>();
const running = new WeakMap<SyncRpcCallerContext, SyncChild>();

/** The handler itself, for a realm that registers it before it holds this code. */
export function syncChildHandler(startNode: StartSyncNode = startHere): SyncRpcHandler {
  return async (payload, caller) => {
    if (caller === undefined) throw new Error(`${SYNC_CHILD}: missing caller`);
    if (payload instanceof Uint8Array) {
      const chunks = inputs.get(caller) ?? [];
      inputs.set(caller, chunks);
      chunks.push(payload);
      return null;
    }
    if (payload !== null) {
      const request = payload as SyncChildRequest;
      const sent = inputs.get(caller) ?? [];
      inputs.delete(caller);
      // Parts before its own are of a call whose request never fitted the ring.
      const input = sent.slice(sent.length - request.inputParts);
      running.set(caller, new SyncChild(request, input, caller, startNode));
    }
    const child = running.get(caller);
    if (child === undefined) throw new Error(`${SYNC_CHILD}: no child to ask`);
    return encodeSyncChildFrame(await child.next());
  };
}

/** Serve `spawnSync`/`execFileSync`/`execSync` of the Workers whose rings `dispatcher` answers. */
export function installRuntimeJsExecSyncHandler(
  dispatcher: SyncRpcDispatcher,
  startNode?: StartSyncNode,
): void {
  dispatcher.register(SYNC_CHILD, syncChildHandler(startNode), {
    decodeBinaryRequest: (bytes) => bytes.slice(),
  });
}
