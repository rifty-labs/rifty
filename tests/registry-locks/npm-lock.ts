import { readFileSync } from 'node:fs';
import type { Page } from '@playwright/test';
import type { Lockfile } from '../../packages/npm-client/src/index.ts';

const TWINS = ['esbuild-wasm', 'lightningcss-wasm', '@rollup/wasm-node'];

/**
 * A committed lock as npm wrote it, before rifty's replay added what stands in for native packages:
 * the lock of a cloned project. The registry answers for those packages alone.
 */
export async function routeNpmsOwnLock(page: Page, scenario: string): Promise<string> {
  const file = new URL(`./${scenario}/package-lock.json`, import.meta.url);
  const { rifty: _, ...lock } = JSON.parse(readFileSync(file, 'utf8')) as Lockfile;
  const packuments: Record<string, object> = {};
  for (const [path, entry] of Object.entries(lock.packages)) {
    Reflect.deleteProperty(entry, 'riftyShadowRecipe');
    const name = TWINS.find((twin) => path === `node_modules/${twin}`);
    if (name === undefined) continue;
    const {
      version,
      resolved: tarball,
      integrity,
      dev: __,
      ...fields
    } = entry as typeof entry & {
      readonly dev?: true;
    };
    const manifest = { name, version, ...fields, dist: { tarball, integrity } };
    packuments[name] = {
      name,
      'dist-tags': { latest: version },
      versions: { [version]: manifest },
    };
    delete lock.packages[path];
  }
  await page.context().route('**/npm-registry/**', (route) => {
    const { pathname } = new URL(route.request().url());
    const found = packuments[decodeURIComponent(pathname.replace(/^.*\/npm-registry\//, ''))];
    return found === undefined ? route.fallback() : route.fulfill({ json: found });
  });
  return `${JSON.stringify(lock, null, 2)}\n`;
}
