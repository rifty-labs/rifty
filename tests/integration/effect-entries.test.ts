import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { build } from 'esbuild';
import { describe, expect, it } from 'vitest';

/**
 * An entry a host imports bare, for its effect (a worker's or a service worker's script, a builtin
 * registration), is in its package's `sideEffects` from workspace sources as from packed `dist`:
 * else esbuild and Vite drop `import '<entry>'` and emit an empty file (#1740). The entries are the
 * `dist` files a package already declares, but a root; each one's source must be kept by a bundler
 * from the workspace, through the package's own specifier.
 */
interface Manifest {
  name: string;
  sideEffects?: boolean | string[];
  exports?: Record<string, string>;
  publishConfig?: { exports?: Record<string, string | { import?: string }> };
}

const DIRS = ['packages', 'tools'].flatMap((top) =>
  readdirSync(top, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => `${top}/${entry.name}`),
);

const ENTRIES = DIRS.flatMap((dir) => {
  let manifest: Manifest;
  try {
    manifest = JSON.parse(readFileSync(resolve(dir, 'package.json'), 'utf8')) as Manifest;
  } catch {
    return [];
  }
  const effects = Array.isArray(manifest.sideEffects) ? manifest.sideEffects : [];
  return Object.entries(manifest.publishConfig?.exports ?? {}).flatMap(([key, value]) => {
    const target = typeof value === 'string' ? value : value.import;
    const source = manifest.exports?.[key];
    // A root is imported for its names; runtime-js's registers builtins in the modules it re-exports.
    if (key === '.' || target === undefined || source === undefined || !effects.includes(target))
      return [];
    return [
      {
        dir,
        specifier: `${manifest.name}${key.slice(1)}`,
        source: `${dir}/${source.slice(2)}`,
        listed: effects.includes(source),
      },
    ];
  });
});

it('the packages declare entries imported for their effect', () => {
  expect(ENTRIES.map(({ specifier }) => specifier)).toContain('@riftydev/service-worker/sw');
});

describe.each(ENTRIES)('$specifier', ({ dir, specifier, source, listed }) => {
  it('is in its package’s sideEffects from sources too', () => {
    expect(listed, `${source} is not in ${dir}/package.json sideEffects`).toBe(true);
  });

  it('a bare import of it keeps its source (esbuild, from the workspace)', async () => {
    const { metafile } = await build({
      stdin: { contents: `import '${specifier}';`, resolveDir: resolve(dir) },
      bundle: true,
      format: 'esm',
      platform: 'browser',
      target: 'es2022',
      minify: true,
      outdir: '/tmp/rifty-effect-entries',
      write: false,
      metafile: true,
      logLevel: 'silent',
      // Node-only branches of a worker entry's graph are not what this reads.
      external: ['node:*'],
    });
    const kept = Object.values(metafile.outputs).reduce(
      (sum, output) => sum + (output.inputs[source]?.bytesInOutput ?? 0),
      0,
    );
    expect(kept, `import '${specifier}' emits nothing of ${source}`).toBeGreaterThan(0);
  }, 120_000);
});
