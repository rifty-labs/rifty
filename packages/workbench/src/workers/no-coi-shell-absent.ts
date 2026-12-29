/**
 * The shell's absence in both Node realms (`./internal/no-coi/shell-absent`): exec without the shell.
 * A file still execs; `sh` and sh's commands refuse naming 'shell'. `npx` decided as the shell does.
 */
import { type NoCoiShellPart, installChildCommandExecutor } from '@riftydev/runtime-js/internal';
import { createExecChildCommands } from '@riftydev/shell/internal/exec-commands';
import { originalNpm } from './no-coi-npm-image.ts';

export const noCoiShellAbsent: NoCoiShellPart = {
  capability: 'shell',
  absent: true,
  install: () => installChildCommandExecutor(createExecChildCommands({ externalNpx: originalNpm })),
};
