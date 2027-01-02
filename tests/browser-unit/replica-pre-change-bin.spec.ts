/**
 * E60: a project whose OPFS replica was saved before modes (ADR-0596, `mode: null`) opens its
 * `node_modules/.bin` launchers with their execute bit, as npm wrote them: `which` and `command -v`
 * find a launcher, `test -x` is 0 (npm 11.21.3 writes a bin 0o755; a reinstall gave the same).
 */
import { expect, test } from '@playwright/test';

const workerUrl = `/@fs${process.cwd().replaceAll('\\', '/')}/tests/browser-unit/fixtures/replica-pre-change-bin-worker.ts`;

test('a replica saved before modes: its .bin launcher is found and executable', async ({
  page,
}) => {
  await page.goto('/unit-harness.html');
  const asked = await page.evaluate(
    (workerUrl) =>
      new Promise<Record<string, unknown>>((resolve, reject) => {
        const worker = new Worker(workerUrl, { type: 'module' });
        const timer = setTimeout(() => {
          worker.terminate();
          reject(new Error('replica-pre-change-bin Worker timed out'));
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
        worker.postMessage({ dir: 'e60-replica-pre-change' });
      }),
    workerUrl,
  );
  expect(asked).toEqual({
    mode: 0o755,
    'which eslint': [0, '/p/node_modules/.bin/eslint\n', ''],
    'command -v eslint': [0, '/p/node_modules/.bin/eslint\n', ''],
    'test -x node_modules/.bin/eslint; echo $?': [0, '0\n', ''],
  });
});
