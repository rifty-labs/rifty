// Probe, not a lane row; about a minute. Copy to `tests/browser-unit/`, then
// `PROBE_OUT=<file> pnpm exec playwright test --config playwright.browser-unit.config.ts <its name>`.
// A COI Workbench without `registryOrigin`, Vite 7.3.6, its tree made by pnpm 11.5.2 (a guest); `npx vite build`; then
// one of two commands and the build again. npmjs is asked: the guest directly, rifty by a proxy here.
import { appendFileSync, lstatSync, readFileSync, readdirSync } from 'node:fs';
import { type RequestListener, createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join, resolve } from 'node:path';
import { type Page, test } from '@playwright/test';
import { gotoHarness } from './fixtures.ts';

const proxy: RequestListener = async (request, response) => {
  response.setHeader('access-control-allow-origin', '*');
  response.setHeader('access-control-allow-headers', '*');
  response.setHeader('cross-origin-resource-policy', 'cross-origin');
  if (request.method === 'OPTIONS') return void response.end();
  const answer = await fetch(`https://registry.npmjs.org${request.url}`);
  response.writeHead(answer.status, { 'content-type': answer.headers.get('content-type') ?? '' });
  response.end(Buffer.from(await answer.arrayBuffer()));
};
/** pnpm as one file: a line of paths and sizes, then the bytes. */
const pnpm = () => {
  const root = resolve('tests/node_modules/pnpm');
  const paths = readdirSync(root, { recursive: true, encoding: 'utf8' }).filter((path) =>
    lstatSync(join(root, path)).isFile(),
  );
  const files = paths.map((path) => readFileSync(join(root, path)));
  const index = paths.map((path, at) => [path, files[at]?.length]);
  return Buffer.concat([Buffer.from(`${JSON.stringify(index)}\n`), ...files]);
};
const UNPACK = `const fs = require('fs'), path = require('path'), all = fs.readFileSync('pnpm.bin');
let at = all.indexOf(10) + 1;
for (const [name, size] of JSON.parse(all.toString('utf8', 0, at))) {
  const to = path.join('/tmp/pnpm', name);
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.writeFileSync(to, all.subarray(at, (at += size)));
}`;
const WHERE = `node -e "let to;try{to='link to '+fs.readlinkSync('node_modules/vite')}catch(e){to=e.code==='EINVAL'?'a directory':e.code}console.log(to)"`;
const open = (page: Page, id: string, registryUrl: string) =>
  page.evaluate(
    async ({ id, registryUrl, UNPACK }) => {
      const load = (url: string) => import(/* @vite-ignore */ url);
      const { openWorkbench, projects } = await load('/src/browser-unit/workbench-public-entry.ts');
      const { workbenchViteHostAssets: assets } = await load(
        '/src/browser-unit/workbench-vite-host-assets.ts',
      );
      const workbench = await openWorkbench({
        deployment: { ...assets, serviceWorker: { url: '/sw.js', scope: '/' } },
        packageAcquisition: { registryUrl },
        storage: { persistence: 'required', namespace: id },
      });
      const session = await workbench.openProject(
        projects.vite({ id, viteVersion: '7.3.6', files: { '/index.html': '<h1>x</h1>' } }),
      );
      const created = { expectedVersion: null };
      const bytes = new Uint8Array(await (await fetch('/probe-pnpm')).arrayBuffer());
      await session.files.writeFile('/pnpm.bin', bytes, created);
      await session.files.writeFile('/unpack.cjs', new TextEncoder().encode(UNPACK), created);
      Object.assign(globalThis, {
        line: async (text: string) => {
          const terminal = session.terminals.open();
          let out = '';
          terminal.attach((chunk: string) => {
            out += chunk;
          });
          const { code } = await terminal.run(text).exited;
          await terminal.close();
          return { code, lines: out.replaceAll('\r', '').trim().split('\n') };
        },
        end: async () => {
          await session.close();
          await workbench.close();
        },
      });
    },
    { id, registryUrl, UNPACK },
  );

interface Held {
  readonly line: (text: string) => Promise<{ code: number; lines: string[] }>;
  readonly end: () => Promise<void>;
}
test('a tree of pnpm without registryOrigin', async ({ page }) => {
  test.setTimeout(300_000);
  const server = createServer(proxy);
  await new Promise<void>((ready) => server.listen(0, '127.0.0.1', ready));
  const body = pnpm();
  await page.route('**/probe-pnpm', (route) => route.fulfill({ body }));
  const line = (text: string): Promise<{ code: number; lines: string[] }> =>
    page.evaluate((text) => (globalThis as unknown as Held).line(text), text);
  const out = (text: string) => appendFileSync(process.env.PROBE_OUT!, `${text}\n`);
  const build = async () => {
    const { code, lines } = await line('npx vite build');
    const said = lines.find((text) => /Error|Not implemented/.test(text)) ?? '';
    out(
      `  node_modules/vite: ${(await line(WHERE)).lines.at(-1)}; vite build: exit ${code} ${said}`,
    );
  };
  try {
    for (const fix of ['npm install', 'rm -rf node_modules package-lock.json && npm install']) {
      await gotoHarness(page);
      const { port } = server.address() as AddressInfo;
      await open(page, `pnpm-${Date.now().toString(36)}`, `http://127.0.0.1:${port}`);
      await line('node unpack.cjs; rm -rf unpack.cjs pnpm.bin node_modules package-lock.json');
      const made = await line('CI=true node /tmp/pnpm/bin/pnpm.mjs install');
      out(`pnpm install: ${made.lines.find((text) => /\+ vite/.test(text))}`);
      await build();
      const { code, lines } = await line(fix);
      out(`${fix}: exit ${code}, ${lines.at(-1)}`);
      await build();
      await page.evaluate(() => (globalThis as unknown as Held).end());
    }
  } finally {
    server.close();
    server.closeAllConnections();
  }
});
