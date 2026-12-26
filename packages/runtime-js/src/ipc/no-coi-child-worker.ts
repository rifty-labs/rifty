import { type PageMemory, browserGlobals, inheritPageMemory } from '@riftydev/io';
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
import { fatalReportText } from '../builtins/process-lifecycle-events.ts';
import { type NodeProcess, bindNodeProcessDescendantAuthority } from '../builtins/process.ts';
import { installTimerGlobals } from '../builtins/timers.ts';
import { setVmEngineOverride } from '../builtins/vm/engine-name.ts';
import {
  awaitProgramDrain,
  drainProgramEntry,
  exitNodeProcessAfterJobs,
} from '../internal/event-loop-keepalive.ts';
import { installGuestRealm } from '../internal/guest-realm.ts';
import { installEventLoopKeepalive } from '../internal/realm-error-traps.ts';
import type { TwinSubstitution } from '../module-loader/twin-substitution.ts';
import { nodeEvalEntryOptions } from '../node-cli-invocation.ts';
import { installConsole } from '../repl/console.ts';
import { setNoCoiChildHostPort } from './no-coi-child-host.ts';
import {
  type NoCoiChildTransport,
  createNoCoiChildSyncApi,
  setNoCoiChildTransport,
} from './no-coi-child-transport.ts';
import { installNodeRuntime } from './node-runtime.ts';
import { installRemoteSyncFs } from './sync-rpc-fs.ts';

export interface NoCoiChildInit {
  readonly pageMemory?: PageMemory;
  readonly type: 'no-coi-child-init';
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
 * Each entry states its parts (ADR-0622): `installRegistry` and `portsHoldLoop`, net's or `undefined`
 * (an entry without net); `fetch`, Node's (`nodeFetch`) or its absence (`fetchAbsent`).
 */
export function installNoCoiChildWorker(
  installRegistry: ((config: string) => void) | undefined,
  fetch: NodeFetch,
  portsHoldLoop: (() => boolean) | undefined,
  prepareTwins?: (
    call: KernelSyncApi['call'],
    cwd: string,
    entry?: string,
  ) => Promise<TwinSubstitution>,
  /** An entry the host answers itself: its exit code; `undefined`: node runs it. */
  enterProgram?: (entry: string, call: KernelSyncApi['call']) => Promise<number | undefined>,
): void {
  const scope = browserGlobals() as unknown as DedicatedWorkerGlobalScope;
  const listener = (event: MessageEvent<NoCoiChildInit>): void => {
    if (event.data?.type !== 'no-coi-child-init') return;
    scope.removeEventListener('message', listener as EventListener);
    const [control, stdin, host] = event.ports;
    if (!control || !stdin || !host)
      throw new Error('no-COI child requires control, stdin and host ports');
    setNoCoiChildHostPort(host);
    const init = event.data;
    const write = (stream: 'stdout' | 'stderr', bytes: Uint8Array): void =>
      control.postMessage({ kind: stream, bytes });
    void (async () => {
      // An entry without net has nothing that routes to it (ADR-0622).
      if (init.transport.httpRegistry !== undefined) installRegistry?.(init.transport.httpRegistry);
      const api = createNoCoiChildSyncApi(init.transport.endpoint);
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
      const twins = prepareTwins
        ? {
            twinSubstitution: await prepareTwins(
              api.call,
              init.cwd,
              init.eval ? undefined : init.argv[1],
            ),
          }
        : {};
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
      if (init.eval !== undefined) {
        await runNodeEntry({
          ...nodeEvalEntryOptions(init.eval),
          ...twins,
          vfs,
          cwd: init.cwd,
        });
        await awaitProgramDrain(portsHoldLoop);
      } else {
        const entryPath = init.argv[1];
        if (entryPath === undefined) throw new Error('child entry is missing');
        const code = await enterProgram?.(entryPath, api.call);
        if (code !== undefined) proc.exit(code);
        // ADR-0594: the drain runs from launch; a stalled ES module entry ends at it.
        await drainProgramEntry(runNodeEntry({ vfs, entryPath, cwd: init.cwd, ...twins }), {
          hasRef: portsHoldLoop,
        });
      }
      // In one frame: the browser's own report goes by the owner, and may come after the exit.
      await exitNodeProcessAfterJobs(proc, (error, code) => {
        const report = new TextEncoder().encode(fatalReportText(error));
        control.postMessage({ kind: 'control:self-exit', code, report });
      });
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
