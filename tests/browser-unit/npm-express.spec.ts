import { expect, test } from '@playwright/test';
import {
  bootOwner,
  closeOwner,
  execLine,
  gotoHarness,
  sealedWorkbenchFixtureUrl,
} from './fixtures.ts';
import { type Output, expressTable } from './fixtures/npm-express/scenario.ts';

// Match the oracle's pipes and capture stderr independently of terminal redraws.
const runner = `const child=require('node:child_process').spawn('node',process.argv.slice(2),{cwd:'app',stdio:['ignore','pipe','pipe']});
let stdout='',stderr='';
child.stdout.setEncoding('utf8').on('data',c=>stdout+=c);
child.stderr.setEncoding('utf8').on('data',c=>stderr+=c);
child.on('close',exitCode=>console.log(JSON.stringify({exitCode,stdout,stderr})));
`;

test('original npm installs express and serves a request in Workbench', async ({ page }) => {
  test.setTimeout(240_000);
  await expressTable(page, 'workbench', async ({ origin, url, unpack }) => {
    await gotoHarness(page);
    await bootOwner(page, {
      workspaceId: 'npm-express',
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
      const ready = await execLine(page, 'node unpack.cjs npm.bin /tmp/npm');
      expect(ready.exit, ready.out).toBe(0);
      const node = async (args: string): Promise<Output> => {
        const r = await execLine(page, `node run.cjs ${args}`);
        expect(r.exit, r.out).toBe(0);
        const result: Output = JSON.parse(r.out);
        expect(result.exitCode, result.stderr).toBe(0);
        return result;
      };
      const command = await node('/tmp/npm/bin/npm-cli.js install express');
      const inspect = await node('../inspect.cjs');
      return { install: { command, inspect }, serve: await node('serve.cjs') };
    } finally {
      await closeOwner(page);
    }
  });
});
