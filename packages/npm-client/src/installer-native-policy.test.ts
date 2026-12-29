import { MemoryVfs } from '@riftydev/vfs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { makePackageTarball } from './_test-fixtures/tar-builder.ts';
import { install } from './installer.ts';
import { type Packument, RegistryClient, type VersionManifest } from './registry.ts';
import { computeIntegrity } from './tarball-cache.ts';
import { TARBALL_CACHE_ROOT } from './tarball-integrity.ts';

/**
 * Native-dependency install policy (ADR-0051). rifty can't run native compiled
 * binaries; the installer must fail loudly (`ENATIVEUNSUPPORTED`) on a required
 * native, skip-with-warning an optional native, and never reject a shadow-
 * substituted or pure-JS package.
 */
interface Entry {
  manifest: VersionManifest;
  tarball: Uint8Array;
}

class FakeRegistry extends RegistryClient {
  constructor(private readonly db: Map<string, Map<string, Entry>>) {
    super({ baseUrl: '/fake', fetch: async () => new Response('', { status: 599 }) });
  }
  override async getPackument(name: string): Promise<Packument> {
    const versions = this.db.get(name);
    if (!versions) throw new Error(`fake registry: no packument for ${name}`);
    const versionsMap: Record<string, VersionManifest> = {};
    for (const [v, e] of versions) versionsMap[v] = e.manifest;
    const sorted = [...versions.keys()].sort();
    return {
      name,
      'dist-tags': { latest: sorted[sorted.length - 1] ?? '0.0.0' },
      versions: versionsMap,
    };
  }
  override async getTarball(url: string): Promise<Uint8Array> {
    const m = /^https:\/\/fake\.test\/([^/]+)\/(.+)$/.exec(url);
    if (!m) throw new Error(`bad url ${url}`);
    const e = this.db.get(decodeURIComponent(m[1] ?? ''))?.get(m[2] ?? '');
    if (!e) throw new Error(`no tarball ${url}`);
    return e.tarball;
  }
}

async function entry(
  name: string,
  version: string,
  extra: Partial<VersionManifest> = {},
  files: Readonly<Record<string, string>> = {},
): Promise<Entry> {
  return {
    manifest: {
      name,
      version,
      dependencies: {},
      dist: { tarball: `https://fake.test/${encodeURIComponent(name)}/${version}` },
      ...extra,
    },
    tarball: await makePackageTarball(name, version, files),
  };
}

function db(entries: Entry[]): Map<string, Map<string, Entry>> {
  const d = new Map<string, Map<string, Entry>>();
  for (const e of entries) {
    if (!d.has(e.manifest.name)) d.set(e.manifest.name, new Map());
    d.get(e.manifest.name)?.set(e.manifest.version, e);
  }
  return d;
}

