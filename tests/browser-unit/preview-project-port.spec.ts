/** A node-server project's preview is its own port, whatever else its program listens on. */
import { expect, test } from '@playwright/test';
import { bootOwner, closeOwner, gotoHarness, sealedWorkbenchFixtureUrl } from './fixtures.ts';

const APP = 5173;
const API = 3001;
// `/next` of the project's port takes the second step.
const program = (start: string) => `import http from 'node:http';
const serve = (text, port, next) =>
  http
    .createServer((req, res) => {
      if (req.url === '/next') next();
      res.end(text);
    })
    .listen(port, () => console.log(text + ' listens'));
const app = (next) => serve('app', process.env.PORT, next);
const api = (next) => serve('api', ${API}, next);
${start}
`;

for (const [name, start, log, next, port, text] of [
  [
    'with a lower port beside its own shows its own',
    'app(); api();',
    'api listens',
    false,
    APP,
    'app',
  ],
  ['that opens a lower port later shows its own', 'app(api);', 'api listens', true, APP, 'app'],
  [
    'that closes its own port shows the one it has',
    "const own = app(() => own.close(() => console.log('app closed'))); api();",
    'app closed',
    true,
    API,
    'api',
  ],
] as const)
  test(`a node-server project ${name}`, async ({ page }) => {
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
          '/server.js': program(start),
        },
        firstMaterialization: { kind: 'install' },
        entryPath: '/server.js',
        port: APP,
      },
    });
    try {
      const seen = await page.evaluate(
        async ({ fixtureUrl, app, log, next, port }) => {
          const fixture = await import(/* @vite-ignore */ fixtureUrl);
          const { previews } = fixture.currentSessionTools();
          const run = fixture.currentProject().run();
          const logged = new Promise<void>((resolve) => {
            let all = '';
            run.terminal.attach((chunk: string) => {
              all += chunk;
              if (all.includes(log)) resolve();
            });
          });
          const ready = await run.ready;
          if (next) await fetch(`/preview/${app}/next`);
          await logged;
          // Another port is told as the program's turn ends, after what it printed.
          if (port !== app)
            await new Promise<void>((resolve) =>
              previews.subscribe((entries: readonly { readonly port: number }[]) => {
                if (entries.some((entry) => entry.port === port)) resolve();
              }),
            );
          // Through the owner and the program: what they told of the ports came before.
          const shown = await (await fetch(`/preview/${port}/`)).text();
          const list = previews.snapshot().map((entry: { port: number }) => entry.port);
          return { ready: ready.port, shown, list };
        },
        { fixtureUrl: sealedWorkbenchFixtureUrl, app: APP, log, next, port },
      );
      expect(seen).toEqual({ ready: APP, shown: text, list: [port] });
    } finally {
      await closeOwner(page);
    }
  });
