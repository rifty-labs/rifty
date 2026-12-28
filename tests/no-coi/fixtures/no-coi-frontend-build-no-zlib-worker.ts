/// <reference lib="webworker" />
/**
 * The frontend-build set without zlib (`no-coi-frontend-build-start.ts`; user, 2026-12-19: zlib is
 * the host's choice): owner and child list `zlibAbsent`, from io's root as the program and child
 * modules import it; zlib's group is never fetched.
 */
import { startFrontendBuildSet } from './no-coi-frontend-build-start.ts';

await startFrontendBuildSet(
  async () => (await import('../../../packages/io/src/index.ts')).zlibAbsent,
  [],
);
