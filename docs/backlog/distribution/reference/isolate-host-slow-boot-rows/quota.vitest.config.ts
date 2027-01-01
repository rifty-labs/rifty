// Harness runs only: isolate-host without globalSetup (dist built beforehand by run.sh, unthrottled).
import { defineConfig } from 'vitest/config';
export default defineConfig({
  test: {
    include: ['packages/isolate-host/tests/p3*.tmp.test.ts'],
    environment: 'node',
    setupFiles: ['tools/ci/vitest-loop-gap.ts'],
    testTimeout: 60_000,
    hookTimeout: 600_000,
  },
});
