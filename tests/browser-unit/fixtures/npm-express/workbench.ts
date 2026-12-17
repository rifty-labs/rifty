import { type Page, expect, test } from '@playwright/test';
import {
  type BootOwnerOptions,
  bootOwner,
  closeOwner,
  execLine,
  gotoHarness,
  sealedWorkbenchFixtureUrl,
} from '../../fixtures.ts';
import type { Output, setup } from './scenario.ts';

// Match the oracle's pipes and capture stderr independently of terminal redraws.
const runner = `const child=require('node:child_process').spawn('node',process.argv.slice(2),{cwd:'app',stdio:['ignore','pipe','pipe']});
let stdout='',stderr='';
child.stdout.setEncoding('utf8').on('data',c=>stdout+=c);
child.stderr.setEncoding('utf8').on('data',c=>stderr+=c);
child.on('close',exitCode=>console.log(JSON.stringify({exitCode,stdout,stderr})));
`;

export async function inWorkbench<T>(
  page: Page,
  {
    origin,
    url,
    unpack,
    registryUrl,
    workerAssets,
  }: Awaited<ReturnType<typeof setup>> & Pick<BootOwnerOptions, 'registryUrl' | 'workerAssets'>,
  run: (node: (args: string) => Promise<Output>) => Promise<T>,
) {
  await gotoHarness(page);
  await bootOwner(page, {
    workspaceId: 'npm-express',
    registryUrl,
    workerAssets,
    registryOrigin: origin,
    template: 'hidden-empty',
    persistence: 'ephemeral',
  });
  try {
    await page.evaluate(
      async ({ fixtureUrl, unpack, url, runner }) => {
        const f = await import(/* @vite-ignore */ fixtureUrl);
        await f.writeProjectText('/scratch/unpack.cjs', unpack);
        await f.writeProjectText('/scratch/run.cjs', runner);
        const body = new Uint8Array(await (await fetch(url)).arrayBuffer());
        await f.currentProject().files.writeFile('/npm.bin', body, { expectedVersion: null });
      },
      { fixtureUrl: sealedWorkbenchFixtureUrl, unpack, url, runner },
    );
    // Interception disables Chromium's module cache. Release the upload
    // route before pnpm starts its worker pool on the direct fixture URL.
    if (registryUrl) await page.unrouteAll();
    const ready = await test.step('unpack', () =>
      execLine(page, 'node unpack.cjs npm.bin /tmp/npm'));
    expect(ready.exit, ready.out).toBe(0);
    const node = async (args: string): Promise<Output> => {
      const r = await execLine(page, `node run.cjs ${args}`);
      expect(r.exit, r.out).toBe(0);
      const result: Output = JSON.parse(r.out);
      expect(result.exitCode, result.stderr + result.stdout).toBe(0);
      return result;
    };
    return await run(node);
  } finally {
    await closeOwner(page);
  }
}
