/** `tests/browser-unit/preview-fetched.spec.ts` without cross-origin isolation, through the SDK. */
import {
  prefetchedByRules,
  previewFetchedExpected,
  previewFetchedFiles,
} from '../fixtures/preview-streams.ts';
import { expect, test } from './fixtures/test.ts';

const root = process.cwd().replaceAll('\\', '/');
const PORT = 5197;

test('no-COI: a page gets the HTML it fetches as Node sends it, and a document made of it has WebSocket', async ({
  page,
  browser,
}) => {
  test.setTimeout(120_000);
  const node = await previewFetchedExpected(browser, false);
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
        ...previewFetchedFiles,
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
    const seen = await page.evaluate(async (src) => {
      const frame = document.createElement('iframe');
      frame.src = src;
      document.body.append(frame);
      const view = () => frame.contentWindow as Window & { result?: unknown };
      while (view().result === undefined) await new Promise((resolve) => setTimeout(resolve, 50));
      return view().result;
    }, url);
    const rules = await prefetchedByRules(page, new URL(url, page.url()).href);
    expect({ page: seen, rules }).toEqual(node);
  } finally {
    await sandbox.evaluate((sandbox) => sandbox.dispose());
  }
});
