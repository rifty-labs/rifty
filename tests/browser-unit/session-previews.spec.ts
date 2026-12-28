/** `ready` is the first port that answers; the host finds the page in `session.previews`. */
import { expect, test } from '@playwright/test';
import { bootOwner, closeOwner, gotoHarness, sealedWorkbenchFixtureUrl } from './fixtures.ts';

const API = 3001;
const PAGE = 5173;
// The page opens only when asked for: `ready` cannot have waited for it.
const SERVER = `import http from 'node:http';
const page = http.createServer((_, res) => {
  res.setHeader('content-type', 'text/html');
  res.end('<h1>page</h1>');
});
http.createServer((req, res) => {
  if (req.url === '/open') page.listen(${PAGE});
  if (req.url === '/close') page.close();
  res.statusCode = 404;
  res.setHeader('content-type', 'application/json');
  res.end('{}');
}).listen(${API});
`;

test('a project is ready at its API, and its session lists the page beside it', async ({
  page,
}) => {
  await gotoHarness(page);
  await bootOwner(page, {
    workspaceId: 'bu-session-previews',
    persistence: 'ephemeral',
    plan: {
      kind: 'npm-dev-server',
      id: 'scratch',
      starterId: 'session-previews',
      templateId: 'browser-unit:session-previews',
      files: {
        '/package.json':
          '{"private":true,"type":"module","scripts":{"dev":"node server.js"},"dependencies":{}}',
        '/server.js': SERVER,
      },
      dependencies: {},
      firstMaterialization: { kind: 'install' },
    },
  });
  try {
    const seen = await page.evaluate(
      async ({ fixtureUrl, api }) => {
        type Previews = readonly { readonly port: number; readonly url: string }[];
        const fixture = await import(/* @vite-ignore */ fixtureUrl);
        const { previews, run } = fixture.currentProject();
        let list: Previews = [];
        let changed = () => {};
        const lists: number[][] = [];
        const stop = previews.subscribe((next: Previews) => {
          list = next;
          lists.push(next.map(({ port }) => port));
          changed();
        });
        const until = async (ports: string) => {
          while (String(list.map(({ port }) => port)) !== ports)
            await new Promise<void>((resolve) => {
              changed = resolve;
            });
        };
        const ready = await run().ready;
        await fetch(`${ready.url}open`);
        await until('3001,5173');
        const types = await Promise.all(
          list.map(async ({ url }) => (await fetch(url)).headers.get('content-type')),
        );
        const same = previews.snapshot() === list;
        await fetch(`${ready.url}close`);
        await until(String(api));
        stop();
        return { ready: ready.port, types, same, lists };
      },
      { fixtureUrl: sealedWorkbenchFixtureUrl, api: API },
    );
    expect(seen).toEqual({
      ready: API,
      types: ['application/json', 'text/html'],
      same: true,
      lists: [[], [API], [API, PAGE], [API]],
    });
  } finally {
    await closeOwner(page);
  }
});
