import { defineConfig, devices } from '@playwright/test';
import { httpsSiteArgs } from './tests/https-site.ts';
import {
  REGISTRY_REPORTER,
  laneServerTimeout,
  registryLaneEnv,
} from './tools/registry/src/lane-env.ts';

// `/npm-registry` for this lane (ADR-0586): its tests install from committed locks.
registryLaneEnv('lock', { tier: 'no-coi' });

// Chromium crashes when the trace recorder reads a stopped SW's body (crbug 573662744).
// Keep native SWs and page/DOM tracing; omit only SW network instrumentation.
// TODO(backlog: toolchain-build/restore-service-worker-network-traces)
process.env.PLAYWRIGHT_DISABLE_SERVICE_WORKER_NETWORK = '1';

const noCoiPort = Number(process.env.RIFTY_NO_COI_PORT ?? 5411);
const coiPort = Number(process.env.RIFTY_NO_COI_ORACLE_PORT ?? 5412);
const resourcePort = Number(process.env.RIFTY_NO_COI_RESOURCE_PORT ?? 5413);

export default defineConfig({
  testDir: './tests/no-coi',
  // `fixtures/jest/*.test.js` are the guest's own tests.
  testIgnore: '**/fixtures/**',
  fullyParallel: false,
  workers: 1,
  forbidOnly: !!process.env.CI,
  retries: 0,
  reporter: [
    ['list'],
    ['html', { outputFolder: 'playwright-report/no-coi', open: 'never' }],
    ['json', { outputFile: 'playwright-report/no-coi/results.json' }],
    [REGISTRY_REPORTER],
  ],
  timeout: 900_000,
  use: {
    ...devices['Desktop Chrome'],
    baseURL: `http://127.0.0.1:${noCoiPort}`,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'], launchOptions: { args: httpsSiteArgs } },
    },
    { name: 'firefox', use: { ...devices['Desktop Firefox'] } },
    { name: 'webkit', use: { ...devices['Desktop Safari'] } },
  ],
  webServer: [
    {
      command: 'pnpm dev:no-coi',
      cwd: './apps/playground',
      url: `http://127.0.0.1:${noCoiPort}/no-coi-harness.html`,
      reuseExistingServer: false,
      timeout: laneServerTimeout(90_000),
      env: {
        ...(process.env as Record<string, string>),
        RIFTY_NO_COI_PORT: String(noCoiPort),
        RIFTY_PUBLISHED_WORKERS: '1',
      },
    },
    {
      command: 'pnpm exec node tests/no-coi/fixtures/host-posture-resource-server.mjs',
      cwd: '.',
      url: `http://127.0.0.1:${resourcePort}/favicon.svg`,
      reuseExistingServer: false,
      timeout: 90_000,
      env: {
        ...(process.env as Record<string, string>),
        RIFTY_NO_COI_RESOURCE_PORT: String(resourcePort),
      },
    },
    {
      command: 'pnpm exec vite --force',
      cwd: './apps/playground',
      url: `http://localhost:${coiPort}/unit-harness.html`,
      reuseExistingServer: false,
      timeout: laneServerTimeout(90_000),
      env: {
        ...(process.env as Record<string, string>),
        RIFTY_PLAYGROUND_PORT: String(coiPort),
        RIFTY_PUBLISHED_WORKERS: '1',
      },
    },
  ],
});
