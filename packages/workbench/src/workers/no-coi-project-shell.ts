import { globalProcessManager } from '@riftydev/kernel';
import {
  assertProjectCommand,
  installChildCommandExecutor,
  noCoiNpmFallback,
  noCoiNpmImageUrl,
  noCoiSandboxId,
} from '@riftydev/runtime-js/internal';
import { createShellChildCommands, setRepositoryLockScope } from '@riftydev/shell/child-commands';
import { npmCommands } from '../glue/npm-entry.ts';

/** The npm image is the only npm (`npmImageMode: 'replace'`). */
export function originalNpm(): boolean {
  return noCoiNpmImageUrl() !== undefined && noCoiNpmFallback() === undefined;
}

/** Owner and child alike: `/bin/sh` is the rifty shell over the realm's sync mirror (ADR-0595). */
export function installProjectShell(): void {
  setRepositoryLockScope(noCoiSandboxId);
  installChildCommandExecutor(
    createShellChildCommands({
      signal: (pid, signal) => globalProcessManager.signal(pid, signal),
      assertCommand: (name) => assertProjectCommand(name),
      ...npmCommands(() => ({
        npmImageUrl: noCoiNpmImageUrl(),
        npmImageMode: noCoiNpmFallback() === undefined ? 'replace' : 'fallback',
      })),
    }),
  );
}
