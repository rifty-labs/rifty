import { globalProcessManager } from '@riftydev/kernel';
import {
  assertProjectCommand,
  installChildCommandExecutor,
  noCoiNpmImageUrl,
  noCoiSandboxId,
} from '@riftydev/runtime-js/internal';
import { createShellChildCommands, setRepositoryLockScope } from '@riftydev/shell/child-commands';

/** Owner and child alike: `/bin/sh` is the rifty shell over the realm's sync mirror (ADR-0595). */
export function installProjectShell(): void {
  setRepositoryLockScope(noCoiSandboxId);
  installChildCommandExecutor(
    createShellChildCommands({
      signal: (pid, signal) => globalProcessManager.signal(pid, signal),
      assertCommand: (name) => assertProjectCommand(name),
      externalNpx: () => noCoiNpmImageUrl() !== undefined,
    }),
  );
}
