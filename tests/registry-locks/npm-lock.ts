import { readFileSync } from 'node:fs';
import type { Page } from '@playwright/test';
import type { Lockfile } from '../../packages/npm-client/src/index.ts';

const TWINS = ['esbuild-wasm', 'lightningcss-wasm', '@rollup/wasm-node'];

/**
 * A committed lock as npm wrote it, before rifty's replay added what stands in for native packages:
 * the lock of a cloned project. The registry answers for those packages, and for
 * what only they ask for, alone.
 */
export async function routeNpmsOwnLock(page: Page, scenario: string): Promise<string> {
  const file = new URL(`./${scenario}/package-lock.json`, import.meta.url);
  const { rifty: _, ...lock } = JSON.parse(readFileSync(file, 'utf8')) as Lockfile;
  const packuments: Record<string, object> = {};
  /** Moves a package from the lock to the registry. */
  const move = (name: string) => {
    const path = `node_modules/${name}`;
    const entry = lock.packages[path];
    if (entry === undefined) return;
    delete lock.packages[path];
    const { version, resolved: tarball, integrity, ...fields } = entry;
    for (const mark of ['dev', 'optional']) Reflect.deleteProperty(fields, mark);
    const manifest = { name, version, ...fields, dist: { tarball, integrity } };
    packuments[name] = {
      name,
      'dist-tags': { latest: version },
      versions: { [version]: manifest },
    };
    // What only a twin asks for came with it.
    for (const dependency of Object.keys({ ...entry.dependencies, ...entry.optionalDependencies }))
      if (
        !Object.values(lock.packages).some(
          (other) => other.dependencies?.[dependency] ?? other.optionalDependencies?.[dependency],
        )
      )
        move(dependency);
  };
  for (const entry of Object.values(lock.packages))
    Reflect.deleteProperty(entry, 'riftyShadowRecipe');
  for (const twin of TWINS) move(twin);
  await page.context().route('**/npm-registry/**', (route) => {
    const { pathname } = new URL(route.request().url());
    const found = packuments[decodeURIComponent(pathname.replace(/^.*\/npm-registry\//, ''))];
    return found === undefined ? route.fallback() : route.fulfill({ json: found });
  });
  return `${JSON.stringify(lock, null, 2)}\n`;
}
