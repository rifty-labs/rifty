/**
 * Owner-realm Node worker launchers (ADR-0155): foreground `node <file>` streams
 * terminal I/O and forwards listening IPC; recursive execSync captures exact
 * stdout/stderr bytes. Physical project roots stay in bootstrap config.
 */
import {
  type ProcessTerminalEventSource,
  type SpawnWorkerSpec,
  globalProcessManager,
  observeProcessTerminalOutcome,
} from '@riftydev/kernel';
import {
  type NodeEntryLaunch,
  type NodeEntryRuntimeBinding,
  buildNodeEntryWorkerEntry,
} from '@riftydev/runtime-js/builtins/node-entry-url';
import { NODE_PROCESS_IDENTITY, endExecSyncInput } from '@riftydev/runtime-js/internal';
import type { InstallRuntimeJsExecSyncOptions } from '@riftydev/runtime-js/ipc/exec-sync-handler';
import type { CommandContext, CommandProcess, ProcessExit } from '@riftydev/shell';
import { childTerminalBootstrap } from '../glue/child-terminal.ts';
import {
  type ForegroundChildHandle,
  type ForegroundListeningControl,
  runForegroundChild,
} from '../glue/run-foreground-child.ts';
import { processPlace } from '../glue/shell-processes.ts';
import { type GuestRoots, guestRootsLayout, resolveGuestPath } from './guest-layout.ts';
import {
  type ReserveOwnerChildAdmission,
  admitOwnerChild,
  observeOwnerChildExit,
  projectOwnerChildRuntimeBindings,
} from './owner-child-admission.ts';

type OwnerExecSyncRunner = NonNullable<InstallRuntimeJsExecSyncOptions['runWorker']>;

interface NodeReadable {
  on(event: 'data', listener: (chunk: unknown) => void): unknown;
}

interface OwnerExecSyncChild extends ProcessTerminalEventSource {
  readonly stdout: NodeReadable;
  readonly stderr: NodeReadable;
  readonly inputError?: () => Error | null;
  /** Synchronous kernel teardown; returning certifies the worker is physically gone. */
  terminate(): void;
}

type OwnerExecSyncSpawn = (
  spec: SpawnWorkerSpec & Pick<Parameters<OwnerExecSyncRunner>[0], 'input'>,
  parentPid: number,
) => OwnerExecSyncChild;

/** A program's command line where the words it was typed in are gone. */
const commandOf = ({ argv = [] }: SpawnWorkerSpec): string => ['node', ...argv.slice(1)].join(' ');

const spawnOwnerExecSyncChild: OwnerExecSyncSpawn = ({ input, ...spec }, parentPid) => {
  // The FIFO wait can outlive the caller. The kernel rejects a terminating parent,
  // but a retired PID is already absent from its table. PID 1 is the owner itself.
  if (parentPid !== 1 && globalProcessManager.get(parentPid) === null) {
    throw new Error(`execSync: parent PID ${parentPid} has exited`);
  }
  const handle = globalProcessManager.spawnWorker(commandOf(spec), spec, parentPid, {
    cwd: spec.cwd,
  });
  if (handle.kind !== 'worker') {
    throw new Error('owner execSync runner expected a Worker process handle');
  }
  const inputError = endExecSyncInput(handle, input);
  return {
    ...(inputError && { inputError }),
    stdout: handle.stdout(),
    stderr: handle.stderr(),
    on(event, listener) {
      return handle.on(event, listener);
    },
    off(event, listener) {
      return handle.off(event, listener);
    },
    terminate() {
      handle.kill('SIGTERM');
    },
  };
};

