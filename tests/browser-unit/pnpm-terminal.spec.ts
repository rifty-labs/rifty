import { execFile } from 'node:child_process';
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { expect, test } from '@playwright/test';
import { buildNpmImage } from '../../tools/publishing/npm-image.mjs';
import {
  collectLockTarballs,
  prefetchLockTarballs,
  readCached,
} from '../../tools/registry/src/lock-tarballs.ts';
import { TARBALL_CACHE_DIR, registryUpstream } from '../../tools/registry/src/registry-mode.ts';
import semver from '../integration/fixtures/registry/semver-7.8.4.json' with { type: 'json' };
import { bootOwner, closeOwner, gotoHarness, sealedWorkbenchFixtureUrl } from './fixtures.ts';
import { extractNpm } from './fixtures/npm-express/oracle.ts';
import { blockExternalRequests, npmRecordings, serve } from './fixtures/npm-express/scenario.ts';
import { assets } from './fixtures/pnpm-express/assets.ts';
import { replay } from './fixtures/pnpm-express/registry.ts';

const files = {
  'package.json': `${JSON.stringify({ name: 'app', private: true, dependencies: { semver: semver.version }, scripts: { probe: 'pnpm --version && node hello.cjs && semver 1.2.3' } })}\n`,
  'pnpm-workspace.yaml': 'preferSymlinkedExecutables: true\n',
  'hello.cjs': "console.log('hello from node')",
  'serve.cjs': serve,
  'inspect.cjs': readFileSync(
    new URL('./fixtures/pnpm-express/inspect.cjs', import.meta.url),
    'utf8',
  ),
};

async function terminalRegistry(entries: Map<string, Buffer>) {
  const upstream = registryUpstream({});
  const locks = collectLockTarballs(['tests/registry-locks/bu-pnpm'], upstream);
  await prefetchLockTarballs(locks, upstream, TARBALL_CACHE_DIR);
  const pnpm = locks.get('/pnpm/-/pnpm-11.5.2.tgz');
  if (!pnpm) throw Error('Missing pnpm fixture lock');
  const bytes = readCached(TARBALL_CACHE_DIR, pnpm);
  if (!bytes) throw Error('Missing verified pnpm tarball');
  entries.set(`GET ${pnpm.path}`, Buffer.from(bytes));
  entries.set('GET /npm', npmRecordings().get('GET /npm')!);
  const dist = { tarball: semver.dist.upstreamTarball, integrity: semver.dist.upstreamIntegrity };
  entries.set(
    'GET /semver',
    Buffer.from(
      JSON.stringify({
        name: 'semver',
        'dist-tags': { latest: semver.version },
        time: { [semver.version]: '2026-06-09T23:50:03.612Z' },
        versions: { [semver.version]: { ...semver, dist } },
      }),
    ),
  );
  entries.set(
    `GET ${new URL(dist.tarball).pathname}`,
    readFileSync('tests/integration/fixtures/registry/semver-7.8.4.tgz'),
  );
}

type Output = { stdout: string; stderr: string };
async function sequence(
  run: (line: string) => Promise<Output>,
  takeRequests: () => string[],
  reopen?: () => Promise<void>,
) {
  const install = await run('npm install -g pnpm@11.5.2');
  expect(install.stdout).toContain('added 1 package');
  const globalRequests = takeRequests();
  const add = await run('pnpm add express');
  expect(add.stderr).toBe('');
  expect(add.stdout).toContain('Progress: resolved 66, reused 0, downloaded 66, added 66, done');
  const requests = takeRequests();
  const script = await run('pnpm run probe');
  const exec = await run('pnpm exec semver 1.2.3');
  const before = await run('node serve.cjs');
  await reopen?.();
  const version = await run('pnpm --version');
  const after = await run('node serve.cjs');
  const inspect = await run('node inspect.cjs');
  expect(inspect.stderr).toBe('');
  const { tree, lock } = JSON.parse(inspect.stdout);
  expect(takeRequests()).toEqual([]);
  return { globalRequests, requests, script, exec, before, version, after, tree, lock };
}

