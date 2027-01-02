// An install cut off is left as it is by the next open, as on a machine (owner's decision of 2027-01-02, ADR-0635
// Corrections): a COI Workbench, a project rifty installed at /home/project, the original npm 11.21.3 run there by
// `node` and ended right after one of its calls (`CUT`), the page loaded again, the project opened; then `npm install`
// typed. Was `docs/backlog/npm-client/reference/calls-that-leave-the-tree-drop-the-record/npm-cut.spec.ts`.
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { type RequestListener, createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { type Page, expect, test } from '@playwright/test';
import {
  TAR_TRAILER,
  buildHeader,
  concat,
  padToBlock,
} from '../../packages/npm-client/src/_test-fixtures/tar-builder.ts';
import { gotoHarness } from './fixtures.ts';
import { extractNpm } from './fixtures/npm-express/oracle.ts';
import { setup } from './fixtures/npm-express/scenario.ts';

const UPSTREAM = 'https://registry.npmjs.org';
const says = (name: string) => `module.exports = '${name}';\n`;
const PACKAGES: Readonly<Record<string, { readonly fields?: object; readonly js: string }>> = {
  'top@1.0.0': { js: says('top 1') },
  'top@2.0.0': { js: says('top 2') },
  'vite@7.3.6': { js: says('vite stand-in') },
};
const published = Object.entries(PACKAGES).map(([key, { fields, js }]) => {
  const [name = '', version = ''] = key.split('@');
  const manifest = { name, version, main: 'index.js', ...fields };
  const members = Object.entries({
    'package.json': JSON.stringify(manifest),
    'index.js': js,
  }).flatMap(([path, text]) => {
    const body = new TextEncoder().encode(text);
    return [buildHeader(`package/${path}`, body.length, '0', { mode: 0o644 }), padToBlock(body)];
  });
  const tarball = gzipSync(concat(...members, TAR_TRAILER));
  return {
    name,
    version,
    manifest,
    tarball,
    path: `/${name}/-/${name}-${version}.tgz`,
    integrity: `sha512-${createHash('sha512').update(tarball).digest('base64')}`,
  };
});
const PUBLISHED = '2020-01-01T00:00:00.000Z';
const registry: RequestListener = (request, response) => {
  response.setHeader('access-control-allow-origin', '*');
  response.setHeader('access-control-allow-headers', '*');
  response.setHeader('cross-origin-resource-policy', 'cross-origin');
  if (request.method === 'OPTIONS') return response.end();
  const path = decodeURIComponent((request.url ?? '/').split('?')[0] ?? '');
  const file = published.find((entry) => entry.path === path);
  if (file) return response.end(file.tarball);
  const versions = published.filter(({ name }) => path === `/${name}`);
  if (versions.length === 0) return response.writeHead(404).end('{"error":"Not found"}');
  // The guest asks npmjs, mapped here; Node asks this address itself.
  const base = request.headers['sec-fetch-mode'] ? UPSTREAM : `http://${request.headers.host}`;
  response.setHeader('content-type', 'application/json');
  response.end(
    JSON.stringify({
      name: versions[0]?.name,
      modified: PUBLISHED,
      time: Object.fromEntries(versions.map(({ version }) => [version, PUBLISHED])),
      'dist-tags': { latest: versions.at(-1)?.version },
      versions: Object.fromEntries(
        versions.map(({ version, manifest, path: at, integrity }) => [
          version,
          { ...manifest, dist: { tarball: base + at, integrity } },
        ]),
      ),
    }),
  );
};

const CUT = `const fs = require('node:fs');
const [name, path] = (process.env.CUT || '').split(' ');
const at = require('node:path').resolve(path || '');
const is = (given) => name && require('node:path').resolve(String(given)) === at;
const promised = fs.promises[name];
if (promised) fs.promises[name] = async (...given) => { const out = await promised(...given); if (is(given[0])) process.exit(9); return out; };
`;
const STATE = `const fs = require('node:fs');
const path = 'node_modules/.rifty-install-stamp.json';
const record = fs.existsSync(path) ? JSON.parse(fs.readFileSync(path, 'utf8')).durability ?? 'trusted' : 'absent';
let top; try { top = require('/home/project/node_modules/top'); } catch (error) { top = error.code; }
const lock = require('node:crypto').createHash('sha1').update(fs.readFileSync('package-lock.json')).digest('hex').slice(0, 7);
console.log('STATE the record ' + record + ', package-lock.json ' + lock + ', node_modules: ' + fs.readdirSync('node_modules').filter((name) => !name.startsWith('.rifty')).join(' ') + ', top: ' + top);
`;

/** The public Workbench over `origin`, its project open; `globalThis.line` runs one in a terminal. */
const open = (page: Page, origin: string, id: string) =>
  page.evaluate(
    async ({ origin, id, UPSTREAM }) => {
      const load = (url: string) => import(/* @vite-ignore */ url);
      const { openWorkbench, projects }: typeof import('../../packages/workbench/src/index.ts') =
        await load('/src/browser-unit/workbench-public-entry.ts');
      const { workbenchViteHostAssets: assets } = await load(
        '/src/browser-unit/workbench-vite-host-assets.ts',
      );
      const workbench = await openWorkbench({
        deployment: { ...assets, serviceWorker: { url: '/sw.js', scope: '/' } },
        packageAcquisition: { registryUrl: origin, registryOrigin: UPSTREAM },
        storage: { persistence: 'required', namespace: id },
      });
      const session = await workbench.openProject(
        projects.vite({
          id,
          viteVersion: '7.3.6',
          dependencies: { top: '1.0.0' },
          files: {
            '/index.html': '<h1>x</h1>',
          },
        }),
      );
      Object.assign(globalThis, {
        session,
        line: async (text: string) => {
          const terminal = session.terminals.open();
          let out = '';
          const detach = terminal.attach((chunk: string) => {
            out += chunk;
          });
          await terminal.run(text).exited;
          detach();
          await terminal.close();
          return out.replaceAll('\r', '');
        },
        end: async () => {
          await session.close();
          await workbench.close();
        },
      });
      return workbench.health.snapshot();
    },
    { origin, id, UPSTREAM },
  );
type Held = {
  readonly session: { readonly files: { writeFile(...args: unknown[]): Promise<unknown> } };
  readonly line: (text: string) => Promise<string>;
  readonly end: () => Promise<void>;
};
const line = (page: Page, text: string) =>
  page.evaluate((text) => (globalThis as unknown as Held).line(text), text);
const end = (page: Page) => page.evaluate(() => (globalThis as unknown as Held).end());

const NPM = 'node -r /tmp/cut.cjs /tmp/npm/bin/npm-cli.js';
const QUIET = '--no-audit --no-fund --no-update-notifier --loglevel=error';
const CUTS: readonly (readonly [what: string, cut: string])[] = [
  ['it moved top aside', 'rename /home/project/node_modules/top'],
  ['it made the directory of the new top', 'mkdir /home/project/node_modules/top'],
];
for (const [i, [what, cut]] of CUTS.entries()) {
  test(`npm install top@2.0.0 ended after ${what}: the open leaves it, npm install repairs it`, async ({
    page,
  }) => {
    test.setTimeout(300_000);
    const dir = mkdtempSync(join(tmpdir(), 'npm-cut-'));
    const server = createServer(registry);
    try {
      await new Promise<void>((ready) => server.listen(0, '127.0.0.1', ready));
      const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      extractNpm(dir);
      await gotoHarness(page);
      const { unpack, url } = await setup(page, dir, '');
      const id = `npm-cut-kept-${i}-${Date.now().toString(36)}`;
      await gotoHarness(page);
      await open(page, origin, id);
      await page.evaluate(
        async ({ texts, url }) => {
          const { files } = (globalThis as unknown as Held).session;
          const created = { expectedVersion: null };
          for (const [path, text] of Object.entries(texts))
            await files.writeFile(path, new TextEncoder().encode(text), created);
          const npm = new Uint8Array(await (await fetch(url)).arrayBuffer());
          await files.writeFile('/npm.bin', npm, created);
        },
        { texts: { '/unpack.cjs': unpack, '/cut.cjs': CUT, '/state.cjs': STATE }, url },
      );
      await line(
        page,
        'node unpack.cjs npm.bin /tmp/npm && mv cut.cjs state.cjs /tmp/ && rm -rf unpack.cjs npm.bin app inspect.cjs; npm install',
      );
      const state = async () =>
        (await line(page, 'node /tmp/state.cjs'))
          .split('\n')
          .find((l) => l.startsWith('STATE '))
          ?.slice(6);
      expect(await state()).toMatch(/node_modules: \.package-lock\.json top vite, top: top 1$/);
      const exit = await line(
        page,
        `CUT="${cut}" ${NPM} install top@2.0.0 ${QUIET}; echo "exit $?"`,
      );
      expect(exit).toMatch(/exit 9/);
      const after = await state();
      expect(after).toMatch(/top: MODULE_NOT_FOUND$/);
      await end(page);
      await page.reload();
      await gotoHarness(page);
      expect(await open(page, origin, id)).toMatchObject({ disposition: 'healthy', issues: [] });
      // What the cut npm left, as on disk before the open: a program does not find `top`.
      expect(await state()).toBe(after);
      await line(page, 'npm install');
      expect(await state()).toMatch(/top: top 1$/);
      await end(page);
    } finally {
      server.close();
      server.closeAllConnections();
      rmSync(dir, { recursive: true, force: true });
    }
  });
}
