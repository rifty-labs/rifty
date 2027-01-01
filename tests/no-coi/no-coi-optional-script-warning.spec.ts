/**
 * No-COI `toolchain.install` runs no scripts: an optional package with an install script, which npm 11.21.3 installs and
 * runs, is left out, and the embedder hears of it once on the sandbox's `stderr`, with the way out
 * (`tests/integration/npm-optional-script-without-host.parity.test.ts` has npm's side).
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
  'asks-scripted': { optionalDependencies: { scripted: '1.0.0' } },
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

test('an optional package left out for its script: one line on stderr, with the way out', async ({
  page,
}) => {
  const server = createServer((request, response) => {
    const path = decodeURIComponent(request.url ?? '/');
    request.resume();
    const file = published.find((entry) => entry.path === path);
    if (file) return response.end(file.tarball);
    const found = published.find(({ name }) => path === `/${name}`);
    if (!found) return response.writeHead(404).end('{"error":"Not found"}');
    response.setHeader('content-type', 'application/json');
    const versions = { '1.0.0': found.entry };
    response.end(JSON.stringify({ name: found.name, 'dist-tags': { latest: '1.0.0' }, versions }));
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
      async ({ workspace }) => {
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
          const manifest = {
            name: 'app',
            version: '1.0.0',
            dependencies: { 'asks-scripted': '1.0.0' },
          };
          await sandbox.fs.writeFile('/p/package.json', JSON.stringify(manifest));
          const installed = await sandbox.toolchain
            .install({ cwd: '/p', registryUrl: '/npm-registry' })
            .then(
              () => 'resolves',
              (error: Error) => error.message,
            );
          const has = (path: string) =>
            sandbox.fs.readFile(path, 'utf8').then(Boolean, () => false);
          return {
            installed,
            stderr,
            asker: await has('/p/node_modules/asks-scripted/package.json'),
            scripted: await has('/p/node_modules/scripted/package.json'),
            lock: await sandbox.fs.readFile('/p/package-lock.json', 'utf8'),
          };
        } finally {
          sandbox.dispose();
        }
      },
      { workspace: process.cwd().replaceAll('\\', '/') },
    );
    expect(seen.installed).toBe('resolves');
    expect(seen.stderr.filter((line) => line.includes('scripted@'))).toEqual([
      'npm warn optional scripted is left out: Not implemented: npm-client.lifecycle.postinstall (scripted@1.0.0 has an install script ("postinstall"); --ignore-scripts installs without running it); npm install in the terminal runs the script and keeps the package if it succeeds\n',
    ]);
    expect({ asker: seen.asker, scripted: seen.scripted }).toEqual({
      asker: true,
      scripted: false,
    });
    // As npm's lock.
    expect(JSON.parse(seen.lock).packages['node_modules/scripted']).toMatchObject({
      optional: true,
      hasInstallScript: true,
    });
  } finally {
    server.close();
  }
});
