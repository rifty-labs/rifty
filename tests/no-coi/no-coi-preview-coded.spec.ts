import { previewCodedExpected, previewCodedFiles } from '../fixtures/preview-streams.ts';
import { expect, test } from './fixtures/test.ts';

const PORT = 5198;

/** `tests/browser-unit/preview-coded.spec.ts`; the server runs in the SDK's own Worker. */
test('no-COI: a page reads what a server compressed unasked, as from Node', async ({
  page,
  browser,
  browserName,
}) => {
  test.skip(browserName !== 'chromium', 'a page of another browser may not hand over a stream');
  test.setTimeout(90_000);
  const expected = await previewCodedExpected(browser);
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
        for (const [path, body] of Object.entries(files))
          await sandbox.fs.writeFile(`/app/${path}`, body);
        const binPath = '/app/node_modules/.bin/coded';
        await sandbox.fs.writeFile(binPath, "#!/usr/bin/env node\nimport('../../main.mjs');\n");
        const args = [String(port)];
        const { previewUrl } = await sandbox.toolchain.startBin({
          cwd: '/app',
          binPath,
          args,
          port,
        });
        const frame = document.createElement('iframe');
        frame.src = previewUrl;
        document.body.append(frame);
        const view = frame.contentWindow as Window & { result?: unknown };
        while (view.result === undefined) await new Promise((resolve) => setTimeout(resolve, 50));
        return view.result;
      } finally {
        sandbox.dispose();
      }
    },
    { root: process.cwd().replaceAll('\\', '/'), files: previewCodedFiles, port: PORT },
  );
  expect(rifty).toEqual(expected);
});
