import type { Page } from '@playwright/test';
import { expect, test } from '@playwright/test';
import { socketTable } from '../browser-unit/fixtures/registry-socket.ts';
import {
  bootOwner,
  closeOwner,
  execLine,
  gotoHarness,
  sealedWorkbenchFixtureUrl,
} from './fixtures.ts';
import { registryTable } from './fixtures/npm-registry.ts';
import { STEP_URL, UNPACK } from './fixtures/zlib-scenario.ts';

test('original npm registry client over HTTPS in Workbench', async ({ page }) => {
  await registryTable(page, (args) => run(page, args));
});
for (const scheme of ['http', 'https']) {
  test(`original Undici 7.26 over registry ${scheme}`, async ({ page, browserName }) => {
    test.skip(browserName !== 'chromium', 'Chromium transport');
    await socketTable(page, scheme, run);
  });
}
async function run(page: Page, args: string) {
  await gotoHarness(page);
  await bootOwner(page, {
    workspaceId: 'npm-registry',
    registryOrigin: args.split(' ')[0]!,
    template: 'hidden-empty',
    persistence: 'ephemeral',
  });
  try {
    await page.evaluate(
      async ({ fixtureUrl, unpack, url }) => {
        const f = await import(/* @vite-ignore */ fixtureUrl);
        await f.writeProjectText('/scratch/unpack.cjs', unpack);
        const body = new Uint8Array(await (await fetch(url)).arrayBuffer());
        await f.currentProject().files.writeFile('/npm.bin', body, { expectedVersion: null });
      },
      { fixtureUrl: sealedWorkbenchFixtureUrl, unpack: UNPACK, url: `${STEP_URL}npm` },
    );
    const unpack = await execLine(page, 'node unpack.cjs npm.bin /tmp/npm');
    expect(unpack.exit, unpack.out).toBe(0);
    const result = await execLine(page, `node /tmp/npm/probe.cjs ${args}`);
    expect(result.exit, result.out).toBe(0);
    return result.out;
  } finally {
    await closeOwner(page);
  }
}
