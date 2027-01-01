import { realmRecord } from '@riftydev/io';
import { createChildOutput } from '@riftydev/kernel/internal';
/**
 * The host's command executor (ADR-0595): what this machine runs for a
 * `child_process` command other than `node`. runtime-js cannot import the
 * shell; a host installs an executor (Workbench: its shell as `/bin/sh`, files
 * by their `#!` line). With none installed the machine has no such programs:
 * every non-`node` command is Node's ENOENT. A found command runs as a kernel
 * process in this realm whose own children (`node`, this runtime's programs)
 * are started by `spawn` under its pid, so killing it ends its tree.
 */

import type { Readable, SignalName, StdinState, Writable } from '@riftydev/io';
import { type ProcessHandle, globalProcessManager } from '@riftydev/kernel';
import {
  type ChildTerminal,
  type HostTerminalStdio,
  hostTerminalStdio,
} from './child_process-terminal.ts';
import { syncMirror } from './fs-sync-mirror.ts';
import { pushInto } from './node-callback.ts';
import { nodeChildSpawnOptions } from './node-entry-runtime-config.ts';
import { NODE_PROCESS_IDENTITY } from './process-identity.ts';
import { publicNodeProcess } from './process-public.ts';
import { processStreams } from './process-streams.ts';

export interface ChildCommandOutput {
  write(chunk: Uint8Array | string): void;
}

/**
 * A program's fd 0 (the shell's `StdinReader`): at most `length` bytes, the rest kept for the next
 * reader; `signal` aborted: the reader left, its bytes stay. `null` at end.
 */
export interface ChildCommandStdinReader {
  read(signal?: AbortSignal, length?: number): Promise<Uint8Array | null>;
  /** What a read would find now; nothing moves. */
  ready?(): StdinState | Promise<StdinState>;
}

/** One process's stdio, cwd, env and kill signal; on the terminal, its terminal fds (ADR-0619). */
export interface ChildCommandStdio extends HostTerminalStdio {
  readonly cwd: string;
  readonly env: Readonly<Record<string, string>>;
  readonly stdin?: ChildCommandStdinReader;
  readonly stdout: ChildCommandOutput;
  readonly stderr: ChildCommandOutput;
  readonly signal?: AbortSignal;
  /** `exec`: the program stands for this process from its start on, signals and status. */
  readonly replaces?: boolean;
  /** The process of {@link ChildCommandIo.command} it is a child of; absent: this one. */
  readonly parent?: number;
  /** Where a child takes signals sent to its whole tree (the shell's `timeout`). */
  readonly foreground?: {
    join(deliver: (signal: SignalName) => void): (diedOf: string | null) => void;
  };
}

export type ChildCommandExit =
  | { readonly code: number; readonly signal: null }
  | { readonly code: null; readonly signal: string };

export interface ChildCommandIo extends ChildCommandStdio {
  /** The process the program is. */
  readonly pid?: number;
  readonly listenInt?: (listener: (() => void) | undefined) => void;
  /** A command of the shell as a process of its own under `parent` while it waits for a program. */
  readonly command?: (
    command: string,
    parent: number,
    end: (signal: SignalName) => void,
  ) => ShellProcess | undefined;
  /** Start `file <argv>` as a child of this process, as it found it (`found`: no search again); resolves its exit. */
  spawn(
    file: string,
    argv: readonly string[],
    found: ChildCommandFound,
    stdio: ChildCommandStdio,
  ): Promise<ChildCommandExit>;
  /** This machine's programs the runtime itself provides (`ps`): a shell runs them by name. */
  readonly programs: readonly string[];
}

export type ChildCommandProgram = (io: ChildCommandIo) => Promise<ChildCommandExit>;

/** What {@link ChildCommandIo.command} started: a kernel process until `close`. */
export interface ShellProcess {
  readonly pid: number;
  close(): void;
}

export type ChildCommandLookup =
  | { readonly kind: 'program'; readonly run: ChildCommandProgram }
  /** A `#!…node` file: `node <argv>` (the file as written) in `cwd`, the physical dir (getcwd). */
  | { readonly kind: 'node'; readonly argv: readonly string[]; readonly cwd: string }
  /** `sh <file> <args>` (ADR-0618): a sh process runs the checked file; without a Worker route, `run` in this realm. */
  | { readonly kind: 'sh'; readonly argv: readonly string[]; readonly run: ChildCommandProgram }
  /** One of `at.programs` (runtime-js's own), found in a program dir: runtime-js runs it. */
  | { readonly kind: 'machine'; readonly name: string }
  | { readonly kind: 'error'; readonly code: 'ENOENT' | 'EACCES' }
  | { readonly kind: 'refusal'; readonly error: Error };

