import {
  type NoCoiShellPart,
  RIFTY_ACCOUNT,
  assertProjectCommand,
  installChildCommandExecutor,
  noCoiCaller,
  noCoiNpmFallback,
  noCoiNpmImageUrl,
  noCoiSandboxId,
} from '@riftydev/runtime-js/internal';
import { createShellChildCommands, setRepositoryLockScope } from '@riftydev/shell/child-commands';
import { npmCommands } from '../glue/npm-commands.ts';
import { NPM_INSTALL, NPM_MOUNT, isNpmEntry } from '../glue/npm-entry.ts';
import { processTable } from '../glue/shell-processes.ts';
import { originalNpm } from './no-coi-npm-image.ts';

export { originalNpm };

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

/**
 * `shell` in both Node realms: sh, and rifty's npm where the shell sends `npm` to node
 * (`npmCommands`' `nodePrograms`): one value, so the route and its answer come together.
 */
export const noCoiShell: NoCoiShellPart = {
  capability: 'shell',
  install: installProjectShell,
  enterProgram: async (entry, call) => {
    if (originalNpm() || !isNpmEntry(entry)) return undefined;
    const { enterNpm } = await import('./npm-process.ts');
    const mount = () => {
      while (call(NPM_MOUNT, {}) === 'pending');
    };
    return enterNpm(entry, globalThis.process, {
      install: (message) => call(NPM_INSTALL, { ...message, caller: noCoiCaller() }),
      ...(noCoiNpmImageUrl() === undefined ? {} : { mount }),
    });
  },
};
