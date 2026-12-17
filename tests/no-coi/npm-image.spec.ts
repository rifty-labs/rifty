import { gunzipSync, gzipSync } from 'node:zlib';
import { buildNpmImage } from '../../tools/publishing/npm-image.mjs';
import { registryUpstream } from '../../tools/registry/src/registry-mode.ts';
import semver from '../integration/fixtures/registry/semver-7.8.4.json' with { type: 'json' };
import { expect, test } from './fixtures/test.ts';

test.beforeEach(({ browserName }) => {
  test.skip(browserName !== 'chromium', 'Chromium transport');
});

test('a failed npm image fetch prevents command execution and permits retry', async ({ page }) => {
  await page.goto('/no-coi-harness.html');
  const image = buildNpmImage();
  const decoded = gunzipSync(image);
  decoded[decoded.length - 1] = (decoded.at(-1) ?? 0) ^ 1;
  let requests = 0;
  await page.context().route('**/npm.bin', (route) => {
    requests++;
    if (requests === 1) return route.fulfill({ status: 404 });
    return route.fulfill({ body: requests === 2 ? gzipSync(decoded) : image });
  });
  const { failed, corrupt, ok, again, offline } = await page.evaluate(async (root) => {
    const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
    const s = await createSandbox({
      requireCrossOriginIsolation: false,
      skipServiceWorker: true,
      toolchain: {
        workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
        npmImageUrl: '/npm.bin',
      },
    });
    try {
      await s.fs.writeFile('/offline/package.json', '{"name":"offline","private":true}');
      const p = s.project({ root: '/offline' });
      const failed = await p.run('echo unexpected').completion;
      const corrupt = await p.run('echo unexpected').completion;
      const ok = await p.run('which npm').completion;
      const again = await p.run('which npx').completion;
      const offline = await p.run('npm install semver').completion;
      return { failed, corrupt, ok, again, offline };
    } finally {
      s.dispose();
    }
  }, process.cwd());
  expect(failed.status).toBe('failed');
  expect(failed.stdout).toBe('');
  expect(failed.error?.message).toMatch(/npm.*image.*404/i);
  expect(corrupt).toMatchObject({ status: 'failed', stdout: '' });
  expect(corrupt.error?.message).toMatch(/npm.*image.*digest/i);
  expect(ok.stdout).toBe('/usr/local/bin/npm\n');
  expect(again.stdout).toBe('/usr/local/bin/npx\n');
  expect(offline.stderr).toContain('ENOTCACHED');
  expect(requests).toBe(3);
});

test('npm and npx are files on PATH in this sandbox and its script shells', async ({ page }) => {
  await page.goto('/no-coi-harness.html');
  const image = buildNpmImage();
  await page
    .context()
    .route('**/npm.bin', (route) =>
      route.fulfill({ body: image, contentType: 'application/octet-stream' }),
    );
  await page.context().route('**/npm-registry/**', (route) => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith('/semver'))
      return route.fulfill({
        json: {
          name: 'semver',
          'dist-tags': { latest: semver.version },
          versions: {
            [semver.version]: {
              ...semver,
              dist: { ...semver.dist, tarball: semver.dist.upstreamTarball },
            },
          },
        },
      });
    if (url.pathname.endsWith('/semver-7.8.4.tgz'))
      return route.fulfill({ path: 'tests/integration/fixtures/registry/semver-7.8.4.tgz' });
    return route.fulfill({ status: 404 });
  });
  const actual = await page.evaluate(
    async ({ root, origin }) => {
      const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
      const s = await createSandbox({
        requireCrossOriginIsolation: false,
        serviceWorkerUrl: '/sw.js',
        toolchain: {
          workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
          npmImageUrl: '/npm.bin',
          registryUrl: '/npm-registry',
          registryOrigin: origin,
        },
      });
      try {
        await s.fs.writeFile(
          '/app/package.json',
          JSON.stringify({ name: 'app', scripts: { probe: 'npm --version && npx --version' } }),
        );
        const p = s.project({ root: '/app' });
        const run = async (line: string) => {
          const result = await p.run(line).completion;
          if (result.exitCode !== 0) throw Error(`${line} ${JSON.stringify(result)}`);
          return result.stdout;
        };
        const paths = await run('which npm npx');
        const nested = await run('npm run probe');
        await run('npm install -g semver');
        return { paths, nested, bin: await run('semver 1.2.3'), npx: await run('npx --version') };
      } finally {
        s.dispose();
      }
    },
    { root: process.cwd(), origin: new URL(registryUpstream({})).origin },
  );
  expect(actual.paths).toBe('/usr/local/bin/npm\n/usr/local/bin/npx\n');
  expect(actual.nested).toMatch(/11\.21\.3\n11\.21\.3\n$/);
  expect(actual.bin).toBe('1.2.3\n');
  expect(actual.npx).toBe('11.21.3\n');
});

test('Stop aborts the npm image and the next invocation can mount it', async ({ page }) => {
  await page.goto('/no-coi-harness.html');
  const image = buildNpmImage();
  let first = true;
  await page.context().route('**/npm.bin', async (route) => {
    if (first) {
      first = false;
      await page.evaluate(() => window.dispatchEvent(new Event('image-requested')));
      return;
    }
    await route.fulfill({ body: image });
  });
  const result = await page.evaluate(async (root) => {
    const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
    const s = await createSandbox({
      requireCrossOriginIsolation: false,
      skipServiceWorker: true,
      toolchain: {
        workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
        npmImageUrl: '/npm.bin',
      },
    });
    try {
      const p = s.project({ root: '/' });
      const run = p.run('echo unexpected');
      window.addEventListener('image-requested', () => void run.stop(), { once: true });
      const stopped = await run.completion;
      const next = await p.run('npm --version').completion;
      return { stopped, next };
    } finally {
      s.dispose();
    }
  }, process.cwd());
  expect(result.stopped).toMatchObject({ status: 'cancelled', stdout: '' });
  expect(result.stopped.error?.message).toMatch(/npm.*image.*aborted/i);
  expect(result.next.stdout).toBe('11.21.3\n');
});

test('default sandbox fetches no image and original npm refuses an existing client tree before ci', async ({
  page,
}) => {
  await page.goto('/no-coi-harness.html');
  const images: string[] = [];
  await page.context().route('**/npm.bin', (route) => {
    images.push(route.request().url());
    return route.abort();
  });
  const result = await page.evaluate(async (root) => {
    const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
    const open = (npmImageUrl?: string) =>
      createSandbox({
        requireCrossOriginIsolation: false,
        skipServiceWorker: true,
        storage: { namespace: 'old-install', persistence: 'required' },
        toolchain: {
          workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
          npmImageUrl,
        },
      });
    let s = await open();
    try {
      await s.fs.writeFile('/old/package.json', '{"name":"old","private":true}');
      const builtin = await s.project({ root: '/old' }).run('which npm').completion;
      await s.toolchain.install({ cwd: '/old', registryUrl: '/npm-registry' });
      await s.fs.writeFile('/old/node_modules/keep', 'retained');
      s.dispose();
      s = await open('/npm.bin');
      const refused = await s.project({ root: '/old' }).run('npm ci').completion;
      const kept = new TextDecoder().decode(await s.fs.readFile('/old/node_modules/keep'));
      return { builtin, refused, kept };
    } finally {
      s.dispose();
    }
  }, process.cwd());
  expect(result.builtin.stdout).toBe('npm\n');
  expect(result.refused.status).toBe('failed');
  expect(result.refused.error?.message).toMatch(/npm-client installation.*old/);
  expect(result.kept).toBe('retained');
  expect(images).toEqual([]);
});
