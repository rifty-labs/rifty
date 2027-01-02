/**
 * B39: where the store keeps no modes across a reload (the OPFS per-file layout), `which` and
 * `command -v` search as a start does, not by the execute bit — a launcher written 0o755 is still found after a reload,
 * as before B39; `test -x` reads the 0o644 the reload gives (compat fs.md, shell «Finding a command»).
 */
import { type Page, expect, test } from '@playwright/test';
import type { WhichFilesLayoutRequest } from './fixtures/which-files-layout-worker.ts';

const workerUrl = `/@fs${process.cwd().replaceAll('\\', '/')}/tests/browser-unit/fixtures/which-files-layout-worker.ts`;

/** One step in a Worker of its own: a realm, as a page's after a reload. */
function step(page: Page, request: WhichFilesLayoutRequest): Promise<Record<string, unknown>> {
  return page.evaluate(
    ({ workerUrl, request }) =>
      new Promise<Record<string, unknown>>((resolve, reject) => {
        const worker = new Worker(workerUrl, { type: 'module' });
        const timer = setTimeout(() => {
          worker.terminate();
          reject(new Error('which-files-layout Worker timed out'));
        }, 30_000);
        worker.onmessage = ({ data }) => {
          clearTimeout(timer);
          worker.terminate();
          resolve(data);
        };
        worker.onerror = (event) => {
          clearTimeout(timer);
          worker.terminate();
          reject(new Error(event.message));
        };
        worker.postMessage(request);
      }),
    { workerUrl, request },
  );
}

test('per-file layout: after a reload which and command -v find the launcher, test -x does not', async ({
  page,
}) => {
  await page.goto('/unit-harness.html');
  const dir = 'which-files-layout';
  expect(await step(page, { step: 'seed', dir })).toEqual({ mode: 0o755 });
  expect(await step(page, { step: 'ask', dir })).toEqual({
    mode: 0o644,
    modeKept: false,
    'which eslint': [0, '/p/node_modules/.bin/eslint\n', ''],
    'command -v eslint': [0, '/p/node_modules/.bin/eslint\n', ''],
    'test -x node_modules/.bin/eslint; echo $?': [0, '1\n', ''],
    'sh: command -v eslint': [0, 'node_modules/.bin/eslint\n', ''],
  });
  // The replica stores modes, no stat of its says otherwise: there the bit counts.
  expect(await step(page, { step: 'replica', dir: `${dir}-replica` })).toEqual({ says: false });
});
