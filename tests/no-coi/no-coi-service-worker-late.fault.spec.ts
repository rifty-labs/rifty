import { createServer, request } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Page } from '@playwright/test';
import { expect, test } from './fixtures/test.ts';

/**
 * A `register()` answered after its 30 s (C30): the sandbox takes the registration it answers with, never
 * asks for its script again, and reads that worker's parts as an open in time does.
 */
const root = process.cwd().replaceAll('\\', '/');
/** The stock service worker less preview routing (`fixtures/no-coi-frontend-build-sw.ts`). */
const SET_SW = '/no-coi-frontend-build-sw.js';
const NO_PREVIEW_ROUTING = `Not implemented: sandbox.toolchain.startBin (the service worker's preview routing is not in this sandbox: add the 'net' capability)`;

/** The lane's server, except that a request for `held` gets its answer only at `answer()`. */
async function startSite(upstream: string, held: string) {
  let holding = true;
  const asked: (() => void)[] = [];
  const server = createServer(function serve(incoming, outgoing) {
    if (holding && new URL(incoming.url ?? '/', upstream).pathname === held) {
      asked.push(() => serve(incoming, outgoing));
      return;
    }
    const forwarded = request(
      new URL(incoming.url ?? '/', upstream),
      { method: incoming.method, headers: { ...incoming.headers, host: new URL(upstream).host } },
      (response) => {
        outgoing.writeHead(response.statusCode ?? 502, response.headers);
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
    answer: () => {
      holding = false;
      for (const serve of asked.splice(0)) serve();
    },
    close: () => {
      server.closeAllConnections();
      server.close();
    },
  };
}

type Opened = typeof globalThis & {
  asked: string[];
  opened: Record<string, Sandbox>;
};
interface Sandbox {
  swError?: string;
  capabilityReport: { features: { feature: string }[] };
  toolchain: { startBin(input: unknown): Promise<unknown> };
  dispose(): unknown;
}

/** Every `register()` of the page, in order, as it asks. */
const recordRegistrations = (page: Page) =>
  page.evaluate(() => {
    const asked: string[] = [];
    const register = ServiceWorkerContainer.prototype.register;
    ServiceWorkerContainer.prototype.register = function (url, options) {
      asked.push(new URL(String(url), document.baseURI).pathname);
      return register.call(this, url, options);
    };
    Object.assign(globalThis, { asked, opened: {} });
  });

/**
 * `globalThis.opened[name]` opens beside `serviceWorkerUrl`; its server written, not started.
 * `startupTimeoutMs`: past a jump of the page's clock.
 */
const open = (page: Page, name: string, serviceWorkerUrl: string, startupTimeoutMs?: number) =>
  page.evaluate(
    async ({ root, name, serviceWorkerUrl, startupTimeoutMs }) => {
      const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
      const sandbox: Sandbox & { fs: { writeFile(path: string, text: string): Promise<void> } } =
        await createSandbox({
          requireCrossOriginIsolation: false,
          serviceWorkerUrl,
          storage: { persistence: 'ephemeral' },
          logger: { warn: () => {}, error: () => {} },
          ...(startupTimeoutMs === undefined ? {} : { startupTimeoutMs }),
          toolchain: {
            workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
          },
        });
      await sandbox.fs.writeFile(
        '/app/server.cjs',
        "require('node:http').createServer((q, r) => r.end('up')).listen(5198);",
      );
      await sandbox.fs.writeFile('/app/node_modules/.bin/serve', "import('../../server.cjs');\n");
      (globalThis as Opened).opened[name] = sandbox;
      return sandbox.swError ?? null;
    },
    { root, name, serviceWorkerUrl, startupTimeoutMs },
  );

/** What a sandbox tells of preview: its row and its startBin. */
const preview = (page: Page, name: string) =>
  page.evaluate(async (name) => {
    const sandbox = (globalThis as Opened).opened[name] as Sandbox;
    const hmr = sandbox.capabilityReport.features.find(
      (row) => row.feature === 'toolchain.dev-hmr',
    );
    const started = await sandbox.toolchain
      .startBin({ cwd: '/app', binPath: '/app/node_modules/.bin/serve', args: [], port: 5198 })
      .then(
        () => 'started',
        (error: Error) => ({ name: error.name, message: error.message }),
      );
    return { hmr, started };
  }, name);

/** Its state follows the answer: the row no longer names the silence. */
const answered = (page: Page, name: string) =>
  page.waitForFunction(
    (name) =>
      !JSON.stringify((globalThis as Opened).opened[name]?.capabilityReport).includes(
        'did not answer',
      ),
    name,
  );

const silent = (script: string) =>
  `${script} did not answer its registration as a service worker within 30000ms: no preview and no child processes until it does; children then need a restart()`;
const REFUSED = {
  hmr: {
    feature: 'toolchain.dev-hmr',
    status: 'throwing',
    error: { name: 'NotImplementedError', feature: 'sandbox.toolchain.startBin' },
  },
  started: { name: 'NotImplementedError', message: NO_PREVIEW_ROUTING },
};

test('[fault: observable-order] a registration answered late, after the page asked for another script of its scope: that one stays the scope’s next worker, the late answer asks for nothing', async ({
  page,
  baseURL,
}) => {
  test.setTimeout(120_000);
  const site = await startSite(baseURL as string, '/sw.js');
  try {
    // The page's clock jumps the 30 s; the next test waits them on the real one.
    await page.clock.install();
    await page.goto(`${site.url}/no-coi-harness.html`);
    await recordRegistrations(page);
    const first = open(page, 'first', '/sw.js', 120_000);
    await page.waitForFunction(() => (globalThis as Opened).asked.length === 1);
    await page.clock.fastForward(30_000);
    expect(await first).toBe(silent('/sw.js'));
    // Its registration waits in the scope's queue behind the one still unanswered.
    const second = open(page, 'second', SET_SW);
    await page.waitForFunction(() => (globalThis as Opened).asked.length === 2);
    site.answer();
    expect(await second).toBeNull();
    await answered(page, 'first');
    // The scope's next worker, as its last registration left it: no activation waited for (a
    // `skipWaiting` beside a controlled page waits on the browser's idle check of the outgoing one).
    const newest = await page.evaluate(async () => {
      const registration = await navigator.serviceWorker.getRegistration('/');
      return (registration?.installing ?? registration?.waiting ?? registration?.active)?.scriptURL;
    });
    expect({ asked: await page.evaluate(() => (globalThis as Opened).asked), newest }).toEqual({
      asked: ['/sw.js', SET_SW],
      newest: `${site.url}${SET_SW}`,
    });
    await page.evaluate(() => {
      for (const sandbox of Object.values((globalThis as Opened).opened)) sandbox.dispose();
    });
  } finally {
    site.close();
  }
});

test("[fault: silent-peer] a late answer from a service worker without preview routing: the page's startBin refuses naming the part and 'net', dev-hmr reports it", async ({
  page,
  baseURL,
}) => {
  test.setTimeout(120_000);
  const site = await startSite(baseURL as string, SET_SW);
  try {
    await page.goto(`${site.url}/no-coi-harness.html`);
    await recordRegistrations(page);
    expect(await open(page, 'sandbox', SET_SW)).toBe(silent(SET_SW));
    site.answer();
    await answered(page, 'sandbox');
    expect(await preview(page, 'sandbox')).toEqual(REFUSED);
    expect(await page.evaluate(() => (globalThis as Opened).asked)).toEqual([SET_SW]);
    await page.evaluate(() => (globalThis as Opened).opened.sandbox?.dispose());
  } finally {
    site.close();
  }
});

test("[fault: provenance-lie] a late answer beside an earlier active service worker with other parts: the sandbox tells its own worker's parts, not the outgoing one's", async ({
  context,
  baseURL,
}) => {
  test.setTimeout(120_000);
  // Both ways at once: they wait the same 30 s.
  const late = async (earlier: string, script: string) => {
    const site = await startSite(baseURL as string, script);
    const page = await context.newPage();
    try {
      await page.goto(`${site.url}/no-coi-harness.html`);
      await page.evaluate(
        (earlier) => navigator.serviceWorker.register(earlier, { scope: '/', type: 'module' }),
        earlier,
      );
      await page.waitForFunction(() => navigator.serviceWorker.controller?.state === 'activated');
      await recordRegistrations(page);
      expect(await open(page, 'sandbox', script)).toBe(silent(script));
      site.answer();
      await answered(page, 'sandbox');
      const told = await preview(page, 'sandbox');
      await page.evaluate(() => (globalThis as Opened).opened.sandbox?.dispose());
      return told;
    } finally {
      await page.close();
      site.close();
    }
  };
  const [routing, without] = await Promise.all([late(SET_SW, '/sw.js'), late('/sw.js', SET_SW)]);
  expect({ routing, without }).toEqual({
    routing: { hmr: { feature: 'toolchain.dev-hmr', status: 'working' }, started: 'started' },
    without: REFUSED,
  });
});
