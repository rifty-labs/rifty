import { defineConfig, devices } from '@playwright/test';

/** Specs over a packed consumer, run by `workbench-packed-consumer.mjs` once it is installed. */
export default defineConfig({
  testDir: '.',
  testMatch: '*.spec.ts',
  // The packed lane uploads the root's `test-results`.
  outputDir: '../../../test-results/packed',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 600_000,
  reporter: 'list',
  use: { ...devices['Desktop Chrome'], headless: true },
});
