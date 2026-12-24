import { createServer, request } from 'node:http';
import type { AddressInfo } from 'node:net';
import { type Page, expect, test } from '@playwright/test';

/** The lane's server, except that its service worker script is deploy `current()`. A route cannot:
 * the browser fetches that script itself. The later deploy takes a moment to install. */
async function startSite(upstream: string, current: () => number) {
  const server = createServer((incoming, outgoing) => {
    const { pathname } = new URL(incoming.url ?? '/', upstream);
    const isServiceWorker = pathname === '/sw.js';
    const forwarded = request(
      new URL(isServiceWorker ? pathname : (incoming.url ?? '/'), upstream),
      { method: incoming.method, headers: { ...incoming.headers, host: new URL(upstream).host } },
      (response) => {
        const { 'content-length': _, etag: __, ...headers } = response.headers;
        outgoing.writeHead(
          response.statusCode ?? 502,
          isServiceWorker ? headers : response.headers,
        );
        if (isServiceWorker)
          outgoing.write(
            current() === 1
              ? // As one from before SW_CLAIM: it knows no claim.
                "addEventListener('message', (e) => { if (e.data?.type === 'rifty:sw:claim') e.stopImmediatePropagation(); });\n"
              : "addEventListener('install', (e) => e.waitUntil(new Promise((r) => setTimeout(r, 500))));\n",
          );
        response.pipe(outgoing);
      },
    );
    forwarded.on('error', (error) => outgoing.destroy(error));
    incoming.pipe(forwarded);
  });
  await new Promise<void>((resolve) => server.listen(0, 'localhost', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://localhost:${port}`,
    close: () => {
      server.closeAllConnections();
      server.close();
    },
  };
}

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
