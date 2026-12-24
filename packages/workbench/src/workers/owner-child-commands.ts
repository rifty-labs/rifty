/** What a program blocks on runs in the owner's realm (ADR-0595 §6): the machine as the program sees it. */
import { globalProcessManager } from '@riftydev/kernel';
import { installChildCommandExecutor } from '@riftydev/runtime-js/internal';
import { createShellChildCommands } from '@riftydev/shell/child-commands';
import { createProjectTerminalNamespace } from './project-terminal-namespace.ts';

export function installOwnerChildCommands(
  machine: () => Parameters<typeof createProjectTerminalNamespace>[0],
  externalNpx: boolean,
): void {
  const guest = () => createProjectTerminalNamespace(machine());
  installChildCommandExecutor(
    createShellChildCommands({
      fileSystem: () => guest().fileSystem,
      writes: guest,
      signal: (pid, signal) => globalProcessManager.signal(pid, signal),
      externalNpx: () => externalNpx,
    }),
  );
}
