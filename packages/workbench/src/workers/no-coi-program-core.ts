/// <reference lib="webworker" />
/**
 * What runs a Node program in the no-COI owner: Node's globals, the module loader, `runBin`, over
 * the builtin groups, shell installer, net and fetch its composition's program module lists (ADR-0622). The
 * owner fetches it from its start, beside opening; ready never waits for it (ADR-0620). Module code
 * does nothing: `install` does, after opening.
 */
import { type BuiltinGroup, registerBuiltins } from '@riftydev/io';
import { assertGuestAlive, guestDied } from '@riftydev/kernel/internal';
import {
  resetNodeProcessExit,
  riftyProcess,
  setProcessCwd,
} from '@riftydev/runtime-js/builtins/process';
import {
  type NodeFetch,
  type RunNodeEntryOptions,
  type ToolchainRequest,
  awaitDrain,
  captureNodeProcessIdentity,
  exitNodeProcessAfterJobs,
  installEventLoopKeepalive,
  installGuestRealm,
  installHostAsyncKeepalive,
  installWebAssemblyStreamingCeilings,
  isFatalExitSignal,
  markSharedRealm,
  onNodeProcessFatal,
  openCommandStdio,
  runNodeEntry,
  takeUnhandledRejection,
  untilNoIoRequest,
} from '@riftydev/runtime-js/internal';
import {
  createRuntimeProgram,
  installRuntimeGlobals,
  installSharedMemoryTolerantTextDecoder,
  loadSelectedVmEngine,
} from '@riftydev/runtime-js/internal/runtime-worker';
import type { FsSync } from '@riftydev/vfs';
import { setSyncMirror, syncMirror, syncStore } from '@riftydev/vfs/internal';
import { declaredGapCause } from './declared-gap-cause.ts';
import { openNoCoiInvocationScope } from './no-coi-invocation-scope.ts';
import type { NoCoiNet } from './no-coi-net.ts';
import { runScriptChild } from './npm-script-child.ts';

const HostPromise = Promise;
const hostSetTimeout = globalThis.setTimeout.bind(globalThis);

type TwinSubstitution = NonNullable<RunNodeEntryOptions['twinSubstitution']>;

/** What the entry's program module lists (ADR-0616 §3: the entry holds the list). */
export interface NoCoiOwnerProgramList {
  readonly builtins: readonly BuiltinGroup[];
  /** `#!`/PATH exec and `sh` for this realm's child processes. */
  readonly installShell: () => void;
  /** Registry route, resident bin, ports. Absent: the list names `netAbsent`. */
  readonly net?: NoCoiNet;
  /**
   * Node's fetch globals (`nodeFetch`), or their absence (`fetchAbsent`): capability `fetch` (cut
   * plan F3, the manager's default, reversible).
   */
  readonly fetch: NodeFetch;
}

export type NoCoiOwnerProgram = ReturnType<typeof install>;

/** The owner realm becomes a Node realm: in main's order, every module of it evaluated first. */
export function install(list: NoCoiOwnerProgramList) {
  registerBuiltins(list.builtins);
  // QuickJS, where selected (ADR-0142): its WASM before the first program, as boot did on main.
  const vmEngine = loadSelectedVmEngine();
  installRuntimeGlobals(list.fetch);
  installSharedMemoryTolerantTextDecoder();
  installEventLoopKeepalive();
  // ADR-0594 §7: this realm outlives its runs; a pending import holds the loop, as on main.
  markSharedRealm();
  list.installShell();
  // Node's fetch is in since the globals (`installRuntimeGlobals`); the streaming-Wasm ceiling now.
  installWebAssemblyStreamingCeilings(globalThis.WebAssembly);
  installHostAsyncKeepalive();
  // After what reads the browser's names, before the console's `require` (ADR-0703).
  installGuestRealm(true);
  const runtime = createRuntimeProgram();
  const stopServing = () => list.net?.stopServing();
  const stopGuest = () => killGuest(list.net);
  return {
    runtime,
    vmEngine,
    runBin,
    runScriptChild,
    net: list.net,
    stopServing,
    untilQuiet: untilNoIoRequest,
    stopGuest,
  };
}

