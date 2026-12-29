/** A registry of the packages of one committed lock and semver, by route: nothing goes upstream. */
import { readFileSync } from 'node:fs';
import type { Page } from '@playwright/test';
import { buildNpmImage } from '../../../tools/publishing/npm-image.mjs';
import {
  collectLockTarballs,
  prefetchLockTarballs,
  readCached,
} from '../../../tools/registry/src/lock-tarballs.ts';
import { registryUpstream, tarballCacheDir } from '../../../tools/registry/src/registry-mode.ts';
import semver from '../../integration/fixtures/registry/semver-7.8.4.json' with { type: 'json' };
import { bootOwner, gotoHarness, sealedWorkbenchFixtureUrl } from '../fixtures.ts';

const upstream = registryUpstream({});

interface Locked {
  readonly version: string;
  readonly resolved: string;
  readonly integrity: string;
  readonly hasInstallScript?: true;
}

/** As the registry has them: key, body. */
async function registry(lock: string): Promise<Map<string, Buffer>> {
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
  const tarballs = collectLockTarballs([lock], upstream);
  await prefetchLockTarballs(tarballs, upstream, tarballCacheDir(process.env));
  const { packages } = JSON.parse(readFileSync(`${lock}/package-lock.json`, 'utf8'));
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

/**
 * Answers `/npm-registry` by name from that lock; `asked`: every key asked for, `down`: a key it does
 * not answer now.
 */
export async function routeLock(
  page: Page,
  lock: string,
  down: (key: string) => boolean = () => false,
) {
  const entries = await registry(lock);
  const asked: string[] = [];
  await page.context().route('**/npm-registry/**', (route) => {
    const { pathname } = new URL(route.request().url());
    const key = decodeURIComponent(pathname.slice(pathname.indexOf('/npm-registry') + 13));
    asked.push(key);
    if (down(key)) return route.abort();
    const body = entries.get(key);
    return body ? route.fulfill({ body }) : route.fulfill({ status: 404, json: {} });
  });
  return { asked };
}

/** The Playground's npm mode over that registry, `files` in the project. */
export async function openWithLock(
  page: Page,
  lock: string,
  workspaceId: string,
  files: Readonly<Record<string, string>>,
  down?: (key: string) => boolean,
) {
  const { asked } = await routeLock(page, lock, down);
  const image = buildNpmImage();
  await page.context().route('**/assets/npm.bin', (route) => route.fulfill({ body: image }));
  await gotoHarness(page);
  await bootOwner(page, {
    workspaceId,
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
    { url: sealedWorkbenchFixtureUrl, files },
  );
  return { asked };
}
