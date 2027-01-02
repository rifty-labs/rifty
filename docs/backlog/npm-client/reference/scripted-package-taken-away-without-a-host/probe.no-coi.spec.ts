// Probe, not a lane row (it would pin the gap). Copy to tests/no-coi/, run `PROBE_OUT=<file> pnpm exec playwright test
// --config playwright.no-coi.config.ts --project=chromium <it>`: no-COI sandbox, `npm install` runs the script of
// `scripted`, package.json gets a description, then `toolchain.install`, which runs none.
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import {
  TAR_TRAILER,
  buildHeader,
  concat,
  padToBlock,
} from '../../packages/npm-client/src/_test-fixtures/tar-builder.ts';
import type { ToolchainSandbox } from '../../packages/rifty/src/index.ts';
import { expect, test } from './fixtures/test.ts';

const ARCHIVE = '/scripted/-/scripted-1.0.0.tgz';
const manifest = {
  ...{ name: 'scripted', version: '1.0.0' },
  scripts: { postinstall: 'echo ran >> "$INIT_CWD/ran"' },
};
const body = new TextEncoder().encode(JSON.stringify(manifest));
const archive = gzipSync(
  concat(buildHeader('package/package.json', body.length), padToBlock(body), TAR_TRAILER),
);
const dist = {
  tarball: `https://registry.npmjs.org${ARCHIVE}`,
  integrity: `sha512-${createHash('sha512').update(archive).digest('base64')}`,
};

test('what toolchain.install leaves of a package whose script has run', async ({ page }) => {
  await page.context().route('**/npm-registry/scripted**', (route) =>
    new URL(route.request().url()).pathname.endsWith('.tgz')
      ? route.fulfill({ body: archive })
      : route.fulfill({
          json: {
            ...{ name: 'scripted', 'dist-tags': { latest: '1.0.0' } },
            versions: { '1.0.0': { ...manifest, dist } },
          },
        }),
  );
  await page.goto('/no-coi-harness.html');
  const seen = await page.evaluate(
    async ({ workspace }) => {
      const { createSandbox } = await import(`/@fs${workspace}/packages/rifty/src/index.ts`);
      const sandbox = (await createSandbox({
        ...{ requireCrossOriginIsolation: false, serviceWorkerUrl: '/sw.js' },
        toolchain: {
          registryUrl: '/npm-registry',
          workerUrl: `/@fs${workspace}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
        },
      })) as ToolchainSandbox;
      const stderr: string[] = [];
      sandbox.runtime.on((event: { type: string; chunk?: string }) => {
        if (event.type === 'stderr') stderr.push(event.chunk ?? '');
      });
      const out: Record<string, object> = {};
      try {
        for (const field of ['optionalDependencies', 'dependencies']) {
          const root = `/${field}`;
          const text = { name: 'app', version: '1.0.0', [field]: { scripted: '1.0.0' } };
          await sandbox.fs.mkdir(root, { recursive: true });
          await sandbox.fs.writeFile(`${root}/package.json`, JSON.stringify(text));
          const isThere = () =>
            sandbox.fs
              .readFile(`${root}/node_modules/scripted/package.json`, 'utf8')
              .then(Boolean, () => false);
          const { exitCode } = await sandbox.project({ root }).run('npm install').completion;
          const before = await isThere();
          const edited = JSON.stringify({ ...text, description: 'edited' });
          await sandbox.fs.writeFile(`${root}/package.json`, edited);
          stderr.length = 0;
          const end = await sandbox.toolchain
            .install({ cwd: root, registryUrl: '/npm-registry' })
            .then(
              () => 'resolves',
              (error: Error) => `rejects: ${error.message}`,
            );
          const ran = await sandbox.fs.readFile(`${root}/ran`, 'utf8');
          out[field] = { exitCode, before, end, after: await isThere(), ran, stderr: [...stderr] };
        }
      } finally {
        sandbox.dispose();
      }
      return out;
    },
    { workspace: process.cwd().replaceAll('\\', '/') },
  );
  writeFileSync(process.env.PROBE_OUT!, `${JSON.stringify(seen, null, 2)}\n`);
  expect(Object.keys(seen)).toHaveLength(2);
});
