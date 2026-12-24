/**
 * Node-entry worker program run (Opt-Y, ADR-0137), started by the `kind:'url'`
 * entry `node-entry-bootstrap.ts`: runs a VFS Node program inside a kernel Worker
 * through the runtime-js module loader.
 *
 * Both the shell `.bin` executor and `child_process`/`execSync` spawn this: by
 * the time it runs, the kernel pre-entry hook (kernel-worker-entry.ts) has
 * installed the Node `process` shim, so we read the entry path from
 * `process.argv[1]` and run it via `runNodeEntry` — shebang stripped, relative
 * `import`/`require` resolved against the VFS, which the kernel's raw
 * `kind:'source'` (`new AsyncFunction`) path cannot do.
 *
 * VFS SELECTION (ADR-0150 — foreground CLI runs in a supervised child that reads
 * the owner fs over sync-RPC; KNOWN GAP closed): the entry-scoped launch
 * bootstrap selects the owner store as this realm's GLOBAL sync mirror via
 * `installRemoteSyncFs`. This ensures BOTH the module loader AND `node:fs`
 * builtins (which read `syncMirror()`) route to the owner over RPC — closing the
 * ENOENT gap that arose when only the loader received the remote VFS.
 *
 * The entry-scoped launch bootstrap marks `node_modules/.bin/<name>` launcher
 * shims (run their import target). Run-to-completion: when the entry's top-level
 * settles the realm exits and the kernel posts the exit code; a throw propagates
 * to the kernel worker-entry, which surfaces it on stderr (exit 1) — never silent.
 *
 * NOTE: `initBackend()` is NOT called here — the child reads AND WRITES the owner
 * store via fs.* sync-RPC (each handler atomic, serialized on the owner's single
 * JS thread), never opening its OWN OPFS handle. So the single-OPFS-writer
 * invariant holds (the owner is the only OPFS writer); the hazard avoided is a
 * SECOND OPFS handle, not all writes — a `node x.js` calling fs.writeFileSync does
 * write, over RPC.
 */

import { registerBuiltins } from '@riftydev/io';
import {
  getKernelDispatcher,
  globalProcessManager,
  readKernelProcessSpec,
  readKernelSyncApi,
} from '@riftydev/kernel';
import { dispatchToPort, listPorts, onRegistryChange, serveCrossRealmPreview } from '@riftydev/net';
import { netBuiltins } from '@riftydev/net/internal/builtins';
import { sqliteBuiltins } from '@riftydev/net/internal/sqlite-builtins';
import { readNodeEntryBootstrap } from '@riftydev/runtime-js/builtins/node-entry-url';
import {
  adoptNodeProcessBootstrap,
  postNodeProcessListeningControl,
} from '@riftydev/runtime-js/builtins/process';
import {
  type EsmTransformStore,
  awaitDrain,
  drainProgramEntry,
  exitNodeProcessAfterJobs,
  installChildCommandExecutor,
  installConsole,
  installRealmFunction,
  nodeEvalEntryOptions,
  runNodeEntry,
  startTtyMode,
} from '@riftydev/runtime-js/internal';
import {
  type TwinSubstitution,
  createTwinSubstitutionHook,
} from '@riftydev/runtime-js/internal/twin-substitution';
import { createShellChildCommands } from '@riftydev/shell/child-commands';
import { syncMirror } from '@riftydev/vfs/internal';
import { NPM_INSTALL, NPM_MOUNT, isNpmEntry, npmNodePrograms } from '../glue/npm-entry.ts';
import {
  installInheritedNodeSpawn,
  installOwnerSyncRuntimeHandlers,
} from '../glue/owner-sync-runtime-handlers.ts';
import { installSqliteFiles } from '../glue/sqlite-files.ts';
import { installSqliteRelay, sqliteCall } from '../glue/sqlite-owner.ts';
import { installSqliteWasmSyncProvider } from '../glue/sqlite-wasm-provider.ts';
import { guestEsmTransformStore } from './guest-esm-transform-store.ts';
import { installNodeEntryRemoteFs, nodeEntryTwins } from './node-entry-remote-fs.ts';
import { prepareNodeEntryRuntime } from './node-entry-runtime-preparation.ts';
import { runShProcess } from './node-entry-sh.ts';
import { runNodeProgramLifecycle } from './node-program-lifecycle.ts';
import {
  installNodeWorkerRuntimeConfig,
  readNodeWorkerRuntimeConfig,
} from './node-worker-runtime-config.ts';
import { relayNpmInstall } from './npm-install-route.ts';
import { enterNpm } from './npm-process.ts';
import { assertSingleRuntimeRealm } from './worker-runtime-globals.ts';

