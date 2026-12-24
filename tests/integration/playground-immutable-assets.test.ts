import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Plugin, Rollup } from 'vite';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { immutableAssetsPlugin } from '../../apps/playground/build/immutable-assets-plugin.ts';

const RULE = /^\/(\S+)\n {2}Cache-Control: public, max-age=31536000, immutable$/gmu;
const HEADERS = '/*\n  Cross-Origin-Opener-Policy: same-origin\n';

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'immutable-assets-'));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

/** Builds a page of `version`; what the browser may keep for a year, and what else `assets/` holds. */
async function deploy(version: string, output: Rollup.OutputOptions = {}) {
  const outDir = join(root, version);
  mkdirSync(join(root, 'public'), { recursive: true });
  writeFileSync(join(root, 'public/_headers'), HEADERS);
  writeFileSync(join(root, 'public/sw.js'), version);
  writeFileSync(join(root, 'index.html'), '<script type="module" src="./main.js"></script>');
  writeFileSync(
    join(root, 'main.js'),
    `import './style.css'; import('./lazy.js'); console.log(new URL('./data.bin', import.meta.url).href); new Worker(new URL('./editor.worker.js', import.meta.url), { type: 'module' })`,
  );
  writeFileSync(join(root, 'lazy.js'), `console.log('lazy ${version}')`);
  writeFileSync(join(root, 'editor.worker.js'), `postMessage('${version}')`);
  writeFileSync(join(root, 'style.css'), `body { content: '${version}' }`);
  writeFileSync(join(root, 'data.bin'), version);
  const worker = `assets/kernel-worker-${version}HASH.js`;
  // As the worker graph: its own hashed name, and siblings of a fixed one, `readline` as long as a hash.
  const fixed = ['assets/zlib.wasm', 'assets/node-readline.js', 'assets/node-comparisons.js'];
  const named = ['image.bin', 'image-readline.bin'];
  const workers: Plugin = {
    name: 'workers',
    generateBundle() {
      for (const fileName of [worker, ...fixed])
        this.emitFile({ type: 'asset', fileName, source: version });
      // A name beside a fixed file name: Rollup lists it like one it named itself.
      for (const name of named)
        this.emitFile({ type: 'asset', name, fileName: `assets/${name}`, source: version });
    },
  };
  const { build } = (await import(
    pathToFileURL(
      createRequire(new URL('../../apps/playground/package.json', import.meta.url)).resolve('vite'),
    ).href
  )) as typeof import('vite');
  await build({
    root,
    configFile: false,
    logLevel: 'silent',
    build: { outDir, assetsInlineLimit: 0, sourcemap: true, rollupOptions: { output } },
    plugins: [workers, immutableAssetsPlugin(new Set([worker]))],
  });
  const headers = readFileSync(join(outDir, '_headers'), 'utf8');
  const kept = [...headers.matchAll(RULE)].map(([, name]) => name as string);
  const files = readdirSync(join(outDir, 'assets')).map((name) => `assets/${name}`);
  return {
    headers,
    kept,
    revalidated: files.filter((name) => !kept.includes(name) && !name.endsWith('.map')).sort(),
    read: (name: string) => readFileSync(join(outDir, name), 'utf8'),
    fixed: [...fixed, ...named.map((name) => `assets/${name}`)].sort(),
  };
}

it('every hashed file of assets/ is immutable by its exact name, no other file is', async () => {
  const first = await deploy('one');
  expect(first.headers.startsWith(HEADERS)).toBe(true);
  expect(first.kept.map((name) => name.replace(/-[\w-]{7,8}\./u, '-HASH.')).sort()).toEqual([
    'assets/data-HASH.bin',
    'assets/editor.worker-HASH.js',
    'assets/index-HASH.css',
    'assets/index-HASH.js',
    'assets/kernel-worker-HASH.js',
    'assets/lazy-HASH.js',
  ]);
  expect(first.revalidated).toEqual(first.fixed);

  // What the rule promises: a kept name never holds other bytes after the next deploy.
  const second = await deploy('two');
  expect(second.kept.filter((name) => first.kept.includes(name))).toEqual([]);
  expect(second.revalidated).toEqual(first.revalidated);
});

it('a file whose configured name has no hash is not immutable', async () => {
  const { kept } = await deploy('one', {
    assetFileNames: 'assets/[name][extname]',
    chunkFileNames: 'assets/[name].js',
    entryFileNames: 'assets/[name].js',
  });
  // Vite's worker build has names of its own; the worker graph states its hash.
  expect(kept.map((name) => name.replace(/-[\w-]{7,8}\./u, '-HASH.')).sort()).toEqual([
    'assets/editor.worker-HASH.js',
    'assets/kernel-worker-HASH.js',
  ]);
});
