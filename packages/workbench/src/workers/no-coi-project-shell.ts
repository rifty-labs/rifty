import {
  assertProjectCommand,
  installChildCommandExecutor,
  noCoiNpmImageUrl,
  noCoiSandboxId,
} from '@riftydev/runtime-js/internal';
import { createShellChildCommands, setRepositoryLockScope } from '@riftydev/shell/child-commands';
import { processTable } from '../glue/shell-processes.ts';

/** Owner and child alike: `/bin/sh` is the rifty shell over the realm's sync mirror (ADR-0595). */
export function installProjectShell(): void {
  setRepositoryLockScope(noCoiSandboxId);
  installChildCommandExecutor(
    createShellChildCommands({
      processes: processTable,
      assertCommand: (name) => assertProjectCommand(name),
      externalNpx: () => noCoiNpmImageUrl() !== undefined,
    }),
  );
}
