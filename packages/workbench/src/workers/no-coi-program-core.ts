/// <reference lib="webworker" />
/**
 * What runs a Node program in the no-COI owner: Node's globals, the module loader, `runBin`, over
 * the composition's Node list (ADR-0622), the child stage's. The owner core fetches it and the list
 * from its start, beside opening; ready never waits for them (ADR-0620). Module code does nothing:
 * `install` does, after opening.
 */
import { type BuiltinGroup, registerBuiltins } from '@riftydev/io';
import {
  resetNodeProcessExit,
  riftyProcess,
  setProcessCwd,
} from '@riftydev/runtime-js/builtins/process';
import {
  type NoCoiChildComposition,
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
  onNodeProcessEnd,
  openCommandStdio,
  runNodeEntry,
  takeUnhandledRejection,
} from '@riftydev/runtime-js/internal';
import {
  createRuntimeProgram,
  installRuntimeGlobals,
  installSharedMemoryTolerantTextDecoder,
  loadSelectedVmEngine,
} from '@riftydev/runtime-js/internal/runtime-worker';
import { syncMirror } from '@riftydev/vfs/internal';
import { declaredGapCause } from './declared-gap-cause.ts';
import { openNoCoiInvocationScope } from './no-coi-invocation-scope.ts';
import type { NoCoiNet } from './no-coi-net.ts';
import type { Lists, NoCoiNodeComposition } from './no-coi-owner-composition.ts';
import { runScriptChild } from './npm-script-child.ts';

const HostPromise = Promise;
const hostSetTimeout = globalThis.setTimeout.bind(globalThis);

type TwinSubstitution = NonNullable<RunNodeEntryOptions['twinSubstitution']>;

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

/**
 * 0 nothing (`undefined` is no absence: nothing would refuse by name), 1 the absence, 2 the part. A
 * shipped part carries its id: one in another's field lists neither.
 */
const says = (part: { readonly absent?: true; readonly capability?: string } | undefined, id?: string) =>
  part && (id === undefined || part.capability === id) ? (part.absent ? 1 : 2) : 0;

type Mismatch = [capability: string, listed: boolean, realm: string, lists: Lists];

/**
 * At landing, before anything installs (ADR-0622): the Node list against the composition's
 * capabilities, the part where listed, the absence where not; each group and each field on its own,
 * so a field never answers for a missing group. The first that disagrees, for the owner to name.
 * What a JS host's module leaves out reads as nothing listed.
 */
export function check(
  capabilities: readonly string[],
  child: { readonly composition?: NoCoiChildComposition } | undefined,
): Mismatch | undefined {
  const parts = (child?.composition ?? {}) as Partial<NoCoiChildComposition>;
  const groups = new Map<string, Lists>(GROUPS.map((id) => [id, 0]));
  for (const group of parts.builtins ?? [])
    if (group?.capability)
      groups.set(group.capability, ((groups.get(group.capability) ?? 0) | says(group)) as Lists);
  const fields: [string, Lists, string?][] = [
    ['fetch', says(parts.fetch)],
    ['shell', says(parts.shell, 'shell')],
    // Net's has no absence of its own: `undefined` is it, and net's group refuses by name.
    ['net', parts.net?.capability === 'net' ? 2 : parts.net ? 0 : 1, 'net'],
    ['native-twins', says(parts.twins, 'native-twins')],
  ];
  for (const [id, lists, from] of [...groups, ...fields] as [string, Lists, string?][]) {
    const listed = capabilities.includes(id);
    if (lists !== (listed ? 2 : 1))
      return [id, listed, from ? `the child module's ${from}` : 'the child module', lists];
  }
}

/** The owner realm becomes a Node realm: in main's order, every module of it evaluated first. */
export function install(list: NoCoiNodeComposition) {
  registerBuiltins(list.builtins);
  // QuickJS, where selected (ADR-0142): its WASM before the first program, as boot did on main.
  const vmEngine = loadSelectedVmEngine();
  installRuntimeGlobals(list.fetch);
  installSharedMemoryTolerantTextDecoder();
  installEventLoopKeepalive();
  // ADR-0594 §7: this realm outlives its runs; a pending import holds the loop, as on main.
  markSharedRealm();
  list.shell.install();
  // Node's fetch is in since the globals (`installRuntimeGlobals`); the streaming-Wasm ceiling now.
  installWebAssemblyStreamingCeilings(globalThis.WebAssembly);
  installHostAsyncKeepalive();
  // After what reads the browser's names, before the console's `require` (ADR-0703).
  installGuestRealm(true);
  const runtime = createRuntimeProgram();
  return { runtime, vmEngine, runBin, runScriptChild, net: list.net?.program, twins: list.twins };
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
      resetNodeProcessExit(riftyProcess, true);
    }
  }
  return exitCode;
}
