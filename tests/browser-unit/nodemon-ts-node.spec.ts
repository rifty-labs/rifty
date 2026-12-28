import { expect, test } from '@playwright/test';
import {
  bootOwner,
  closeOwner,
  execLine,
  gotoHarness,
  sealedWorkbenchFixtureUrl,
  writeOwnerFile,
} from './fixtures.ts';
import { projectFiles, source } from './fixtures/nodemon-project.ts';

const get = `node -e "require('http').get('http://localhost:3111/',r=>{let s='';r.on('data',d=>s+=d);r.on('end',()=>console.log(String(r.statusCode),s))}).on('error',e=>console.log(e.code))"`;

test('installed ts-node is main under nodemon, restarts Express and releases its port', async ({
  page,
}) => {
  test.setTimeout(300_000);
  await gotoHarness(page);
  await bootOwner(page, {
    workspaceId: 'bu-nodemon-ts-node',
    template: 'hidden-empty',
    persistence: 'ephemeral',
  });
  try {
    for (const [path, text] of Object.entries(projectFiles()))
      await writeOwnerFile(page, `/scratch/${path}`, text);
    const install = await execLine(page, 'npm install');
    expect(install.exit, install.out).toBe(0);
    const served = async (id: number) => {
      const body = JSON.stringify({ id });
      await expect
        .poll(
          () =>
            page.evaluate(async () => {
              try {
                const r = await fetch('/preview/3111/', {
                  cache: 'no-store',
                  signal: AbortSignal.timeout(5000),
                });
                return [r.status, await r.text()];
              } catch (error) {
                return String(error);
              }
            }),
          { timeout: 60000 },
        )
        .toEqual([200, body]);
      expect((await execLine(page, get)).out.trim()).toBe(`200 ${body}`);
    };
    for (const watch of [false, true]) {
      const server = await page.evaluateHandle(
        async ({ url, watch }) => {
          const fixture = await import(/* @vite-ignore */ url);
          const terminal = fixture.currentProject().terminals.open();
          const run = terminal.run(
            watch ? 'npx nodemon --exec ts-node src/index.ts' : 'npx ts-node src/index.ts',
          );
          return async () => {
            await run.stop();
            await terminal.close();
          };
        },
        { url: sealedWorkbenchFixtureUrl, watch },
      );
      try {
        await served(1);
        if (watch) {
          await writeOwnerFile(page, '/scratch/src/index.ts', source(2));
          await served(2);
        }
      } finally {
        await server.evaluate((stop) => stop());
        await server.dispose();
      }
      expect((await execLine(page, get)).out.trim()).toBe('ECONNREFUSED');
      expect((await execLine(page, 'pgrep -af "nodemon|ts-node|index.ts"')).exit).toBe(1);
    }
  } finally {
    await closeOwner(page);
  }
});
