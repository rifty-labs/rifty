import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { bundleSandbox, runtimeFiles } from './no-coi-build-bundle.mjs';
import { startBenchServer } from './no-coi-build-server.mjs';

const root = mkdtempSync(join(tmpdir(), 'rifty-no-coi-build-root-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const dist = join(root, 'packages/runtime-js/dist');
mkdirSync(dist, { recursive: true });
writeFileSync(join(dist, 'zlib.wasm'), Buffer.from([0, 97, 115, 109, 1, 0, 0, 0]));
writeFileSync(join(dist, 'node-crypto.wasm'), Buffer.from([0, 97, 115, 109]));
writeFileSync(join(dist, 'index.js'), 'export {};');

/** The entries `consumer/` imports, built to nothing of note: the row reads the map, not the bundles. */
for (const [dir, entry, source] of [
  ['packages/rifty', '.', 'export async function createSandbox() {}'],
  ['packages/service-worker', './sw', ''],
  ['packages/workbench', './no-coi-toolchain-worker', ''],
]) {
  mkdirSync(join(root, dir, 'dist'), { recursive: true });
  writeFileSync(join(root, dir, 'dist/entry.js'), source);
  const manifest = { publishConfig: { exports: { [entry]: './dist/entry.js' } } };
  writeFileSync(join(root, dir, 'package.json'), JSON.stringify(manifest));
}

describe('runtime files beside the Worker (packages/rifty/README.md, another bundler)', () => {
  it('places every .wasm of runtime-js/dist under /worker/, and nothing else', () => {
    const files = runtimeFiles(root);
    expect([...files.keys()].sort()).toEqual(['/worker/node-crypto.wasm', '/worker/zlib.wasm']);
    const zlib = files.get('/worker/zlib.wasm');
    expect(zlib).toMatchObject({ type: 'application/wasm', runner: false });
    expect(zlib?.groups()).toEqual({ 'file:zlib.wasm': 8 });
  });

  it('are in the sandbox beside the bundles', async () => {
    const files = await bundleSandbox(root);
    expect([...files.keys()].sort()).toEqual([
      '/page/page.js',
      '/sw.js',
      '/worker/node-crypto.wasm',
      '/worker/worker.js',
      '/worker/zlib.wasm',
    ]);
    expect(files.get('/worker/zlib.wasm')).toMatchObject({ type: 'application/wasm' });
  });

  it('refuses a tree whose runtime is not built', () => {
    expect(() => runtimeFiles(join(root, 'none'))).toThrow('is not built');
  });

  it('serves one as WebAssembly, revalidated, and logs it as rifty’s', async () => {
    const server = await startBenchServer({
      files: runtimeFiles(root),
      upstream: 'http://127.0.0.1:9/',
      cacheDir: join(root, 'cache'),
      network: 'localhost',
    });
    try {
      const url = `${server.origin}/worker/zlib.wasm`;
      const response = await fetch(url);
      expect(response.status).toBe(200);
      expect(response.headers.get('content-type')).toBe('application/wasm');
      expect(response.headers.get('cache-control')).toBe('no-cache');
      expect(new Uint8Array(await response.arrayBuffer())).toEqual(
        new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0]),
      );
      const etag = response.headers.get('etag') ?? '';
      expect((await fetch(url, { headers: { 'if-none-match': etag } })).status).toBe(304);
      expect(server.log.map(({ kind, path }) => [kind, path])).toEqual([
        ['rifty', '/worker/zlib.wasm'],
      ]);
      expect(server.failures).toEqual([]);
    } finally {
      await server.close();
    }
  });
});
