import { previewStreamFiles, previewStreamsInNode } from '../fixtures/preview-streams.ts';
import { expect, test } from './fixtures/test.ts';

const PORT = 5197;

// ADR-0688: as `tests/browser-unit/preview-streams.spec.ts`; the server runs in the SDK's own Worker.
test('no-COI: answers stream through the preview, and end with either side: as in Node', async ({
  page,
  browser,
  browserName,
}) => {
  test.skip(browserName !== 'chromium', 'a page of another browser may not hand over a stream');
  test.setTimeout(180_000);
  // A browser opens six connections to one server: Node's page has room for four of these.
  const node = previewStreamsInNode(browser, 'late=0&bytes=2e8&events=4');
  await page.goto('/no-coi-harness.html');
  const rifty = await page.evaluate(
    async ({ root, files, port }) => {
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
        const write = (path: string, body: string) => sandbox.fs.writeFile(`/app/${path}`, body);
        for (const [path, body] of Object.entries(files)) await write(path, body);
        await write('node_modules/streams/package.json', '{"name":"streams","type":"module"}');
        await write('node_modules/streams/cli.js', "import '../../server.mjs';");
        const binPath = '/app/node_modules/.bin/streams';
        await sandbox.fs.writeFile(binPath, "#!/usr/bin/env node\nimport('../streams/cli.js');\n");
        const start = () =>
          sandbox.toolchain.startBin({ cwd: '/app', binPath, args: [String(port)], port });
        const { previewUrl } = await start();
        const frame = document.createElement('iframe');
        frame.src = `${previewUrl}?late=31000&bytes=2e8&events=10`;
        document.body.append(frame);
        const view = frame.contentWindow as Window &
          typeof globalThis & { result?: unknown; never: Promise<unknown> };
        while (view.result === undefined) await new Promise((resolve) => setTimeout(resolve, 100));

        // The program is ended by its host and started again on the same port.
        const source = new view.EventSource(`${previewUrl}quiet`);
        const message = () =>
          new Promise<void>((resolve) => {
            source.onmessage = () => resolve();
          });
        await message();
        const lost = new Promise<number>((resolve) => {
          source.onerror = () => resolve(source.readyState);
        });
        const again = message();
        await sandbox.stopResident();
        const never = await view.never;
        const state = await lost;
        await start();
        await again;
        source.close();
        return { result: view.result, never, connects: state === EventSource.CONNECTING };
      } finally {
        sandbox.dispose();
      }
    },
    { root: process.cwd().replaceAll('\\', '/'), files: previewStreamFiles, port: PORT },
  );
  expect(rifty.result).toEqual(await node);
  // A page of ours answers for a server that is gone; a browser's own request fails.
  expect(rifty.never).toBe(502);
  expect(rifty.connects).toBe(true);
});
