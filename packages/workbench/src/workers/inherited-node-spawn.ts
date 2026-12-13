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
import { isAbsolute, normalizePath } from '@riftydev/vfs';
import { guestRootsLayout, resolveGuestPath } from './guest-layout.ts';
import {
  type OwnerChildAdmissionReservation,
  type ReserveOwnerChildAdmission,
  projectOwnerChildRuntimeBindings,
} from './owner-child-admission.ts';

function request(raw: unknown) {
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
    const { entryPath, cwd, env, args, execArgv } = request(raw);
    let admission: OwnerChildAdmissionReservation | undefined;
    let child: Awaited<ReturnType<typeof globalProcessManager.spawnInheritedWorker>>;
    try {
      child = await globalProcessManager.spawnInheritedWorker(caller, 'node', async (entry) => {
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
          const resolved = resolveGuestPath(guestRootsLayout(roots), entryPath);
          // Even a missing module outside the mounts starts Node. Its loader owns the diagnostic.
          admission = await reserve(resolved.kind === 'mount' ? resolved.owner : remoteFsRoot);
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
            terminal: launch.terminal,
            previewScope: launch.previewScope,
            runtimeBindings,
            execArgv,
          }),
          argv: ['rifty', entryPath, ...args],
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
