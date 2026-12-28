import {
  previewSocketFiles,
  previewSocketsInNode,
  previewSocketsInPreview,
} from '../fixtures/preview-streams.ts';
import { expect, test } from './fixtures/test.ts';

const PORT = 5199;

// As `tests/browser-unit/preview-sockets.spec.ts`; the server runs in the SDK's own Worker, and its host starts it again.
test("no-COI: WebSockets of a page and of its Workers tell what Node's server gives them, its death too", async ({
  page,
  browser,
}) => {
  test.setTimeout(120_000);
  const node = await previewSocketsInNode(browser);
  await page.goto('/no-coi-harness.html');
  const rifty = await page.evaluate(
    async ({ root, files, port }) => {
      const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
      const sandbox = await createSandbox({
        requireCrossOriginIsolation: false,
        serviceWorkerUrl: '/sw.js',
        toolchain: {
          workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
        },
      });
      try {
        const write = (path: string, body: string) => sandbox.fs.writeFile(`/app/${path}`, body);
        for (const [path, body] of Object.entries(files)) await write(path, body);
        const binPath = '/app/node_modules/.bin/sockets';
        await sandbox.fs.writeFile(binPath, "#!/usr/bin/env node\nimport('../../server.mjs');\n");
        const { previewUrl } = await sandbox.toolchain.startBin({
          cwd: '/app',
          binPath,
          args: [String(port)],
          port,
        });
        const ended = new Promise<void>((resolve) => {
          sandbox.runtime.on((event: { type: string; reason?: string }) => {
            if (event.type === 'exit' && event.reason === 'exited') resolve();
          });
        });
        const frame = document.createElement('iframe');
        frame.src = previewUrl;
        document.body.append(frame);
        const view = frame.contentWindow as Window & { result?: unknown };
        await ended;
        await sandbox.restart({ preview: { src: '' } });
        while (view.result === undefined) await new Promise((resolve) => setTimeout(resolve, 100));
        return view.result;
      } finally {
        sandbox.dispose();
      }
    },
    { root: process.cwd().replaceAll('\\', '/'), files: previewSocketFiles, port: PORT },
  );
  expect(rifty).toEqual(previewSocketsInPreview(node));
});
