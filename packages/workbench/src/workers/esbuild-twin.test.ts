import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { computeIntegrity } from '@riftydev/npm-client';
import { createModuleLoader } from '@riftydev/runtime-js/loader';
import { MemoryFsSync } from '@riftydev/vfs/internal';
import { expect, it, vi } from 'vitest';
import { TWIN_CACHE_PREFIX } from './no-coi-project-fs.ts';
import { createTwinPreparation } from './no-coi-twin-preparation.ts';
import { invocationTwins, twinOptions } from './no-coi-twin-rules.ts';

const packageRoot = '/project/node_modules/esbuild';
const bin = `${packageRoot}/bin/esbuild`;
const archive = (version: string) =>
  new URL(
    `../../../../tests/integration/fixtures/registry/${version === '0.28.0' ? 'rollup-companions/packages/' : 'twin-wrappers/'}esbuild-${version}.tgz`,
    import.meta.url,
  ).pathname;
function fixture(version: string) {
  const fs = new MemoryFsSync();
  for (const path of ['package.json', 'install.js', 'bin/esbuild', 'lib/main.js']) {
    const bytes = execFileSync('tar', ['xzOf', archive(version), `package/${path}`]);
    fs.loadFixture({ [`${packageRoot}/${path}`]: bytes.toString() });
  }
  return fs;
}

it.each(['0.18.20', '0.19.10', '0.28.0', '0.28.2'])(
  'the esbuild@%s launcher asks for the exact twin before npm writes a lock',
  async (version) => {
    const fs = fixture(version);
    const prepare = createTwinPreparation(
      fs,
      fs,
      TWIN_CACHE_PREFIX,
      async () => undefined,
      () => undefined,
    );
    const ready = await prepare(packageRoot, bin, { name: 'esbuild', version });
    const loader = createModuleLoader(fs, {
      cwd: packageRoot,
      twinSubstitution: await invocationTwins(ready),
    });
    expect(() => loader.resolver.resolve(bin, { fromFile: '/', esm: false })).toThrow(
      `esbuild@${version}.delivery (esbuild-wasm@${version}: Error: no connected HTTP registry`,
    );
  },
);

it('preserves edited API entries, including a binary override left by upstream postinstall', async () => {
  const fs = fixture('0.28.2');
  const api = `${packageRoot}/lib/main.js`;
  const source = new TextDecoder().decode(fs.readFileBytesSync(api));
  for (const edit of [
    'module.exports = "local";',
    `var ESBUILD_BINARY_PATH = "/custom";\n${source}`,
    source.replaceAll('0.28.2', '@version'),
  ]) {
    fs.loadFixture({ [api]: edit });
    const loader = createModuleLoader(fs, {
      cwd: '/project',
      twinSubstitution: await invocationTwins({ catalogue: [], results: [] }),
    });
    const resolved = loader.resolver.resolve('esbuild', {
      fromFile: '/project/app.js',
      esm: false,
    });
    expect(resolved.id).toBe(api);
    expect(resolved.source).toBe(edit);
  }
});

it.each([false, true])(
  'retries a shared failed postinstall on the next launch (hidden lock %s)',
  async (publish) => {
    const version = '0.28.2';
    const fs = fixture(version);
    const bytes = new Uint8Array(
      readFileSync(
        new URL(
          '../../../../tests/integration/fixtures/registry/esbuild-upstream/esbuild-wasm-0.28.2.tgz',
          import.meta.url,
        ),
      ),
    );
    const name = 'esbuild-wasm';
    const origin = 'https://registry.test';
    const base = 'https://proxy.test/npm';
    const dist = { integrity: await computeIntegrity(bytes), tarball: `${origin}/esbuild.tgz` };
    const prepare = createTwinPreparation(
      fs,
      fs,
      TWIN_CACHE_PREFIX,
      async () => undefined,
      () => JSON.stringify({ origin, base }),
    );
    let online = false;
    let requests = 0;
    vi.stubGlobal('fetch', async (url: string) => {
      requests++;
      if (!online) return new Response(null, { status: 404 });
      if (url.endsWith('.tgz')) return new Response(bytes);
      return Response.json({ name, versions: { [version]: { name, version, dist } } });
    });
    try {
      const child = () => prepare(packageRoot, bin, { name: 'esbuild', version });
      const failed = await Promise.all([child(), child()]);
      for (const attempt of failed) expect(attempt.results[0]?.error).toContain('missing-twin');
      expect(requests).toBe(1);
      if (publish)
        fs.loadFixture({
          '/project/node_modules/.package-lock.json': JSON.stringify({
            packages: { 'node_modules/esbuild': { version } },
          }),
        });
      online = true;
      const ready = await prepare('/project', bin);
      const root = twinOptions(ready).ensureTwin(name, version);
      expect(fs.existsSync(`${root}/esbuild.wasm`)).toBe(true);
      expect(requests).toBe(3);
    } finally {
      vi.unstubAllGlobals();
    }
  },
);

it('keeps local entries executable even outside the catalogue range', async () => {
  const fs = fixture('0.28.2');
  const manifest = `${packageRoot}/package.json`;
  fs.loadFixture({
    [manifest]: new TextDecoder()
      .decode(fs.readFileBytesSync(manifest))
      .replaceAll('0.28.2', '0.29.0'),
    [bin]: 'module.exports = "local";',
  });
  const loader = createModuleLoader(fs, {
    cwd: '/project',
    twinSubstitution: await invocationTwins({ catalogue: [], results: [] }),
  });
  expect(loader.require(bin)).toBe('local');
});

it.each([false, true])('replaces the admitted installer main (twin hints %s)', async (hinted) => {
  const version = '0.28.2';
  const fs = fixture(version);
  const prepare = createTwinPreparation(
    fs,
    fs,
    TWIN_CACHE_PREFIX,
    async () => undefined,
    () => undefined,
  );
  const ready = hinted
    ? await prepare(packageRoot, bin, { name: 'esbuild', version })
    : { catalogue: [], results: [] };
  expect(ready.catalogue.length > 0).toBe(hinted);
  const hook = (await invocationTwins(ready))(fs);
  expect(hook.mainSource?.(`${packageRoot}/install.js`, packageRoot, () => undefined)).toContain(
    `expected esbuild-wasm@' + version + ' --version`,
  );
  expect(
    hook.mainSource?.(`${packageRoot}/lib/main.js`, packageRoot, () => undefined),
  ).toBeUndefined();
});
