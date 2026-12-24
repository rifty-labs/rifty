import { buildNpmImage } from '../../tools/publishing/npm-image.mjs';
import { registryUpstream } from '../../tools/registry/src/registry-mode.ts';
import { files, rollup5Table, serveRollup5 } from '../browser-unit/fixtures/rollup-5.ts';
import { expect, test } from './fixtures/test.ts';

const npms = {
  'rifty npm': {},
  'original npm': {
    npmImageUrl: '/npm.bin',
    registryOrigin: new URL(registryUpstream({})).origin,
  },
};

for (const [npm, options] of Object.entries(npms))
  test(`npm install rollup, no version (${npm}): rollup 5 builds as in Node, by API and by CLI`, async ({
    page,
    browserName,
  }) => {
    test.skip(browserName !== 'chromium', 'Chromium transport');
    test.setTimeout(240_000);
    await serveRollup5(page.context());
    await page.context().route('**/npm.bin', (route) => route.fulfill({ body: buildNpmImage() }));
    await page.goto('/no-coi-harness.html');
    const sandbox = await page.evaluateHandle(
      async ({ root, files, options }) => {
        const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
        const s = await createSandbox({
          requireCrossOriginIsolation: false,
          serviceWorkerUrl: '/sw.js',
          toolchain: {
            registryUrl: '/npm-registry',
            workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
            ...options,
          },
        });
        for (const [path, text] of Object.entries(files))
          await s.fs.writeFile(`/app/${path}`, text);
        return s;
      },
      { root: process.cwd(), files, options },
    );
    try {
      expect(await page.evaluate(() => crossOriginIsolated)).toBe(false);
      await rollup5Table(async (line) => {
        const result = await sandbox.evaluate(
          (s, line) => s.project({ root: '/app' }).run(line).completion,
          line,
        );
        if (result.exitCode !== 0) throw new Error(`${line}: ${JSON.stringify(result)}`);
        return result.stdout;
      });
    } finally {
      await sandbox.evaluate((s) => s.dispose());
    }
  });
