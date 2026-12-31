import type { Page } from '@playwright/test';
import { startSite } from '../browser-unit/fixtures/service-worker-deploys.ts';
import { expect, test } from './fixtures/test.ts';

// #2065. A deploy's worker installs, skips waiting; Chromium stops the outgoing one to swap. What the page
// sends it in that stop starts it again with no hurry to stop: the swap then waits for it to idle (30 s), up
// to 5 min where something keeps it busy, and forever-ish here, where DevTools is on every service worker.

test.skip(({ browserName }) => browserName !== 'chromium', 'CDP; Chromium behaviour');

const root = process.cwd().replaceAll('\\', '/');
const server = `require('node:http').createServer((q, r) => r.end('up')).listen(5198);`;
/** A file the preview's bridge loads late (`bridgeCrossRealmPreview`). */
const lateFile = (path: string) => path.endsWith('/net/src/ws/browser-client-script.ts');

type Seen = typeof globalThis & {
  posts: { at: number; type: unknown; to: ServiceWorker }[];
  fetches: PerformanceResourceTiming[];
  sandbox: { dispose(): unknown };
};

/** What the page sends its service workers: its posts, and its fetches one answered. */
const watch = (page: Page) =>
  page.addInitScript(() => {
    const seen = globalThis as Seen;
    seen.posts = [];
    seen.fetches = [];
    // An observer: the page's buffer of entries is full long before (250).
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries() as PerformanceResourceTiming[])
        if (entry.workerStart > 0) seen.fetches.push(entry);
    }).observe({ type: 'resource' });
    const post = ServiceWorker.prototype.postMessage;
    ServiceWorker.prototype.postMessage = function (this: ServiceWorker, ...args: [unknown]) {
      const { type } = (args[0] ?? {}) as { type?: unknown };
      seen.posts.push({ at: performance.now(), type, to: this });
      return post.apply(this, args);
    } as typeof post;
  });

test('[fault: observable-order] a deploy of the service worker beside a running preview: from startBin on, the outgoing one gets no fetch and, once the deploy is found, no message; the next one takes the page and serves the preview', async ({
  page,
  baseURL,
}) => {
  test.setTimeout(120_000);
  let deploy = 2;
  // It comes after the ping's answer.
  const site = await startSite(
    baseURL as string,
    () => deploy,
    (path) => (lateFile(path) ? 1_500 : 0),
  );
  try {
    await watch(page);
    await page.goto(`${site.url}/no-coi-harness.html`);
    const startedAt = await page.evaluate(
      async ({ root, server }) => {
        const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
        const sandbox = await createSandbox({
          requireCrossOriginIsolation: false,
          serviceWorkerUrl: '/sw.js',
          storage: { persistence: 'ephemeral' },
          toolchain: {
            workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
          },
        });
        (globalThis as Seen).sandbox = sandbox;
        await sandbox.fs.writeFile('/app/server.cjs', server);
        await sandbox.fs.writeFile('/app/node_modules/.bin/serve', "import('../../server.cjs');\n");
        await sandbox.toolchain.startBin({
          cwd: '/app',
          binPath: '/app/node_modules/.bin/serve',
          args: [],
          port: 5198,
        });
        return performance.now();
      },
      { root, server },
    );
    deploy = 3;
    const result = await page.evaluate(async (startedAt) => {
      const seen = globalThis as Seen;
      const container = navigator.serviceWorker;
      const registration = await container.getRegistration();
      if (!registration) throw new Error('no registration');
      const outgoing = container.controller;
      let foundAt = Number.NaN;
      registration.addEventListener(
        'updatefound',
        () => {
          foundAt = performance.now();
        },
        { once: true },
      );
      const changed = new Promise<number>((resolve) =>
        container.addEventListener('controllerchange', () => resolve(performance.now()), {
          once: true,
        }),
      );
      await registration.update();
      // Hung: the test's own timeout.
      const changedAt = await changed;
      const fetched = seen.fetches
        .filter((e) => e.responseEnd > startedAt && e.startTime < changedAt)
        .map((e) => e.name.split('/').pop());
      const posted = seen.posts
        .filter((p) => p.to === outgoing && p.at >= foundAt)
        .map((p) => p.type);
      const preview = await fetch('/preview/5198/').then((r) => r.text());
      seen.sandbox.dispose();
      return {
        fetched,
        posted,
        took: container.controller !== outgoing,
        preview,
      };
    }, startedAt);
    expect(result).toEqual({ fetched: [], posted: [], took: true, preview: 'up' });
  } finally {
    site.close();
  }
});

