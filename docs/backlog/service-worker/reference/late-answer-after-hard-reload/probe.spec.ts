import { createServer, request } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Page } from '@playwright/test';
import { test } from './fixtures/test.ts';

/**
 * A `register()` answered after its 30 s (C30): the sandbox takes the registration it answers with, never
 * asks for its script again, and reads that worker's parts as an open in time does.
 */
const root = process.cwd().replaceAll('\\', '/');
/** The stock service worker less preview routing (`fixtures/no-coi-frontend-build-sw.ts`). */
const SET_SW = '/no-coi-frontend-build-sw.js';
const NO_PREVIEW_ROUTING = `Not implemented: sandbox.toolchain.startBin (the service worker's preview routing is not in this sandbox: add the 'net' capability)`;

/** SET_SW, except that its install fails once it has told its parts. */
const FAILING_SW = '/failing-sw.js';
const FAILS_INSTALL = `let fail;
const failed = new Promise((_, reject) => { fail = reject; });
addEventListener('install', (event) => event.waitUntil(failed));
addEventListener('message', () => setTimeout(() => fail(new Error('install failed')), 0));
`;

/** The lane's server, except that a request for `held` gets its answer only at `answer()`. */
async function startSite(upstream: string, held: string) {
  let holding = true;
  const asked: (() => void)[] = [];
  const server = createServer(function serve(incoming, outgoing) {
    if (holding && new URL(incoming.url ?? '/', upstream).pathname === held) {
      asked.push(() => serve(incoming, outgoing));
      return;
    }
    const fails = incoming.url === FAILING_SW;
    const forwarded = request(
      new URL(fails ? SET_SW : (incoming.url ?? '/'), upstream),
      { method: incoming.method, headers: { ...incoming.headers, host: new URL(upstream).host } },
      (response) => {
        const { 'content-length': length, ...headers } = response.headers;
        outgoing.writeHead(response.statusCode ?? 502, fails ? headers : response.headers);
        if (fails) outgoing.write(FAILS_INSTALL);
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
  /** What each sandbox's `logger` was warned of. */
  warned: Record<string, string[]>;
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
    Object.assign(globalThis, { asked, opened: {}, warned: {} });
  });

/**
 * `globalThis.opened[name]` opens beside `serviceWorkerUrl`; its server written, not started.
 * `startupTimeoutMs`: past a jump of the page's clock.
 */
const open = (page: Page, name: string, serviceWorkerUrl: string, startupTimeoutMs?: number) =>
  page.evaluate(
    async ({ root, name, serviceWorkerUrl, startupTimeoutMs }) => {
      const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
      const warned: string[] = [];
      (globalThis as Opened).warned[name] = warned;
      const sandbox: Sandbox & { fs: { writeFile(path: string, text: string): Promise<void> } } =
        await createSandbox({
          requireCrossOriginIsolation: false,
          serviceWorkerUrl,
          storage: { persistence: 'ephemeral' },
          logger: { warn: (line: string) => warned.push(line), error: () => {} },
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

const _warned = (page: Page, name: string) =>
  page.evaluate((name) => (globalThis as Opened).warned[name], name);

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
/** Its `logger` at the 30 s, and at a late answer that leaves it without preview. */
const _SILENCE = (script: string) =>
  `[rifty] service worker registration failed: ${silent(script)}`;
const _NO_PREVIEW =
  '[rifty] the service worker that answered late does not route previews: this sandbox has no preview; a restart() reads the service worker again';
const _REFUSED = {
  hmr: {
    feature: 'toolchain.dev-hmr',
    status: 'throwing',
    error: { name: 'NotImplementedError', feature: 'sandbox.toolchain.startBin' },
  },
  started: { name: 'NotImplementedError', message: NO_PREVIEW_ROUTING },
};

/** Probe (docs-followups item 5): a hard reload, then a late answer; how long until the new script controls the page. */
test('probe: hard reload, late answer, takeover time', async ({ context, baseURL }) => {
  test.setTimeout(300_000);
  const run = async (script: string, earlier: string, hard: boolean) => {
    const site = await startSite(baseURL as string, script);
    const page = await context.newPage();
    try {
      await page.goto(`${site.url}/no-coi-harness.html`);
      await page.evaluate(
        (earlier) => navigator.serviceWorker.register(earlier, { scope: '/', type: 'module' }),
        earlier,
      );
      await page.waitForFunction(() => navigator.serviceWorker.controller?.state === 'activated');
      const session = await context.newCDPSession(page);
      await Promise.all([
        page.waitForEvent('load'),
        session.send('Page.reload', { ignoreCache: hard }),
      ]);
      await session.detach();
      const controlledAtStart = await page.evaluate(
        () => navigator.serviceWorker.controller?.scriptURL ?? null,
      );
      await recordRegistrations(page);
      const swError = await open(page, 'sandbox', script);
      const t0 = Date.now();
      site.answer();
      await answered(page, 'sandbox');
      const tAnswered = Date.now() - t0;
      const timeline = await page.evaluate(async (script) => {
        const from = performance.now();
        const name = (w: ServiceWorker | null | undefined) =>
          w && `${new URL(w.scriptURL).pathname}:${w.state}`;
        const seen: string[] = [];
        let last = '';
        let controls = -1;
        while (performance.now() - from < 120_000) {
          const r = await navigator.serviceWorker.getRegistration('/');
          const c = navigator.serviceWorker.controller;
          const now = JSON.stringify({
            c: c && new URL(c.scriptURL).pathname,
            i: name(r?.installing),
            w: name(r?.waiting),
            a: name(r?.active),
          });
          if (now !== last) {
            seen.push(`${Math.round(performance.now() - from)} ${now}`);
            last = now;
          }
          if (c !== null && new URL(c.scriptURL).pathname === script) {
            controls = Math.round(performance.now() - from);
            break;
          }
          await new Promise((r) => setTimeout(r, 100));
        }
        return { controls, seen };
      }, script);
      const until = timeline.controls;
      const seen = timeline.seen;
      const told = await preview(page, 'sandbox');
      await page.evaluate(() => (globalThis as Opened).opened.sandbox?.dispose());
      return {
        script,
        earlier,
        hard,
        controlledAtStart: controlledAtStart && new URL(controlledAtStart).pathname,
        swError: swError !== null,
        tAnsweredMs: tAnswered,
        controlsAfterAnsweredMs: until,
        seen,
        hmr: told.hmr.status,
        started: told.started === 'started' ? 'started' : 'refused',
      };
    } finally {
      await page.close();
      site.close();
    }
  };
  const rows = await Promise.all([
    ...[1, 2, 3, 4].map(() => run('/sw.js', SET_SW, true)),
    run('/sw.js', SET_SW, false),
    run(SET_SW, '/sw.js', true),
  ]);
  for (const row of rows) console.log(`ROW ${JSON.stringify(row)}`);
});
