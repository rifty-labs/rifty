/// <reference lib="webworker" />
/**
 * Supervised dev-server child entry (ADR-0150 P6b) — a kind:'url' worker the
 * OWNER spawns (serve:true) to run the dev server out of the owner thread. It
 * reads+writes the owner store over fs.* sync-RPC (RIFTY_REMOTE_FS=1, like
 * node-entry-bootstrap), owns listen() + serveCrossRealmPreview, and talks to
 * the owner over fork-IPC (rifty:dev-ready/error/snapshot/ports from here).
 *
 * NOT here: initBackend()/OPFS (child reads via RPC — single-writer is the owner);
 * the pty server / shell / owner serve-bridges (those stay on the owner).
 * Env is read from readKernelProcessSpec() (the installProcessGlobals clobber-safe
 * source), never globalThis.process.env.
 */
import { registerBuiltins } from '@riftydev/io';
import { getKernelDispatcher, readKernelProcessSpec, readKernelSyncApi } from '@riftydev/kernel';
import { netBuiltins } from '@riftydev/net/internal/builtins';
import { sqliteBuiltins } from '@riftydev/net/internal/sqlite-builtins';
import {
  applyNodeProcessTerminalBootstrap,
  setProcessCwd,
} from '@riftydev/runtime-js/builtins/process';
import {
  installChildCommandExecutor,
  installConsole,
  installRemoteSyncFs,
} from '@riftydev/runtime-js/internal';
import { createShellChildCommands } from '@riftydev/shell/child-commands';
import { syncMirror } from '@riftydev/vfs/internal';
import { setSyncMirror } from '@riftydev/vfs/internal';
import { npmCommands } from '../glue/npm-entry.ts';
import { installOwnerSyncRuntimeHandlers } from '../glue/owner-sync-runtime-handlers.ts';
import { installSqliteFiles } from '../glue/sqlite-files.ts';
import { installSqliteRelay, sqliteCall } from '../glue/sqlite-owner.ts';
import { installSqliteWasmSyncProvider } from '../glue/sqlite-wasm-provider.ts';
import { bootDevServer } from './dev-server-boot.ts';
import { readDevServerChildConfig } from './dev-server-child-config.ts';
import type { DevServerHandle } from './dev-server-controller.ts';
import { createGuestLayout } from './guest-layout.ts';
import { prepareNodeEntryRuntime } from './node-entry-runtime-preparation.ts';
import { installNodeWorkerRuntimeConfig } from './node-worker-runtime-config.ts';
import { relayNpm } from './npm-install-route.ts';
import { ProjectTerminalFsSync } from './project-terminal-namespace.ts';
import {
  type KernelIpc,
  assertSingleRuntimeRealm,
  installRuntimeGlobals,
} from './worker-runtime-globals.ts';

