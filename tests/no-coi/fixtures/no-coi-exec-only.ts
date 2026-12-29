/**
 * The shell's absence as a program or child part (ADR-0622 row 5): exec without the shell. A file
 * still execs; `sh` and sh's commands refuse naming 'shell'.
 */
import { installChildCommandExecutor, noCoiNpmImageUrl } from '@riftydev/runtime-js/internal';
import { createExecChildCommands } from '@riftydev/shell/internal/exec-commands';

export const execOnly = Object.assign(
  () =>
    installChildCommandExecutor(
      createExecChildCommands({ externalNpx: () => noCoiNpmImageUrl() !== undefined }),
    ),
  { absent: true } as const,
);
