/// <reference lib="webworker" />
/**
 * What runs a Node program in the no-COI owner: Node's globals, the module loader, `runBin`, over
 * the builtin groups, shell installer, net and fetch its composition's program module lists (ADR-0622). The
 * owner fetches it from its start, beside opening; ready never waits for it (ADR-0620). Module code
 * does nothing: `install` does, after opening.
 */
import { type BuiltinGroup, registerBuiltins } from '@riftydev/io';
import { asyncLocalStorage, pageApart, pageOwner, runInFrame } from '@riftydev/io/internal';
import { assertGuestAlive, guestDied } from '@riftydev/kernel/internal';
import {
  resetNodeProcessExit,
  riftyProcess,
  setProcessCwd,
} from '@riftydev/runtime-js/builtins/process';
import {
  type NoCoiChildComposition,
  type NodeFetch,
  type RunNodeEntryOptions,
  type ToolchainRequest,
  awaitDrain,
  captureNodeProcessIdentity,
  exitNodeProcessAfterJobs,
  hasIoRequest,
  installEventLoopKeepalive,
  installGuestRealm,
  installHostAsyncKeepalive,
  installWebAssemblyStreamingCeilings,
  isFatalExitSignal,
  markSharedRealm,
  onNodeProcessEnd,
  openCommandStdio,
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
import { runCommandEntry } from './command-entry.ts';
import { declaredGapCause } from './declared-gap-cause.ts';
import { openNoCoiInvocationScope } from './no-coi-invocation-scope.ts';
import type { NoCoiNet } from './no-coi-net.ts';
import type { Lists } from './no-coi-owner-composition.ts';
import { runScriptChild } from './npm-script-child.ts';

const HostPromise = Promise;
const hostSetTimeout = globalThis.setTimeout.bind(globalThis);

type TwinSubstitution = NonNullable<RunNodeEntryOptions['twinSubstitution']>;

/**
 * What the entry's program module lists (ADR-0616 §3: the entry holds the list). Each part stated: a
 * group carries its capability, an absence `absent`, every other part is its field's capability.
 */
export interface NoCoiOwnerProgramList {
  readonly builtins: readonly BuiltinGroup[];
  /** `shell`: `#!`/PATH exec and `sh` for this realm's child processes, or exec alone (`absent`). */
  readonly installShell: (() => void) & { readonly absent?: true };
  /** `net`: registry route, resident bin, ports. `undefined`: the list names `netAbsent`. */
  readonly net: NoCoiNet | undefined;
  /**
   * Node's fetch globals (`nodeFetch`), or their absence (`fetchAbsent`): capability `fetch` (cut
   * plan F3, the manager's default, reversible).
   */
  readonly fetch: NodeFetch;
}

export type NoCoiOwnerProgram = ReturnType<typeof install>;

/** The capabilities with a builtin group in every Node realm. */
const GROUPS = [
  'child-process',
  'worker-threads',
  'readline',
  'web-streams',
  'vm',
  'wasi',
  'zlib',
  'net',
];

/** 0 nothing (`undefined` is no absence: nothing would refuse by name), 1 the absence, 2 the part. */
const says = (part: { readonly absent?: true } | undefined) => (part ? (part.absent ? 1 : 2) : 0);

type Mismatch = [capability: string, listed: boolean, realm: string, lists: Lists];

/** What a realm's field lists for a capability; `from`: the field, where a group is the capability's too. */
type Field = [capability: string, lists: Lists, from?: string];

/** One realm: each group and each field on its own, so a field never answers for a missing group. */
function disagrees(
  capabilities: readonly string[],
  realm: string,
  parts: Partial<NoCoiOwnerProgramList | NoCoiChildComposition>,
  fields: Field[],
): Mismatch | undefined {
  const groups = new Map<string, Lists>(GROUPS.map((id) => [id, 0]));
  for (const group of parts.builtins ?? [])
    if (group?.capability)
      groups.set(group.capability, ((groups.get(group.capability) ?? 0) | says(group)) as Lists);
  fields.push(['fetch', says(parts.fetch)], ['shell', says(parts.installShell)]);
  for (const [id, lists, from] of [...groups, ...fields] as Field[]) {
    const listed = capabilities.includes(id);
    if (lists !== (listed ? 2 : 1)) return [id, listed, from ? `${realm}'s ${from}` : realm, lists];
  }
}

/** Net's fields have no absence of their own: `undefined` is it, and net's group refuses by name. */
const net = (from: string, part: unknown): Field => ['net', part ? 2 : 1, from];

/**
 * At landing, before anything installs (ADR-0622): the program's and the child's parts against the
 * owner's capabilities, the part where listed, the absence where not. The first that disagrees, for the
 * owner to name. `child` `null`: its module did not load, which a child reports itself. What a JS host's
 * module leaves out reads as nothing listed.
 */
export function check(
  capabilities: readonly string[] | undefined,
  list: NoCoiOwnerProgramList | undefined,
  child: { readonly composition?: NoCoiChildComposition } | null | undefined,
): Mismatch | undefined {
  const ids = capabilities ?? [];
  const program = list ?? ({} as Partial<NoCoiOwnerProgramList>);
  const found = disagrees(ids, 'the program module', program, [net('net', program.net)]);
  if (found || child === null) return found;
  const parts = child?.composition ?? ({} as Partial<NoCoiChildComposition>);
  return disagrees(ids, 'the child module', parts, [
    net('installRegistry', parts.installRegistry),
    net('portsHoldLoop', parts.portsHoldLoop),
    net('watchPorts', parts.watchPorts),
    ['native-twins', says(parts.prepareTwins)],
  ]);
}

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
  const program = createRuntimeProgram();
  const runtime: typeof program = {
    ...program,
    // ADR-0748: the embedder's code, and what it schedules, is the page's. Frames from its first on: before it
    // there is no work of the page, and a program pays for none. Node's frame class too: an `AsyncResource`.
    evaluate: (request, post) => {
      if (!pageApart()) return program.evaluate(request, post); // the resident bin's (README §startBin)
      try {
        asyncLocalStorage();
      } catch {
        // A program froze `Promise` before: its slots stay unwrapped, the page's frames reach no further than an `await`.
        asyncLocalStorage();
      }
      return runInFrame(
        pageOwner,
        () => program.evaluate(request, post),
        undefined,
        [],
      ) as ReturnType<typeof program.evaluate>;
    },
  };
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
    isQuiet: () => !hasIoRequest(),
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
      onNodeProcessEnd(riftyProcess, resolve);
      const evaluate = async (): Promise<void> => {
        try {
          await runCommandEntry({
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
      resetNodeProcessExit(riftyProcess, true);
    }
  }
  return exitCode;
}
