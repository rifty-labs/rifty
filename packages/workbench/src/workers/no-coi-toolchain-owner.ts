/// <reference lib="webworker" />
/**
 * The stock no-COI owner: the core with every capability and every part (ADR-0622). The entry calls
 * it once this module's `import()` settles, handing it the child stage.
 */
import { opfsStorage } from '@riftydev/vfs/internal/opfs';
import { startNoCoiOwner } from './no-coi-owner-core.ts';
import type { NoCoiChild } from './no-coi-worker.ts';

export function startStockOwner(child: NoCoiChild): void {
  startNoCoiOwner(
    {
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
      install: {
        installer: () => import('./no-coi-toolchain-install.ts'),
        claims: () => import('./no-coi-install-claims.ts'),
      },
      projectCommand: () => import('./no-coi-project-command.ts'),
      twins: () => import('./no-coi-twin-preparation.ts'),
      opfs: opfsStorage,
    },
    child,
  );
}
