/// <reference lib="webworker" />
/**
 * What runs a Node program in the no-COI owner: Node's globals, the module loader, `runBin`, over
 * the builtin groups, shell installer, net and fetch its composition's program module lists (ADR-0622). The
 * owner fetches it from its start, beside opening; ready never waits for it (ADR-0620). Module code
 * does nothing: `install` does, after opening.
 */
import { type BuiltinGroup, registerBuiltins } from '@riftydev/io';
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
  installEventLoopKeepalive,
  installHostAsyncKeepalive,
  installWebAssemblyStreamingCeilings,
  markSharedRealm,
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
import type { Lists } from './no-coi-owner-composition.ts';
import { runScriptChild } from './npm-script-child.ts';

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

/** The capabilities with a part in every Node realm: the groups', then the lists' fields'. */
const NODE_REALM = [
  'child-process',
  'worker-threads',
  'readline',
  'web-streams',
  'vm',
  'wasi',
  'zlib',
  'net',
  'fetch',
  'shell',
];

/** A realm's capabilities, each its absence (1), its part (2) or both (3): a group's own, a field's. */
function stated(groups: readonly BuiltinGroup[], fields: [string, unknown][]): Map<string, Lists> {
  const lists = new Map<string, Lists>();
  for (const [id, part] of [...groups.map((group) => [group.capability, group]), ...fields])
    if (typeof id === 'string')
      lists.set(id, ((lists.get(id) ?? 0) | (!part || (part as Absence).absent ? 1 : 2)) as Lists);
  return lists;
}
type Absence = { readonly absent?: true };

/**
 * At landing, before anything installs (ADR-0622): the program's and the child's parts against the
 * owner's capabilities. Each capability a realm has a part for is its part where listed, its absence
 * where not. The first that disagrees, for the owner to name: capability, listed, realm, what it lists.
 */
export function check(
  capabilities: readonly string[],
  list: NoCoiOwnerProgramList,
  child: NoCoiChildComposition | undefined,
): [string, boolean, string, Lists] | undefined {
  const fields = (realm: NoCoiOwnerProgramList | NoCoiChildComposition): [string, unknown][] => [
    ['fetch', realm.fetch],
    ['shell', realm.installShell],
  ];
  const realms: [string, Map<string, Lists>, string[]][] = [
    ['the program module', stated(list.builtins, [...fields(list), ['net', list.net]]), NODE_REALM],
  ];
  if (child)
    realms.push([
      'the child module',
      stated(child.builtins, [
        ...fields(child),
        ['net', child.installRegistry],
        ['net', child.portsHoldLoop],
        ['net', child.watchPorts],
        ['native-twins', child.prepareTwins],
      ]),
      [...NODE_REALM, 'native-twins'],
    ]);
  for (const [realm, lists, ids] of realms)
    for (const id of new Set([...ids, ...lists.keys()])) {
      const listed = capabilities.includes(id);
      const says = lists.get(id) ?? 0;
      if (says !== (listed ? 2 : 1)) return [id, listed, realm, says];
    }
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
  const runtime = createRuntimeProgram();
  // Node's fetch is in since the globals (`installRuntimeGlobals`); the streaming-Wasm ceiling now.
  installWebAssemblyStreamingCeilings(globalThis.WebAssembly);
  installHostAsyncKeepalive();
  return { runtime, vmEngine, runBin, runScriptChild, net: list.net };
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
    await runNodeEntry({
      vfs: syncMirror(),
      entryPath: input.binPath,
      cwd: input.cwd,
      bin: true,
      twinSubstitution,
    });
    await awaitDrain({ hasRef: own?.holdLoop });
    // Natural exit (ADR-0445 rule 6): `'exit'` once, the jobs its listeners queued, then
    // `exitCode ?? 0`; it rejects with its signal.
    await exitNodeProcessAfterJobs(riftyProcess);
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
      settled({ ...restored, retire: restored.retire || open });
      // The realm runs on: what the page evaluates next is no part of a process that ended.
      resetNodeProcessExit(riftyProcess);
    }
  }
  return exitCode;
}
