import { openFrame } from '../browser-unit/fixtures/page-address.ts';
import {
  fromHost,
  fromOutside,
  openSite,
  previewRequestFiles,
  previewRequestsInNode,
  previewRequestsInPreview,
  throughSite,
  throughSiteInPreview,
} from '../fixtures/preview-streams.ts';
import { expect, test } from './fixtures/test.ts';

const PORT = 5198;

// As `tests/browser-unit/preview-requests.spec.ts`; the server runs in the SDK's own Worker.
test("no-COI: a server is told of a page's requests what Node's is, and of another site's", async ({
  page,
  browser,
}) => {
  test.setTimeout(90_000);
  const site = await openSite();
  const outside = site.url;
  const node = (await previewRequestsInNode(browser, outside)) as Record<string, unknown>;
  // The host is at `/`, as the playground.
  await page.route(
    (url) => url.pathname === '/',
    async (route) =>
      route.fulfill({
        response: await route.fetch({
          url: `${new URL(route.request().url()).origin}/no-coi-harness.html`,
        }),
      }),
  );
  await page.goto('/');
  const previewUrl = await page.evaluate(
    async ({ root, files, port }) => {
      const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
      const sandbox = await createSandbox({
        requireCrossOriginIsolation: false,
        serviceWorkerUrl: '/sw.js',
        toolchain: {
          workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
        },
      });
      for (const [path, body] of Object.entries(files))
        await sandbox.fs.writeFile(`/app/${path}`, body);
      const binPath = '/app/node_modules/.bin/requests';
      await sandbox.fs.writeFile(binPath, "#!/usr/bin/env node\nimport('../../main.mjs');\n");
      const started = await sandbox.toolchain.startBin({
        cwd: '/app',
        binPath,
        args: [String(port)],
        port,
      });
      return new URL(started.previewUrl, location.href).href;
    },
    { root: process.cwd().replaceAll('\\', '/'), files: previewRequestFiles, port: PORT },
  );
  const tab = await page.context().newPage();
  expect(await fromOutside(tab, outside, previewUrl)).toEqual(node.outside);
  await page.evaluate((src) => {
    const frame = document.createElement('iframe');
    frame.name = 'program';
    frame.src = src;
    document.body.append(frame);
  }, `${previewUrl}start`);
  const view = (name: string) => page.frame('program')?.evaluate(`globalThis.${name}`);
  await expect.poll(() => view('missing'), { timeout: 15_000 }).toEqual([]);
  expect(await view('result')).toEqual(previewRequestsInPreview(node, new URL(previewUrl).origin));
  const through = await throughSite(
    () => openFrame(page, previewUrl, 'through'),
    outside,
    previewUrl,
  );
  expect(through).toEqual(throughSiteInPreview(node.through as Record<string, string>));
  const host = await fromHost(page, previewUrl);
  expect(await fromOutside(tab, outside, previewUrl)).toEqual({
    ...(node.outside as object),
    ...host,
  });
  site.close();
});
