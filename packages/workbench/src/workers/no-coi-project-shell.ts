import {
  RIFTY_ACCOUNT,
  assertProjectCommand,
  installChildCommandExecutor,
  noCoiNpmFallback,
  noCoiNpmImageUrl,
  noCoiSandboxId,
} from '@riftydev/runtime-js/internal';
import { createShellChildCommands, setRepositoryLockScope } from '@riftydev/shell/child-commands';
import { installNoCoiSqliteFiles } from '../glue/no-coi-sqlite-files.ts';
import { npmCommands } from '../glue/npm-commands.ts';
import { processTable } from '../glue/shell-processes.ts';

/** The npm image is the only npm (`npmImageMode: 'replace'`). */
export function originalNpm(): boolean {
  return noCoiNpmImageUrl() !== undefined && noCoiNpmFallback() === undefined;
}

/** Owner and child alike: `/bin/sh` is the rifty shell over the realm's sync mirror (ADR-0595), and its SQLite's files. */
export function installProjectShell(): void {
  setRepositoryLockScope(noCoiSandboxId);
  installNoCoiSqliteFiles();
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