/** ADR-0697: as a child realm's at its death, its effects unwind (the store's flush stays). */
function killGuest(net: NoCoiNet | undefined): void {
  const store = syncStore() as FsSync & { flush?: () => Promise<unknown> };
  const flush = store.flush?.bind(store);
  setSyncMirror(
    new Proxy({} as FsSync, { get: (_, key) => (key === 'flush' ? flush : assertGuestAlive) }),
  );
  net?.stopServing();
  guestDied();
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
  net: NoCoiNet | undefined,
  twinSubstitution: TwinSubstitution | undefined,
  cancelTwins: () => Promise<void> | undefined,
  settled: (restored: { readonly identityLost: boolean; readonly retire: boolean }) => void,
): Promise<number> {
  const restoreIdentity = captureNodeProcessIdentity(riftyProcess);
  let invocation: ReturnType<typeof openNoCoiInvocationScope> | undefined;
  const own = net?.openProgramNet();
  let exitCode = 0;
  let evaluating = false;
  let entryFailed = false;
  try {
    // A failed bin can leave slots locked. Keep those values until a bin can flush.
    const writable = (name: 'stdout' | 'stderr' | 'env' | 'execArgv') =>
      Object.getOwnPropertyDescriptor(riftyProcess, name)?.writable;
    openCommandStdio('host', (['stdout', 'stderr'] as const).filter(writable));
    if (writable('env')) riftyProcess.env = { ...riftyProcess.env };
    if (writable('execArgv')) riftyProcess.execArgv = [];
    riftyProcess.argv = [riftyProcess.execPath, input.binPath, ...input.args];
    resetNodeProcessExit(riftyProcess);
    setProcessCwd(input.cwd);
    invocation = openNoCoiInvocationScope();
    // ADR-0594 §7: this realm keeps main's sequential drain (the entry's evaluation first).
    evaluating = true;
    await new HostPromise<void>((resolve, reject) => {
      onNodeProcessFatal(riftyProcess, resolve);
      const evaluate = async (): Promise<void> => {
        try {
          await runNodeEntry({
            vfs: syncMirror(),
            entryPath: input.binPath,
            cwd: input.cwd,
            bin: true,
            twinSubstitution,
          });
          resolve();
        } catch (error) {
          entryFailed = true;
          reject(error);
        } finally {
          evaluating = false;
        }
      };
      void evaluate();
    });
    await awaitDrain({ hasRef: own?.holdLoop });
    // Natural exit (ADR-0445 rule 6): `'exit'` once, the jobs its listeners queued, then
    // `exitCode ?? 0`; it rejects with its signal.
    await exitNodeProcessAfterJobs(riftyProcess);
  } catch (error) {
    if (!invocation) throw error;
    const pendingRejection = takeUnhandledRejection();
    const ended = pendingRejection === null ? error : pendingRejection.reason;
    // The entry's own error is the caller's, its report on stderr too.
    const refused = entryFailed && isFatalExitSignal(riftyProcess, ended);
    const failure = refused ? ended.cause : ended;
    // A runtime fatal exit keeps its error as `cause` (ADR-0445): a declared gap
    // stays the named throw; a guest-owned exit carries none.
    const gap = declaredGapCause(failure);
    if (gap !== null) throw gap;
    if (refused) throw failure;
    const signalled = processExitCode(failure);
    if (signalled === null) throw failure;
    exitCode = signalled;
  } finally {
    try {
      if (invocation) {
        // Jobs behind an `exit()` or a throw still run: what they ask for ends with this program.
        invocation.clearWork();
        await new Promise((resolve) => hostSetTimeout(resolve, 0));
        invocation.end();
      }
      await cancelTwins();
    } finally {
      const restored = restoreIdentity();
      const open = own?.end() === true;
      // An evaluation still suspended may resume in a later run.
      settled({ ...restored, retire: restored.retire || open || evaluating });
      // The realm runs on: what the page evaluates next is no part of a process that ended.
      resetNodeProcessExit(riftyProcess);
    }
  }
  return exitCode;
}
