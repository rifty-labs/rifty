// Chromium, real OPFS: an embedder's Worker (`initBackend({ namespace })`, public `@riftydev/vfs`) writes N files
// through the sync mirror, then calls `asyncVfs().exists()` N times in one turn. Does the Worker answer, and when?
// For `../replica-read-barrier-promises-grow-with-pending-ops.md`. A probe, not a lane test. From the repository root:
//   cp docs/backlog/vfs/reference/replica-read-barrier/browser.probe.ts tests/browser-unit/e03-probe.spec.ts
//   cp docs/backlog/vfs/reference/replica-read-barrier/browser-worker.probe.ts tests/browser-unit/fixtures/e03-probe-worker.ts
//   E03_N=2048,4096,6000,8000 pnpm exec playwright test --config playwright.browser-unit.config.ts tests/browser-unit/e03-probe.spec.ts --reporter=line
//   rm tests/browser-unit/e03-probe.spec.ts tests/browser-unit/fixtures/e03-probe-worker.ts
// The bound is Playwright's own (300 s a case): no outside `timeout` around the run.
import { test } from '@playwright/test';
import { gotoHarness } from './fixtures.ts';

const workspacePath = process.cwd().replaceAll('\\', '/');
const workerModuleUrl = `/@fs${workspacePath}/tests/browser-unit/fixtures/e03-probe-worker.ts?worker&url`;
for (const n of (process.env.E03_N ?? '2048,4096,6000,8000').split(',').map(Number))
  test(`e03 probe N=${n}`, async ({ page }) => {
    test.setTimeout(300_000);
    await gotoHarness(page);
    const log: string[] = [];
    page.on('console', (m) => log.push(m.text().slice(0, 200)));
    page.on('crash', () => log.push('PAGE CRASHED'));
    const started = Date.now();
    const result = await page
      .evaluate(
        async ({ moduleUrl, n }) => {
          const module = (await import(/* @vite-ignore */ moduleUrl)) as {
            readonly default: string;
          };
          const worker = new Worker(module.default, { type: 'module' });
          const progress: string[] = [];
          try {
            return await new Promise<unknown>((resolve) => {
              const timer = setTimeout(
                () => resolve({ verdict: 'no answer in 240 s', progress }),
                240_000,
              );
              worker.onmessage = ({ data }) => {
                if (data.progress) return void progress.push(data.progress);
                clearTimeout(timer);
                resolve(
                  data.ok
                    ? { verdict: 'ok', ...data.result, progress }
                    : { verdict: 'error', error: data.error, progress },
                );
              };
              worker.onerror = (event) => {
                clearTimeout(timer);
                resolve({ verdict: 'worker error event', message: event.message, progress });
              };
              worker.postMessage({ namespace: `e03-probe-${crypto.randomUUID()}`, n });
            });
          } finally {
            worker.terminate();
          }
        },
        { moduleUrl: workerModuleUrl, n },
      )
      .catch((error: Error) => ({
        verdict: 'evaluate threw',
        message: error.message.slice(0, 300),
      }));
    console.log(
      `E03 N=${n} ${((Date.now() - started) / 1000).toFixed(1)} s ${JSON.stringify(result)} ${log.filter((l) => /CRASH|memory|heap/i.test(l)).join(' | ')}`,
    );
  });
