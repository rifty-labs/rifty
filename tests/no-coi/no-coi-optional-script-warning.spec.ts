/**
 * No-COI `toolchain.install` runs no scripts: an optional package with an install script, which npm 11.21.3 installs and
 * runs, is left out, and the embedder hears of it once on the sandbox's `stderr`, with the way out
 * (`tests/integration/npm-optional-script-without-host.parity.test.ts` has npm's side). So is an optional directory
 * with a script of its own.
 */
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { gzipSync } from 'node:zlib';
import type { Page } from '@playwright/test';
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

/** No-COI `toolchain.install` of `files` in /p; what the sandbox's stderr said and what is there.
 * `edited`: written once `npm install`, which runs scripts, has installed `files`. */
async function installWithoutHost(
  page: Page,
  files: Record<string, string>,
  paths: readonly string[],
  edited?: Record<string, string>,
) {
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
    return await page.evaluate(
      async ({ workspace, files, paths, edited }) => {
        const { createSandbox } = await import(`/@fs${workspace}/packages/rifty/src/index.ts`);
        const sandbox = (await createSandbox({
          requireCrossOriginIsolation: false,
          serviceWorkerUrl: '/sw.js',
          toolchain: {
            ...(edited && { registryUrl: '/npm-registry' }),
            workerUrl: `/@fs${workspace}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
          },
        })) as ToolchainSandbox;
        const stderr: string[] = [];
        sandbox.runtime.on((event: { type: string; chunk?: string }) => {
          if (event.type === 'stderr') stderr.push(event.chunk ?? '');
        });
        try {
          const write = async (all: Record<string, string>) => {
            for (const [path, text] of Object.entries(all)) {
              await sandbox.fs.mkdir(`/p/${path}`.replace(/\/[^/]+$/, ''), { recursive: true });
              await sandbox.fs.writeFile(`/p/${path}`, text);
            }
          };
          await write(files);
          if (edited) {
            const { exitCode } = await sandbox.project({ root: '/p' }).run('npm install')
              .completion;
            if (exitCode !== 0) throw new Error(`npm install: ${exitCode}`);
            await write(edited);
            stderr.length = 0;
          }
          const installed = await sandbox.toolchain
            .install({ cwd: '/p', registryUrl: '/npm-registry' })
            .then(
              () => 'resolves',
              (error: Error) => error.message,
            );
          const there: Record<string, boolean> = {};
          for (const path of paths)
            there[path] = await sandbox.fs
              .readFile(`/p/${path}`, 'utf8')
              .then(Boolean, () => false);
          const lock = await sandbox.fs.readFile('/p/package-lock.json', 'utf8').catch(() => '{}');
          return { installed, stderr, there, lock };
        } finally {
          sandbox.dispose();
        }
      },
      { workspace: process.cwd().replaceAll('\\', '/'), files, paths, edited },
    );
  } finally {
    server.close();
  }
}

test('an optional package left out for its script: one line on stderr, with the way out', async ({
  page,
}) => {
  const manifest = { name: 'app', version: '1.0.0', dependencies: { 'asks-scripted': '1.0.0' } };
  const seen = await installWithoutHost(page, { 'package.json': JSON.stringify(manifest) }, [
    'node_modules/asks-scripted/package.json',
    'node_modules/scripted/package.json',
  ]);
  expect(seen.installed).toBe('resolves');
  expect(seen.stderr.filter((line) => line.includes('scripted@'))).toEqual([
    'npm warn optional scripted is left out: Not implemented: npm-client.lifecycle.postinstall (scripted@1.0.0 has an install script ("postinstall"); --ignore-scripts installs without running it); npm install in the terminal runs the script and keeps the package if it succeeds\n',
  ]);
  expect(seen.there).toEqual({
    'node_modules/asks-scripted/package.json': true,
    'node_modules/scripted/package.json': false,
  });
  // As npm's lock.
  expect(JSON.parse(seen.lock).packages['node_modules/scripted']).toMatchObject({
    optional: true,
    hasInstallScript: true,
  });
});

test('an optional directory with a script of its own: left out, one line, the rest installed', async ({
  page,
}) => {
  const manifest = {
    name: 'app',
    version: '1.0.0',
    dependencies: { plain: '1.0.0' },
    optionalDependencies: { d: 'file:d' },
  };
  const own = { name: 'd', version: '1.0.0', scripts: { postinstall: 'echo ran > ran' } };
  const files = { 'package.json': JSON.stringify(manifest), 'd/package.json': JSON.stringify(own) };
  const seen = await installWithoutHost(page, files, [
    'node_modules/plain/package.json',
    'node_modules/d/package.json',
    'd/ran',
  ]);
  expect(seen.installed).toBe('resolves');
  expect(seen.stderr).toEqual([
    'npm warn optional d is left out: Not implemented: npm-client.lifecycle.postinstall (d has an install script ("postinstall"); --ignore-scripts installs without running it); npm install in the terminal runs the script and keeps the package if it succeeds\n',
  ]);
  expect(seen.there).toEqual({
    'node_modules/plain/package.json': true,
    'node_modules/d/package.json': false,
    'd/ran': false,
  });
  // As npm's lock after a script that failed (`tests/integration/npm-optional-script-without-host.parity.test.ts`).
  expect(Object.keys(JSON.parse(seen.lock).packages)).toEqual(
    expect.arrayContaining(['d', 'node_modules/d', 'node_modules/plain']),
  );
});

test('an optional directory that is there already: the install is refused, and it stays', async ({
  page,
}) => {
  const before = { name: 'app', version: '1.0.0', optionalDependencies: { d: 'file:d' } };
  const own = { name: 'd', version: '1.0.0', scripts: { postinstall: 'echo ran > ran' } };
  const files = { 'package.json': JSON.stringify(before), 'd/package.json': JSON.stringify(own) };
  const edited = {
    'package.json': JSON.stringify({ ...before, dependencies: { plain: '1.0.0' } }),
  };
  const paths = ['node_modules/d/package.json', 'd/ran', 'node_modules/plain/package.json'];
  const seen = await installWithoutHost(page, files, paths, edited);
  expect(seen.installed).toBe(
    'Not implemented: npm-client.lifecycle.postinstall (d has an install script ("postinstall"); --ignore-scripts installs without running it)',
  );
  expect(seen.stderr).toEqual([]);
  expect(seen.there).toEqual({
    'node_modules/d/package.json': true,
    'd/ran': true,
    'node_modules/plain/package.json': false,
  });
});