/** A child its parent program already found: it starts as is. */
export type ChildCommandFound = Exclude<ChildCommandLookup, { readonly kind: 'refusal' }>;

export interface ChildCommandExecutor {
  lookup(
    file: string,
    args: readonly string[],
    at: {
      readonly cwd: string;
      readonly env: Readonly<Record<string, string>>;
      readonly programs: readonly string[];
      /** What the program sees as its name (`$0`, a node file's `argv[1]`) when not `file` itself. */
      readonly argv0?: string;
    },
  ): ChildCommandLookup;
}

/** Programs this machine has whatever the host installs. */
export const MACHINE_PROGRAMS = ['ps'] as const;
/** The programs runtime-js itself runs, found by name as the executor finds files. */
const RUNTIME_PROGRAMS: readonly string[] = ['node', ...MACHINE_PROGRAMS];

// One slot per realm: every bundle copy of runtime-js in it reads the same executor.
const EXECUTOR = Symbol.for('rifty.runtime-js.child-command-executor.v1');

/** Install (or with `null` remove) this realm's command executor. */
export function installChildCommandExecutor(executor: ChildCommandExecutor | null): void {
  Object.defineProperty(realmRecord, EXECUTOR, {
    value: executor,
    configurable: true,
    writable: true,
  });
}

export function childCommandExecutor(): ChildCommandExecutor | null {
  return (realmRecord as { [EXECUTOR]?: ChildCommandExecutor | null })[EXECUTOR] ?? null;
}

const ERRNO = {
  EPERM: -1,
  ENOENT: -2,
  EACCES: -13,
  ENOTDIR: -20,
  EINVAL: -22,
  EPIPE: -32,
  ENOBUFS: -105,
  ETIMEDOUT: -110,
} as const;

/**
 * Whether a child can start in `cwd` (libuv's `chdir`): `null` when it can, `'ENOENT'`
 * when the path is absent, `'ENOTDIR'` when it, or a directory on the way, is not one.
 */
export function cwdStartFailure(cwd: string): 'ENOENT' | 'ENOTDIR' | null {
  try {
    return syncMirror().statSync(cwd).isDirectory ? null : 'ENOTDIR';
  } catch (error) {
    const code = (error as { code?: unknown } | null)?.code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return code;
    throw error;
  }
}

/** Node's error for a command that never became a process, or a `spawnSync` one libuv ended. */
export function commandStartError(
  syscall: 'spawn' | 'spawnSync',
  file: string,
  args: readonly string[],
  code: keyof typeof ERRNO,
): Error & { readonly errno: number; readonly code: string } {
  return Object.assign(new Error(`${syscall} ${file} ${code}`), {
    errno: ERRNO[code],
    code,
    syscall: `${syscall} ${file}`,
    path: file,
    spawnargs: [...args],
  });
}

export function commandErrno(code: keyof typeof ERRNO): number {
  return ERRNO[code];
}

export const commandErrorCode = (errno: number): keyof typeof ERRNO =>
  (Object.keys(ERRNO) as (keyof typeof ERRNO)[]).find((code) => ERRNO[code] === errno) ??
  (`Unknown system error ${errno}` as keyof typeof ERRNO);

/**
 * Resolve `file` on this machine; a form the executor cannot run throws its
 * refusal. With no executor only runtime-js's programs exist, by name or in
 * `/bin`, `/usr/bin`, node at its own path too (no `PATH` search).
 */
