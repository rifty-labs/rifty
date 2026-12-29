import {
  type BuiltinGroup,
  type PageMemory,
  browserGlobals,
  inheritPageMemory,
  registerBuiltins,
} from '@riftydev/io';
import {
  type KernelProcessSpec,
  type KernelSyncApi,
  globalProcessManager,
  publishKernelEntryBootstrap,
  publishKernelProcessSpec,
  publishKernelSyncApi,
} from '@riftydev/kernel';
import {
  type NodeFetch,
  installFetchGlobals,
  installWebAssemblyStreamingCeilings,
} from '../builtins/fetch-globals.ts';
import { refreshRuntimeJsProcessBuiltin } from '../builtins/groups/base.ts';
import { installHostAsyncKeepalive } from '../builtins/host-async-keepalive.ts';
import {
  type NodeEntryTerminalBootstrap,
  buildNodeEntryWorkerEntry,
} from '../builtins/node-entry-runtime-config.ts';
import { runNodeEntry } from '../builtins/node-entry.ts';
import { setActiveNodeProcessBootstrap } from '../builtins/process-bootstrap-identity.ts';
import { type NodeProcess, bindNodeProcessDescendantAuthority } from '../builtins/process.ts';
import { installTimerGlobals } from '../builtins/timers.ts';
import { setVmEngineOverride } from '../builtins/vm/engine-name.ts';
import {
  awaitDrain,
  drainProgramEntry,
  exitNodeProcessAfterJobs,
} from '../internal/event-loop-keepalive.ts';
import { installGuestRealm } from '../internal/guest-realm.ts';
import { installEventLoopKeepalive } from '../internal/realm-error-traps.ts';
import type { TwinSubstitution } from '../module-loader/twin-substitution.ts';
import { nodeEvalEntryOptions } from '../node-cli-invocation.ts';
import { installConsole } from '../repl/console.ts';
import { type ReplyFileOffer, openReplyFile, sayReplyPath } from './child-reply-file.ts';
import { setNoCoiChildHostPort } from './no-coi-child-host.ts';
import {
  type NoCoiChildTransport,
  REPLY_TIMEOUT_MS,
  createNoCoiChildSyncApi,
  setNoCoiChildTransport,
} from './no-coi-child-transport.ts';
import { installNodeRuntime } from './node-runtime.ts';
import { installRemoteSyncFs } from './sync-rpc-fs.ts';

export interface NoCoiChildInit {
  readonly pageMemory?: PageMemory;
  readonly type: 'no-coi-child-init';
  /** The owner's, at the Worker's start. */
  readonly replies?: ReplyFileOffer;
  readonly transport: NoCoiChildTransport;
  readonly pid: number;
  readonly ppid: number;
  readonly argv: readonly string[];
  readonly cwd: string;
  readonly env: Readonly<Record<string, string>>;
  readonly ipc: 'none' | 'json' | 'advanced';
  readonly execArgv: readonly string[];
  readonly terminal: NodeEntryTerminalBootstrap | undefined;
  /** `node -e/-p`, or the program on stdin: run it instead of `argv[1]`. */
  readonly eval?: {
    readonly source: string;
    readonly fromStdin?: true;
    readonly print: boolean;
    readonly execArgv: readonly string[];
  };
  /** The parent's selection, as it stands. */
  readonly vmEngine: string;
}

/**
 * A capability's Node part or its absence (ADR-0622), as the package that ships it exports it: its id
 * on it, `absent` on an absence. A host hands the value; it never labels one.
 */
interface Part<C extends string> {
  readonly capability: C;
  readonly absent?: true;
}

/** `shell`: this realm's child-process commands, `#!`/PATH exec, with `sh` where the shell is. */
export interface NoCoiShellPart extends Part<'shell'> {
  readonly install: () => void;
  /** An entry the shell sends to node (`npm` → `node …/npm-cli.js`) that the host answers: its exit code. */
  readonly enterProgram?: (entry: string, call: KernelSyncApi['call']) => Promise<number | undefined>;
}

/** `net` in both Node realms: the child's registry route and ports, the owner program's `program`. */
export interface NoCoiNetPart<Program = unknown> extends Part<'net'> {
  readonly installRegistry: (config: string) => void;
  readonly portsHoldLoop: () => boolean;
  /** Hands `tell` the ports this realm has open, as they change: the owner waits for them. */
  readonly watchPorts: (tell: (ports: readonly number[]) => void) => void;
  readonly program: Program;
}

/** `native-twins`: each child launch's twin substitution, and the owner's preparation (`owner`). */
export interface NoCoiTwinsPart<Owner = unknown> extends Part<'native-twins'> {
  readonly launch: (
    call: KernelSyncApi['call'],
    cwd: string,
    entry?: string,
  ) => Promise<TwinSubstitution>;
  readonly owner: Owner;
}

/**
 * The Node list (ADR-0622): one for both Node realms, the owner's programs and every child. The
 * owner checks it against its capabilities before any program. Each capability once: a group carries
 * its id, every other part is a shipped value carrying its own. `fetch`, Node's (`nodeFetch`) or its
 * absence (`fetchAbsent`); `net` `undefined`: its absence (`netAbsent` in `builtins` refuses by name).
 */
export interface NoCoiChildComposition<Program = unknown, Owner = unknown> {
  /** The realm's builtin groups or their absences, in `module.builtinModules`' order (ADR-0616). */
  readonly builtins: readonly BuiltinGroup[];
  readonly shell: NoCoiShellPart;
  readonly fetch: NodeFetch;
  readonly net: NoCoiNetPart<Program> | undefined;
  readonly twins: NoCoiTwinsPart<Owner>;
}

