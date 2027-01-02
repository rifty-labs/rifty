/**
 * No-COI `toolchain.install` under `ignore-scripts=true` of the project's or the user's `.npmrc`: as npm 11.21.3, every
 * package is installed and no script runs (npm's side: rows `ignore-scripts` of
 * `tests/integration/npm-settings-table.parity.test.ts`).
 */
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { gzipSync } from 'node:zlib';
import {
  TAR_TRAILER,
  buildHeader,
  concat,
  padToBlock,
} from '../../packages/npm-client/src/_test-fixtures/tar-builder.ts';
import type { ToolchainSandbox } from '../../packages/rifty/src/index.ts';
import { expect, test } from './fixtures/test.ts';

const UPSTREAM = 'https://registry.npmjs.org';
const PACKAGES: Record<string, object> = {
  scripted: { scripts: { postinstall: 'echo ran > "$INIT_CWD/ran"' } },
  plain: {},
};
const published = Object.entries(PACKAGES).map(([name, fields]) => {
  const manifest = { name, version: '1.0.0', ...fields };
  const body = new TextEncoder().encode(JSON.stringify(manifest));
  const header = buildHeader('package/package.json', body.length, '0', { mode: 0o644 });
  const tarball = gzipSync(concat(header, padToBlock(body), TAR_TRAILER));
  const path = `/${name}/-/${name}-1.0.0.tgz`;
  const integrity = `sha512-${createHash('sha512').update(tarball).digest('base64')}`;
  const entry = { ...manifest, dist: { tarball: `${UPSTREAM}${path}`, integrity } };
  return { name, path, tarball, entry };
});

const CASES = [
  {
    name: 'a required package with a script, the project’s .npmrc',
    npmrc: '/p/.npmrc',
    fields: { dependencies: { scripted: '1.0.0', plain: '1.0.0' } },
    installed: ['plain', 'scripted'],
  },
  {
    name: 'a required package with a script, the user’s .npmrc',
    npmrc: '/home/rifty/.npmrc',
    fields: { dependencies: { scripted: '1.0.0', plain: '1.0.0' } },
    installed: ['plain', 'scripted'],
  },
  {
    name: 'an optional package with a script',
    npmrc: '/p/.npmrc',
    fields: { dependencies: { plain: '1.0.0' }, optionalDependencies: { scripted: '1.0.0' } },
    installed: ['plain', 'scripted'],
  },
  {
    name: 'the project’s own postinstall',
    npmrc: '/p/.npmrc',
    fields: { dependencies: { plain: '1.0.0' }, scripts: { postinstall: 'echo ran > ran' } },
    installed: ['plain'],
  },
];

for (const { name, npmrc, fields, installed } of CASES)
  test(`ignore-scripts: ${name}: installed, no script runs`, async ({ page }) => {
    const server = createServer((request, response) => {
      const path = decodeURIComponent(request.url ?? '/');
      request.resume();
      const file = published.find((entry) => entry.path === path);
      if (file) return response.end(file.tarball);
      const found = published.find((entry) => path === `/${entry.name}`);
      if (!found) return response.writeHead(404).end('{"error":"Not found"}');
      response.setHeader('content-type', 'application/json');
      const versions = { '1.0.0': found.entry };
      response.end(
        JSON.stringify({ name: found.name, 'dist-tags': { latest: '1.0.0' }, versions }),
      );
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as { port: number };
    await page.context().route('**/npm-registry/**', (route) => {
      const { pathname, search } = new URL(route.request().url());
      const upstream = `http://127.0.0.1:${port}${pathname.slice('/npm-registry'.length)}`;
      return route.continue({ url: `${upstream}${search}` });
    });
    try {
      await page.goto('/no-coi-harness.html');
      const seen = await page.evaluate(
        async ({ workspace, npmrc, fields }) => {
          const { createSandbox } = await import(`/@fs${workspace}/packages/rifty/src/index.ts`);
          const sandbox = (await createSandbox({
            requireCrossOriginIsolation: false,
            serviceWorkerUrl: '/sw.js',
            toolchain: {
              workerUrl: `/@fs${workspace}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
            },
          })) as ToolchainSandbox;
          const stderr: string[] = [];
          sandbox.runtime.on((event: { type: string; chunk?: string }) => {
            if (event.type === 'stderr') stderr.push(event.chunk ?? '');
          });
          try {
            await sandbox.fs.mkdir(npmrc.slice(0, npmrc.lastIndexOf('/')), { recursive: true });
            await sandbox.fs.writeFile(npmrc, 'ignore-scripts=true\n');
            const manifest = { name: 'app', version: '1.0.0', ...fields };
            await sandbox.fs.writeFile('/p/package.json', JSON.stringify(manifest));
            const outcome = await sandbox.toolchain
              .install({ cwd: '/p', registryUrl: '/npm-registry' })
              .then(
                () => 'resolves',
                (error: Error) => error.message,
              );
            const has = (path: string) =>
              sandbox.fs.readFile(path, 'utf8').then(Boolean, () => false);
            const lock = await sandbox.fs.readFile('/p/package-lock.json', 'utf8').then(
              (text: string) => JSON.parse(text) as { packages: Record<string, unknown> },
              () => null,
            );
            return {
              outcome,
              stderr,
              installed: [
                ...((await has('/p/node_modules/plain/package.json')) ? ['plain'] : []),
                ...((await has('/p/node_modules/scripted/package.json')) ? ['scripted'] : []),
              ],
              locked: lock && Object.keys(lock.packages).filter((path) => path !== ''),
              ran: await has('/p/ran'),
            };
          } finally {
            sandbox.dispose();
          }
        },
        { workspace: process.cwd().replaceAll('\\', '/'), npmrc, fields },
      );
      expect(seen).toEqual({
        outcome: 'resolves',
        stderr: [],
        installed,
        locked: installed.map((one) => `node_modules/${one}`),
        ran: false,
      });
    } finally {
      server.close();
    }
  });
