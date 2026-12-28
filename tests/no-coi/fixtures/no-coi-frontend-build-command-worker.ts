/// <reference lib="webworker" />
/**
 * The frontend-build set with the shell (its git, the project command it runs, the shell's program
 * and child part), still without net (`no-coi-frontend-build-start.ts`): for a command's runs on a
 * composition without net (ADR-0622 row 4).
 */
import { startFrontendBuildSet } from './no-coi-frontend-build-start.ts';

await startFrontendBuildSet(
  async () => (await import('@riftydev/runtime-js/internal/builtins/zlib')).zlibBuiltins,
  ['zlib', 'shell', 'git'],
  {
    projectCommand: () => import('@riftydev/workbench/internal/no-coi/project-command'),
    shell: () => import('@riftydev/workbench/internal/no-coi/shell'),
  },
);
