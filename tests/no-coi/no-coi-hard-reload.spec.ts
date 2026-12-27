import type { Page } from '@playwright/test';
import { startSite } from '../browser-unit/fixtures/service-worker-deploys.ts';
import { expect, test } from './fixtures/test.ts';

const root = process.cwd().replaceAll('\\', '/');
const workerUrl = `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`;

test.skip(({ browserName }) => browserName !== 'chromium', 'CDP hard reload; Chromium behaviour');

/** A page the site's service worker controls. */
async function visit(page: Page, site: string): Promise<void> {
  await page.goto(`${site}/no-coi-harness.html`);
  await page.evaluate(async (root) => {
    const { registerServiceWorker } = await import(
      `/@fs${root}/packages/service-worker/src/index.ts`
    );
    await registerServiceWorker('/sw.js');
    while (navigator.serviceWorker.controller === null)
      await new Promise((resolve) => setTimeout(resolve, 20));
  }, root);
}

async function reload(page: Page, hard: boolean): Promise<void> {
  const session = await page.context().newCDPSession(page);
  await Promise.all([
    page.waitForEvent('load'),
    session.send('Page.reload', { ignoreCache: hard }),
  ]);
}

/** Opens a sandbox, forks a child in it and loads the preview of a resident server. */
function openSandbox(
  page: Page,
  { child: runsChild = true, ...options }: { skipServiceWorker?: boolean; child?: boolean } = {},
) {
  return page.evaluate(
    async ({ root, workerUrl, options, runsChild }) => {
      const controlledAtStart = navigator.serviceWorker.controller !== null;
      const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
      const warnings: string[] = [];
      const sandbox = await createSandbox({
        requireCrossOriginIsolation: false,
        serviceWorkerUrl: '/sw.js',
        ...options,
        storage: { persistence: 'ephemeral' },
        logger: { warn: (line: string) => warnings.push(line), error: () => {} },
        toolchain: { workerUrl },
      });
      const said = (error: Error) => `${error.name}: ${error.message}`;
      try {
        await sandbox.fs.writeFile(
          '/app/parent.cjs',
          "try { require('node:child_process').fork('./child.cjs').on('exit', (code) => console.log('child', code)); } catch (error) { console.log(error.name, error.feature); }",
        );
        await sandbox.fs.writeFile('/app/child.cjs', "console.log('hello from the child');");
        await sandbox.fs.writeFile(
          '/app/node_modules/server/cli.js',
          "require('node:http').createServer((req, res) => res.end('resident')).listen(4174);",
        );
        const binPath = '/app/node_modules/.bin/server';
        await sandbox.fs.writeFile(binPath, "#!/usr/bin/env node\nimport('../server/cli.js');\n");
        const child = runsChild
          ? await sandbox
              .project({ root: '/app' })
              .run('node parent.cjs')
              .completion.then((done: { stdout: string }) => done.stdout, said)
          : undefined;
        const preview = await sandbox.toolchain
          .startBin({ cwd: '/app', binPath, args: [], port: 4174 })
          .then(async (resident: { previewUrl: string }) => {
            const frame = document.createElement('iframe');
            const loaded = new Promise((resolve) => frame.addEventListener('load', resolve));
            frame.src = resident.previewUrl;
            document.body.append(frame);
            await loaded;
            return frame.contentDocument?.body.textContent?.slice(0, 200) ?? '';
          })
          .catch(said);
        return {
          controlledAtStart,
          warnings,
          child,
          preview,
          report: sandbox.capabilityReport.features.filter((row: { feature: string }) =>
            ['child_process.spawn', 'toolchain.dev-hmr'].includes(row.feature),
          ),
        };
      } finally {
        sandbox.dispose();
      }
    },
    { root, workerUrl, options, runsChild },
  );
}

const WORKING = [
  { feature: 'child_process.spawn', status: 'working' },
  { feature: 'toolchain.dev-hmr', status: 'working' },
];

const PREVIEW_DEGRADED = {
  feature: 'toolchain.dev-hmr',
  status: 'degraded',
  warning:
    'the rifty service worker does not control this page: a dev server runs, its preview does not load',
};

const WITHOUT_CONTROLLER = [
  {
    feature: 'child_process.spawn',
    status: 'throwing',
    error: { name: 'NotImplementedError', feature: 'child_process.spawn.service-worker' },
  },
  PREVIEW_DEGRADED,
];

// Chromium gives a hard-reloaded page no controller beside an active service worker.
for (const hardReload of [false, true])
  test(`a sandbox opened after ${hardReload ? 'a hard' : 'an ordinary'} reload runs a child process and shows its preview`, async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await visit(page, '');
    await reload(page, hardReload);
    expect(await openSandbox(page)).toEqual({
      controlledAtStart: !hardReload,
      child: 'hello from the child\nchild 0\n',
      preview: 'resident',
      report: WORKING,
      warnings: [],
    });
  });