// The rest came with this realm's kernel worker entry.
registerBuiltins([netBuiltins, sqliteBuiltins]);

/** Run this realm's program to its end (the entry awaits it). */
export async function runNodeEntryBootstrap(): Promise<void> {
  assertSingleRuntimeRealm();
  const proc = globalThis.process;
  // ADR-0446 §6: the process's own `exit()`, captured before any user code can reassign
  // `process.exit` (vitest's pool workers do); a natural exit is `exitNodeProcessAfterJobs`.
  const nodeExit = proc.exit;
  adoptNodeProcessBootstrap(proc, globalProcessManager);
  const nodeEntryBootstrap = readNodeEntryBootstrap();
  const launch = nodeEntryBootstrap.launch;
  const nodeWorkerRuntimeConfig = readNodeWorkerRuntimeConfig(
    nodeEntryBootstrap.hostRuntime,
    'node-entry-bootstrap',
  );
  installNodeWorkerRuntimeConfig(nodeWorkerRuntimeConfig);
  const bin = launch.kind === 'program' && launch.bin;
  const nodeServe = launch.kind === 'eval' || (launch.kind === 'program' && launch.nodeServe);
  const previewScope = launch.kind === 'worker-thread' ? undefined : launch.previewScope;
  // `new Worker(source, { eval: true })`: the launch carries the program, no file does.
  const workerSource = launch.kind === 'worker-thread' ? launch.source : undefined;
  const hasNoFile = launch.kind === 'eval' || workerSource !== undefined;
  let entryPath = hasNoFile ? undefined : proc.argv[1];
  function requiredEntryPath(value: unknown): string {
    if (typeof value !== 'string' || value === '') {
      throw new Error('node-entry-bootstrap: missing entry path (process.argv[1])');
    }
    return value;
  }
  if (!hasNoFile) requiredEntryPath(entryPath);

  // A spawned Node CLI's console.log belongs on its stdout (kernel stdio port →
  // owner pty → terminal). Without this, console output vanishes into the worker
  // realm's devtools console (ADR-0150 — cowsay etc. print via console.log).
  installConsole({
    stdout: (chunk) => proc.stdout.write(chunk),
    stderr: (chunk) => proc.stderr.write(chunk),
  });

  // ADR-0150: a supervised child that reads the owner fs over sync-RPC makes the
  // owner store this realm's sync mirror — both the module loader AND node:fs read it.
  let twins: { twinSubstitution?: TwinSubstitution } = {};
  let esmTransformStore: EsmTransformStore | undefined;
  if (launch.remoteFs) {
    const syncApi = readKernelSyncApi();
    if (syncApi === null) {
      throw new Error('node-entry: remote owner fs requested but no kernel sync call published');
    }
    const remoteFs = installNodeEntryRemoteFs(
      syncApi.call,
      syncApi.callBinary,
      launch.remoteFsRoot,
      launch.publicRoot,
      !!nodeWorkerRuntimeConfig.npmImageUrl,
    );

    // This realm owns the dispatcher for every kernel Worker it creates. Relay
    // the upstream-authoritative mirror so a nested Worker can load its entry/fs
    // without double-applying remoteFsRoot. execSync's local ENOENT preflight
    // receives project-logical paths, so only its resolver uses the scoped mirror.
    const options = nodeEntryTwins(syncApi.call, entryPath);
    if (options) twins = { twinSubstitution: (vfs) => createTwinSubstitutionHook(vfs, options) };
    for (const method of ['twin.catalogue', 'twin.ensure', NPM_MOUNT])
      getKernelDispatcher().register(method, (request) => syncApi.call(method, request));
    getKernelDispatcher().register(
      NPM_INSTALL,
      relayNpmInstall((message) => syncApi.call(NPM_INSTALL, message)),
    );
    installInheritedNodeSpawn(getKernelDispatcher());
    esmTransformStore = guestEsmTransformStore(syncApi.call, syncApi.callBinary, {
      relayed: readKernelProcessSpec()?.relayed,
      ...(launch.remoteFsRoot === undefined ? {} : { remoteFsRoot: launch.remoteFsRoot }),
      ...(launch.publicRoot === undefined ? {} : { publicRoot: launch.publicRoot }),
      originalNpm: !!nodeWorkerRuntimeConfig.npmImageUrl,
    });
    installSqliteRelay(getKernelDispatcher(), sqliteCall(syncApi));
    installSqliteFiles(
      sqliteCall(syncApi),
      launch.remoteFsRoot,
      launch.publicRoot,
      !!nodeWorkerRuntimeConfig.npmImageUrl,
    );
    installOwnerSyncRuntimeHandlers(getKernelDispatcher(), () => remoteFs, undefined, {
      getVfs: () => syncMirror(),
    });
  }

  // This machine's `/bin/sh` is the rifty shell over this realm's sync mirror (ADR-0595);
  // the Shell itself loads on the first `sh` a guest runs.
  const { npmImageUrl, npmImageMode } = nodeWorkerRuntimeConfig;
  const npmFallback = !!npmImageUrl && npmImageMode === 'fallback';
  const originalNpm = !!npmImageUrl && !npmFallback;
  installChildCommandExecutor(
    createShellChildCommands({
      externalNpx: () => originalNpm,
      ...(originalNpm ? {} : { nodePrograms: () => npmNodePrograms(npmFallback) }),
    }),
  );

  // ADR-0618: a sh file runs first; its `exec node <file>` continues as this same process.
  if (launch.kind === 'program' && launch.sh !== undefined) {
    const next = await runShProcess(proc, launch.sh);
    if (next.kind === 'exit') return nodeExit(next.code);
    entryPath = next.entry;
    proc.argv = [proc.execPath, next.entry, ...next.args];
    proc.execArgv = [...next.execArgv];
    startTtyMode(proc);
  }

  if (launch.kind === 'program' && !originalNpm && isNpmEntry(requiredEntryPath(entryPath))) {
    const code = await enterNpm(requiredEntryPath(entryPath), proc, {
      install: (message) => readKernelSyncApi()!.call(NPM_INSTALL, message),
      ...(npmFallback ? { mount: () => void readKernelSyncApi()!.call(NPM_MOUNT, {}) } : {}),
    });
    if (code !== undefined) return nodeExit(code);
  }

  // Every recursive Node entry gets the same host-provided sqlite engine source.
  // Install before Vite prep and both run/serve branches: user code may require
  // node:sqlite immediately, and a late provider cannot repair a cached namespace.
  installSqliteWasmSyncProvider(nodeWorkerRuntimeConfig.sqliteWasmUrl);

  if (hasNoFile) {
    await prepareNodeEntryRuntime({
      kind: 'eval',
      root: proc.cwd(),
      runtimeBindings: launch.runtimeBindings ?? [],
      fs: syncMirror(),
    });
  } else {
    await prepareNodeEntryRuntime({
      bin,
      root: proc.cwd(),
      args: proc.argv.slice(2),
      entryPath: requiredEntryPath(entryPath),
      runtimeBindings: launch.runtimeBindings ?? [],
      fs: syncMirror(),
    });
  }

  installRealmFunction();

  /**
   * The entry, then its loop's drain (ADR-0594): a program's drain runs from launch, so an
   * ES module entry whose evaluation stalls ends; a source without a file (`-e`, an eval Worker)
   * drains after its run: it may first wait for the TypeScript compiler chunk.
   */
  const runEntryToDrain = (options?: Parameters<typeof awaitDrain>[0]): Promise<void> =>
    hasNoFile ? runEntry().then(() => awaitDrain(options)) : drainProgramEntry(runEntry(), options);

  const runEntry = (): Promise<void> =>
    launch.kind === 'eval'
      ? runNodeEntry({
          ...twins,
          ...nodeEvalEntryOptions(launch),
          vfs: syncMirror(),
          cwd: proc.cwd(),
        })
      : runNodeEntry({
          ...twins,
          vfs: syncMirror(),
          cwd: proc.cwd(),
          ...(workerSource === undefined
            ? {
                entryPath: requiredEntryPath(entryPath),
                bin,
                ...(esmTransformStore === undefined ? {} : { esmTransformStore }),
              }
            : { kind: 'worker-eval', source: workerSource }),
        });

  // `node <file>` server-capable path (ADR-0155): the child spawns serve:true, so
  // the bootstrap (not the kernel drain hook) owns the run-vs-serve decision. Net
  // builtins are registered unconditionally — http/net are needed both for
  // servers AND for client scripts that import them; the lifecycle decides
  // drain-exit from whether any ports or referenced runtime handles remain.
  //
  // The unhandledrejection trap + drain hook are ALREADY installed in this realm at
  // module top-level in kernel-worker-entry.ts (`installEventLoopKeepalive()`, beside
  // `installTimerGlobals()` — runs at worker module load, before any spawn; NOT in the
  // pre-entry hook). For a run-to-completion script (no listen) `awaitDrain` surfaces a
  // detached async rejection loudly (stderr + exit 1). The same drain remains
  // active while listening; a pending entry retains browser error reporting.
  //
  // `proc` is the ONE spec-seeded rich process the pre-entry seam installed (ADR-0157):
  // correct argv/cwd/stdin + fork-IPC `send`. No swap, so every entry path reads the
  // same runtime-owned flowing stdin and its loud unsupported pull/raw surfaces.
  // The worker-thread and execSync branches already have Buffer + nextTick from pre-entry;
  // a server-capable launch additionally serves its ports.
  if (nodeServe) {
    await runNodeProgramLifecycle({
      runEntry,
      listPorts: () => listPorts(),
      onPortsChange: (cb) => onRegistryChange(cb),
      // A serve-capable foreground process may be a real long-lived supervisor
      // (nodemon) whose referenced watcher/timer handles are its Node lifetime.
      // The owner signal/peer boundary remains the physical stop authority.
      drainFromLaunch: launch.kind !== 'eval',
      awaitDrain: () =>
        awaitDrain({ capMs: Number.POSITIVE_INFINITY, hasRef: () => listPorts().length > 0 }),
      servePreview: (port) =>
        serveCrossRealmPreview(
          port,
          async (request) => dispatchToPort(port, request),
          previewScope === undefined ? {} : { scope: previewScope },
        ),
      postListening: (ports) => postNodeProcessListeningControl(proc, ports, previewScope),
      exit: (...code) => nodeExit(...code),
      exitNaturally: () => exitNodeProcessAfterJobs(proc),
    });
  } else if (launch.kind === 'worker-thread') {
    // ADR-0446 §5: a worker thread ends when its loop drains — no cap, as in Node
    // (a referenced `parentPort` keeps it until terminate()) — then Node's exit.
    await runEntryToDrain({ capMs: Number.POSITIVE_INFINITY });
    await exitNodeProcessAfterJobs(proc);
  } else {
    // execSync `node <script>` child: Node's natural exit after the loop drains —
    // `'exit'` once, then `exitCode ?? 0` (ADR-0445 rule 6). The throw carries the code.
    await runEntryToDrain();
    await exitNodeProcessAfterJobs(proc);
  }
}
