/// <reference lib="webworker" />
/**
 * The stock no-COI owner: the core with every part (ADR-0622). It starts while this module's graph
 * evaluates, inside the entry's `import()`, as the owner did before it took a composition.
 */
import { opfsStorage } from '@riftydev/vfs/internal/opfs';
import { startNoCoiOwner } from './no-coi-owner-core.ts';

startNoCoiOwner({
  program: () => import('./no-coi-owner-program.ts'),
  childEntry: () => import('./no-coi-child-entry.ts'),
  install: {
    installer: () => import('./no-coi-toolchain-install.ts'),
    claims: () => import('./no-coi-install-claims.ts'),
    report: () => import('../glue/npm-shell-command.ts'),
  },
  projectCommand: () => import('./no-coi-project-command.ts'),
  twins: () => import('./no-coi-twin-preparation.ts'),
  opfs: opfsStorage,
});