export function lookupChildCommand(
  file: string,
  args: readonly string[],
  at: {
    readonly cwd: string;
    readonly env: Readonly<Record<string, string>>;
    readonly argv0?: string;
  },
): ChildCommandFound {
  const executor = childCommandExecutor();
  if (executor === null) {
    const name =
      file === NODE_PROCESS_IDENTITY.execPath ? 'node' : file.replace(/^\/(?:usr\/)?bin\//u, '');
    return RUNTIME_PROGRAMS.includes(name)
      ? { kind: 'machine', name }
      : { kind: 'error', code: 'ENOENT' };
  }
  const found = executor.lookup(file, args, { ...at, programs: RUNTIME_PROGRAMS });
  if (found.kind === 'refusal') throw found.error;
  return found;
}

/**
 * A program's piped stdin: written chunks in order, `null` at end. One pipe for the program and
 * every child it starts on it: a read takes what it asks, the rest stays for the next reader.
 */
class StdinQueue implements ChildCommandStdinReader {
  readonly writable: Writable;
  readonly #chunks: Uint8Array[] = [];
  #ended = false;
  readonly #waiters = new Set<() => void>();

  constructor(Writable: typeof import('@riftydev/io').Writable) {
    this.writable = new Writable({
      write: (chunk: unknown, _encoding: string, callback: () => void) => {
        this.#chunks.push(
          typeof chunk === 'string'
            ? new TextEncoder().encode(chunk)
            : new Uint8Array(chunk as Uint8Array),
        );
        this.#notify();
        callback();
      },
      final: (callback: () => void) => {
        this.end();
        callback();
      },
      // Its last writer has let go: what it wrote is read first, as from a pipe.
      destroy: (error: Error | null, callback: (error: Error | null) => void) => {
        this.end();
        callback(error);
      },
    } as unknown as ConstructorParameters<typeof Writable>[0]);
  }

  end(): void {
    this.#ended = true;
    this.#notify();
  }

  async read(signal?: AbortSignal, length = Number.POSITIVE_INFINITY): Promise<Uint8Array | null> {
    for (;;) {
      if (signal?.aborted) return null;
      const chunk = this.#chunks[0];
      if (chunk !== undefined) {
        if (chunk.length <= length) return this.#chunks.shift() as Uint8Array;
        this.#chunks[0] = chunk.subarray(length);
        return chunk.slice(0, length);
      }
      if (this.#ended) return null;
      await new Promise<void>((resolve) => {
        const wake = (): void => {
          this.#waiters.delete(wake);
          signal?.removeEventListener('abort', wake);
          resolve();
        };
        this.#waiters.add(wake);
        signal?.addEventListener('abort', wake, { once: true });
      });
    }
  }

  ready(): StdinState {
    if (this.#chunks.length > 0) return this.#ended ? 'last' : 'data';
    return this.#ended ? 'end' : 'none';
  }

  #notify(): void {
    for (const wake of [...this.#waiters]) wake();
  }
}

const SIGNAL_NUMBERS: Readonly<Record<string, number>> = {
  SIGHUP: 1,
  SIGINT: 2,
  SIGQUIT: 3,
  SIGKILL: 9,
  SIGUSR1: 10,
  SIGUSR2: 12,
  SIGPIPE: 13,
  SIGALRM: 14,
  SIGTERM: 15,
};

export interface HostCommandProcess {
  readonly handle: ProcessHandle;
  /** Its stdin pipe; unread when it reads an inherited fd 0. */
  readonly stdin: Writable;
  readonly stdout: Readable;
  readonly stderr: Readable;
}

/**
 * Run a found program as a kernel process of this realm, child of `ppid`: its output is the
 * handle's `'stdout'`/`'stderr'` events, its fd 0 `stdin`, read on demand.
 */
export function startHostProcess(
  command: string,
  run: ChildCommandProgram,
  at: {
    readonly cwd: string;
    readonly env: Readonly<Record<string, string>>;
    readonly ppid: number;
    readonly federated: boolean;
  },
  spawnChild: (
    ppid: number,
    file: string,
    argv: readonly string[],
    found: ChildCommandFound,
    stdio: ChildCommandStdio,
    terminal: ChildTerminal | undefined,
  ) => Promise<ChildCommandExit>,
  stdin: ChildCommandStdinReader,
  terminal?: ChildTerminal,
): ProcessHandle {
  const wiring: { handle?: ProcessHandle } = {};
  const handle = globalProcessManager.spawn(
    command,
    async (io) => {
      const own = wiring.handle;
      if (own === undefined) throw new Error('child_process: command started before wiring');
      let replaced = false;
      const host = hostTerminalStdio(terminal, () => own.pid);
      const exit = await run({
        pid: own.pid,
        listenInt: (listener) =>
          io.onSignal(
            listener &&
              (() => {
                listener();
                return true;
              }),
            'SIGINT',
          ),
        cwd: at.cwd,
        env: at.env,
        // A read without a signal is the program's own (its commands run in its process): killed,
        // the read leaves and the bytes stay. A child's read carries the child's own end.
        stdin: {
          read: (signal, length) => stdin.read(signal ?? io.signal, length),
          ready: stdin.ready && (() => stdin.ready!()),
        },
        stdout: { write: (chunk) => io.write('stdout', chunk) },
        stderr: { write: (chunk) => io.write('stderr', chunk) },
        signal: io.signal,
        command: (line, parent, end) =>
          waitingCommand(
            line,
            parentOf(own.pid, { parent }),
            end,
            nodeChildSpawnOptions(at.cwd, at.federated),
          ),
        spawn: (child, argv, found, stdio) => {
          replaced ||= stdio.replaces === true;
          return spawnChild(own.pid, child, argv, found, stdio, host.childTerminal(stdio));
        },
        programs: MACHINE_PROGRAMS,
        ...host.stdio,
      }).finally(() => host.close());
      if (replaced && exit.signal !== null) {
        own.kill(exit.signal);
        return;
      }
      // A program reports a child's signal as the shell does: 128 + n.
      io.complete(exit.signal === null ? exit.code : 128 + (SIGNAL_NUMBERS[exit.signal] ?? 0));
    },
    at.ppid,
    { ...nodeChildSpawnOptions(at.cwd, at.federated), childrenOutlive: true },
  );
  wiring.handle = handle;
  return handle;
}

/**
 * A command of a shell of this realm (git over its hook) while it waits for its program: a
 * process under `parent`, the program under it. A signal to it or its tree is the command's own
 * (`end`); it passes none on, the kernel gives the program its own. None under a shell that a signal
 * ended, the word of it still on its way here: what it would start waits for that (`spawnUnder`).
 */
export function waitingCommand(
  command: string,
  parent: number,
  end: (signal: SignalName) => void,
  options: Parameters<typeof globalProcessManager.spawn>[3],
): ShellProcess | undefined {
  let settle = (): void => {};
  let closed = (): void => {};
  // Killed, it stays until its command has ended: its end would be its program's.
  const ended = new Promise<void>((resolve) => {
    closed = resolve;
  });
  let handle: ProcessHandle;
  try {
    handle = globalProcessManager.spawn(
      command,
      (io) => {
        settle = () => void io.complete(0);
        io.onSignal((signal) => {
          end(signal);
          return true;
        });
        return ended;
      },
      parent,
      // Its program outlives it, as a hook outlives a git killed while waiting for it.
      { ...options, childrenOutlive: true },
    );
  } catch (error) {
    if ((error as { code?: unknown } | null)?.code !== 'ESRCH') throw error;
    return undefined;
  }
  // SIGKILL: no listener takes it.
  handle.on('exit', (_code: unknown, signal: unknown) => {
    if (typeof signal === 'string') end(signal as SignalName);
  });
  return {
    pid: handle.pid,
    close: () => {
      settle();
      closed();
    },
  };
}

/** The process a child starts under: its command's, or the shell's where that one is dead. */
export function parentOf(ppid: number, { parent }: Pick<ChildCommandStdio, 'parent'>): number {
  const command = parent === undefined ? null : globalProcessManager.get(parent);
  return command && command.exitCode === null && command.signalCode === null ? command.pid : ppid;
}

/** {@link startHostProcess} with pipes: its own fd 0 pipe, or the parent's `inherited` one. */
export function startHostCommand(
  command: string,
  run: ChildCommandProgram,
  at: Parameters<typeof startHostProcess>[2],
  spawnChild: Parameters<typeof startHostProcess>[3],
  terminal?: ChildTerminal,
  inherited?: ChildCommandStdinReader,
): HostCommandProcess {
  const { Duplex, Writable } = processStreams(publicNodeProcess());
  const stdout = createChildOutput(Duplex);
  const stderr = createChildOutput(Duplex);
  const queue = new StdinQueue(Writable);
  const handle = startHostProcess(command, run, at, spawnChild, inherited ?? queue, terminal);
  handle.on('stdout', pushInto(stdout));
  handle.on('stderr', pushInto(stderr));
  return { handle, stdin: queue.writable, stdout, stderr };
}
