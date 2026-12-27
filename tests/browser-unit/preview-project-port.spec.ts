/** A node-server project's preview is its own port, whatever else its program listens on. */
import { expect, test } from '@playwright/test';
import { bootOwner, closeOwner, gotoHarness, sealedWorkbenchFixtureUrl } from './fixtures.ts';

const PORT = 5173;
const program = (api: string) => `import http from 'node:http';
const serve = (text, port) =>
  http.createServer((req, res) => res.end(text)).listen(port, () => console.log(text + ' listens'));
serve('app', process.env.PORT);
${api}
`;

for (const [when, api] of [
  ['with it', "serve('api', 3001);"],
  ['later', "setTimeout(serve, 1500, 'api', 3001);"],
] as const)
  test(`a node-server project whose API opens a lower port ${when} shows its own`, async ({
    page,
  }) => {
    await gotoHarness(page);
    await bootOwner(page, {
      workspaceId: 'bu-project-port',
      persistence: 'ephemeral',
      plan: {
        kind: 'node-server',
        id: 'scratch',
        starterId: 'project-port',
        templateId: 'browser-unit:project-port',
        files: {
          '/package.json': '{"private":true,"type":"module","scripts":{"dev":"node server.js"}}',
          '/server.js': program(api),
        },
        firstMaterialization: { kind: 'install' },
        entryPath: '/server.js',
        port: PORT,
      },
    });
    try {
      const seen = await page.evaluate(
        async ({ fixtureUrl, port }) => {
          const fixture = await import(/* @vite-ignore */ fixtureUrl);
          const { previews } = fixture.currentSessionTools();
          const run = fixture.currentProject().run();
          const listens = new Promise<void>((resolve) => {
            let log = '';
            run.terminal.attach((chunk: string) => {
              log += chunk;
              if (log.includes('api listens')) resolve();
            });
          });
          const ready = await run.ready;
          await listens;
          // Through the owner and the program: what they told of the second port came before.
          const shown = await (await fetch(`/preview/${port}/`)).text();
          const list = previews.snapshot().map((entry: { port: number }) => entry.port);
          return { ready: ready.port, shown, list };
        },
        { fixtureUrl: sealedWorkbenchFixtureUrl, port: PORT },
      );
      expect(seen).toEqual({ ready: PORT, shown: 'app', list: [PORT] });
    } finally {
      await closeOwner(page);
    }
  });
