import { installChildCommandExecutor } from '@riftydev/runtime-js';
import { assertProjectCommand, noCoiNpmImageUrl } from '@riftydev/runtime-js/internal';
import { createShellChildCommands } from '@riftydev/shell/child-commands';

/** Owner and child alike: `/bin/sh` is the rifty shell over the realm's sync mirror (ADR-0595). */
export function installProjectShell(): void {
  installChildCommandExecutor(
    createShellChildCommands({
      assertCommand: (name) => assertProjectCommand(name),
      externalNpx: () => noCoiNpmImageUrl() !== undefined,
    }),
  );
}
