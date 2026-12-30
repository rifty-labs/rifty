import { type Page, expect, test } from '@playwright/test';
import { startSite } from './fixtures/service-worker-deploys.ts';

/** Opens and closes a Workbench; was the page's service worker replaced after its first Worker? */
async function openAcrossDeploy(page: Page, url: string): Promise<{ replacedLater: boolean }> {
  return page.evaluate(async (serviceWorkerUrl) => {
    const container = navigator.serviceWorker;
    const old = (await container.getRegistration('/'))?.active;
    if (!old) throw new Error('the page must start beside the earlier service worker');
    let atFirstWorker: ServiceWorker | null | undefined;
    globalThis.Worker = new Proxy(globalThis.Worker, {
      construct(target, args) {
        if (atFirstWorker === undefined) atFirstWorker = container.controller;
        return Reflect.construct(target, args, target) as Worker;
      },
    });
    const entryUrl: string = '/src/browser-unit/workbench-public-entry.ts';
    const hostAssetsUrl: string = '/src/browser-unit/workbench-vite-host-assets.ts';
    const [{ openWorkbench }, { workbenchViteHostAssets }] = await Promise.all([
      import(/* @vite-ignore */ entryUrl),
      import(/* @vite-ignore */ hostAssetsUrl),
    ]);
    const workbench = await openWorkbench({
      deployment: {
        ...workbenchViteHostAssets,
        serviceWorker: { url: serviceWorkerUrl, scope: '/' },
      },
      packageAcquisition: { mode: 'snapshot-only' },
      storage: { persistence: 'ephemeral' },
    });
    // Chromium's own check for the deploy comes later than this; ask for it now.
    const registration = await container.getRegistration('/');
    await registration?.update();
    await until(() => container.controller !== null && container.controller !== old);
    await workbench.close();
    return { replacedLater: atFirstWorker !== container.controller };

    async function until(done: () => boolean): Promise<void> {
      for (let i = 0; !done(); i++) {
        if (i === 200) throw new Error('the later deploy never took over');
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
    }
  }, url);
}

// Chromium may lose the script request of a module Worker that is asked for while a new service
// worker takes the page over: no response, no error, and the open fails a minute later.
for (const { name, url, hardReload } of [
  { name: 'the same URL with new bytes', url: '/sw.js', hardReload: false },
  { name: 'a new URL', url: '/sw.js?next', hardReload: false },
  { name: 'the same URL, by a hard reload', url: '/sw.js', hardReload: true },
])
  test(`[fault: observable-order] a page opened first after a deploy (${name}) starts its Workers under the new service worker`, async ({
    context,
    baseURL,
  }) => {
    let deploy = 1;
    if (baseURL === undefined) throw new Error('the lane has a baseURL');
    const site = await startSite(baseURL, () => deploy);
    try {
      const earlier = await context.newPage();
      await earlier.goto(`${site.url}/unit-harness.html`);
      await earlier.evaluate(async () => {
        await navigator.serviceWorker.register('/sw.js', { scope: '/' });
        while (navigator.serviceWorker.controller === null)
          await new Promise((resolve) => setTimeout(resolve, 20));
      });

      deploy = 2;
      // The hard reload is the first load after the deploy: an ordinary one makes Chromium look for it.
      const page = hardReload ? earlier : await context.newPage();
      if (hardReload) {
        const session = await context.newCDPSession(page);
        await Promise.all([
          page.waitForEvent('load'),
          session.send('Page.reload', { ignoreCache: true }),
        ]);
      } else {
        await earlier.close();
        await page.goto(`${site.url}/unit-harness.html`);
      }
      expect(await page.evaluate(() => navigator.serviceWorker.controller !== null)).toBe(
        !hardReload,
      );
      expect(await openAcrossDeploy(page, url)).toEqual({ replacedLater: false });
    } finally {
      site.close();
    }
  });

/** Opens a Workbench and closes it; how it ended. */
const openOnce = (page: Page): Promise<string> =>
  page.evaluate(async () => {
    const entryUrl: string = '/src/browser-unit/workbench-public-entry.ts';
    const hostAssetsUrl: string = '/src/browser-unit/workbench-vite-host-assets.ts';
    const [{ openWorkbench }, { workbenchViteHostAssets }] = await Promise.all([
      import(/* @vite-ignore */ entryUrl),
      import(/* @vite-ignore */ hostAssetsUrl),
    ]);
    try {
      const workbench = await openWorkbench({
        deployment: {
          ...workbenchViteHostAssets,
          serviceWorker: { url: '/sw.js', scope: '/' },
        },
        packageAcquisition: { mode: 'snapshot-only' },
        storage: { persistence: 'ephemeral' },
      });
      await workbench.close();
      return 'opened';
    } catch (error) {
      return String(error);
    }
  });

test('[fault: silent-peer] a service worker script nobody answers: the open is refused by name and leaves the page free; beside an active one it goes on', async ({
  page,
  baseURL,
}) => {
  test.setTimeout(120_000);
  let deploy: 'silent' | 2 = 'silent';
  const site = await startSite(baseURL as string, () => deploy);
  try {
    await page.goto(`${site.url}/unit-harness.html`);
    expect(await openOnce(page)).toBe(
      `ServiceWorkerRegistrationTimeoutError: ${site.url}/sw.js did not answer its registration as a service worker within 30000ms`,
    );
    deploy = 2;
    site.answer();
    expect(await openOnce(page)).toBe('opened');

    deploy = 'silent';
    await page.reload();
    await page.evaluate(async () => {
      const registration = await navigator.serviceWorker.getRegistration('/');
      void registration?.update().catch(() => {});
    });
    expect(await openOnce(page)).toBe('opened');
  } finally {
    site.close();
  }
});
