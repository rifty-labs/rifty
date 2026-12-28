/** `ready` is the first port that answers; the host finds the page in `session.previews`. */
import { type Page, expect, test } from '@playwright/test';
import { registryLockFile } from '../registry-locks/locks.ts';
import {
  bootOwner,
  closeOwner,
  gotoHarness,
  sealedWorkbenchFixtureUrl,
  writeOwnerFile,
} from './fixtures.ts';

const API = 3001;
const PAGE = 5173;
const THIRD = 6173;
const HTTP = "import http from 'node:http';\n";
const pageServer = `const page = http.createServer((_, res) => {
  res.setHeader('content-type', 'text/html');
  res.end('<h1>page</h1>');
});
`;
// The page opens and closes only when asked to: `ready` cannot have waited for it.
const api = (open: string, close: string) => `http.createServer((req, res) => {
  if (req.url === '/open') ${open};
  if (req.url === '/close') ${close};
  res.statusCode = 404;
  res.setHeader('content-type', 'application/json');
  res.end('{}');
}).listen(${API});
`;

async function boot(
  page: Page,
  files: Readonly<Record<string, string>>,
  dev = 'node server.js',
  dependencies: Readonly<Record<string, string>> = {},
): Promise<void> {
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
        '/package.json': JSON.stringify({
          private: true,
          type: 'module',
          scripts: { dev },
          dependencies,
        }),
        ...files,
      },
      dependencies,
      firstMaterialization: { kind: 'install' },
    },
  });
}

/** Runs the project; `#lists` holds every list its session gave. */
async function showLists(page: Page): Promise<void> {
  await page.evaluate(async (fixtureUrl) => {
    const fixture = await import(/* @vite-ignore */ fixtureUrl);
    const { previews, run } = fixture.currentProject();
    const lists = document.body.appendChild(document.createElement('pre'));
    lists.id = 'lists';
    previews.subscribe((next: readonly { readonly port: number }[]) =>
      lists.append(`[${next.map(({ port }) => port)}]`),
    );
    await run().ready;
  }, sealedWorkbenchFixtureUrl);
}

test.afterEach(({ page }) => closeOwner(page));

for (const [where, files] of [
  [
    'in its process',
    { '/server.js': HTTP + pageServer + api(`page.listen(${PAGE})`, 'page.close()') },
  ],
  [
    'in a child process',
    {
      '/server.js': `${HTTP}import { spawn } from 'node:child_process';
let child;
${api("child = spawn('node', ['page.js'], { stdio: 'inherit' })", 'child.kill()')}`,
      '/page.js': `${HTTP}${pageServer}page.listen(${PAGE});`,
    },
  ],
] as const)
  test(`a project is ready at its API, and its session lists the page ${where}`, async ({
    page,
  }) => {
    await boot(page, files);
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
          const late = AbortSignal.timeout(20_000);
          while (String(list.map(({ port }) => port)) !== ports)
            await new Promise<void>((resolve, reject) => {
              changed = resolve;
              late.onabort = () => reject(new Error(`no ${ports} in ${JSON.stringify(lists)}`));
            });
        };
        const ready = await run().ready;
        await fetch(`${ready.url}open`);
        await until('3001,5173');
        const types = await Promise.all(
          list.map(async ({ url }) => (await fetch(url)).headers.get('content-type')),
        );
        const same = JSON.stringify(previews.snapshot()) === JSON.stringify(list);
        const fields = list.map((entry) => Object.keys(entry).join());
        await fetch(`${ready.url}close`);
        await until(String(api));
        stop();
        return { ready: ready.port, types, same, fields, lists };
      },
      { fixtureUrl: sealedWorkbenchFixtureUrl, api: API },
    );
    expect(seen).toEqual({
      ready: API,
      types: ['application/json', 'text/html'],
      same: true,
      fields: ['port,url', 'port,url'],
      lists: [[], [API], [API, PAGE], [API]],
    });
  });