function concatChunks(chunks: readonly Uint8Array[]): Uint8Array {
  const output = new Uint8Array(chunks.reduce((total, chunk) => total + chunk.byteLength, 0));
  let offset = 0;
  for (const chunk of chunks) {
    output.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return output;
}

/** Owner-realm recursive runner; active project root stays out of guest state. */
export function createOwnerExecSyncRunner(
  nodeEntryUrl: string,
  nodeWorkerRuntimeEnv: Readonly<Record<string, string>>,
  getActiveGuestRoots: () => GuestRoots,
  reserveAdmission: ReserveOwnerChildAdmission,
  spawn: OwnerExecSyncSpawn = spawnOwnerExecSyncChild,
): OwnerExecSyncRunner {
  return async (spec, context) => {
    const guestRoots = getActiveGuestRoots();
    const entry = resolveGuestPath(
      guestRootsLayout(guestRoots, nodeWorkerRuntimeEnv),
      spec.entryPath,
    );
    if (entry.kind !== 'mount') throw new TypeError('execSync entry is outside the guest mounts');
    const reservation = await reserveAdmission(entry.owner);
    let child: OwnerExecSyncChild;
    try {
      admitOwnerChild(reservation);
      const projectedBindings = projectOwnerChildRuntimeBindings(
        reservation.snapshot.runtimeBindings,
        guestRoots,
      );
      child = spawn(
        {
          entry: buildNodeEntryWorkerEntry(nodeEntryUrl, nodeWorkerRuntimeEnv, {
            kind: 'program',
            bin: false,
            remoteFs: true,
            ...guestRoots,
            nodeServe: false,
            runtimeBindings: projectedBindings,
          }),
          argv: spec.argv,
          ...(spec.input === undefined ? {} : { input: spec.input }),
          stdinMode: 'pull',
          env: { ...spec.env },
          cwd: spec.cwd,
        },
        context?.parentPid ?? 1,
      );
    } catch (error) {
      reservation.abortBeforeSpawn(error);
      throw error;
    }
    let resolvePhysicalExit = (): void => {};
    const physicalExit = new Promise<void>((resolve) => {
      resolvePhysicalExit = resolve;
    });
    let resolveResult!: (value: {
      readonly stdout: Uint8Array;
      readonly stderr: Uint8Array;
      readonly exitCode: number;
    }) => void;
    let rejectResult!: (error: Error) => void;
    const stdout: Uint8Array[] = [];
    const stderr: Uint8Array[] = [];
    const result = new Promise<{
      readonly stdout: Uint8Array;
      readonly stderr: Uint8Array;
      readonly exitCode: number;
    }>((resolve, reject) => {
      resolveResult = resolve;
      rejectResult = reject;
    });
    observeProcessTerminalOutcome(child, (outcome) => {
      resolvePhysicalExit();
      if (outcome.kind === 'peererror') {
        rejectResult(
          outcome.error instanceof Error ? outcome.error : new Error(String(outcome.error)),
        );
        return;
      }
      const failure = child.inputError?.();
      if (failure) {
        rejectResult(failure);
        return;
      }
      queueMicrotask(() => {
        resolveResult({
          stdout: concatChunks(stdout),
          stderr: concatChunks(stderr),
          exitCode: typeof outcome.code === 'number' ? outcome.code : 1,
        });
      });
    });
    try {
      child.stdout.on('data', (chunk) => {
        if (chunk instanceof Uint8Array) stdout.push(chunk);
      });
      child.stderr.on('data', (chunk) => {
        if (chunk instanceof Uint8Array) stderr.push(chunk);
      });
      reservation.commit();
    } catch (error) {
      let failure = error;
      // SIGTERM starts the kernel's ordered teardown; the worker is gone only
      // when its exit lands. Treating the `terminate()` call as the proof
      // released the package slot while the child was still running.
      const termination: Promise<unknown> = physicalExit;
      try {
        child.terminate();
      } catch (terminationError) {
        failure = new AggregateError(
          [error, terminationError],
          'execSync child setup and termination failed',
        );
      }
      await reservation.abortAfterChildSettlement(failure, termination);
      throw failure;
    }
    return result;
  };
}

export interface OwnerNodeEvalExecution {
  readonly kind: 'eval';
  readonly source: string;
  readonly fromStdin?: true;
  readonly print: boolean;
  readonly execArgv: readonly string[];
}

/** `node [options] <file>`; the options are the child's `process.execArgv`. */
export interface OwnerNodeProgramExecution {
  readonly kind: 'program';
  readonly entryPath: string;
  readonly execArgv: readonly string[];
}

export type OwnerNodeExecution = OwnerNodeProgramExecution | OwnerNodeEvalExecution;

export function buildNodeChildSpawnSpec(
  execution: OwnerNodeExecution,
  args: readonly string[],
  env: Record<string, string>,
  cwd: string,
  nodeEntryUrl: string,
  nodeWorkerRuntimeEnv: Readonly<Record<string, string>>,
  tty = false,
  cols = 80,
  rows = 24,
  previewScope?: string,
  guestRoots?: GuestRoots,
  runtimeBindings: readonly NodeEntryRuntimeBinding[] = [],
  stdoutIsFile?: boolean,
  stdinIsTTY = false,
  stderrIsTTY?: boolean,
): SpawnWorkerSpec {
  const projectedBindings = projectOwnerChildRuntimeBindings(runtimeBindings, guestRoots);
  const common = {
    remoteFs: true,
    ...(guestRoots ?? {}),
    ...(previewScope === undefined ? {} : { previewScope }),
    terminal: childTerminalBootstrap({
      isTTY: tty,
      stdinIsTTY,
      stderrIsTTY,
      cols,
      rows,
      stdoutIsFile,
    }),
    runtimeBindings: projectedBindings,
  } as const;
  const launch: NodeEntryLaunch =
    execution.kind === 'program'
      ? {
          kind: 'program',
          bin: false,
          ...common,
          nodeServe: true,
          execArgv: execution.execArgv,
        }
      : {
          ...execution,
          ...common,
        };
  const workerEntry = buildNodeEntryWorkerEntry(nodeEntryUrl, nodeWorkerRuntimeEnv, launch);
  return {
    stdinMode: 'pull',
    entry: workerEntry,
    argv:
      execution.kind === 'program'
        ? ['rifty', execution.entryPath, ...args]
        : [NODE_PROCESS_IDENTITY.execPath, ...args],
    // serve:true → kernel keeps it alive; the entry-scoped bootstrap owns the
    // run-vs-serve decision (ADR-0155) without changing observable guest env.
    env: { ...env },
    cwd,
    serve: true,
  };
}

export interface NodeChildHandle {
  readonly kind: string;
  stdout(): NodeReadable;
  stderr(): NodeReadable;
  attachStdin: ForegroundChildHandle['attachStdin'];
  on(event: 'exit', listener: (code?: unknown, signal?: unknown) => void): unknown;
  on(event: 'message', listener: (message: unknown) => void): unknown;
  onListeningControl?: (listener: (control: ForegroundListeningControl) => void) => unknown;
  onTtyMode?: (listener: (mode: boolean | 'start' | 'reset', pid?: number) => void) => unknown;
  send(message: unknown): unknown;
  resize(cols: number, rows: number): unknown;
  kill(signal?: string): unknown;
}

export interface NodeRunHooks {
  /** The line it was typed as: `node server.js`. */
  readonly command?: string;
  /** Stable id for this run (registry key + label). */
  readonly sid: string;
  /** Owner-minted provenance bound to this launch, never guest env. */
  readonly previewScope?: string;
  /** Host-only project roots behind the child process's guest namespace. */
  readonly guestRoots?: GuestRoots;
  readonly onListening: (sid: string, pid: number, ports: number[], previewScope?: string) => void;
  readonly onExit: (sid: string) => void;
}
export type OwnerNodeExecutor = (
  execution: OwnerNodeExecution,
  args: readonly string[],
  ctx: CommandContext,
  hooks: NodeRunHooks,
) => Promise<ProcessExit>;

export function createOwnerChildNodeExecutor(
  nodeEntryUrl: string,
  nodeWorkerRuntimeEnv: Readonly<Record<string, string>>,
  reserveAdmission: ReserveOwnerChildAdmission,
  spawn: (spec: SpawnWorkerSpec, process?: CommandProcess, command?: string) => NodeChildHandle = (
    spec,
    process,
    command = commandOf(spec),
  ) => {
    const h = globalProcessManager.spawnWorker(command, spec, ...processPlace(process));
    if (h.kind !== 'worker')
      throw new Error(`owner-child-node-executor: expected worker, got ${h.kind}`);
    // After the kind guard TS narrows to WorkerProcessHandle, which structurally
    // satisfies NodeChildHandle: stdout()/stderr() are Readable; on(event,listener)
    // (wide EventEmitter sig) covers the narrowed 'exit'/'message' overloads;
    // send()/kill() return values are assignable to `unknown`. No cast needed
    // (mirrors owner-child-bin-executor).
    return h;
  },
): OwnerNodeExecutor {
  // `async` so a synchronous `spawn` throw (the kind guard / host-boundary
  // failure) surfaces as a rejected promise, not a sync throw. The spawn + the
  // shared driver's listener registration run before the first suspension.
  return async (execution, args, ctx, hooks) => {
    const reservation = await reserveAdmission(
      execution.kind === 'program' ? execution.entryPath : ctx.cwd,
    );
    let handle: NodeChildHandle;
    try {
      admitOwnerChild(reservation, ctx.signal);
      handle = spawn(
        buildNodeChildSpawnSpec(
          execution,
          args,
          ctx.env,
          ctx.cwd,
          nodeEntryUrl,
          nodeWorkerRuntimeEnv,
          ctx.isTTY === true,
          ctx.cols ?? 80,
          ctx.rows ?? 24,
          hooks.previewScope,
          hooks.guestRoots,
          reservation.snapshot.runtimeBindings,
          ctx.stdoutIsFile,
          ctx.terminalInput !== undefined,
          ctx.stderrIsTTY,
        ),
        ctx.process,
        hooks.command,
      );
    } catch (error) {
      reservation.abortBeforeSpawn(error);
      if (ctx.signal?.aborted && error === ctx.signal.reason)
        return { code: null, signal: 'SIGTERM' };
      throw error;
    }
    const physicalExit = observeOwnerChildExit(handle);
    // Shared foreground driver owns stream/abort/exit plus private listening
    // control; preview removal remains ordered before the run settles.
    let running: Promise<ProcessExit>;
    try {
      running = runForegroundChild(handle, ctx, {
        onListening: (control) =>
          hooks.onListening(hooks.sid, control.pid, control.ports, control.previewScope),
        onExit: () => hooks.onExit(hooks.sid),
      });
      reservation.commit();
    } catch (error) {
      try {
        handle.kill('SIGTERM');
      } catch {
        // Exact physical exit observation below remains authoritative.
      }
      await reservation.abortAfterChildSettlement(error, physicalExit);
      throw error;
    }
    return running;
  };
}
