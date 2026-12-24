import {
  type SyncRpcDispatcher,
  globalProcessManager,
  observeProcessTerminalOutcome,
} from '@riftydev/kernel';
import {
  NODE_ENTRY_BOOTSTRAP_PROTOCOL,
  type NodeEntryBootstrapPayload,
  buildNodeEntryWorkerEntry,
} from '@riftydev/runtime-js/builtins/node-entry-url';
import { NODE_PROCESS_IDENTITY, installRuntimeJsFsHandlers } from '@riftydev/runtime-js/internal';
import {
  type InstallRuntimeJsExecSyncOptions,
  installRuntimeJsExecSyncHandler,
} from '@riftydev/runtime-js/ipc/exec-sync-handler';
import type { FsSync, VfsMutationGuard } from '@riftydev/vfs';
import { isAbsolute, normalizePath } from '@riftydev/vfs/internal';
import { linkView } from '@riftydev/vfs/internal';
import { guestRootsLayout, resolveGuestPath } from '../workers/guest-layout.ts';
import {
  type OwnerChildAdmissionReservation,
  type ReserveOwnerChildAdmission,
  admitOwnerChild,
  projectOwnerChildRuntimeBindings,
} from '../workers/owner-child-admission.ts';

interface OwnerSyncRuntimeExecOptions {
  readonly getVfs?: () => FsSync;
  readonly runWorker?: NonNullable<InstallRuntimeJsExecSyncOptions['runWorker']>;
}

/** Serve one authoritative VFS to child fs calls and recursive node execution. */
export function installOwnerSyncRuntimeHandlers(
  dispatcher: SyncRpcDispatcher,
  getVfs: () => FsSync,
  mutationGuard?: VfsMutationGuard,
  execSync: OwnerSyncRuntimeExecOptions = {},
): void {
  const getExecSyncVfs = execSync.getVfs ?? getVfs;
  installRuntimeJsFsHandlers(dispatcher, getVfs, mutationGuard);
  installRuntimeJsExecSyncHandler(
    dispatcher,
    (path) => {
      // A script path through a link (`node_modules/.bin/x`) is read at its target (ADR-0596).
      const vfs = linkView(getExecSyncVfs());
      return vfs.existsSync(path) ? vfs.readFileBytesSync(path) : null;
    },
    execSync.runWorker === undefined ? {} : { runWorker: execSync.runWorker },
  );
}

function inheritedNodeRequest(raw: unknown) {
  const { entryPath, cwd, env, args, execArgv } = raw as Record<string, unknown>;
  const strings = (values: unknown): values is string[] =>
    Array.isArray(values) &&
    values.every((value) => typeof value === 'string' && !value.includes('\0'));
  const path = (value: unknown): value is string =>
    typeof value === 'string' &&
    !value.includes('\0') &&
    isAbsolute(value) &&
    normalizePath(value) === value;
  if (
    !path(entryPath) ||
    !path(cwd) ||
    !strings(args) ||
    !strings(execArgv) ||
    !env ||
    typeof env !== 'object' ||
    Array.isArray(env) ||
    !strings(Object.values(env))
  )
    throw new TypeError('spawnSync: invalid Node program');
  return { entryPath, cwd, env: env as Record<string, string>, args, execArgv };
}

/** Both the owner and recursive fs relay serve the blocked caller on its own ring. */
export function installInheritedNodeSpawn(
  dispatcher: SyncRpcDispatcher,
  reserve?: ReserveOwnerChildAdmission,
): void {
  dispatcher.register('spawnSync', async (raw, caller) => {
    if (!caller) throw new Error('spawnSync: missing caller');
    const { entryPath, cwd, env, args, execArgv } = inheritedNodeRequest(raw);
    let admission: OwnerChildAdmissionReservation | undefined;
    let child: Awaited<ReturnType<typeof globalProcessManager.spawnInheritedWorker>>;
    try {
      const command = ['node', ...execArgv, entryPath, ...args].join(' ');
      child = await globalProcessManager.spawnInheritedWorker(caller, command, async (entry) => {
        if (entry.kind !== 'url' || entry.bootstrap?.protocol !== NODE_ENTRY_BOOTSTRAP_PROTOCOL)
          throw new Error('spawnSync: expected Node caller');
        // The physical launch, never the RPC payload, selects the bootstrap, mounts and descriptors.
        const { hostRuntime, launch } = entry.bootstrap.payload as NodeEntryBootstrapPayload;
        const { remoteFsRoot, publicRoot } = launch;
        if (!launch.remoteFs || !remoteFsRoot || !publicRoot || launch.kind === 'worker-thread')
          throw new Error('spawnSync: expected remote Node program');
        const roots = { remoteFsRoot, publicRoot };
        let runtimeBindings = launch.runtimeBindings;
        if (reserve) {
          const resolved = resolveGuestPath(guestRootsLayout(roots, hostRuntime), entryPath);
          // Even a missing module outside the mounts starts Node. Its loader owns the diagnostic.
          admission = await reserve(resolved.kind === 'mount' ? resolved.owner : remoteFsRoot);
          admitOwnerChild(admission);
          runtimeBindings = projectOwnerChildRuntimeBindings(
            admission.snapshot.runtimeBindings,
            roots,
          );
        }
        return {
          entry: buildNodeEntryWorkerEntry(entry.url, hostRuntime, {
            kind: 'program',
            bin: false,
            nodeServe: true,
            remoteFs: true,
            ...roots,
            // The run's line discipline follows its foreground program, never this child.
            terminal: launch.terminal && { ...launch.terminal, rawModeRefused: true },
            previewScope: launch.previewScope,
            runtimeBindings,
            execArgv,
          }),
          argv: [NODE_PROCESS_IDENTITY.execPath, entryPath, ...args],
          cwd,
          env,
          serve: true,
        };
      });
    } catch (error) {
      admission?.abortBeforeSpawn(error);
      throw error;
    }
    const result = new Promise((resolve, reject) => {
      observeProcessTerminalOutcome(child, (outcome) => {
        child.once('close', () => {
          if (outcome.kind === 'peererror') reject(outcome.error);
          else resolve({ pid: child.pid, status: outcome.code, signal: outcome.signal });
        });
      });
    });
    try {
      admission?.commit();
    } catch (error) {
      child.kill('SIGTERM');
      await admission?.abortAfterChildSettlement(
        error,
        result.catch(() => {}),
      );
      throw error;
    }
    return result;
  });
}
