import type { Page } from '@playwright/test';
import { startSite } from '../browser-unit/fixtures/service-worker-deploys.ts';
import { expect, test } from './fixtures/test.ts';

const root = process.cwd().replaceAll('\\', '/');

/** `globalThis.sandbox` opens; `globalThis.use()` loads the preview of its server, which starts a child for each answer. */
async function open(page: Page): Promise<{ ms: number; swError: string | null }> {
  return page.evaluate(async (root) => {
    const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
    const from = performance.now();
    const sandbox = await createSandbox({
      requireCrossOriginIsolation: false,
      serviceWorkerUrl: '/sw.js',
      storage: { persistence: 'ephemeral' },
      logger: { warn: () => {}, error: () => {} },
      toolchain: {
        workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
      },
    });
    const ms = performance.now() - from;
    const binPath = '/app/node_modules/.bin/server';
    const files = {
      '/app/child.cjs': "process.send('child');",
      [binPath]: "import('../../server.cjs');\n",
      '/app/server.cjs': `const { fork } = require('node:child_process');
require('node:http').createServer((req, res) => {
  const end = (said) => res.end('server, ' + said);
  try {
    fork('./child.cjs').on('message', end).on('error', (error) => end(error.feature));
  } catch (error) { end(error.feature); }
}).listen(4174);`,
    };
    for (const [path, text] of Object.entries(files)) await sandbox.fs.writeFile(path, text);
    const report = () =>
      sandbox.capabilityReport.features.filter((row: { feature: string }) =>
        ['child_process.spawn', 'toolchain.dev-hmr'].includes(row.feature),
      );
    let previewUrl: string | undefined;
    const use = async () => {
      // Once: a restart() starts it again by itself.
      previewUrl ??= (
        await sandbox.toolchain.startBin({ cwd: '/app', binPath, args: [], port: 4174 })
      ).previewUrl;
      const frame = document.createElement('iframe');
      const loaded = new Promise((resolve) => frame.addEventListener('load', resolve));
      frame.src = previewUrl as string;
      document.body.append(frame);
      await loaded;
      const preview = frame.contentDocument?.body.textContent;
      frame.remove();
      return { preview, report: report() };
    };
    Object.assign(globalThis, { sandbox, use, report });
    return { ms, swError: sandbox.swError ?? null };
  }, root);
}
type Opened = typeof globalThis & {
  sandbox: { restart(options: unknown): Promise<unknown>; dispose(): Promise<unknown> };
  use(): Promise<unknown>;
  report(): unknown;
};
const use = (page: Page) => page.evaluate(() => (globalThis as Opened).use());
const controlled = (page: Page) =>
  page.waitForFunction(() => navigator.serviceWorker.controller !== null);
const takesOver = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        navigator.serviceWorker.addEventListener('controllerchange', () => resolve(), {
          once: true,
        }),
      ),
  );

const WORKS = {
  preview: 'server, child',
  report: [
    { feature: 'child_process.spawn', status: 'working' },
    { feature: 'toolchain.dev-hmr', status: 'working' },
  ],
};
const SILENT = '/sw.js did not answer its registration as a service worker within 30000ms';
const without = (reason: string) => [
  {
    feature: 'child_process.spawn',
    status: 'throwing',
    error: { name: 'NotImplementedError', feature: 'child_process.spawn.service-worker' },
  },
  {
    feature: 'toolchain.dev-hmr',
    status: 'degraded',
    warning: `${reason}: a dev server runs, its preview does not load`,
  },
];
const swError = (reason: string) =>
  `${reason}: no preview and no child processes until it does; children then need a restart()`;

test('[fault: silent-peer] a service worker script nobody answers: the sandbox opens without it and says so; an answer that comes later serves it', async ({
  page,
  baseURL,
}) => {
  test.setTimeout(120_000);
  let deploy: 'silent' | 2 = 'silent';
  const site = await startSite(baseURL as string, () => deploy);
  try {
    await page.goto(`${site.url}/no-coi-harness.html`);
    const opened = await open(page);
    expect(opened.swError).toBe(swError(SILENT));
    expect(await page.evaluate(() => (globalThis as Opened).report())).toEqual(without(SILENT));

    deploy = 2;
    site.answer();
    await controlled(page);
    // The page has its preview; the Worker that runs has no way to children yet.
    expect(await use(page)).toEqual({
      preview: 'server, child_process.spawn.service-worker',
      report: [without('')[0], WORKS.report[1]],
    });
    await page.evaluate(() => (globalThis as Opened).sandbox.restart({ preview: { src: '' } }));
    expect(await use(page)).toEqual(WORKS);
  } finally {
    site.close();
  }
});

for (const protocol of ['this', 'another'] as const)
  test(`[fault: silent-peer] a check for a deploy nobody answers, beside an active service worker of ${protocol} protocol version`, async ({
    page,
    baseURL,
  }) => {
    test.setTimeout(120_000);
    let deploy: 'silent' | 0 | 1 | 2 = protocol === 'this' ? 1 : 0;
    const site = await startSite(baseURL as string, () => deploy);
    try {
      await page.goto(`${site.url}/no-coi-harness.html`);
      await page.evaluate(() =>
        navigator.serviceWorker.register('/sw.js', { scope: '/', type: 'module' }),
      );
      await controlled(page);
      deploy = 'silent';
      await page.reload();
      await page.evaluate(async () => {
        const registration = await navigator.serviceWorker.getRegistration('/');
        void registration?.update().catch(() => {});
      });
      const opened = await open(page);
      if (protocol === 'another') {
        const reason = `${SILENT}; the active one of that script speaks another protocol version`;
        expect(opened.swError).toBe(swError(reason));
        expect(await page.evaluate(() => (globalThis as Opened).report())).toMatchObject([
          { status: 'throwing' },
          {},
        ]);
        return;
      }
      expect(opened.swError).toBeNull();
      expect(opened.ms).toBeLessThan(25_000);
      expect(await use(page)).toEqual(WORKS);

      // The answer is a deploy: it takes the page over under the open sandbox, which works on.
      deploy = 2;
      const over = takesOver(page);
      site.answer();
      await over;
      expect(await use(page)).toEqual(WORKS);
    } finally {
      site.close();
    }
  });
