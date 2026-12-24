import { expect, test } from '@playwright/test';
import { gotoHarness } from './fixtures.ts';

// `real`: the shipped clock; a deadline that expires before the handle is requested leaves no late
// handle to judge.
// `held`: the deadline waits for that handle, so the row always judges one.
for (const clock of ['real', 'held'] as const) {
  test(`native acquisition deadline refuses preferred fallback and closes a late handle before reacquisition (${clock} clock)`, async ({
    page,
  }) => {
    await gotoHarness(page);
    const result = await page.evaluate(
      async ({ url, clock }) => {
        const module = await import(/* @vite-ignore */ url);
        const worker = new Worker(module.default, { type: 'module' });
        const once = () =>
          new Promise<Record<string, unknown>>((resolve, reject) => {
            worker.onmessage = ({ data }) =>
              data.error ? reject(new Error(data.error)) : resolve(data);
            worker.onerror = (event) => reject(new Error(event.message));
          });
        try {
          const reported = once();
          worker.postMessage({ namespace: crypto.randomUUID(), clock });
          const refusal = await reported;
          const reacquired = once();
          worker.postMessage({ release: true });
          return { refusal, recovered: await reacquired };
        } finally {
          worker.terminate();
        }
      },
      {
        url: `/@fs${process.cwd()}/tests/browser-unit/fixtures/replica-guard-deadline-worker.ts?worker&url`,
        clock,
      },
    );
    expect(result.refusal).toEqual({
      phase: 'reported',
      name: 'OpfsPreloadError',
      cause: 'Error: OPFS replica writer admission timed out after 40ms',
      deadlineArmed: true,
      ...(clock === 'held' ? { lateHandle: true } : {}),
    });
    expect(result.recovered).toEqual({
      phase: 'reacquired',
      storage: { policy: 'required', backend: 'opfs', durability: 'durable' },
    });
  });
}
