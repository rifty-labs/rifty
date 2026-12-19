/// <reference lib="webworker" />
/**
 * What runs a Node program in the no-COI owner: the builtins, Node's globals, the module loader,
 * the shell, `runBin` and the resident bin. The owner fetches it from its start, beside opening;
 * ready never waits for it (ADR-0620). Module code does nothing: `install` does, after opening.
 */
import { registerBuiltins } from '@riftydev/io';
import { dispatchToPort, installHttpRegistry, serveCrossRealmPreview } from '@riftydev/net';
import { netBuiltins } from '@riftydev/net/internal/builtins';
import {
  resetNodeProcessExit,
  riftyProcess,
  setProcessCwd,
} from '@riftydev/runtime-js/builtins/process';
import {
  type RunNodeEntryOptions,
  type ToolchainRequest,
  awaitDrain,
  captureNodeProcessIdentity,
  exitNodeProcessNaturally,
  markSharedRealm,
  openCommandStdio,
  runNodeEntry,
  takeUnhandledRejection,
} from '@riftydev/runtime-js/internal';
import { baseBuiltins } from '@riftydev/runtime-js/internal/builtins/base';
import { childProcessBuiltins } from '@riftydev/runtime-js/internal/builtins/child-process';
import { vmBuiltins } from '@riftydev/runtime-js/internal/builtins/vm';
import { wasiBuiltins } from '@riftydev/runtime-js/internal/builtins/wasi';
import { workerThreadsBuiltins } from '@riftydev/runtime-js/internal/builtins/worker-threads';
import { zlibBuiltins } from '@riftydev/runtime-js/internal/builtins/zlib';
import {
  createRuntimeProgram,
  installRuntimeGlobals,
  loadSelectedVmEngine,
} from '@riftydev/runtime-js/internal/runtime-worker';
import {
  installEventLoopKeepalive,
  installFetchKeepalive,
  installHostAsyncKeepalive,
} from '@riftydev/runtime-js/internal/worker-realm';
import { syncMirror } from '@riftydev/vfs';
import { declaredGapCause } from './declared-gap-cause.ts';
import { openNoCoiInvocationScope } from './no-coi-invocation-scope.ts';
import { installProjectShell } from './no-coi-project-shell.ts';
import { startResidentNodeEntry } from './resident-node-entry.ts';

type TwinSubstitution = NonNullable<RunNodeEntryOptions['twinSubstitution']>;

/** The owner realm becomes a Node realm: in main's order, every module of it evaluated first. */
export function install() {
  registerBuiltins([
    baseBuiltins,
    childProcessBuiltins,
    workerThreadsBuiltins,
    vmBuiltins,
    wasiBuiltins,
    zlibBuiltins,
    netBuiltins,
  ]);
  // QuickJS, where selected (ADR-0142): its WASM before the first program, as boot did on main.
  const vmEngine = loadSelectedVmEngine();
  installRuntimeGlobals();
  installEventLoopKeepalive();
  // ADR-0594 §7: this realm outlives its runs; a pending import holds the loop, as on main.
  markSharedRealm();
  installProjectShell();
  const runtime = createRuntimeProgram();
  installFetchKeepalive();
  installHostAsyncKeepalive();
  return { runtime, vmEngine, installHttpRegistry, runBin, startBin };
}

interface ProcessExitSignal {
  readonly code?: unknown;
  readonly exitCode?: unknown;
}

function processExitCode(error: unknown): number | null {
  const signal = error as ProcessExitSignal;
  return signal?.code === 'RIFTY_PROCESS_EXIT' && typeof signal.exitCode === 'number'
    ? signal.exitCode
    : null;
}

/** One bin in place in the reused realm; what the realm keeps after it goes to `settled`. */
async function runBin(
  input: Extract<ToolchainRequest, { op: 'run-bin' }>['input'],
  twinSubstitution: TwinSubstitution | undefined,
  cancelTwins: () => Promise<void> | undefined,
  settled: (restored: { readonly identityLost: boolean; readonly retire: boolean }) => void,
): Promise<number> {
  const restoreIdentity = captureNodeProcessIdentity(riftyProcess);
  let invocation: ReturnType<typeof openNoCoiInvocationScope> | undefined;
  let exitCode = 0;
  try {
    // A failed bin can leave slots locked. Keep those values until a bin can flush.
    const writable = (name: 'stdout' | 'stderr' | 'env' | 'execArgv') =>
      Object.getOwnPropertyDescriptor(riftyProcess, name)?.writable;
    openCommandStdio('host', (['stdout', 'stderr'] as const).filter(writable));
    if (writable('env')) riftyProcess.env = { ...riftyProcess.env };
    if (writable('execArgv')) riftyProcess.execArgv = [];
    riftyProcess.argv = ['node', input.binPath, ...input.args];
    resetNodeProcessExit(riftyProcess);
    setProcessCwd(input.cwd);
    invocation = openNoCoiInvocationScope();
    // ADR-0594 §7: this realm keeps main's sequential drain (the entry's evaluation first).
    await runNodeEntry({
      vfs: syncMirror(),
      entryPath: input.binPath,
      cwd: input.cwd,
      bin: true,
      twinSubstitution,
    });
    await awaitDrain({ capMs: 600_000 });
    // Natural exit (ADR-0445 rule 6): `'exit'` once, then `exitCode ?? 0`; it throws its signal.
    exitNodeProcessNaturally(riftyProcess);
  } catch (error) {
    if (!invocation) throw error;
    const pendingRejection = takeUnhandledRejection();
    const failure = pendingRejection === null ? error : pendingRejection.reason;
    // A runtime fatal exit keeps its error as `cause` (ADR-0445): a declared gap
    // stays the named throw; a guest-owned exit carries none.
    const gap = declaredGapCause(failure);
    if (gap !== null) throw gap;
    const signalled = processExitCode(failure);
    if (signalled === null) throw failure;
    exitCode = signalled;
  } finally {
    try {
      invocation?.end();
      await cancelTwins();
    } finally {
      settled(restoreIdentity());
    }
  }
  return exitCode;
}

async function startBin(
  input: Extract<ToolchainRequest, { op: 'start-bin' }>['input'],
  twinSubstitution: TwinSubstitution | undefined,
) {
  const started = await startResidentNodeEntry({
    vfs: syncMirror(),
    entryPath: input.binPath,
    cwd: input.cwd,
    args: input.args,
    requestedPort: input.port,
    twinSubstitution,
  });
  serveCrossRealmPreview(started.port, (request) => dispatchToPort(started.port, request));
  return started;
}
