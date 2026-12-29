/// <reference lib="webworker" />
/**
 * The stock no-COI owner: the core with every capability and every part (ADR-0622). It starts while
 * this module's graph evaluates, inside the entry's `import()`, as the owner did before it took a
 * composition.
 */
import { opfsStorage } from '@riftydev/vfs/internal/opfs';
import { startNoCoiOwner } from './no-coi-owner-core.ts';

startNoCoiOwner({
  capabilities: [
    'child-process',
    'worker-threads',
    'readline',
    'web-streams',
    'vm',
    'wasi',
    'zlib',
    'net',
    'fetch',
    'shell',
    'git',
    'npm-install',
    'native-twins',
    'opfs',
  ],
  program: () => import('./no-coi-owner-program.ts'),
  childEntry: () => import('./no-coi-child-entry.ts'),
  install: {
    installer: () => import('./no-coi-toolchain-install.ts'),
    claims: () => import('./no-coi-install-claims.ts'),
  },
  projectCommand: () => import('./no-coi-project-command.ts'),
  twins: () => import('./no-coi-twin-preparation.ts'),
  opfs: opfsStorage,
});