test('global pnpm installs Express, runs a project bin and survives a Workbench reopen', async ({
  page,
}) => {
  test.setTimeout(360_000);
  const dir = mkdtempSync(join(tmpdir(), 'pnpm-terminal-'));
  const outdir = mkdtempSync(resolve('node_modules/pnpm-workers-'));
  const mask = process.umask(0o022);
  const registry = await replay(dir);
  try {
    await terminalRegistry(registry.entries);
    extractNpm(dir);
    // Node derives the global prefix from its executable. Contain it in this test.
    const bin = join(dir, 'bin');
    mkdirSync(bin);
    copyFileSync(process.execPath, join(bin, 'node'));
    symlinkSync('../package/bin/npm-cli.js', join(bin, 'npm'));
    symlinkSync('/bin/sh', join(bin, 'sh'));
    const cwd = join(dir, 'app');
    mkdirSync(cwd);
    for (const [name, text] of Object.entries(files)) writeFileSync(join(cwd, name), text);
    const expected = await test.step('Node', () =>
      sequence(async (line) => {
        const [cmd, ...args] = line.split(' ');
        return promisify(execFile)(join(bin, cmd!), args, {
          cwd,
          env: { ...registry.env, PATH: bin },
          timeout: 60_000,
          maxBuffer: 2 * 1024 * 1024,
        });
      }, registry.takeRequests));
    expect(expected.tree).toContainEqual([
      'node_modules/.bin/semver',
      0o777,
      'link',
      '../.pnpm/semver@7.8.4/node_modules/semver/bin/semver.js',
    ]);
    expect(expected.before).toEqual({ stdout: '200 hello express\n', stderr: '' });
    expect(expected.after).toEqual(expected.before);
    expect(expected.version).toEqual({ stdout: '11.5.2\n', stderr: '' });
    expect(expected.script.stdout).toBe('11.5.2\nhello from node\n1.2.3\n');
    expect(expected.exec.stdout).toBe('1.2.3\n');
    const external = await blockExternalRequests(page);
    await gotoHarness(page);
    expect(await page.evaluate(() => crossOriginIsolated)).toBe(true);
    const image = buildNpmImage();
    await page
      .context()
      .route('**/assets/npm.bin', (route) =>
        route.fulfill({ body: image, contentType: 'application/octet-stream' }),
      );
    const options = {
      workspaceId: 'pnpm-terminal',
      plan: {
        kind: 'node-cli',
        id: 'scratch',
        starterId: 'pnpm-terminal',
        templateId: 'pnpm-terminal',
        entryPath: '/serve.cjs',
        firstMaterialization: { kind: 'install' },
        files: Object.fromEntries(Object.entries(files).map(([name, text]) => [`/${name}`, text])),
      },
      persistence: 'required',
      namespace: 'pnpm-terminal',
      npmImageUrl: '/assets/npm.bin',
      registryOrigin: registry.origin,
      registryUrl: registry.registryUrl,
      workerAssets: await assets(outdir),
    } as const;
    await bootOwner(page, options);
    try {
      const actual = await sequence(
        async (line) => {
          const result = await page.evaluate(
            async ({ url, line }) => {
              const f = await import(/* @vite-ignore */ url);
              const terminal = f.currentProject().terminals.open();
              const output = { stdout: '', stderr: '' };
              const detach = terminal.attach((s: string, stream: 'stdout' | 'stderr') => {
                output[stream] += s;
              });
              try {
                const command = terminal.run(line);
                const exit = await command.exited;
                await command.close();
                return { ...output, code: exit.code };
              } finally {
                detach();
              }
            },
            { url: sealedWorkbenchFixtureUrl, line },
          );
          expect(result.code, result.stderr + result.stdout).toBe(0);
          return { stdout: result.stdout, stderr: result.stderr };
        },
        registry.takeRequests,
        async () => {
          await closeOwner(page);
          await bootOwner(page, options);
        },
      );
      expect(actual).toEqual(expected);
      expect(external).toEqual([]);
    } finally {
      await closeOwner(page);
    }
  } finally {
    process.umask(mask);
    registry.close();
    rmSync(outdir, { recursive: true, force: true });
    rmSync(dir, { recursive: true, force: true });
  }
});
