/// <reference lib="webworker" />
/** The frontend-build set (`no-coi-frontend-build-start.ts`): with zlib's group. */
import { startFrontendBuildSet } from './no-coi-frontend-build-start.ts';

startFrontendBuildSet(
  async () => (await import('@riftydev/runtime-js/internal/builtins/zlib')).zlibBuiltins,
  ['zlib'],
);
