/**
 * Vite 8 looks for a free port before it serves: it opens a server on its port and closes it, three
 * times, and opens the real one a second later. `ready` may ask in between (#1757).
 */
import { type Route, type Worker, expect, test } from '@playwright/test';
import {
  type BootOwnerOptions,
  bootOwner,
  closeOwner,
  gotoHarness,
  sealedWorkbenchFixtureUrl,
} from './fixtures.ts';

const PORT = 4394;

/** Its thread lets it go on: first to close the port it tried, then to serve. */
const SERVER = `const { once } = require('node:events');
const http = require('node:http');
const { Worker } = require('node:worker_threads');
const gate = new Int32Array(new SharedArrayBuffer(4));
const thread = new Worker(
  \`const gate = require('node:worker_threads').workerData;
  globalThis.goOn = () => { Atomics.add(gate, 0, 1); Atomics.notify(gate, 0); };
  require('node:worker_threads').parentPort.postMessage('here');
  setInterval(() => {}, 1000);\`,
  { eval: true, workerData: gate },
);
once(thread, 'message').then(() => {
  const search = http.createServer((req, res) => res.end('search'));
  // A turn later its port is announced.
  search.listen(${PORT}, () => setImmediate(() => {
    Atomics.wait(gate, 0, 0);
    search.close();
    Atomics.wait(gate, 0, 1);
    let asked = 0;
    http.createServer((req, res) => res.end('asked ' + ++asked)).listen(${PORT});
  }));
});
`;
const PARENT = `require('node:child_process').spawn('node', ['server.cjs'], { stdio: 'inherit' });\n`;

const project = (id: string, dev: string): BootOwnerOptions => ({
  workspaceId: id,
  persistence: 'ephemeral',
  plan: {
    kind: 'npm-dev-server',
    id: 'scratch',
    starterId: id,
    templateId: `browser-unit:${id}`,
    files: {
      '/package.json': `{"name":"${id}","version":"0.0.0","scripts":{"dev":"${dev}"},"dependencies":{}}\n`,
      '/server.cjs': SERVER,
      '/parent.cjs': PARENT,
    },
    dependencies: {},
    firstMaterialization: { kind: 'install' },
  },
});

/** `goOn()` in the program's thread; its main one is blocked and answers nothing. */
const goOn = (workers: readonly Worker[]): Promise<void> =>
  Promise.any(
    workers.map((worker) =>
      worker.evaluate(() => (globalThis as unknown as { goOn(): void }).goOn()),
    ),
  );

for (const [who, file] of [
  ['a program', 'server'],
  ['its child', 'parent'],
] as const) {
  test(`ready waits for the server where ${who} first tried its port and closed it`, async ({
    page,
  }) => {
    await gotoHarness(page);
    await bootOwner(page, project(`bu-port-search-${file}`, `node ${file}.cjs`));
    const [owner] = page.workers();
    // Each request the service worker hands to the page. Playwright tells of one when it is answered.
    await page.evaluate(() => {
      const seen = globalThis as unknown as { asks: number };
      seen.asks = 0;
      navigator.serviceWorker.addEventListener('message', ({ data }) => {
        if (data?.type === 'rifty:preview:request') seen.asks++;
      });
    });
    const asks = (count: number) =>
      page.waitForFunction((n) => (globalThis as unknown as { asks: number }).asks >= n, count);
    const ownerHeld = new Promise<Route>((resolve) => {
      void page.route('**/hold-the-owner', resolve);
    });

    const ready = page.evaluate(async (url) => {
      const fixture = await import(/* @vite-ignore */ url);
      const run = fixture.currentProject().run();
      const { port } = await run.ready;
      return port as number;
    }, sealedWorkbenchFixtureUrl);
    // The port is announced and its program computes: the request waits.
    await Promise.race([asks(1), ready]);

    // The owner is busy: that the port was closed waits in its queue.
    const held = owner?.evaluate(() => {
      const request = new XMLHttpRequest();
      request.open('GET', '/hold-the-owner', false);
      request.send();
    });
    const release = await ownerHeld;
    await goOn(page.workers());
    // The first is reset, the second refused: nothing listens.
    await Promise.race([asks(3), ready]);
    await goOn(page.workers());
    expect(await ready).toBe(PORT);

    // The server heard one request of `ready`: this is its second. The owner is still held: let go, it
    // withdraws the port and announces it again, and a request in between has no route.
    const body = await page.evaluate(
      async (url) => (await fetch(url, { cache: 'no-store' })).text(),
      `/preview/${PORT}/`,
    );
    expect(body).toBe('asked 2');
    await release.fulfill({ body: '' });
    await held;
    await closeOwner(page);
  });
}
