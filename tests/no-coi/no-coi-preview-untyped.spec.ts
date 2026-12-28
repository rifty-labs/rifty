/** `tests/browser-unit/preview-untyped.spec.ts` without cross-origin isolation, through the SDK. */
import { showsAsNode, untypedFiles } from '../fixtures/preview-untyped.ts';
import { test } from './fixtures/test.ts';

const root = process.cwd().replaceAll('\\', '/');
const PORT = 5198;

test('an answer without a type is shown as from a real Node server', async ({ page, browser }) => {
  test.setTimeout(180_000);
  await page.goto('/no-coi-harness.html');
  const sandbox = await page.evaluateHandle(
    async ({ root, files }) => {
      const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
      const sandbox = await createSandbox({
        requireCrossOriginIsolation: false,
        serviceWorkerUrl: '/sw.js',
        toolchain: {
          workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
        },
      });
      for (const [path, text] of Object.entries(files))
        await sandbox.fs.writeFile(`/app/${path}`, text);
      return sandbox;
    },
    {
      root,
      files: {
        ...untypedFiles,
        'node_modules/.bin/serve': "#!/usr/bin/env node\nimport('../../main.mjs');\n",
      },
    },
  );
  try {
    const url: string = await sandbox.evaluate(
      async (sandbox, port) =>
        (
          await sandbox.toolchain.startBin({
            cwd: '/app',
            binPath: '/app/node_modules/.bin/serve',
            args: [String(port)],
            port,
          })
        ).previewUrl,
      PORT,
    );
    await showsAsNode(page, browser, url);
  } finally {
    await sandbox.evaluate((sandbox) => sandbox.dispose());
  }
});
