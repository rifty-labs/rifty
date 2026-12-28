/// <reference lib="webworker" />
/**
 * The frontend-build set with the shell (its git, the project command it runs, the shell's program
 * and child part), still without net (`no-coi-frontend-build-start.ts`): for a command's runs on a
 * composition without net (ADR-0622 row 4).
 */
import { startFrontendBuildSet } from './no-coi-frontend-build-start.ts';

await startFrontendBuildSet(
  async () =>
    (await import('../../../packages/runtime-js/src/builtins/groups/zlib.ts')).zlibBuiltins,
  ['zlib', 'shell', 'git'],
  {
    projectCommand: () =>
      import('../../../packages/workbench/src/workers/no-coi-project-command.ts'),
    shell: () => import('../../../packages/workbench/src/workers/no-coi-project-shell.ts'),
  },
);