describe('install — native-dependency policy (ADR-0051)', () => {
  let warn: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  });
  afterEach(() => warn.mockRestore());

  it('throws ENATIVEUNSUPPORTED for a native top-level request', async () => {
    const registry = new FakeRegistry(
      db([await entry('opencode-ai', '1.0.0', { os: ['darwin', 'linux'], cpu: ['arm64', 'x64'] })]),
    );
    const err = await install(
      'root',
      '1.0.0',
      { 'opencode-ai': '1.0.0' },
      { vfs: new MemoryVfs(), cwd: '/app', registry },
    ).catch((e) => e);
    expect(err).toBeInstanceOf(Error);
    expect((err as { code?: string }).code).toBe('ENATIVEUNSUPPORTED');
    expect((err as { packageName?: string }).packageName).toBe('opencode-ai');
    expect((err as { platform?: { cpu?: string[] } }).platform?.cpu).toEqual(['arm64', 'x64']);
    expect((err as Error).message).toContain('docs/public/compat/incompatible-packages.md');
  });

  it('aborts on a REQUIRED transitive native dep', async () => {
    const registry = new FakeRegistry(
      db([
        await entry('app', '1.0.0', { dependencies: { 'native-req': '1.0.0' } }),
        await entry('native-req', '1.0.0', { cpu: ['arm64'] }),
      ]),
    );
    const err = await install(
      'root',
      '1.0.0',
      { app: '1.0.0' },
      { vfs: new MemoryVfs(), cwd: '/app', registry },
    ).catch((e) => e);
    expect((err as { code?: string }).code).toBe('ENATIVEUNSUPPORTED');
    expect((err as { packageName?: string }).packageName).toBe('native-req');
  });

  it('skips an OPTIONAL transitive native dep with a warning (install succeeds)', async () => {
    const registry = new FakeRegistry(
      db([
        await entry('app', '1.0.0', { optionalDependencies: { 'native-opt': '1.0.0' } }),
        await entry('native-opt', '1.0.0', { cpu: ['arm64'] }),
      ]),
    );
    const result = await install(
      'root',
      '1.0.0',
      { app: '1.0.0' },
      { vfs: new MemoryVfs(), cwd: '/app', registry },
    );
    const names = result.packages.map((p) => p.name);
    expect(names).toContain('app');
    expect(names).not.toContain('native-opt');
    // Expected native skip reads as a calm "skipped (expected)" line, NOT a
    // "could not be installed: ENATIVEUNSUPPORTED ..." wall-of-error (UX: a pack of
    // Rolldown platform bindings must not look like install failures).
    const msg = warn.mock.calls.map((c) => String(c[0])).join('\n');
    expect(msg).toMatch(/skipped optional native dependency native-opt@1\.0\.0 \(expected/);
    expect(msg).not.toContain('could not be installed');
    expect(msg).not.toContain('ENATIVEUNSUPPORTED');
  });

  it.each([
    ['native', { cpu: ['x64'] }],
    ['scripted', { scripts: { postinstall: 'node x.js' }, hasInstallScript: true }],
  ])('skips an optional %s package that real npm left in node_modules', async (name, extra) => {
    const registry = new FakeRegistry(
      db([
        await entry('app', '1.0.0', { optionalDependencies: { [name]: '1.0.0' } }),
        await entry(name, '1.0.0', extra),
      ]),
    );
    for (const dependencies of [
      { dependencies: { app: '1.0.0' } },
      { optionalDependencies: { [name]: '1.0.0' } },
    ]) {
      const vfs = new MemoryVfs();
      await vfs.mkdir(`/app/node_modules/${name}`, { recursive: true });
      await vfs.writeFile('/app/package.json', JSON.stringify({ name: 'root', ...dependencies }));
      await vfs.writeFile(
        `/app/node_modules/${name}/package.json`,
        JSON.stringify({ name, version: '1.0.0' }),
      );
      // The refusal is no failed fetch: a package that left the lock still goes.
      await vfs.mkdir('/app/node_modules/old');
      await vfs.writeFile('/app/node_modules/old/package.json', '{"name":"old"}');
      const old = {
        version: '1.0.0',
        resolved: 'https://fake.test/old/1.0.0',
        integrity: 'sha512-AA==',
      };
      await vfs.writeFile(
        '/app/package-lock.json',
        JSON.stringify({ lockfileVersion: 3, packages: { '': {}, 'node_modules/old': old } }),
      );
      const { packages } = await install({ vfs, cwd: '/app', registry });
      expect(packages.map((pkg) => pkg.name)).not.toContain(name);
      expect(await vfs.exists('/app/node_modules/old')).toBe(false);
    }
  });

  it('keeps an optional package installed at the name its override stands in for', async () => {
    const registry = new FakeRegistry(
      db([await entry('stand-in', '1.0.0'), await entry('other', '1.0.0')]),
    );
    const vfs = new MemoryVfs();
    await vfs.mkdir('/app', { recursive: true });
    const run = async (dependencies: object) => {
      const optionalDependencies = { wanted: '1.0.0' };
      await vfs.writeFile(
        '/app/package.json',
        JSON.stringify({ name: 'root', dependencies, optionalDependencies }),
      );
      return install({ vfs, cwd: '/app', registry, overrides: { wanted: 'stand-in' } });
    };
    await run({});
    await vfs.rm(TARBALL_CACHE_ROOT, { recursive: true });
    const getTarball = registry.getTarball.bind(registry);
    registry.getTarball = async (url) => {
      if (url.includes('stand-in')) throw new Error('404');
      return getTarball(url);
    };
    await run({ other: '1.0.0' });
    expect(JSON.parse(await vfs.readFileText('/app/node_modules/wanted/package.json')).name).toBe(
      'stand-in',
    );
  });

  it('takes a native package real npm installed off the disk, on a change of the tree', async () => {
    const native = await entry('native', '1.0.0', { cpu: ['x64'] });
    const registry = new FakeRegistry(db([native]));
    const vfs = new MemoryVfs();
    await vfs.mkdir('/app/node_modules/native', { recursive: true });
    await vfs.writeFile(
      '/app/package.json',
      JSON.stringify({ name: 'root', optionalDependencies: { native: '1.0.0' } }),
    );
    await vfs.writeFile(
      '/app/package-lock.json',
      JSON.stringify({
        name: 'root',
        lockfileVersion: 3,
        packages: {
          '': { name: 'root', optionalDependencies: { native: '^1.0.0' } },
          'node_modules/native': {
            version: '1.0.0',
            resolved: native.manifest.dist.tarball,
            integrity: await computeIntegrity(native.tarball),
            cpu: ['x64'],
            optional: true,
          },
        },
      }),
    );
    await vfs.writeFile(
      '/app/node_modules/native/package.json',
      JSON.stringify({ name: 'native', version: '1.0.0' }),
    );
    await install({ vfs, cwd: '/app', registry });
    expect(await vfs.exists('/app/node_modules/native')).toBe(false);
  });

  it('keeps an optional package real npm installed by a dist-tag', async () => {
    const tagged = await entry('tagged', '1.0.0');
    const registry = new FakeRegistry(db([tagged]));
    const getPackument = registry.getPackument.bind(registry);
    registry.getPackument = async (name) => ({
      ...(await getPackument(name)),
      'dist-tags': { latest: '1.0.0', beta: '1.0.0' },
    });
    const vfs = new MemoryVfs();
    await vfs.mkdir('/app/node_modules/tagged', { recursive: true });
    await vfs.writeFile(
      '/app/package.json',
      JSON.stringify({ name: 'root', optionalDependencies: { tagged: 'beta' } }),
    );
    await vfs.writeFile(
      '/app/node_modules/tagged/package.json',
      JSON.stringify({ name: 'tagged', version: '1.0.0' }),
    );
    await vfs.writeFile(
      '/app/package-lock.json',
      JSON.stringify({
        name: 'root',
        lockfileVersion: 3,
        packages: {
          '': { name: 'root', optionalDependencies: { tagged: '^1.0.0' } },
          'node_modules/tagged': {
            version: '1.0.0',
            resolved: tagged.manifest.dist.tarball,
            integrity: await computeIntegrity(tagged.tarball),
            optional: true,
          },
        },
      }),
    );
    await install({ vfs, cwd: '/app', registry });
    expect(await vfs.exists('/app/node_modules/tagged/package.json')).toBe(true);
  });

  it('goes on without an installed optional package that the lock leaves out', async () => {
    const registry = new FakeRegistry(
      db([
        await entry('app', '1.0.0', { optionalDependencies: { opt: '1.0.0' } }),
        await entry('opt', '1.0.0'),
        await entry('other', '1.0.0'),
      ]),
    );
    const vfs = new MemoryVfs();
    const options = { vfs, cwd: '/app', registry };
    await install('root', '1.0.0', { app: '1.0.0', other: '1.0.0' }, options);
    const lock = JSON.parse(await vfs.readFileText('/app/package-lock.json'));
    lock.packages['node_modules/opt'] = undefined;
    await vfs.writeFile('/app/package-lock.json', JSON.stringify(lock));
    await install('root', '1.0.0', { app: '1.0.0' }, { ...options, uninstall: ['other'] });
    expect(await vfs.exists('/app/node_modules/opt/package.json')).toBe(true);
    expect(await vfs.exists('/app/node_modules/other')).toBe(false);
  });

  it('a GENUINE optional failure (not native) still warns "could not be installed"', async () => {
    // `ghost-opt` is declared optional but absent from the registry → its fetch
    // throws a non-native error. That path keeps the louder wording (a real,
    // worth-surfacing failure), distinct from the expected native skip above.
    const registry = new FakeRegistry(
      db([await entry('app', '1.0.0', { optionalDependencies: { 'ghost-opt': '1.0.0' } })]),
    );
    const result = await install(
      'root',
      '1.0.0',
      { app: '1.0.0' },
      { vfs: new MemoryVfs(), cwd: '/app', registry },
    );
    expect(result.packages.map((p) => p.name)).not.toContain('ghost-opt');
    const msg = warn.mock.calls.map((c) => String(c[0])).join('\n');
    expect(msg).toMatch(/optional dependency ghost-opt@1\.0\.0 of app could not be installed/);
    expect(msg).not.toMatch(/skipped optional native/);
  });

  // npm 11.21.3 on Linux, rifty's `process.platform`: `npm error code EBADPLATFORM`.
  it.each([{ os: ['darwin'] }, { cpu: ['wasm'] }])(
    'refuses a required package for another platform, as npm does: %o',
    async (platform) => {
      const registry = new FakeRegistry(db([await entry('elsewhere', '1.0.0', platform)]));
      const vfs = new MemoryVfs();
      await expect(
        install('root', '1.0.0', { elsewhere: '1.0.0' }, { vfs, cwd: '/app', registry }),
      ).rejects.toMatchObject({ code: 'EBADPLATFORM' });
      expect(await vfs.exists('/app/node_modules')).toBe(false);
    },
  );

  it('does NOT reject a `cpu: ["wasm32"]` package', async () => {
    const registry = new FakeRegistry(
      db([await entry('wasm32-pkg', '1.0.0', { cpu: ['wasm32'] })]),
    );
    const result = await install(
      'root',
      '1.0.0',
      { 'wasm32-pkg': '1.0.0' },
      { vfs: new MemoryVfs(), cwd: '/app', registry },
    );
    expect(result.packages.map((p) => p.name)).toContain('wasm32-pkg');
  });

  it('bcrypt is installed as asked, its native binding replaced over bcryptjs', async () => {
    const registry = new FakeRegistry(
      db([
        await entry('bcrypt', '5.1.1', { hasInstallScript: true } as Partial<VersionManifest>),
        await entry('bcryptjs', '3.0.3'),
      ]),
    );
    const vfs = new MemoryVfs();
    const result = await install(
      'root',
      '1.0.0',
      { bcrypt: '^5.1.1' },
      { vfs, cwd: '/app', registry },
    );
    expect(
      Object.entries(result.lockfile.packages).map(([path, { version }]) => [path, version]),
    ).toEqual([
      ['', '1.0.0'],
      ['node_modules/bcrypt', '5.1.1'],
      ['node_modules/bcryptjs', '3.0.3'],
    ]);
    expect(await vfs.readFileText('/app/node_modules/bcrypt/bcrypt.js')).toContain(
      "require('bcryptjs')",
    );
  });

  describe('a package that comes and has native builds only', () => {
    const builds = (...names: string[]) => ({
      optionalDependencies: Object.fromEntries(names.map((name) => [name, '1.0.0'])),
    });
    const LINT = ['@lint/binding-linux-x64', '@lint/binding-darwin-arm64'];
    const published = () =>
      Promise.all([
        entry('lint', '1.0.0', builds(...LINT)),
        ...LINT.map((name) => entry(name, '1.0.0', { cpu: ['x64'] })),
        entry('user', '1.0.0', { dependencies: { lint: '1.0.0' } }),
        entry('polite', '1.0.0', builds('lint')),
        // A WebAssembly build beside the native ones, or a part in JS.
        entry('image', '1.0.0', builds('@image/linux-x64', '@image/darwin-x64', '@image/wasm32')),
        entry('@image/linux-x64', '1.0.0', { cpu: ['x64'] }),
        entry('@image/darwin-x64', '1.0.0', { cpu: ['x64'] }),
        entry('@image/wasm32', '1.0.0', { cpu: ['wasm32'] }),
        // Another's builds: they only speed it up, or are there for npm's own lock bug.
        entry('site', '1.0.0', builds(...LINT, 'site-linux-x64')),
        entry('site-linux-x64', '1.0.0', { cpu: ['x64'] }),
        // Falls back to a build it downloads.
        entry('next', '1.0.0', builds('@next/swc-linux-x64', '@next/swc-darwin-x64')),
        entry('@next/swc-linux-x64', '1.0.0', { cpu: ['x64'] }),
        entry('@next/swc-darwin-x64', '1.0.0', { cpu: ['x64'] }),
        // rifty has its own for them, or their files hold a WebAssembly build: `nx` 22.
        entry('@parcel/watcher', '2.6.0', builds('@parcel/watcher-linux', '@parcel/watcher-mac')),
        entry('@parcel/watcher-linux', '1.0.0', { cpu: ['x64'] }),
        entry('@parcel/watcher-mac', '1.0.0', { cpu: ['x64'] }),
        entry('nx', '1.0.0', builds('@nx/nx-linux', '@nx/nx-mac'), {
          'dist/native/nx.wasm32-wasi.wasm': '',
        }),
        entry('@nx/nx-linux', '1.0.0', { cpu: ['x64'] }),
        entry('@nx/nx-mac', '1.0.0', { cpu: ['x64'] }),
        entry('yuku', '1.0.0', builds('@yuku-toolchain/linux', '@yuku-toolchain/yuku-mac')),
        entry('@yuku-toolchain/linux', '1.0.0', { cpu: ['x64'] }),
        entry('@yuku-toolchain/yuku-mac', '1.0.0', { cpu: ['x64'] }),
        entry('typescript', '7.1.2', builds('@typescript/ts-linux', '@typescript/ts-darwin')),
        entry('@typescript/ts-linux', '1.0.0', { cpu: ['x64'] }),
        entry('@typescript/ts-darwin', '1.0.0', { cpu: ['x64'] }),
        // Its script downloads the app; nothing in the manifest says so.
        entry('cypress', '16.7.0'),
        entry('better-sqlite3', '13.2.0'),
        // Its command alone is native.
        entry('chromadb', '3.5.0', builds('chromadb-js-linux', 'chromadb-js-mac')),
        entry('chromadb-js-linux', '1.0.0', { cpu: ['x64'] }),
        entry('chromadb-js-mac', '1.0.0', { cpu: ['x64'] }),
        // Under another name they load through their twin.
        entry('lightningcss', '1.32.0', builds('lightningcss-linux', 'lightningcss-mac')),
        entry('lightningcss', '1.20.0', builds('lightningcss-linux', 'lightningcss-mac')),
        entry('lightningcss-linux', '1.0.0', { cpu: ['x64'] }),
        entry('lightningcss-mac', '1.0.0', { cpu: ['x64'] }),
        entry('sharp', '1.0.0', builds('@img/sharp-wasm32')),
        entry('@img/sharp-wasm32', '1.0.0', { cpu: ['wasm32'] }),
        entry('framework', '1.0.0', builds('sharp')),
        // macOS only, any processor.
        entry('watch', '1.0.0', builds('watch-events', 'watch-more')),
        entry('watch-events', '1.0.0', { os: ['darwin'] }),
        entry('watch-more', '1.0.0', { os: ['darwin'] }),
      ]);
    const warned = async (
      dependencies: Record<string, string>,
      optional = {},
      runtimeTier: 'coi' | 'no-coi' = 'coi',
    ) => {
      const vfs = new MemoryVfs();
      await vfs.mkdir('/app', { recursive: true });
      const manifest = { name: 'root', version: '1.0.0', dependencies };
      await vfs.writeFile(
        '/app/package.json',
        JSON.stringify({ ...manifest, optionalDependencies: optional }),
      );
      const said: string[] = [];
      const registry = new FakeRegistry(db(await published()));
      const onWarning = (line: string) => said.push(line);
      await install({ vfs, cwd: '/app', registry, runtimeTier, onWarning });
      return said;
    };
    const LINE = 'lint@1.0.0 has only native builds and will not run here';

    it.each([['lint'], ['user']])('is told of once, asked for as %s', async (name) => {
      expect(await warned({ [name]: '1.0.0' })).toEqual([LINE]);
    });

    it('is cypress too, its app is native', async () => {
      const said = 'cypress@16.7.0 has only native builds and will not run here';
      expect(await warned({ cypress: '16.7.0' })).toEqual([said]);
      expect(await warned({}, { cypress: '16.7.0' })).toEqual([]);
    });

    it.each([
      ['coi', '; node:sqlite does'],
      ['no-coi', ''],
    ] as const)('is better-sqlite3 too, %s: %o', async (tier, instead) => {
      const said = `better-sqlite3@13.2.0 has only native builds and will not run here${instead}`;
      expect(await warned({ 'better-sqlite3': '13.2.0' }, {}, tier)).toEqual([said]);
    });

    it('nor is sharp on a page without isolation, where nothing requires it', async () => {
      expect(await warned({ sharp: '1.0.0' }, {}, 'no-coi')).toHaveLength(1);
      expect(await warned({ framework: '1.0.0' }, {}, 'no-coi')).toEqual([]);
    });

    it('is not told of where nothing requires it', async () => {
      expect(await warned({ polite: '1.0.0' }, { lint: '1.0.0' })).toEqual([]);
    });

    it.each([['image'], ['site'], ['next'], ['watch'], ['nx'], ['yuku']])(
      'is not what %s is, and nothing is told',
      async (name) => {
        expect(await warned({ [name]: '1.0.0' })).toEqual([]);
      },
    );

    it('is not one that runs here all the same', async () => {
      expect(await warned({ typescript: '7.1.2', '@parcel/watcher': '2.6.0' })).toEqual([]);
      expect(await warned({ chromadb: '3.5.0' })).toEqual([]);
      expect(await warned({ paint: 'npm:lightningcss@1.32.0' })).toEqual([]);
      // Older than any twin: installed as npm does, refused where it loads.
      expect(await warned({ paint: 'npm:lightningcss@1.20.0' })).toEqual([]);
    });
  });
});