/** The child starter: stock's child entry and every set's call it with their list. */
export function installNoCoiChildWorker({
  builtins,
  shell,
  fetch,
  net,
  twins: { launch: prepareTwins },
}: NoCoiChildComposition): void {
  const { installRegistry, portsHoldLoop, watchPorts } = net ?? {};
  const { enterProgram } = shell;
  registerBuiltins(builtins);
  shell.install();
  const scope = browserGlobals() as unknown as DedicatedWorkerGlobalScope;
  const listener = (event: MessageEvent<NoCoiChildInit>): void => {
    if (event.data?.type !== 'no-coi-child-init') return;
    scope.removeEventListener('message', listener as EventListener);
    const [control, stdin, host] = event.ports;
    if (!control || !stdin || !host)
      throw new Error('no-COI child requires control, stdin and host ports');
    setNoCoiChildHostPort(host);
    watchPorts?.((ports) => host.postMessage({ ports }));
    const init = event.data;
    const write = (stream: 'stdout' | 'stderr', bytes: Uint8Array): void =>
      control.postMessage({ kind: stream, bytes });
    void (async () => {
      // An entry without net has nothing that routes to it (ADR-0622).
      if (init.transport.httpRegistry !== undefined) installRegistry?.(init.transport.httpRegistry);
      const byFile = await openReplyFile(init.replies, REPLY_TIMEOUT_MS);
      const refused = typeof byFile === 'string' ? byFile : undefined;
      sayReplyPath(refused);
      const api = createNoCoiChildSyncApi(
        init.transport.endpoint,
        typeof byFile === 'string' ? undefined : byFile,
      );
      setNoCoiChildTransport(init.transport, api.call);
      Object.defineProperty(globalThis, Symbol.for('rifty.runtime-js.sandbox-toolchain.v1'), {
        value: true,
      });
      setVmEngineOverride(init.vmEngine);
      publishKernelSyncApi(api);
      const vfs = installRemoteSyncFs(api.call, api.callBinary);
      const terminal = init.terminal ? { terminal: init.terminal } : {};
      const entry = buildNodeEntryWorkerEntry(
        init.transport.workerUrl,
        { RIFTY_CHILD_TRANSPORT: 'service-worker' },
        // An eval child's launch carries its `-e/-p <source>` as `process.execArgv`, as Node's.
        init.eval === undefined
          ? {
              kind: 'program',
              bin: false,
              remoteFs: true,
              nodeServe: false,
              ipc: init.ipc,
              execArgv: init.execArgv,
              ...terminal,
            }
          : {
              kind: 'eval',
              ...init.eval,
              ipc: init.ipc,
              remoteFs: true,
              ...terminal,
            },
      );
      publishKernelEntryBootstrap(entry.bootstrap ?? null);
      const spec: KernelProcessSpec = {
        pid: init.pid,
        ppid: init.ppid,
        argv: init.argv,
        env: init.env,
        cwd: init.cwd,
        stdio: {
          stdout: { write: (bytes) => write('stdout', bytes) },
          stderr: { write: (bytes) => write('stderr', bytes) },
          stdin,
          ipc: control,
        },
      };
      // The process starts the IPC port. Finish lazy imports first so an immediate
      // send and disconnect stay queued until the entry can attach its listener.
      const twins = {
        twinSubstitution: await prepareTwins(api.call, init.cwd, init.eval ? undefined : init.argv[1]),
      };
      publishKernelProcessSpec(spec);
      inheritPageMemory(init.pageMemory);
      await installNodeRuntime(spec, fetch);
      const proc = (globalThis as unknown as { process: NodeProcess }).process;
      setActiveNodeProcessBootstrap(proc, true);
      bindNodeProcessDescendantAuthority(proc, globalProcessManager);
      refreshRuntimeJsProcessBuiltin();
      installTimerGlobals();
      installEventLoopKeepalive();
      installWebAssemblyStreamingCeilings(globalThis.WebAssembly);
      installFetchGlobals(fetch);
      installHostAsyncKeepalive();
      installConsole({
        stdout: (text) => proc.stdout.write(text),
        stderr: (text) => proc.stderr.write(text),
      });
      installGuestRealm();
      const drain = { hasRef: portsHoldLoop };
      if (init.eval !== undefined) {
        await runNodeEntry({
          ...nodeEvalEntryOptions(init.eval),
          ...twins,
          vfs,
          cwd: init.cwd,
        });
        await awaitDrain(drain);
      } else {
        const entryPath = init.argv[1];
        if (entryPath === undefined) throw new Error('child entry is missing');
        const code = await enterProgram?.(entryPath, api.call);
        if (code !== undefined) proc.exit(code);
        // ADR-0594: the drain runs from launch; a stalled ES module entry ends at it.
        await drainProgramEntry(runNodeEntry({ vfs, entryPath, cwd: init.cwd, ...twins }), drain);
      }
      await exitNodeProcessAfterJobs(proc);
    })().catch((error: unknown) => {
      const exit = error as { code?: unknown; exitCode?: unknown };
      if (exit?.code === 'RIFTY_PROCESS_EXIT' && typeof exit.exitCode === 'number') {
        control.postMessage({ kind: 'control:self-exit', code: exit.exitCode });
      } else {
        write(
          'stderr',
          new TextEncoder().encode(
            `${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`,
          ),
        );
        control.postMessage({ kind: 'control:self-exit', code: 1 });
      }
    });
  };
  scope.addEventListener('message', listener as EventListener);
  // A host wrapper may load this module dynamically after Worker message dispatch starts.
  scope.postMessage({ type: 'no-coi-child-ready' });
}
