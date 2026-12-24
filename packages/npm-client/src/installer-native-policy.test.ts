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
    const m = /^fake:\/\/([^/]+)\/(.+)$/.exec(url);
    if (!m) throw new Error(`bad url ${url}`);
    const e = this.db.get(m[1] ?? '')?.get(m[2] ?? '');
    if (!e) throw new Error(`no tarball ${url}`);
    return e.tarball;
  }
}

async function entry(
  name: string,
  version: string,
  extra: Partial<VersionManifest> = {},
): Promise<Entry> {
  return {
    manifest: {
      name,
      version,
      dependencies: {},
      dist: { tarball: `fake://${name}/${version}` },
      ...extra,
    },
    tarball: await makePackageTarball(name, version),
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
      const { packages } = await install({ vfs, cwd: '/app', registry });
      expect(packages.map((pkg) => pkg.name)).not.toContain(name);
    }
  });

  it('refuses to drop an optional package installed at the name its override gives', async () => {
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
    await expect(run({ other: '1.0.0' })).rejects.toMatchObject({
      code: 'EINSTALLEDNOTFETCHED',
      path: 'node_modules/stand-in',
    });
  });

  it('drops the native package of a real npm lock with the entry, on a change of the tree', async () => {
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

  it('refuses to drop an optional package real npm installed by a dist-tag', async () => {
    const tagged = await entry('tagged', '1.0.0');
    const registry = new FakeRegistry(
      db([tagged, await entry('needs-it', '1.0.0', { dependencies: { tagged: '^1.0.0' } })]),
    );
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
            resolved: 'fake://tagged/1.0.0',
            integrity: await computeIntegrity(tagged.tarball),
            optional: true,
          },
        },
      }),
    );
    await expect(install({ vfs, cwd: '/app', registry })).rejects.toMatchObject({
      code: 'EINSTALLEDNOTFETCHED',
      path: 'node_modules/tagged',
    });
    // Another package brings the same one: nothing leaves the disk.
    await vfs.writeFile(
      '/app/package.json',
      JSON.stringify({
        name: 'root',
        dependencies: { 'needs-it': '1.0.0' },
        optionalDependencies: { tagged: 'beta' },
      }),
    );
    const { packages } = await install({ vfs, cwd: '/app', registry });
    expect(packages.map((pkg) => pkg.name)).toContain('tagged');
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

  it('does NOT reject a pure-JS package that pins only `os` (no `cpu`)', async () => {
    const registry = new FakeRegistry(db([await entry('os-only', '1.0.0', { os: ['darwin'] })]));
    const result = await install(
      'root',
      '1.0.0',
      { 'os-only': '1.0.0' },
      { vfs: new MemoryVfs(), cwd: '/app', registry },
    );
    expect(result.packages.map((p) => p.name)).toContain('os-only');
  });

  it('does NOT reject a `cpu: ["wasm"]` package', async () => {
    const registry = new FakeRegistry(db([await entry('wasm-pkg', '1.0.0', { cpu: ['wasm'] })]));
    const result = await install(
      'root',
      '1.0.0',
      { 'wasm-pkg': '1.0.0' },
      { vfs: new MemoryVfs(), cwd: '/app', registry },
    );
    expect(result.packages.map((p) => p.name)).toContain('wasm-pkg');
  });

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

  it('a baked override (bcrypt → bcryptjs) pre-empts the native check', async () => {
    // `bcrypt` is in bakedOverrides → bcryptjs; the native bcrypt is never even
    // fetched (the override redirects before the manifest read). bcryptjs is
    // pure-JS (no cpu) and installs cleanly.
    // The baked override pins `bcryptjs@3.0.3`: a current `bcrypt` range
    // (bcryptjs has no 5.x) still resolves the pinned target.
    const registry = new FakeRegistry(db([await entry('bcryptjs', '3.0.3')]));
    const result = await install(
      'root',
      '1.0.0',
      { bcrypt: '^5.1.1' },
      { vfs: new MemoryVfs(), cwd: '/app', registry },
    );
    // Installed at the requested name, as `npm:bcryptjs@3.0.3` would be: `require('bcrypt')` loads it.
    expect(result.lockfile.packages['node_modules/bcrypt']).toMatchObject({
      name: 'bcryptjs',
      version: '3.0.3',
      resolved: 'fake://bcryptjs/3.0.3',
    });
    expect(Object.keys(result.lockfile.packages)).toEqual(['', 'node_modules/bcrypt']);
  });
});
