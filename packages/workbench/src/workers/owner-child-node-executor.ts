/**
 * Owner-realm Node worker launchers (ADR-0155): foreground `node <file>` streams
 * terminal I/O and forwards listening IPC; a blocked caller's child is started here
 * and served by runtime-js. Physical project roots stay in bootstrap config.
 */
import type { SignalName } from '@riftydev/io';
import {
  type SpawnWorkerSpec,
  type WorkerProcessHandle,
  globalProcessManager,
} from '@riftydev/kernel';
import {
  type NodeEntryLaunch,
  type NodeEntryRuntimeBinding,
  buildNodeEntryWorkerEntry,
} from '@riftydev/runtime-js/builtins/node-entry-url';
import { NODE_PROCESS_IDENTITY } from '@riftydev/runtime-js/internal';
import type { StartSyncNode } from '@riftydev/runtime-js/ipc/exec-sync-handler';
import type { CommandContext, CommandProcess, ProcessExit } from '@riftydev/shell';
import { isAbsolute, joinPath, normalizePath } from '@riftydev/vfs/internal';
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

interface NodeReadable {
  on(event: 'data', listener: (chunk: unknown) => void): unknown;
}

type OwnerSyncSpawn = (
  command: string,
  spec: SpawnWorkerSpec,
  parentPid: number,
) => WorkerProcessHandle;

const spawnOwnerSyncChild: OwnerSyncSpawn = (command, spec, parentPid) => {
  // The FIFO wait can outlive the caller. The kernel rejects a terminating parent,
  // but a retired PID is already absent from its table. PID 1 is the owner itself.
  // A `spawn` child's handle is its parent's (ADR-0647): the ledger answers for it.
  if (parentPid !== 1 && !globalProcessManager.snapshot().some(({ pid }) => pid === parentPid)) {
    throw new Error(`${command}: parent PID ${parentPid} has exited`);
  }
  const handle = globalProcessManager.spawnWorker(command, spec, parentPid, { cwd: spec.cwd });
  if (handle.kind !== 'worker') throw new Error('owner sync child: expected a Worker');
  return handle;
};

/** The Workers of a blocked caller's child (ADR-0595 §6), each admitted against the package state. */
export function createOwnerSyncNodeStart(
  nodeEntryUrl: string,
  nodeWorkerRuntimeEnv: Readonly<Record<string, string>>,
  getActiveGuestRoots: () => GuestRoots,
  reserveAdmission: ReserveOwnerChildAdmission,
  spawn: OwnerSyncSpawn = spawnOwnerSyncChild,
): StartSyncNode {
  return async (command, args, options, parentPid) => {
    const guestRoots = getActiveGuestRoots();
    const { cwd, env, eval: evaluation } = options;
    const entryPath = evaluation
      ? undefined
      : normalizePath(isAbsolute(args[0] ?? '') ? (args[0] ?? '') : joinPath(cwd, args[0] ?? ''));
    const resolved = resolveGuestPath(
      guestRootsLayout(guestRoots, nodeWorkerRuntimeEnv),
      entryPath ?? cwd,
    );
    // Even a missing module outside the mounts starts Node: its loader owns the diagnostic.
    const reservation = await reserveAdmission(
      resolved.kind === 'mount' ? resolved.owner : guestRoots.remoteFsRoot,
    );
    let child: WorkerProcessHandle;
    try {
      admitOwnerChild(reservation);
      const common = {
        remoteFs: true,
        ...guestRoots,
        runtimeBindings: projectOwnerChildRuntimeBindings(
          reservation.snapshot.runtimeBindings,
          guestRoots,
        ),
        ...(options.terminal ? { terminal: options.terminal } : {}),
      };
      const launch: NodeEntryLaunch = evaluation
        ? { kind: 'eval', ...evaluation, ...common }
        : {
            kind: 'program',
            ...(options.sh ? { sh: args[0] } : {}),
            bin: false,
            nodeServe: true,
            ...common,
            ...(options.execArgv?.length ? { execArgv: options.execArgv } : {}),
          };
      child = spawn(
        command,
        {
          stdinMode: 'pull',
          entry: buildNodeEntryWorkerEntry(nodeEntryUrl, nodeWorkerRuntimeEnv, launch),
          argv:
            entryPath === undefined
              ? [NODE_PROCESS_IDENTITY.execPath, ...args]
              : ['rifty', entryPath, ...args.slice(1)],
          env: { ...env },
          cwd,
          serve: true,
        },
        parentPid,
      );
    } catch (error) {
      reservation.abortBeforeSpawn(error);
      throw error;
    }
    const exited = observeOwnerChildExit(child);
    try {
      reservation.commit();
    } catch (error) {
      child.kill('SIGTERM');
      // The package slot is free only once the child is physically gone.
      await reservation.abortAfterChildSettlement(error, exited);
      throw error;
    }
    return child;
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
  outputPaths?: CommandContext['outputPaths'],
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
      outputPaths,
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
  signalTree(signal: SignalName): unknown;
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

/** A program's command line where the words it was typed in are gone. */
const commandOf = ({ argv = [] }: SpawnWorkerSpec): string => ['node', ...argv.slice(1)].join(' ');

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
          ctx.outputPaths,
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
