/**
 * Acceptance of E07's hand-off on native OPFS and the realm's own clock, in a Chromium Worker, both layouts: a
 * program catches the `RangeError` of a sync write at every distance from the end of its stack and goes on. A
 * write that was offered to the drain and threw is a failure of the next `flush()` or on the disk; the replica's
 * next write saves each and leaves no failure. Left as on `main` and counted: a per-file drain that stopped
 * (backlog vfs/opfs-stack-end-memory-ahead). Every call, on a stubbed disk:
 * `packages/vfs/src/opfs-stack-end.fault.test.ts`.
 */
import { expect, test } from '@playwright/test';
import { gotoHarness } from './fixtures.ts';

for (const layout of ['replica', 'files'])
  test(`${layout}: a sync write that ran out of stack on its way to the OPFS drain is reported, or saved`, async ({
    page,
  }) => {
    await gotoHarness(page);
    const result = await page.evaluate(
      async ({ url, layout }) => {
        const module = await import(/* @vite-ignore */ url);
        const worker = new Worker(module.default, { type: 'module' });
        try {
          return await new Promise<Record<string, unknown>>((resolve, reject) => {
            worker.onmessage = ({ data }) =>
              data.error ? reject(new Error(data.error)) : resolve(data.result);
            worker.onerror = (event) => reject(new Error(event.message));
            worker.postMessage({ namespace: `stack-end-${crypto.randomUUID()}`, layout });
          });
        } finally {
          worker.terminate();
        }
      },
      {
        url: `/@fs${process.cwd()}/tests/browser-unit/fixtures/opfs-stack-end-worker.ts?worker&url`,
        layout,
      },
    );
    test.info().annotations.push({ type: 'reached', description: JSON.stringify(result) });
    console.log(`${layout} ${JSON.stringify(result)}`);
    expect(result).toMatchObject({ silent: 0, total: 0, last: true, unhandled: [] });
    expect(result.reported).toBeGreaterThan(0); // the sweep met writes the drain never got
    if (layout === 'replica') expect(result.stopped).toBe(0);
  });
