// Probe, not a lane row (it would pin the gap). Copy to tests/no-coi/, set TMPDIR, run `pnpm exec playwright test
// --config playwright.no-coi.config.ts --project=chromium <it>`: one project, an install started at its root and in a
// directory below, by no-COI `toolchain.install` in Chromium and by npm 11.21.3.
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import {
  TAR_TRAILER,
  buildHeader,
  concat,
  padToBlock,
} from '../../packages/npm-client/src/_test-fixtures/tar-builder.ts';
import type { ToolchainSandbox } from '../../packages/rifty/src/index.ts';
import { extractNpm } from '../browser-unit/fixtures/npm-express/oracle.ts';
import { test } from './fixtures/test.ts';

const PROJECT = JSON.stringify({ name: 'app', version: '1.0.0', dependencies: { plain: '1.0.0' } });
const manifest = { name: 'plain', version: '1.0.0' };
const body = new TextEncoder().encode(JSON.stringify(manifest));
const archive = gzipSync(
  concat(buildHeader('package/package.json', body.length), padToBlock(body), TAR_TRAILER),
);
const integrity = `sha512-${createHash('sha512').update(archive).digest('base64')}`;

test('an install started below the root of the project', async ({ page }) => {
  const server = createServer((request, response) => {
    response.setHeader('access-control-allow-origin', '*');
    if (request.url?.endsWith('.tgz')) return response.end(archive);
    if (request.url !== '/plain') return response.writeHead(404).end('{}');
    const tarball = `http://${request.headers.host}/plain/-/plain-1.0.0.tgz`;
    const versions = { '1.0.0': { ...manifest, dist: { tarball, integrity } } };
    response.end(JSON.stringify({ name: 'plain', 'dist-tags': { latest: '1.0.0' }, versions }));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as { port: number };
  await page.context().route('**/npm-registry/**', (route) => {
    const { pathname } = new URL(route.request().url());
    return route.continue({
      url: `http://127.0.0.1:${port}${pathname.slice('/npm-registry'.length)}`,
    });
  });
  const scratch = await mkdtemp(join(tmpdir(), 'below-the-root-'));
  try {
    extractNpm(scratch);
    await page.goto('/no-coi-harness.html');
    for (const below of ['', '/src']) {
      const root = join(scratch, `app${below.replace('/', '-')}`);
      await mkdir(join(root, 'src'), { recursive: true });
      await writeFile(join(root, 'package.json'), PROJECT);
      const code = await new Promise<number>((resolve) => {
        const env = {
          PATH: process.env.PATH,
          HOME: scratch,
          npm_config_cache: join(scratch, 'cache'),
          npm_config_registry: `http://127.0.0.1:${port}/`,
          npm_config_update_notifier: 'false',
          npm_config_audit: 'false',
        };
        const npm = [join(scratch, 'package/bin/npm-cli.js'), 'install'];
        execFile(process.execPath, npm, { cwd: root + below, env }, (error) =>
          resolve(error ? Number(error.code) : 0),
        );
      });
      const at = ['', '/src'].filter((dir) =>
        existsSync(join(root + dir, 'node_modules/plain/package.json')),
      );
      console.log(
        `<project>${below} | npm 11.21.3: exit ${code}, plain in ${at.map((dir) => `<project>${dir}`).join() || 'no directory'}`,
      );
      const seen = await page.evaluate(
        async ({ workspace, below, project }) => {
          const { createSandbox } = await import(`/@fs${workspace}/packages/rifty/src/index.ts`);
          const sandbox = (await createSandbox({
            requireCrossOriginIsolation: false,
            serviceWorkerUrl: '/sw.js',
            toolchain: {
              workerUrl: `/@fs${workspace}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
            },
          })) as ToolchainSandbox;
          // The sandboxes of one page share their files.
          const root = below === '' ? '/at' : '/below';
          try {
            await sandbox.fs.mkdir(`${root}/src`, { recursive: true });
            await sandbox.fs.writeFile(`${root}/package.json`, project);
            const outcome = await sandbox.toolchain
              .install({ cwd: root + below, registryUrl: '/npm-registry' })
              .then(
                () => 'resolves',
                (error: Error) => `rejects with "${error.message}"`,
              );
            const at = [];
            for (const dir of ['', '/src'])
              if (
                await sandbox.fs
                  .readFile(`${root}${dir}/node_modules/plain/package.json`, 'utf8')
                  .then(
                    () => true,
                    () => false,
                  )
              )
                at.push(`<project>${dir}`);
            return `${outcome.replace(root, '<project>')}, plain in ${at.join() || 'no directory'}`;
          } finally {
            sandbox.dispose();
          }
        },
        { workspace: process.cwd().replaceAll('\\', '/'), below, project: PROJECT },
      );
      console.log(`<project>${below} | toolchain.install: ${seen}`);
    }
  } finally {
    server.close();
    await rm(scratch, { recursive: true, force: true });
  }
});
