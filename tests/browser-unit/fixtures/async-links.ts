import { type Page, expect } from '@playwright/test';

export async function checkAsyncLinks(page: Page) {
  const name = crypto.randomUUID();
  const run = (reopen: boolean) =>
    page.evaluate(
      async ({ url, name, reopen }) => {
        const module = await import(/* @vite-ignore */ url);
        const worker = new Worker(module.default, { type: 'module' });
        try {
          return await new Promise((resolve, reject) => {
            worker.onmessage = ({ data }) =>
              data.error ? reject(new Error(data.error)) : resolve(data.result);
            worker.onerror = (event) => reject(new Error(event.message));
            worker.postMessage({ name, reopen });
          });
        } finally {
          worker.terminate();
        }
      },
      {
        url: `/@fs${process.cwd()}/tests/browser-unit/fixtures/async-links-worker.ts?worker&url`,
        name,
        reopen,
      },
    );
  expect(await run(false)).toEqual({
    refusal: 'opfs.files.symlink',
    ran: '/node_modules/cli/main.cjs',
    plain: 'EINVAL',
    missing: 'ENOENT',
    changed: 1,
    damaged: 'EIO',
    barrier: '../missing',
    empty: 'ENOENT',
    occupied: 'EEXIST',
    nonLink: 'EINVAL',
    parent: 'ELINK',
    failed: 'EDQUOT',
    waiting: 'ENOENT',
    live: 'lost',
    durable: 'ENOENT',
    dirty: 1,
    repaired: 0,
    settled: false,
  });
  await page.reload();
  expect(await run(true)).toEqual({
    link: '../cli',
    text: 'ok',
    broken: '../missing',
    stopped: 'ENOENT',
    failed: 'ENOENT',
  });
}
