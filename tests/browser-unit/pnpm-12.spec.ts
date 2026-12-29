/**
 * pnpm 12, a native program, by the commands its users type, in the Playground's npm mode: its
 * WebAssembly build of the version the project pins runs (ADR-0614). Real packages, no upstream.
 */
import { readFileSync } from 'node:fs';
import { stripVTControlCharacters } from 'node:util';
import { type Page, expect, test } from '@playwright/test';
import { buildNpmImage } from '../../tools/publishing/npm-image.mjs';
import {
  collectLockTarballs,
  prefetchLockTarballs,
  readCached,
} from '../../tools/registry/src/lock-tarballs.ts';
import { registryUpstream, tarballCacheDir } from '../../tools/registry/src/registry-mode.ts';
import semver from '../integration/fixtures/registry/semver-7.8.4.json' with { type: 'json' };
import {
  bootOwner,
  closeOwner,
  execLine,
  gotoHarness,
  sealedWorkbenchFixtureUrl,
} from './fixtures.ts';

const LOCK = 'tests/registry-locks/bu-pnpm-12';
const upstream = registryUpstream({});

interface Locked {
  readonly version: string;
  readonly resolved: string;
  readonly integrity: string;
  readonly hasInstallScript?: true;
}

/** Every package of the lock and semver, as the registry has them: key, body. */
async function registry(): Promise<Map<string, Buffer>> {
  const entries = new Map<string, Buffer>();
  const publish = (name: string, manifest: { version: string }) =>
    entries.set(
      `/${name}`,
      Buffer.from(
        JSON.stringify({
          name,
          'dist-tags': { latest: manifest.version },
          time: { [manifest.version]: '2026-06-09T23:50:03.612Z' },
          versions: { [manifest.version]: { ...manifest, name } },
        }),
      ),
    );
  const tarballs = collectLockTarballs([LOCK], upstream);
  await prefetchLockTarballs(tarballs, upstream, tarballCacheDir(process.env));
  const { packages } = JSON.parse(readFileSync(`${LOCK}/package-lock.json`, 'utf8'));
  for (const [at, locked] of Object.entries(packages as Record<string, Locked>)) {
    if (at === '') continue;
    const { resolved: tarball, integrity, hasInstallScript, ...manifest } = locked;
    const scripts = hasInstallScript && {
      preinstall: 'node install.js',
      postinstall: 'node install.js',
    };
    publish(at.slice('node_modules/'.length), {
      ...manifest,
      ...(scripts && { scripts }),
      dist: { tarball, integrity },
    } as { version: string });
    const { pathname } = new URL(tarball);
    const cached = tarballs.get(pathname);
    const bytes = cached && readCached(tarballCacheDir(process.env), cached);
    if (bytes) entries.set(pathname, Buffer.from(bytes));
  }
  const { upstreamTarball: tarball, upstreamIntegrity: integrity } = semver.dist;
  publish('semver', { ...semver, dist: { tarball, integrity } } as unknown as { version: string });
  entries.set(
    new URL(tarball).pathname,
    readFileSync('tests/integration/fixtures/registry/semver-7.8.4.tgz'),
  );
  return entries;
}

const project = (packageManager: string) =>
  JSON.stringify({
    name: 'app',
    private: true,
    packageManager,
    dependencies: { semver: semver.version },
    scripts: { v: 'semver 1.2.3' },
  });
const FILES = {
  'package.json': '{"name":"around","private":true}',
  // Read from the project's directory too: npm's spinner and notices are no answer of pnpm.
  'pinned/.npmrc': 'progress=false\nupdate-notifier=false\n',
  'pinned/package.json': project('pnpm@12.30.1'),
  'pinned/pnpm-workspace.yaml': 'updateNotifier: false\n',
  'before/package.json': project('pnpm@12.0.0'),
  'eleven/package.json': project('pnpm@11.29.1'),
  // A project of that name: its installer and its files are its own.
  'mine/package.json':
    '{"name":"pnpm","version":"12.30.1","type":"module","scripts":{"preinstall":"node install.js"}}',
  'mine/install.js': "console.log('my installer');",
  'mine/pn': 'my file',
};

async function open(page: Page) {
  const entries = await registry();
  const asked: string[] = [];
  await page.context().route('**/npm-registry/**', (route) => {
    const { pathname } = new URL(route.request().url());
    const key = decodeURIComponent(pathname.slice(pathname.indexOf('/npm-registry') + 13));
    asked.push(key);
    const body = entries.get(key);
    return body ? route.fulfill({ body }) : route.fulfill({ status: 404, json: {} });
  });
  const image = buildNpmImage();
  await page.context().route('**/assets/npm.bin', (route) => route.fulfill({ body: image }));
  await gotoHarness(page);
  await bootOwner(page, {
    workspaceId: 'pnpm-12',
    template: 'hidden-empty',
    registryOrigin: new URL(upstream).origin,
    npmImageUrl: '/assets/npm.bin',
    npmImageMode: 'fallback',
    persistence: 'ephemeral',
  });
  await page.evaluate(
    async ({ url, files }) => {
      const f = await import(/* @vite-ignore */ url);
      for (const [name, text] of Object.entries(files))
        await f.writeProjectText(`/scratch/${name}`, text);
    },
    { url: sealedWorkbenchFixtureUrl, files: FILES },
  );
  return { asked, entries };
}

test('npx pnpm and npm install -g pnpm run pnpm 12 of the version the project pins', async ({
  page,
}) => {
  test.setTimeout(240_000);
  const { asked } = await open(page);
  const run = async (line: string) => {
    const { exit, out } = await execLine(page, line);
    expect(exit, `${line}\n${out}`).toBe(0);
    return stripVTControlCharacters(out);
  };
  try {
    expect(await run('(cd pinned && npx -y pnpm --version)')).toMatch(/\n12\.30\.1\n/);
    expect(await run('(cd pinned && npx -y pnpm install)')).toContain('using pnpm v12.30.1');
    await run('npm install -g pnpm');
    expect(await run('(cd pinned && pnpm --version)')).toBe('12.30.1\n');
    expect(await run('(cd pinned && pnpm install --frozen-lockfile)')).toContain(
      'using pnpm v12.30.1',
    );
    expect(await run('(cd pinned && pnpm run v)')).toMatch(/\n1\.2\.3\n$/);
    expect(await run('(mkdir -p pinned/src/deep && cd pinned/src/deep && pnpm run v)')).toMatch(
      /\n1\.2\.3\n$/,
    );
    // One download of the build: every command runs the same one.
    expect(asked.filter((key) => key.endsWith('.tgz') && key.includes('wasm'))).toHaveLength(1);
    for (const line of ['node install.js', 'npm run preinstall'])
      expect(await run(`(cd mine && ${line} && cat pn && ls | cat)`)).toMatch(
        /my installer\nmy fileinstall\.js\npackage\.json\npn\n$/,
      );
    for (const [dir, words] of [
      ['before', 'set "packageManager": "pnpm@12.9.1" in '],
      ['eleven', 'run npx pnpm@11.29.1, or npm install -g pnpm@11.29.1'],
    ]) {
      const { exit, out } = await execLine(page, `(cd ${dir} && pnpm install)`);
      expect(exit).toBe(1);
      expect(out).toContain(words);
    }
  } finally {
    await closeOwner(page);
  }
});