test('generic mode after a hard reload: the service worker controls the page', async ({ page }) => {
  await visit(page, '');
  await reload(page, true);
  const observed = await page.evaluate(async (root) => {
    const controlledAtStart = navigator.serviceWorker.controller !== null;
    const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
    const sandbox = await createSandbox({
      requireCrossOriginIsolation: false,
      workerUrl: `/@fs${root}/packages/runtime-js/src/worker-entry.ts`,
    });
    const deadline = performance.now() + 5_000;
    while (navigator.serviceWorker.controller === null && performance.now() < deadline)
      await new Promise((resolve) => setTimeout(resolve, 20));
    sandbox.dispose();
    return { controlledAtStart, controlled: navigator.serviceWorker.controller !== null };
  }, root);
  expect(observed).toEqual({ controlledAtStart: false, controlled: true });
});

// The earlier service worker is from before `SW_CLAIM`.
for (const deployed of [true, false])
  test(`[fault: observable-order] a hard reload beside an earlier service worker, ${deployed ? 'its replacement deployed: the sandbox works' : 'no replacement: the report says what is missing'}`, async ({
    page,
    baseURL,
  }) => {
    test.setTimeout(120_000);
    if (baseURL === undefined) throw new Error('the lane has a baseURL');
    let deploy = 1;
    const site = await startSite(baseURL, () => deploy);
    try {
      await visit(page, site.url);
      if (deployed) deploy = 2;
      await reload(page, true);
      const observed = await openSandbox(page);
      expect(observed.controlledAtStart).toBe(false);
      if (deployed) {
        expect(observed).toMatchObject({
          child: 'hello from the child\nchild 0\n',
          preview: 'resident',
          report: WORKING,
          warnings: [],
        });
        return;
      }
      expect(observed.child).toBe('NotImplementedError child_process.spawn.service-worker\n');
      expect(observed.preview).not.toBe('resident');
      expect(observed.report).toEqual(WITHOUT_CONTROLLER);
    } finally {
      site.close();
    }
  });

test('a page no service worker controls: the report does not promise a preview', async ({
  page,
}) => {
  test.setTimeout(120_000);
  await page.goto('/no-coi-harness.html');
  const observed = await openSandbox(page, { skipServiceWorker: true });
  // A dev server runs (the report's word): startBin resolves; its preview does not load.
  expect(observed.preview).not.toBe('resident');
  expect(observed.preview).not.toMatch(/^NotImplementedError/);
  expect(observed.report).toEqual(WITHOUT_CONTROLLER);
});

// `register()` brings the unregistered one back, active: it claims nobody.
test('a service worker unregistered while another tab lives: the next page opens a working sandbox', async ({
  page,
  context,
}) => {
  test.setTimeout(120_000);
  await visit(page, '');
  await page.evaluate(async () => (await navigator.serviceWorker.getRegistration())?.unregister());
  const next = await context.newPage();
  await next.goto('/no-coi-harness.html');
  expect(await openSandbox(next)).toEqual({
    controlledAtStart: false,
    child: 'hello from the child\nchild 0\n',
    preview: 'resident',
    report: WORKING,
    warnings: [],
  });
});

test("a page another registration's service worker controls: the report does not promise a preview", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await page.goto('/no-coi-harness.html');
  await page.evaluate(async () => {
    await navigator.serviceWorker.register('/sw.js?host', {
      scope: '/no-coi-harness',
      type: 'module',
    });
    while (navigator.serviceWorker.controller === null)
      await new Promise((resolve) => setTimeout(resolve, 20));
  });
  // Children here: docs/backlog/service-worker/sdk-page-under-another-registration.md
  const observed = await openSandbox(page, { child: false });
  expect(observed.controlledAtStart).toBe(true);
  expect(observed.preview).not.toBe('resident');
  expect(observed.report).toContainEqual(PREVIEW_DEGRADED);
});

test('[fault: observable-order] a service worker that takes the page after the open: the report follows', async ({
  page,
  baseURL,
}) => {
  test.setTimeout(120_000);
  if (baseURL === undefined) throw new Error('the lane has a baseURL');
  let deploy = 1;
  const site = await startSite(baseURL, () => deploy);
  try {
    await visit(page, site.url);
    await reload(page, true);
    const opened = await page.evaluateHandle(
      async ({ root, workerUrl }) => {
        const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
        const sandbox = await createSandbox({
          requireCrossOriginIsolation: false,
          storage: { persistence: 'ephemeral' },
          logger: { warn: () => {}, error: () => {} },
          toolchain: { workerUrl },
        });
        const rows = () =>
          sandbox.capabilityReport.features.filter((row: { feature: string }) =>
            ['child_process.spawn', 'toolchain.dev-hmr'].includes(row.feature),
          );
        return { sandbox, rows };
      },
      { root, workerUrl },
    );
    expect(await opened.evaluate(({ rows }) => rows())).toEqual(WITHOUT_CONTROLLER);
    deploy = 2;
    const after = await opened.evaluate(async ({ sandbox, rows }) => {
      await (await navigator.serviceWorker.getRegistration())?.update();
      while (navigator.serviceWorker.controller === null)
        await new Promise((resolve) => setTimeout(resolve, 20));
      await sandbox.stopResident();
      const report = rows();
      sandbox.dispose();
      return report;
    });
    expect(after).toEqual(WORKING);
  } finally {
    site.close();
  }
});
