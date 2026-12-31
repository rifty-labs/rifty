import { type Page, expect, test } from '@playwright/test';
import { gotoHarness, sealedWorkbenchFixtureUrl } from './fixtures.ts';

const PORT = 4721;
/** Says whose it is; `GET` tells what it saved. */
const server = (name: string) => `import http from 'node:http';
const saved = [];
http.createServer((req, res) => {
  let body = '';
  req.on('data', (data) => { body += data; }).on('end', () => {
    if (req.method === 'POST') saved.push(body);
    res.end(req.method === 'POST' ? '${name}' : JSON.stringify(saved));
  });
}).listen(${PORT}, () => console.log('up'));`;

/** A `POST` of the preview, then what its server saved, as the page asks for them. */
const saveIn = (page: Page, body: string) =>
  page.evaluate(
    async ([port, body]) => {
      const preview = `/preview/${port}/`;
      const sent = await fetch(`${preview}save`, { method: 'POST', body });
      return [sent.status, await sent.text(), await (await fetch(preview)).json()];
    },
    [PORT, body] as const,
  );

// Same origin (packages/workbench/README.md §Persistence policy), its own tab each.
test("Workbench's and the SDK's servers on one port each take their own preview's request", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await gotoHarness(page);
  await page.evaluate(
    async ([url, code, port]) => {
      const fixture = await import(/* @vite-ignore */ url);
      await fixture.openSealedWorkbenchFixture({
        workspaceId: 'bu-two-projects',
        template: 'hidden-empty',
        persistence: 'ephemeral',
      });
      const { files, terminals } = fixture.currentProject();
      await files.writeFile('/server.mjs', new TextEncoder().encode(code), {
        expectedVersion: null,
      });
      const terminal = terminals.open();
      let out = '';
      const up = new Promise<void>((resolve) =>
        terminal.attach((chunk: string) => {
          out += chunk;
          if (out.includes('up')) resolve();
        }),
      );
      terminal.run('node server.mjs');
      await up;
      // The page hears of the port a moment later.
      while ((await fetch(`/preview/${port}/`)).status === 503);
    },
    [sealedWorkbenchFixtureUrl, server('workbench'), PORT] as const,
  );
  const sdk = await page.context().newPage();
  await gotoHarness(sdk);
  await sdk.evaluate(
    async ([root, code, port]) => {
      const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
      const sandbox = await createSandbox({
        requireCrossOriginIsolation: false,
        serviceWorkerUrl: '/sw.js',
        storage: { persistence: 'ephemeral' },
        toolchain: {
          workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
        },
      });
      const binPath = '/app/node_modules/.bin/served';
      await sandbox.fs.writeFile(binPath, "#!/usr/bin/env node\nimport('../served/cli.js');\n");
      await sandbox.fs.writeFile(
        '/app/node_modules/served/package.json',
        '{"name":"served","type":"module"}',
      );
      await sandbox.fs.writeFile('/app/node_modules/served/cli.js', code);
      await sandbox.toolchain.startBin({ cwd: '/app', binPath, args: [], port });
    },
    [process.cwd().replaceAll('\\', '/'), server('sdk'), PORT] as const,
  );
  expect(await saveIn(page, 'of workbench')).toEqual([200, 'workbench', ['of workbench']]);
  expect(await saveIn(sdk, 'of sdk')).toEqual([200, 'sdk', ['of sdk']]);
  expect(await saveIn(page, 'again')).toEqual([200, 'workbench', ['of workbench', 'again']]);
});