async function bootstrapDevServerChild(): Promise<void> {
  assertSingleRuntimeRealm();
  // The rest came with this realm's kernel worker entry.
  registerBuiltins([netBuiltins, sqliteBuiltins]);

  const c = readDevServerChildConfig();
  const env = { ...(readKernelProcessSpec()?.env ?? globalThis.process.env) };
  const kernelIpc: KernelIpc = installRuntimeGlobals();
  applyNodeProcessTerminalBootstrap(globalThis.process, c.terminal);
  globalThis.process.env = env;

  installNodeWorkerRuntimeConfig(
    c.nodeWorkerRuntime,
    c.remoteFsRoot === undefined || c.publicRoot === undefined
      ? undefined
      : { remoteFsRoot: c.remoteFsRoot, publicRoot: c.publicRoot },
  );
  // node:sqlite self-initializes at first require using the inherited asset.
  installSqliteWasmSyncProvider(c.nodeWorkerRuntime.sqliteWasmUrl);

  const proc = globalThis.process;
  installConsole({
    stdout: (chunk) => proc.stdout.write(chunk),
    stderr: (chunk) => proc.stderr.write(chunk),
  });

  const syncApi = readKernelSyncApi();
  if (syncApi === null) {
    throw new Error(
      'dev-server-child: no kernel sync call published — cannot reach the owner store',
    );
  }
  const ownerRemoteFs = installRemoteSyncFs(syncApi.call, syncApi.callBinary);
  const layout =
    c.remoteFsRoot === undefined || c.publicRoot === undefined
      ? undefined
      : createGuestLayout(c.publicRoot, c.remoteFsRoot, !!c.nodeWorkerRuntime.npmImageUrl);
  const remoteFs = layout ? new ProjectTerminalFsSync(ownerRemoteFs, layout) : ownerRemoteFs;
  setSyncMirror(remoteFs);
  installSqliteFiles(sqliteCall(syncApi), c.remoteFsRoot, c.publicRoot);
  await prepareNodeEntryRuntime({
    bin: false,
    root: c.cfg.root,
    args: [],
    entryPath: c.cfg.entryPath,
    runtimeBindings: c.runtimeBindings ?? [],
    // The realm's view: links followed in the guest namespace (ADR-0596).
    fs: syncMirror(),
  });
  // A node-server child may spawn nested workers whose `fs.*` sync-RPC calls
  // land on THIS realm's dispatcher. The child has no OPFS of its own
  // (single-writer is the owner), so register the fs handlers backed by our own
  // remote view: the child becomes a fs RELAY that forwards a nested worker's
  // `fs.statOrNull`/reads to the owner store.
  installSqliteRelay(getKernelDispatcher(), sqliteCall(syncApi), layout);
  installOwnerSyncRuntimeHandlers(getKernelDispatcher(), () => remoteFs);
  // As a node child's realm (ADR-0595): a config or plugin's `exec('git …')`, `exec('npm …')`.
  relayNpm(getKernelDispatcher(), syncApi.call);
  installChildCommandExecutor(createShellChildCommands(npmCommands(() => c.nodeWorkerRuntime)));

  setProcessCwd(c.cfg.root);

  const send = (message: unknown): void => {
    kernelIpc.send?.(message);
  };

  try {
    const handle: DevServerHandle = await bootDevServer({
      cfg: c.cfg,
      previewScope: c.previewScope,
      publishSnapshot: () => send({ type: 'rifty:dev-snapshot' }),
      log: (chunk, stream) => proc[stream].write(chunk),
    });
    send({
      type: 'rifty:dev-ready',
      port: handle.port,
      ...(c.previewScope === undefined ? {} : { previewScope: c.previewScope }),
    });
    // Post-ready port tracking:
    // the entry may `server.close()` / re-listen — repost the FULL set on every
    // net-registry change so the owner's pill follows reality. The boot port's
    // bridge is owned by the stop handle (no-op teardown seeded); a NEW port gets
    // its own cross-realm bridge here.
    const { onRegistryChange, listPorts, serveCrossRealmPreview, dispatchToPort } = await import(
      '@riftydev/net'
    );
    const { watchServedPorts } = await import('./port-watch.ts');
    watchServedPorts({
      listPorts,
      subscribe: (cb) => onRegistryChange(cb),
      servePreview: (port) =>
        serveCrossRealmPreview(
          port,
          async (request) => dispatchToPort(port, request),
          c.previewScope === undefined ? {} : { scope: c.previewScope },
        ),
      post: (ports) =>
        send({
          type: 'rifty:dev-ports',
          ports,
          ...(c.previewScope === undefined ? {} : { previewScope: c.previewScope }),
        }),
      served: new Map([[handle.port, () => {}]]),
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    proc.stderr.write(`${err instanceof Error && err.stack ? err.stack : message}\n`);
    send({ type: 'rifty:dev-error', message });
    throw err;
  }
}

// Real worker only: the kernel publishes the process spec per spawn; under vitest
// it is null, so importing this module never boots (and never triggers the heavy
// register/net paths inside the fn).
if (readKernelProcessSpec() !== null) {
  await bootstrapDevServerChild();
}
