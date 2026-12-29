/** What a program blocks on runs in the owner's realm (ADR-0595 §6): the machine as the program sees it. */
import type { SyncRpcDispatcher } from '@riftydev/kernel';
import { RIFTY_ACCOUNT, installChildCommandExecutor } from '@riftydev/runtime-js/internal';
import { createShellChildCommands } from '@riftydev/shell/child-commands';
import type { FsSync, VfsMutationGuard } from '@riftydev/vfs';
import { npmCommands } from '../glue/npm-commands.ts';
import { installOwnerSyncRuntimeHandlers } from '../glue/owner-sync-runtime-handlers.ts';
import { processTable } from '../glue/shell-processes.ts';
import { type GuestRoots, createGuestLayout } from './guest-layout.ts';
import type { ReserveOwnerChildAdmission } from './owner-child-admission.ts';
import { createOwnerSyncNodeStart } from './owner-child-node-executor.ts';
import { createProjectTerminalNamespace } from './project-terminal-namespace.ts';

export function installOwnerChildCommands(
  dispatcher: SyncRpcDispatcher,
  machine: {
    readonly nodeEntryUrl: string;
    readonly nodeWorkerRuntimeEnv: Readonly<Record<string, string>>;
    readonly roots: () => GuestRoots;
    readonly reserveAdmission: ReserveOwnerChildAdmission;
    readonly npm: ReturnType<Parameters<typeof npmCommands>[0]>;
    readonly fileSystem: () => FsSync;
    readonly mutationGuard: VfsMutationGuard;
    readonly assertPortablePaths: (paths: readonly string[]) => void;
  },
): void {
  const { npm, roots, fileSystem, mutationGuard, assertPortablePaths } = machine;
  installOwnerSyncRuntimeHandlers(
    dispatcher,
    fileSystem,
    mutationGuard,
    createOwnerSyncNodeStart(
      machine.nodeEntryUrl,
      machine.nodeWorkerRuntimeEnv,
      roots,
      machine.reserveAdmission,
    ),
  );
  const guest = () => {
    const { publicRoot, remoteFsRoot } = roots();
    return createProjectTerminalNamespace({
      layout: createGuestLayout(publicRoot, remoteFsRoot, !!npm.npmImageUrl),
      fileSystem: fileSystem(),
      mutationGuard,
      assertPortablePaths,
    });
  };
  installChildCommandExecutor(
    createShellChildCommands({
      fileSystem: () => guest().fileSystem,
      writes: guest,
      uid: RIFTY_ACCOUNT.uid,
      processes: processTable,
      ...npmCommands(() => npm),
    }),
  );
}
