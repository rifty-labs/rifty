import type { Page } from '@playwright/test';
import { startSite } from '../browser-unit/fixtures/service-worker-deploys.ts';
import { expect, test } from './fixtures/test.ts';

// #2065. A deploy's worker installs, skips waiting; Chromium stops the outgoing one to swap. What the page
// sends it in that stop starts it again with no hurry to stop: the swap then waits for it to idle (30 s), up
// to 5 min where something keeps it busy, and forever-ish here, where DevTools is on every service worker.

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
      const late = new Promise<string>((resolve) =>
        setTimeout(() => {
          const { installing, waiting, active } = registration;
          const states = { installing, waiting, active, controller: container.controller };
          resolve(
            Object.entries(states)
              .map(([at, w]) => `${at}: ${w ? w.state : '-'}`)
              .join(', '),
          );
        }, 30_000),
      );
      const changedAt = await Promise.race([changed, late]);
      if (typeof changedAt === 'string') return { late: changedAt };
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

test("[fault: false-fallback] a file the preview's bridge loads late does not come: startBin rejects with the browser's error, and so do the port's requests", async ({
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
                message: error.message.replace(/: .*/, ''),
              }),
            );
          const preview = await fetch('/preview/5198/').then((r) => r.status);
          return { started, preview };
        } finally {
          sandbox.dispose();
        }
      },
      { root, server },
    );
    const started = { name: 'TypeError', message: 'Failed to fetch dynamically imported module' };
    expect(result).toEqual({ started, preview: 502 });
  } finally {
    site.close();
  }
});

test("[fault: unbounded-read] a file the preview's bridge loads late hangs: startBin resolves 5 s on, as for a silent service worker", async ({
  page,
  baseURL,
}) => {
  test.setTimeout(120_000);
  const site = await startSite(
    baseURL as string,
    () => 2,
    (path) => (lateFile(path) ? 60_000 : 0),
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
          const t0 = performance.now();
          const started = await sandbox.toolchain
            .startBin({
              cwd: '/app',
              binPath: '/app/node_modules/.bin/serve',
              args: [],
              port: 5198,
            })
            .then(() => 'started', String);
          return { started, ms: performance.now() - t0 };
        } finally {
          sandbox.dispose();
        }
      },
      { root, server },
    );
    expect(result.started).toBe('started');
    // ROUTED_WAIT_MS (packages/rifty/src/sandbox-service-worker.ts).
    expect(result.ms).toBeGreaterThanOrEqual(5_000);
    expect(result.ms).toBeLessThan(20_000);
  } finally {
    site.close();
  }
});