test('a project whose API does not answer is ready at its page in a child process', async ({
  page,
}) => {
  await boot(page, {
    '/server.js': `${HTTP}import { spawn } from 'node:child_process';
http.createServer(() => console.log('asked')).listen(${API});
spawn('node', ['page.js'], { stdio: 'inherit' });`,
    '/page.js': `${HTTP}${pageServer}page.listen(${PAGE});`,
  });
  const ready = await page.evaluate(async (fixtureUrl) => {
    const fixture = await import(/* @vite-ignore */ fixtureUrl);
    return (await fixture.currentProject().run().ready).port;
  }, sealedWorkbenchFixtureUrl);
  expect(ready).toBe(PAGE);
});

test('a server that ends with the process that started it leaves the list', async ({ page }) => {
  await boot(page, {
    '/server.js': `${HTTP}import { spawn } from 'node:child_process';
const parent = spawn('node', ['parent.js'], { stdio: 'inherit' });
${api('{}', "parent.kill('SIGKILL')")}`,
    '/parent.js':
      "import { spawn } from 'node:child_process'; spawn('node', ['page.js'], { stdio: 'inherit' });",
    '/page.js': `${HTTP}${pageServer}page.listen(${PAGE});`,
  });
  await showLists(page);
  const lists = page.locator('#lists');
  await expect(lists).toHaveText(`[][${API}][${API},${PAGE}]`);
  await page.evaluate(async (url) => void (await fetch(url)), `/preview/${API}/close`);
  await expect(lists).toHaveText(`[][${API}][${API},${PAGE}][${API}]`);
});

// The program's own `exit` event may come before the kernel hears of that end; `third` is started after both.
for (const [who, next] of [
  ['another child', "serve('second', 5173)"],
  ['the program itself', "http.createServer((_, res) => res.end('second')).listen(5173)"],
] as const)
  test(`a port that ${who} opens in the exit event of its last server stays listed`, async ({
    page,
  }) => {
    await boot(page, {
      '/server.js': `${HTTP}import { spawn } from 'node:child_process';
const serve = (...args) => spawn('node', ['page.js', ...args], { stdio: 'inherit' });
const first = serve('first', ${PAGE});
first.on('exit', () => { ${next}; });
first.on('close', () => setImmediate(serve, 'third', ${THIRD}));
${api('{}', 'first.kill()')}`,
      '/page.js': `${HTTP}const [text, port] = process.argv.slice(2);
http.createServer((_, res) => res.end(text)).listen(Number(port));`,
    });
    await showLists(page);
    const listed = async () => {
      const last = (await page.locator('#lists').textContent())?.match(/\[([\d,]*)\]$/)?.[1];
      return last?.split(',').map(Number).sort();
    };
    await expect.poll(listed).toEqual([API, PAGE]);
    await page.evaluate(async (url) => void (await fetch(url)), `/preview/${API}/close`);
    await expect.poll(listed).toEqual([API, PAGE, THIRD]);
    const answer = await page.evaluate(
      async (url) => (await fetch(url)).text(),
      `/preview/${PAGE}/`,
    );
    expect(answer).toBe('second');
  });

test('a server nodemon starts again on another port leaves nothing of its first', async ({
  page,
}) => {
  const server = (port: number) =>
    `${HTTP}http.createServer((_, res) => res.end('${port}')).listen(${port});`;
  await page.route('**/npm-registry/**', (route) => route.continue());
  await page.route('**/npm-tarballs/**', (route) => route.continue());
  await boot(
    page,
    { ...registryLockFile('/package-lock.json', 'nodemon-3.1.14'), '/main.js': server(4397) },
    'nodemon --legacy-watch --no-stdin --no-update-notifier main.js',
    { nodemon: '3.1.14' },
  );
  await showLists(page);
  const lists = page.locator('#lists');
  await expect(lists).toHaveText('[][4397]');
  await writeOwnerFile(page, '/scratch/main.js', server(4396));
  await expect(lists).toHaveText('[][4397][][4396]', { timeout: 30_000 });
  expect(await page.evaluate(async () => (await fetch('/preview/4396/')).text())).toBe('4396');
  await expect(lists).toHaveText('[][4397][][4396]');
});