test('[fault: peer-death] a deploy that goes on waiting: the outgoing service worker, stopped and started again, serves the preview', async ({
  page,
  baseURL,
}) => {
  test.setTimeout(120_000);
  let deploy: number | 'waits' = 2;
  const site = await startSite(baseURL as string, () => deploy);
  try {
    const devtools = await page.context().newCDPSession(page);
    let running = '';
    devtools.on('ServiceWorker.workerVersionUpdated', ({ versions }) => {
      for (const v of versions) if (v.status === 'activated') running = v.versionId;
    });
    await devtools.send('ServiceWorker.enable');
    await page.goto(`${site.url}/no-coi-harness.html`);
    await page.evaluate(
      async ({ root, server }) => {
        const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
        const sandbox = await createSandbox({
          requireCrossOriginIsolation: false,
          serviceWorkerUrl: '/sw.js',
          storage: { persistence: 'ephemeral' },
          toolchain: {
            workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
          },
        });
        (globalThis as Seen).sandbox = sandbox;
        await sandbox.fs.writeFile('/app/server.cjs', server);
        await sandbox.fs.writeFile('/app/node_modules/.bin/serve', "import('../../server.cjs');\n");
        await sandbox.toolchain.startBin({
          cwd: '/app',
          binPath: '/app/node_modules/.bin/serve',
          args: [],
          port: 5198,
        });
      },
      { root, server },
    );
    deploy = 'waits';
    await page.evaluate(async () => {
      const registration = await navigator.serviceWorker.getRegistration();
      if (!registration) throw new Error('no registration');
      const waits = new Promise<void>((resolve) =>
        registration.addEventListener('updatefound', () => {
          const next = registration.installing;
          next?.addEventListener('statechange', () => next.state === 'installed' && resolve());
        }),
      );
      await registration.update();
      await waits;
    });
    // As its idle stop.
    await devtools.send('ServiceWorker.stopWorker', { versionId: running });
    const result = await page.evaluate(async () => {
      const response = await fetch('/preview/5198/');
      const preview = `${response.status} ${await response.text()}`;
      const registration = await navigator.serviceWorker.getRegistration();
      (globalThis as Seen).sandbox.dispose();
      return { preview, waiting: registration?.waiting?.state };
    });
    expect(result).toEqual({ preview: '200 up', waiting: 'installed' });
  } finally {
    site.close();
  }
});

test("[fault: false-fallback] a file the preview's bridge loads late does not come: startBin rejects with the browser's error; `ports` tells the port, its requests answer 502 with that error", async ({
  page,
  baseURL,
}) => {
  test.setTimeout(120_000);
  const site = await startSite(
    baseURL as string,
    () => 2,
    (path) => (lateFile(path) ? 'missing' : 0),
  );
  try {
    await page.goto(`${site.url}/no-coi-harness.html`);
    const result = await page.evaluate(
      async ({ root, server }) => {
        const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
        const sandbox = await createSandbox({
          requireCrossOriginIsolation: false,
          serviceWorkerUrl: '/sw.js',
          storage: { persistence: 'ephemeral' },
          toolchain: {
            workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
          },
        });
        const ports: string[] = [];
        sandbox.runtime.on((event) => {
          if (event.type === 'ports') ports.push(event.ports.map(({ port }) => port).join(' '));
        });
        const cause = (text: string) => text.replace(/: .*/, '');
        try {
          await sandbox.fs.writeFile('/app/server.cjs', server);
          await sandbox.fs.writeFile(
            '/app/node_modules/.bin/serve',
            "import('../../server.cjs');\n",
          );
          const started = await sandbox.toolchain
            .startBin({
              cwd: '/app',
              binPath: '/app/node_modules/.bin/serve',
              args: [],
              port: 5198,
            })
            .then(
              () => 'started',
              (error: Error) => ({
                name: error.name,
                message: cause(error.message),
              }),
            );
          // As told by now, before `dispose()` empties it.
          const told = [...ports];
          const response = await fetch('/preview/5198/');
          const preview = `${response.status} ${cause(await response.text())}`;
          return { started, told, preview };
        } finally {
          sandbox.dispose();
        }
      },
      { root, server },
    );
    const message = 'Failed to fetch dynamically imported module';
    expect(result).toEqual({
      started: { name: 'TypeError', message },
      told: ['5198'],
      preview: `502 ${message}`,
    });
  } finally {
    site.close();
  }
});

test("[fault: unbounded-read] a file the preview's bridge loads late hangs: startBin does not hang on it, as for a silent service worker", async ({
  page,
  baseURL,
}) => {
  test.setTimeout(120_000);
  const site = await startSite(
    baseURL as string,
    () => 2,
    // Past the test's own time.
    (path) => (lateFile(path) ? 600_000 : 0),
  );
  try {
    await page.goto(`${site.url}/no-coi-harness.html`);
    const result = await page.evaluate(
      async ({ root, server }) => {
        const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
        const sandbox = await createSandbox({
          requireCrossOriginIsolation: false,
          serviceWorkerUrl: '/sw.js',
          storage: { persistence: 'ephemeral' },
          toolchain: {
            workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
          },
        });
        try {
          await sandbox.fs.writeFile('/app/server.cjs', server);
          await sandbox.fs.writeFile(
            '/app/node_modules/.bin/serve',
            "import('../../server.cjs');\n",
          );
          return await sandbox.toolchain
            .startBin({
              cwd: '/app',
              binPath: '/app/node_modules/.bin/serve',
              args: [],
              port: 5198,
            })
            .then(() => 'started', String);
        } finally {
          sandbox.dispose();
        }
      },
      { root, server },
    );
    // Its wait ends as the Service Worker's does (ROUTED_WAIT_MS, 5 s): within the test's time.
    expect(result).toBe('started');
  } finally {
    site.close();
  }
});
