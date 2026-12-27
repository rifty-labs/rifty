import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  fromOutside,
  previewRequestFiles,
  previewRequestsInNode,
  previewRequestsInPreview,
} from '../fixtures/preview-streams.ts';
import { expect, test } from './fixtures/test.ts';

const PORT = 5198;

// As `tests/browser-unit/preview-requests.spec.ts`; the server runs in the SDK's own Worker.
test("no-COI: a server is told of a page's requests what Node's is, and of another site's", async ({
  page,
  browser,
}) => {
  test.setTimeout(90_000);
  const site = createServer((_, res) => {
    res.setHeader('content-type', 'text/html');
    res.end('<!doctype html>');
  }).listen(0, '127.0.0.1');
  await once(site, 'listening');
  const outside = `http://127.0.0.1:${(site.address() as AddressInfo).port}/`;
  const node = (await previewRequestsInNode(browser, outside)) as Record<string, unknown>;
  await page.goto('/no-coi-harness.html');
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
  expect(await view('result')).toEqual(previewRequestsInPreview(node.page));
  site.close();
});
