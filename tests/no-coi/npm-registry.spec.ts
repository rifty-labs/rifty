import type { Page } from '@playwright/test';
import { registryTable } from '../browser-unit/fixtures/npm-registry.ts';
import { socketTable } from '../browser-unit/fixtures/registry-socket.ts';
import { STEP_URL, UNPACK } from '../browser-unit/fixtures/zlib-scenario.ts';
import { test } from './fixtures/test.ts';

test('original npm registry client over HTTPS in the SDK worker', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'Chromium transport');
  await registryTable(page, (args) => run(page, args));
});
for (const scheme of ['http', 'https']) {
  test(`original Undici 7.26 over registry ${scheme}`, async ({ page, browserName }) => {
    test.skip(browserName !== 'chromium', 'Chromium transport');
    await socketTable(page, scheme, run);
  });
}
async function run(page: Page, args: string) {
  await page.goto('/no-coi-harness.html');
  return await page.evaluate(
    async ({ root, args, url, unpack }) => {
      const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
      const sandbox = await createSandbox({
        requireCrossOriginIsolation: false,
        serviceWorkerUrl: '/sw.js',
        toolchain: {
          registryOrigin: args.split(' ')[0],
          registryUrl: '/npm-registry',
          workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
        },
      });
      try {
        const body = new Uint8Array(await (await fetch(url)).arrayBuffer());
        await sandbox.fs.writeFile('/ss/npm.bin', body);
        await sandbox.fs.writeFile('/ss/unpack.cjs', unpack);
        const ready = await sandbox.project({ root: '/ss' }).run('node unpack.cjs npm.bin npm')
          .completion;
        if (ready.exitCode !== 0) throw Error(ready.stderr);
        const result = await sandbox.project({ root: '/ss/npm' }).run(`node probe.cjs ${args}`)
          .completion;
        if (result.exitCode !== 0) throw Error(result.stderr || result.stdout);
        return result.stdout + result.stderr;
      } finally {
        sandbox.dispose();
      }
    },
    { root: process.cwd(), args, unpack: UNPACK, url: `${STEP_URL}npm` },
  );
}
