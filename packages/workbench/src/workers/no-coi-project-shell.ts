import {
  RIFTY_ACCOUNT,
  assertProjectCommand,
  installChildCommandExecutor,
  noCoiNpmFallback,
  noCoiNpmImageUrl,
  noCoiSandboxId,
} from '@riftydev/runtime-js/internal';
import { createShellChildCommands, setRepositoryLockScope } from '@riftydev/shell/child-commands';
import { npmCommands } from '../glue/npm-commands.ts';
import { processTable } from '../glue/shell-processes.ts';

/** The npm image is the only npm (`npmImageMode: 'replace'`). */
export function originalNpm(): boolean {
  return noCoiNpmImageUrl() !== undefined && noCoiNpmFallback() === undefined;
}

/** Owner and child alike: `/bin/sh` is the rifty shell over the realm's sync mirror (ADR-0595). */
export function installProjectShell(): void {
  setRepositoryLockScope(noCoiSandboxId);
  installChildCommandExecutor(
    createShellChildCommands({
      uid: RIFTY_ACCOUNT.uid,
      processes: processTable,
      assertCommand: (name) => assertProjectCommand(name),
      ...npmCommands(() => ({
        npmImageUrl: noCoiNpmImageUrl(),
        npmImageMode: noCoiNpmFallback() === undefined ? 'replace' : 'fallback',
      })),
    }),
  );
}
