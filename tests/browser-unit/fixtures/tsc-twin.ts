import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import type { Page } from '@playwright/test';
import { archive as createVite } from './npm-create-vite/scenario.ts';
import { npmRecordings } from './npm-express/scenario.ts';

const locks = new URL('../../registry-locks/', import.meta.url);
export const scenarioFile = (scenario: string, file: string) =>
  readFileSync(new URL(`${scenario}/${file}`, locks), 'utf8');

const TWIN = '@typescript/typescript-wasip1-wasm';

/**
 * TypeScript 7's twin is in no project's lock: its packument is `bu-tsc-wasip1`'s lock entry, its
 * tarball the lane route's. Returns the twin requests made.
 */
export async function routeTscTwin(page: Page): Promise<string[]> {
  const { version, resolved, integrity } = JSON.parse(
    scenarioFile('bu-tsc-wasip1', 'package-lock.json'),
  ).packages[`node_modules/${TWIN}`];
  const requests: string[] = [];
  await page.context().route('**/npm-registry/**', (route) => {
    const path = decodeURIComponent(new URL(route.request().url()).pathname);
    if (path.includes(TWIN)) requests.push(path.slice(path.indexOf(TWIN) + TWIN.length));
    if (!path.endsWith(TWIN)) return route.fallback();
    const manifest = { name: TWIN, version, dist: { tarball: resolved, integrity } };
    return route.fulfill({
      json: { name: TWIN, 'dist-tags': { latest: version }, versions: { [version]: manifest } },
    });
  });
  return requests;
}

/** The files `npm create vite` writes for `react-ts` (the recorded release's own) but the PNG and package.json. */
export function reactTsTemplate(): Record<string, string> {
  const input = [...npmRecordings(createVite)].find(([key]) => key.endsWith('.tgz'))?.[1];
  const root = 'package/template-react-ts/';
  const read = (args: string[]) => execFileSync('tar', args, { input, encoding: 'utf8' });
  return Object.fromEntries(
    read(['tz'])
      .split('\n')
      .filter((path) => path.startsWith(root) && /\.(?:tsx?|css|svg|html|json)$/.test(path))
      .filter((path) => !/\/(?:package|_oxlintrc)\.json$/.test(path))
      .map((path) => [path.slice(root.length), read(['xzO', path])]),
  );
}
