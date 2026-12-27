import { expect, test } from '@playwright/test';
import { gotoHarness, sealedWorkbenchFixtureUrl } from './fixtures.ts';

const PORT = 4711;
// Its thread computes most of the time: it is at work as its project closes.
const SERVER = `import http from 'node:http';
let asked = 0;
http.createServer((req, res) => {
  if (req.url === '/never') asked++;
  else res.end(req.url === '/asked' ? String(asked) : process.argv[2]);
}).listen(${PORT}, () => console.log('up'));
setInterval(() => { for (const end = Date.now() + 40; Date.now() < end; ); }, 50);`;
const CLIENT = `import http from 'node:http';
http.get('http://localhost:${PORT}/', (res) => res.on('data', (data) => console.log('got ' + data)))
  .on('error', (error) => console.log('got ' + error.code));`;

// The table of ports is the page's (ADR-0688) and outlives a project.
test('a port of a closed project is free at once in the next one, which hears no old server', async ({
  page,
}) => {
  test.setTimeout(120_000);
  await gotoHarness(page);
  const rounds = await page.evaluate(
    async ([url, port, server, client]) => {
      const fixture = await import(/* @vite-ignore */ url);
      const preview = `/preview/${port}/`;
      const seen: unknown[] = [];
      for (let round = 0; round < 20; round++) {
        await fixture.openSealedWorkbenchFixture({
          workspaceId: 'bu-reopened',
          template: 'hidden-empty',
          persistence: 'ephemeral',
        });
        const { files, terminals } = fixture.currentProject();
        const write = (path: string, body: string) =>
          files.writeFile(path, new TextEncoder().encode(body), { expectedVersion: null });
        await write('/server.mjs', server);
        await write('/client.mjs', client);
        /** The first line of it that matches. */
        const prints = (line: string, what: RegExp) => {
          const terminal = terminals.open();
          let out = '';
          const printed = new Promise<string>((resolve) =>
            terminal.attach((chunk: string) => {
              out += chunk;
              const match = what.exec(out);
              if (match) resolve(match[0]);
            }),
          );
          terminal.run(line);
          return printed;
        };
        const before = await prints('node client.mjs', /got \w+/);
        await prints(`node server.mjs ${round}`, /up/);
        // The page hears of the port a moment later.
        let answer = await fetch(preview);
        while (answer.status === 503) answer = await fetch(preview);
        const served = await answer.text();
        const pending = fetch(`${preview}never`).then(({ status }) => status);
        // Closed with the request at the server, not on its way there.
        while ((await (await fetch(`${preview}asked`)).text()) !== '1');
        await fixture.closeSealedWorkbenchFixture();
        seen.push([before, served, await pending]);
      }
      return [...seen, (await fetch(preview)).status];
    },
    [sealedWorkbenchFixtureUrl, PORT, SERVER, CLIENT] as const,
  );
  // 502: a server that went. 503: the page has no preview of the port.
  expect(rounds).toEqual([
    ...Array.from({ length: 20 }, (_, round) => ['got ECONNREFUSED', `${round}`, 502]),
    503,
  ]);
});

// Its server runs in a Worker without the table: a lock tells who has its port.
test("the SDK's preview answers on a page that had a project before", async ({ page }) => {
  await gotoHarness(page);
  const answer = await page.evaluate(
    async ([url, root, port]) => {
      const fixture = await import(/* @vite-ignore */ url);
      await fixture.openSealedWorkbenchFixture({
        workspaceId: 'bu-before-sdk',
        template: 'hidden-empty',
        persistence: 'ephemeral',
      });
      await fixture.closeSealedWorkbenchFixture();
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
        const binPath = '/app/node_modules/.bin/served';
        await sandbox.fs.writeFile(binPath, "#!/usr/bin/env node\nimport('../served/cli.js');\n");
        const served = '/app/node_modules/served';
        await sandbox.fs.writeFile(`${served}/package.json`, '{"name":"served","type":"module"}');
        await sandbox.fs.writeFile(
          `${served}/cli.js`,
          `import http from 'node:http';
http.createServer((req, res) => res.end('served')).listen(${port});`,
        );
        const { previewUrl } = await sandbox.toolchain.startBin({
          cwd: '/app',
          binPath,
          args: [],
          port,
        });
        const response = await fetch(previewUrl);
        // The page's own client has the port from the same bridge.
        const { dispatchToPort, httpGet } = await import(`/@fs${root}/packages/rifty/src/net.ts`);
        const url = `http://localhost:${port}/`;
        const got = await new Promise((resolve) =>
          httpGet(url, (res: { on(event: 'data', take: (data: unknown) => void): void }) =>
            res.on('data', (data) => resolve(String(data))),
          ).on('error', (error: { code: string }) => resolve(error.code)),
        );
        const sent = await (await dispatchToPort(port, new Request(url))).text();
        return [response.status, await response.text(), got, sent];
      } finally {
        sandbox.dispose();
      }
    },
    [sealedWorkbenchFixtureUrl, process.cwd().replaceAll('\\', '/'), PORT + 1] as const,
  );
  expect(answer).toEqual([200, 'served', 'served', 'served']);
});
