import { gunzipSync, gzipSync } from 'node:zlib';
import { buildNpmImage } from '../../tools/publishing/npm-image.mjs';
import { registryUpstream } from '../../tools/registry/src/registry-mode.ts';
import * as broken from '../browser-unit/fixtures/npm-broken-package.ts';
import { npmRecordings } from '../browser-unit/fixtures/npm-express/scenario.ts';
import * as between from '../browser-unit/fixtures/npm-install-between.ts';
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
    if (requests === 3) return route.fulfill({ body: image.subarray(0, -20) });
    return route.fulfill({ body: requests === 2 ? gzipSync(decoded) : image });
  });
  const { failed, corrupt, truncated, ok, again, offline } = await page.evaluate(async (root) => {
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
      const truncated = await p.run('echo unexpected').completion;
      const ok = await p.run('which npm').completion;
      const again = await p.run('which npx').completion;
      const offline = await p.run('npm install semver').completion;
      return { failed, corrupt, truncated, ok, again, offline };
    } finally {
      s.dispose();
    }
  }, process.cwd());
  expect(failed.status).toBe('failed');
  expect(failed.stdout).toBe('');
  expect(failed.error?.message).toMatch(/npm.*image.*404/i);
  expect(corrupt).toMatchObject({ status: 'failed', stdout: '' });
  expect(corrupt.error?.message).toMatch(/npm.*image.*digest/i);
  expect(truncated).toMatchObject({ status: 'failed', stdout: '' });
  expect(truncated.error?.message).toMatch(/npm.*image/i);
  expect(ok.stdout).toBe('/usr/local/bin/npm\n');
  expect(again.stdout).toBe('/usr/local/bin/npx\n');
  expect(offline.stderr).toContain('ENOTCACHED');
  expect(requests).toBe(4);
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
    if (url.pathname.endsWith('/npm'))
      return route.fulfill({
        body: npmRecordings().get('GET /npm'),
        contentType: 'application/json',
      });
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
        storage: { namespace: 'npm-global', persistence: 'ephemeral' },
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
        const update = await p.run('npm install -g npm@11.13.0').completion;
        await s.restart({ preview: { src: '' } });
        const bins = await s.fs.readdir('/usr/local/bin');
        const restored = await p.fs.readFile('/usr/local/bin/semver', 'utf8');
        const manifest = await p.fs.readFile('package.json', 'utf8');
        return {
          paths,
          nested,
          update,
          bins,
          restored,
          manifest,
          bin: await run('semver 1.2.3'),
          npx: await run('npx --version'),
        };
      } finally {
        s.dispose();
      }
    },
    { root: process.cwd(), origin: new URL(registryUpstream({})).origin },
  );
  expect(actual.paths).toBe('/usr/local/bin/npm\n/usr/local/bin/npx\n');
  expect(actual.nested).toMatch(/11\.21\.3\n11\.21\.3\n$/);
  expect(actual.update.exitCode).not.toBe(0);
  expect(actual.update.stderr).toContain('EROFS');
  expect(actual.bins.map((e: { name: string }) => e.name)).toEqual(['semver']);
  expect(JSON.parse(actual.manifest)).toEqual({
    name: 'app',
    scripts: { probe: 'npm --version && npx --version' },
  });
  expect(actual.restored).toMatch(/^#!.*node/);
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

async function serveImage(page: import('@playwright/test').Page) {
  await page.goto('/no-coi-harness.html');
  const image = buildNpmImage();
  await page.context().route('**/npm.bin', (route) => route.fulfill({ body: image }));
  return { root: process.cwd(), origin: new URL(registryUpstream({})).origin };
}

test('npm script shells inherit project admission and npx forwards stdin', async ({ page }) => {
  const input = await serveImage(page);
  const result = await page.evaluate(async ({ root }) => {
    const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
    const s = await createSandbox({
      requireCrossOriginIsolation: false,
      serviceWorkerUrl: '/sw.js',
      toolchain: {
        workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
        npmImageUrl: '/npm.bin',
      },
    });
    try {
      await s.fs.writeFile(
        '/app/package.json',
        JSON.stringify({
          name: 'app',
          scripts: {
            outer: 'npm run inner',
            inner: 'touch denied',
            miss: 'PATH=/usr/bin npx --version',
          },
        }),
      );
      await s.fs.writeFile(
        '/app/node_modules/.bin/read-input',
        `#!/usr/bin/env node
process.stdin.on('data', bytes=>process.stdout.write(bytes));
process.stdin.on('end',()=>console.log('done'));`,
      );
      const limited = s.project({ root: '/app', allowedCommands: ['npm', 'npx'] });
      const nested = await limited.run('npm run outer').completion;
      const denied = await limited.run('npx read-input').completion;
      const p = s.project({ root: '/app' });
      const files = await p.fs.readdir('.');
      const allowed = await p.run('echo payload | npx read-input').completion;
      const miss = await p.run('npm run miss').completion;
      const hidden = await p.run('PATH=/usr/bin npm --version').completion;
      return { nested, denied, files, allowed, miss, hidden };
    } finally {
      s.dispose();
    }
  }, input);
  expect
    .soft(result.allowed)
    .toMatchObject({ status: 'exited', exitCode: 0, stdout: 'payload\ndone\n' });
  expect.soft(result.miss.exitCode).toBe(127);
  expect.soft(result.hidden.exitCode).toBe(127);
  expect.soft(result.nested.stderr).toContain('Command is prohibited: touch');
  expect.soft(result.nested.exitCode).toBe(1);
  expect.soft(result.files).not.toContainEqual(expect.objectContaining({ name: 'denied' }));
  expect.soft(result.denied.stderr).toContain('Command is prohibited: read-input');
  expect(result.denied.exitCode).toBe(1);
});

test('a pending npm update check preserves exit status, stderr and files', async ({ page }) => {
  const input = await serveImage(page);
  let checks = 0;
  await page.context().route('**/npm-registry/npm', () => {
    checks++;
  });
  const result = await page.evaluate(async ({ root, origin }) => {
    const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
    const s = await createSandbox({
      requireCrossOriginIsolation: false,
      serviceWorkerUrl: '/sw.js',
      storage: { namespace: 'npm-notifier', persistence: 'ephemeral' },
      toolchain: {
        workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
        npmImageUrl: '/npm.bin',
        registryUrl: '/npm-registry',
        registryOrigin: origin,
      },
    });
    try {
      const p = s.project({ root: '/app' });
      await p.fs.writeFile(
        'package.json',
        JSON.stringify({
          name: 'app',
          scripts: { start: 'touch finished', fail: 'node failure.cjs' },
        }),
      );
      await p.fs.writeFile('failure.cjs', "console.error('failed deliberately'); process.exit(7)");
      const start = await p.run('npm run start').completion;
      if (start.exitCode !== 0) throw Error(JSON.stringify(start));
      const fail = p.run('npm run fail');
      let stderr = '';
      fail.onOutput(({ stream, chunk }: { stream: string; chunk: string }) => {
        if (stream === 'stderr') stderr += chunk;
      });
      const failed = await fail.completion;
      return { start, failed, stderr, files: await p.fs.readdir('.') };
    } finally {
      s.dispose();
    }
  }, input);
  expect(checks).toBeGreaterThan(0);
  expect(result.start).toMatchObject({ status: 'exited', exitCode: 0 });
  expect(result.failed).toMatchObject({ status: 'exited', exitCode: 7 });
  expect(result.stderr).toContain('failed deliberately');
  expect(result.stderr).toEqual(result.failed.stderr);
  expect(result.files).toContainEqual(expect.objectContaining({ name: 'finished' }));
});

test('project file reads follow mounted bins and host installs cannot introduce a claim', async ({
  page,
}) => {
  const input = await serveImage(page);
  const result = await page.evaluate(async ({ root }) => {
    const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
    const workerUrl = `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`;
    const toolchain = { workerUrl, npmImageUrl: '/npm.bin' };
    const create = (opts: object) =>
      createSandbox({
        requireCrossOriginIsolation: false,
        skipServiceWorker: true,
        toolchain: opts,
      });
    const message = (e: Error) => e.message;
    const loopback = await create({ ...toolchain, registryUrl: '/npm-registry' }).then(
      (s) => s.dispose(),
      message,
    );
    const s = await create(toolchain);
    try {
      const p = s.project({ root: '/app' });
      await p.fs.writeFile('package.json', '{"name":"app","private":true}');
      await p.run('which npm').completion;
      const cli = await p.fs.readFile('/usr/local/bin/npm', 'utf8').catch(message);
      const host = await s.toolchain
        .install({ cwd: '/app', registryUrl: '/npm-registry' })
        .catch(message);
      return { loopback, cli, host, next: await p.run('npm --version').completion };
    } finally {
      s.dispose();
    }
  }, input);
  expect.soft(result.loopback).toMatch(/registryOrigin/);
  expect.soft(result.cli).toMatch(/^#!.*node/);
  expect.soft(result.host).toMatch(/npm-client.*original npm/i);
  expect(result.next.stdout).toBe('11.21.3\n');
});

test('Stop during npm install keeps its busy slot and permits the next command', async ({
  page,
}) => {
  const input = await serveImage(page);
  await page.context().route('**/npm-registry/semver', async (route) => {
    await page.evaluate(() => window.dispatchEvent(new Event('install-fetch')));
    await route.fulfill({ status: 404 });
  });
  const result = await page.evaluate(async ({ root, origin }) => {
    const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
    const s = await createSandbox({
      requireCrossOriginIsolation: false,
      skipServiceWorker: true,
      toolchain: {
        workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
        npmImageUrl: '/npm.bin',
        registryUrl: '/npm-registry',
        registryOrigin: origin,
      },
    });
    try {
      const p = s.project({ root: '/app' });
      await p.fs.writeFile('package.json', '{"name":"app"}');
      const fetching = new Promise<void>((resolve) =>
        window.addEventListener('install-fetch', () => resolve(), { once: true }),
      );
      const run = p.run('npm install --no-update-notifier semver');
      await Promise.race([
        fetching,
        run.completion.then((out: unknown) => {
          throw Error(JSON.stringify(out));
        }),
      ]);
      const second = p.run('npm --version');
      const stopped = await run.stop();
      return {
        stopped,
        busy: await second.completion,
        next: await p.run('npm --version').completion,
      };
    } finally {
      s.dispose();
    }
  }, input);
  expect(result.busy.error?.name).toBe('SandboxToolchainBusyError');
  expect(result.stopped.status).toBe('cancelled');
  expect(result.stopped.error?.feature).not.toBe('process.kill');
  expect(result.next.stdout).toBe('11.21.3\n');
});

test('process exit drops a held registry socket before the next command in the same Worker', async ({
  page,
}) => {
  const input = await serveImage(page);
  let held!: import('@playwright/test').Route;
  let arrived!: () => void;
  const pending = new Promise<void>((resolve) => {
    arrived = resolve;
  });
  await page.context().route('**/npm-registry/held', (route) => {
    held = route;
    arrived();
  });
  await page.context().route('**/npm-registry/exit', async (route) => {
    await pending;
    await route.fulfill({ body: 'exit' });
  });
  await page.context().route('**/npm-registry/next', async (route) => {
    // Chromium may already have discarded the aborted interception.
    await held.fulfill({ body: 'late' }).catch(() => {});
    await route.fulfill({ body: 'next' });
  });
  const result = await page.evaluate(async ({ root, origin }) => {
    const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
    const s = await createSandbox({
      requireCrossOriginIsolation: false,
      skipServiceWorker: true,
      storage: { namespace: 'npm-socket', persistence: 'ephemeral' },
      toolchain: {
        workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
        npmImageUrl: '/npm.bin',
        registryUrl: '/npm-registry',
        registryOrigin: origin,
      },
    });
    try {
      const p = s.project({ root: '/app' });
      const request = `
const url = new URL(process.env.npm_config_registry);
const secure = url.protocol === 'https:';
const http = require(secure ? 'node:https' : 'node:http');
`;
      await p.fs.writeFile(
        'first.cjs',
        `${request}
const socket = require(secure ? 'node:tls' : 'node:net').connect({
  host: url.hostname, port: Number(url.port || (secure ? 443 : 80))
});
const fs = require('node:fs');
for (const event of ['data','end','error','close'])
  socket.on(event, () => fs.writeFileSync('/app/late',event));
socket.write('GET /held HTTP/1.1\\r\\nHost: ' + url.host + '\\r\\n\\r\\n');
http.get(url.origin + '/exit', res => {
  res.on('end', () => process.exit(7));
  res.resume();
});`,
      );
      await p.fs.writeFile(
        'second.cjs',
        `${request}
http.get(url.origin + '/next', res => res.on('data', b => process.stdout.write(b)));`,
      );
      const first = await p.run('node first.cjs').completion;
      if (first.exitCode !== 7) throw Error(JSON.stringify(first));
      const second = await p.run('node second.cjs').completion;
      return { first, second, files: await p.fs.readdir('.') };
    } finally {
      s.dispose();
    }
  }, input);
  expect(result.first).toMatchObject({ status: 'exited', exitCode: 7, worker: 'retained' });
  expect(result.second).toMatchObject({
    status: 'exited',
    exitCode: 0,
    stdout: 'next',
    stderr: '',
  });
  expect(result.files).not.toContainEqual(expect.objectContaining({ name: 'late' }));
});

test('a package.json saved half-way: npm answers for itself, node refuses, both run once it is whole', async ({
  page,
}) => {
  const node = broken.brokenPackageOracle();
  const input = await serveImage(page);
  await page
    .context()
    .route('**/npm-registry/npm', (route) =>
      route.fulfill({ body: npmRecordings().get('GET /npm'), contentType: 'application/json' }),
    );
  const ran = await page.evaluate(
    async ({ root, origin, saves, files, commands }) => {
      const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
      const s = await createSandbox({
        requireCrossOriginIsolation: false,
        serviceWorkerUrl: '/sw.js',
        storage: { namespace: 'npm-broken-package', persistence: 'ephemeral' },
        toolchain: {
          workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
          npmImageUrl: '/npm.bin',
          registryUrl: '/npm-registry',
          registryOrigin: origin,
        },
      });
      try {
        const p = s.project({ root: '/app' });
        for (const [path, text] of Object.entries(files)) await p.fs.writeFile(path, text);
        const results: { exitCode: number | null; output: string }[] = [];
        for (const text of saves) {
          await p.fs.writeFile('package.json', text);
          for (const line of commands) {
            const { exitCode, stdout, stderr } = await p.run(line).completion;
            results.push({ exitCode, output: stdout + stderr });
          }
        }
        return results;
      } finally {
        s.dispose();
      }
    },
    { ...input, saves: broken.saves, files: broken.files, commands: broken.commands },
  );
  expect(ran.map(({ exitCode, output }) => broken.said(exitCode, output, '/app'))).toEqual(node);
});

test('a package installed between and inside programs of one realm is found where Node finds it', async ({
  page,
}) => {
  const node = between.installBetweenOracle();
  const input = await serveImage(page);
  await page
    .context()
    .route('**/npm-registry/npm', (route) =>
      route.fulfill({ body: npmRecordings().get('GET /npm'), contentType: 'application/json' }),
    );
  const ran = await page.evaluate(
    async ({ root, origin, files, commands }) => {
      const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
      const s = await createSandbox({
        requireCrossOriginIsolation: false,
        serviceWorkerUrl: '/sw.js',
        storage: { namespace: 'npm-install-between', persistence: 'ephemeral' },
        toolchain: {
          workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
          npmImageUrl: '/npm.bin',
          registryUrl: '/npm-registry',
          registryOrigin: origin,
        },
      });
      try {
        const p = s.project({ root: '/app' });
        for (const [path, text] of Object.entries(files)) await p.fs.writeFile(path, text);
        const results: { exit: number | null; output: string; served?: string }[] = [];
        for (const line of commands) {
          const { exitCode, stdout, stderr } = await p.run(line).completion;
          const result: (typeof results)[number] = { exit: exitCode, output: stdout + stderr };
          results.push(result);
          if (line !== 'node a.js') continue;
          const server = p.run('node serve.js');
          const listening = new Promise<void>((done) => {
            let text = '';
            server.onOutput(({ chunk }: { chunk: string }) => {
              text += chunk;
              if (text.includes('listening')) done();
            });
          });
          await Promise.race([listening, server.completion]);
          result.served = (await server.stop()).stdout;
        }
        return results;
      } finally {
        s.dispose();
      }
    },
    { ...input, files: between.files, commands: between.commands },
  );
  expect(ran.map(({ exit, output }) => ({ exit, said: between.said(output) }))).toEqual(node);
  const servers = ran.filter(({ served }) => served !== undefined);
  expect(servers).toHaveLength(3);
  for (const { output, served = '' } of servers) {
    expect(served).toContain('listening');
    expect(between.said(served)).toEqual(between.said(output));
  }
});
