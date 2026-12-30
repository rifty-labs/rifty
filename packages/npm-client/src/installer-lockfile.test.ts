import { readFileSync } from 'node:fs';
import { NotImplementedError } from '@riftydev/io';
import { MemoryVfs, joinPath } from '@riftydev/vfs';
import { describe, expect, it, vi } from 'vitest';
import { makePackageTarball } from './_test-fixtures/tar-builder.ts';
import { readExistingLockfile } from './installer-lockfile-reader.ts';
import { install } from './installer.ts';
import type { Packument, VersionManifest } from './registry.ts';
import { RegistryClient } from './registry.ts';

interface FakeRegistryEntry {
  manifest: VersionManifest;
  tarball: Uint8Array;
}

class CountingFakeRegistry extends RegistryClient {
  readonly db: Map<string, Map<string, FakeRegistryEntry>>;
  readonly calls = { packument: [] as string[], tarball: [] as string[] };

  constructor(db: Map<string, Map<string, FakeRegistryEntry>>) {
    super({ baseUrl: '/fake', fetch: async () => new Response('', { status: 599 }) });
    this.db = db;
  }
  override async getPackument(name: string): Promise<Packument> {
    this.calls.packument.push(name);
    const versions = this.db.get(name);
    if (!versions) throw new Error(`fake registry: no packument for ${name}`);
    const versionsMap: Record<string, VersionManifest> = {};
    for (const [v, entry] of versions) versionsMap[v] = entry.manifest;
    const sorted = [...versions.keys()].sort();
    const latest = sorted[sorted.length - 1] ?? '0.0.0';
    return { name, 'dist-tags': { latest }, versions: versionsMap };
  }
  override async getTarball(tarballUrl: string): Promise<Uint8Array> {
    this.calls.tarball.push(tarballUrl);
    const match = /^https:\/\/fake\.test\/([^/]+)\/(.+)$/.exec(tarballUrl);
    if (!match) throw new Error(`fake registry: bad tarball url ${tarballUrl}`);
    const [, name, version] = match;
    const entry = this.db.get(name ?? '')?.get(version ?? '');
    if (!entry) throw new Error(`fake registry: no tarball for ${tarballUrl}`);
    return entry.tarball;
  }
}

async function makeEntry(
  name: string,
  version: string,
  dependencies: Record<string, string> = {},
  extra: Partial<VersionManifest> = {},
): Promise<FakeRegistryEntry> {
  return {
    manifest: {
      name,
      version,
      dependencies,
      dist: { tarball: `https://fake.test/${name}/${version}` },
      ...extra,
    },
    tarball: await makePackageTarball(name, version),
  };
}

// Native Node/npm probe in PR323 restores ADR-0023's unparseable-lock resolve policy.
describe('install — syntactically corrupt lockfile', () => {
  it('resolves afresh and replaces the invalid JSON only after successful installation', async () => {
    const vfs = new MemoryVfs();
    await vfs.mkdir('/proj', { recursive: true });
    await vfs.writeFile('/proj/package-lock.json', '{not valid json');
    const registry = new RegistryClient({
      baseUrl: '/never',
      fetch: async () => new Response('', { status: 599 }),
    });
    await install('root', '1.0.0', {}, { vfs, cwd: '/proj', registry });
    expect(JSON.parse(await vfs.readFileText('/proj/package-lock.json'))).toMatchObject({
      name: 'root',
      lockfileVersion: 3,
    });
  });

  it('preserves invalid lock bytes when real resolution fails', async () => {
    const vfs = new MemoryVfs();
    await vfs.mkdir('/proj', { recursive: true });
    await vfs.writeFile('/proj/package-lock.json', 'not JSON');
    const registry = new RegistryClient({
      baseUrl: 'https://registry.test',
      maxRetries: 0,
      fetch: async () => {
        throw new Error('registry offline');
      },
    });
    await expect(
      install('root', '1.0.0', { ms: '2.0.0' }, { vfs, cwd: '/proj', registry }),
    ).rejects.toThrow();
    expect(await vfs.readFileText('/proj/package-lock.json')).toBe('not JSON');
  });

  it('retains filesystem read errors rather than treating them as JSON syntax failures', async () => {
    const vfs = new MemoryVfs();
    await vfs.mkdir('/proj/package-lock.json', { recursive: true });
    await expect(readExistingLockfile(vfs, '/proj')).rejects.toThrow(/EISDIR/);
  });
});

/**
 * lockfileVersion 1 (npm 5/6) uses a different shape than v3 (npm 7+).
 * Previously the reader silently returned `null` for it, which
 * caused `install` to do a full fresh resolve and overwrite the user's
 * lockfile with a v3. That's data loss disguised as caching. The reader now
 * throws `NotImplementedError('npm-client.lockfile.v1')` so the caller
 * sees the gap. Version 2: `tests/integration/npm-lock-v2.parity.test.ts`.
 */
describe('readExistingLockfile — legacy lockfileVersion', () => {
  it('throws NotImplementedError for lockfileVersion 1', async () => {
    const vfs = new MemoryVfs();
    await vfs.mkdir('/proj', { recursive: true });
    await vfs.writeFile(
      joinPath('/proj', 'package-lock.json'),
      JSON.stringify({ name: 'root', version: '1.0.0', lockfileVersion: 1, dependencies: {} }),
    );

    let caught: unknown;
    try {
      await readExistingLockfile(vfs, '/proj');
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(NotImplementedError);
    const err = caught as NotImplementedError;
    expect(err.feature).toBe('npm-client.lockfile.v1');
  });

  it('reads lockfileVersion 2 without the section for older npms', async () => {
    const vfs = new MemoryVfs();
    await vfs.mkdir('/proj', { recursive: true });
    const lock = {
      ...{ name: 'root', version: '1.0.0', lockfileVersion: 2, requires: true },
      packages: { '': {} },
    };
    await vfs.writeFile(
      joinPath('/proj', 'package-lock.json'),
      JSON.stringify({ ...lock, dependencies: {} }),
    );
    expect(await readExistingLockfile(vfs, '/proj')).toEqual(lock);
  });

  it('propagates NotImplementedError through install()', async () => {
    const vfs = new MemoryVfs();
    await vfs.mkdir('/proj', { recursive: true });
    await vfs.writeFile(
      joinPath('/proj', 'package-lock.json'),
      JSON.stringify({ name: 'root', version: '1.0.0', lockfileVersion: 1, dependencies: {} }),
    );

    // Registry never gets hit; we should fail at the reader step.
    const registry = new RegistryClient({
      baseUrl: '/never',
      fetch: async () => new Response('', { status: 599 }),
    });

    let caught: unknown;
    try {
      await install('root', '1.0.0', {}, { vfs, cwd: '/proj', registry });
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(NotImplementedError);
    expect((caught as NotImplementedError).feature).toBe('npm-client.lockfile.v1');
  });
});

const readName = async (vfs: MemoryVfs, path: string): Promise<unknown> =>
  JSON.parse(await vfs.readFileText(`${path}/package.json`)).name;

describe('install — lockfile fast path re-applies overrides', () => {
  it('asks for what a new override puts in the place of a locked package', async () => {
    const db = new Map<string, Map<string, FakeRegistryEntry>>();
    db.set('foo', new Map([['1.0.0', await makeEntry('foo', '1.0.0')]]));
    db.set('bar', new Map([['2.0.0', await makeEntry('bar', '2.0.0')]]));
    const vfs = new MemoryVfs();
    await vfs.mkdir('/proj', { recursive: true });
    const seedRegistry = new CountingFakeRegistry(db);
    await install('root', '1.0.0', { foo: '1.0.0' }, { vfs, cwd: '/proj', registry: seedRegistry });

    const registry = new CountingFakeRegistry(db);
    const result = await install(
      'root',
      '1.0.0',
      { foo: '1.0.0' },
      { vfs, cwd: '/proj', registry, overrides: { foo: 'bar@2.0.0' } },
    );

    expect(registry.calls).toEqual({
      packument: ['bar'],
      tarball: ['https://fake.test/bar/2.0.0'],
    });
    expect(result.packages).toMatchObject([{ name: 'foo', registryName: 'bar' }]);
    expect(await readName(vfs, '/proj/node_modules/foo')).toBe('bar');
  });

  it('replays an override-redirected top-level dependency from lockfile on the second install', async () => {
    const db = new Map<string, Map<string, FakeRegistryEntry>>();
    db.set('bar', new Map([['1.0.0', await makeEntry('bar', '1.0.0')]]));

    const vfs = new MemoryVfs();
    await vfs.mkdir('/proj', { recursive: true });
    const firstRegistry = new CountingFakeRegistry(db);
    const overrides = { foo: 'bar@1.0.0' };

    const first = await install(
      'root',
      '1.0.0',
      { foo: '1.0.0' },
      { vfs, cwd: '/proj', registry: firstRegistry, overrides },
    );
    expect(first.packages).toMatchObject([{ name: 'foo', registryName: 'bar' }]);
    expect(await readName(vfs, '/proj/node_modules/foo')).toBe('bar');

    const secondRegistry = new CountingFakeRegistry(db);
    const second = await install(
      'root',
      '1.0.0',
      { foo: '1.0.0' },
      { vfs, cwd: '/proj', registry: secondRegistry, overrides },
    );

    expect(second.packages).toMatchObject([{ name: 'foo', registryName: 'bar' }]);
    expect(secondRegistry.calls.packument).toEqual([]);
    expect(secondRegistry.calls.tarball).toEqual([]);
  });

  it('replays an unchanged parent-scoped override without consulting metadata', async () => {
    const db = new Map<string, Map<string, FakeRegistryEntry>>();
    db.set('parent', new Map([['1.0.0', await makeEntry('parent', '1.0.0', { child: '1.0.0' })]]));
    db.set('bar', new Map([['1.0.0', await makeEntry('bar', '1.0.0')]]));

    const vfs = new MemoryVfs();
    await vfs.mkdir('/proj', { recursive: true });
    const overrides = { 'parent>child': 'bar@1.0.0' };
    await install(
      'root',
      '1.0.0',
      { parent: '1.0.0' },
      { vfs, cwd: '/proj', registry: new CountingFakeRegistry(db), overrides },
    );
    expect(await readName(vfs, '/proj/node_modules/child')).toBe('bar');

    const registry = new CountingFakeRegistry(db);
    const result = await install(
      'root',
      '1.0.0',
      { parent: '1.0.0' },
      { vfs, cwd: '/proj', registry, overrides },
    );

    expect(result.packages.map((p) => p.name).sort()).toEqual(['child', 'parent']);
    expect(registry.calls).toEqual({ packument: [], tarball: [] });
  });

  it('falls through when an override changes the locked range to one the pin no longer satisfies', async () => {
    const db = new Map<string, Map<string, FakeRegistryEntry>>();
    db.set(
      'foo',
      new Map([
        ['1.0.0', await makeEntry('foo', '1.0.0')],
        ['2.0.0', await makeEntry('foo', '2.0.0')],
      ]),
    );

    // Seed with foo@1.0.0 locked.
    const seedRegistry = new CountingFakeRegistry(db);
    const vfs = new MemoryVfs();
    await vfs.mkdir('/proj', { recursive: true });
    await install(
      'root',
      '1.0.0',
      { foo: '^1.0.0' },
      { vfs, cwd: '/proj', registry: seedRegistry },
    );

    // Now ask for `foo: ^1.0.0` again — same range as last time — but layer
    // an override that pins foo to `2.0.0`. The lockfile's `foo@1.0.0` no
    // longer satisfies the override's effective range, so the fast path must
    // bail and live-resolve must run.
    const registry = new CountingFakeRegistry(db);
    const result = await install(
      'root',
      '1.0.0',
      { foo: '^1.0.0' },
      { vfs, cwd: '/proj', registry, overrides: { foo: 'foo@2.0.0' } },
    );

    expect(registry.calls.packument).toContain('foo');
    expect(result.packages.find((p) => p.name === 'foo')?.version).toBe('2.0.0');
  });

  it('still hits the fast path when no override touches the locked subgraph', async () => {
    const db = new Map<string, Map<string, FakeRegistryEntry>>();
    db.set('foo', new Map([['1.0.0', await makeEntry('foo', '1.0.0')]]));

    const seed = new CountingFakeRegistry(db);
    const vfs = new MemoryVfs();
    await vfs.mkdir('/proj', { recursive: true });
    await install('root', '1.0.0', { foo: '1.0.0' }, { vfs, cwd: '/proj', registry: seed });

    // Same install, override for an unrelated package. The fast path stays
    // engaged and no network calls happen.
    const registry = new CountingFakeRegistry(db);
    await install(
      'root',
      '1.0.0',
      { foo: '1.0.0' },
      { vfs, cwd: '/proj', registry, overrides: { 'unrelated-pkg': 'something-else' } },
    );
    expect(registry.calls.packument).toEqual([]);
    expect(registry.calls.tarball).toEqual([]);
  });
});

type LockPackages = Record<string, Record<string, unknown>>;

async function editLock(vfs: MemoryVfs, edit: (packages: LockPackages) => void): Promise<void> {
  const lock = JSON.parse(await vfs.readFileText('/proj/package-lock.json'));
  edit(lock.packages);
  await vfs.writeFile('/proj/package-lock.json', JSON.stringify(lock));
}

const OTHER_BYTES = `sha512-${'A'.repeat(86)}==`;

describe('install — partial lockfile reuse', () => {
  it('[fault: frozen-assumption] re-resolves only a transitive range-drifted lock entry', async () => {
    const db = new Map<string, Map<string, FakeRegistryEntry>>();
    db.set('parent', new Map([['1.0.0', await makeEntry('parent', '1.0.0', { child: '^1.0.0' })]]));
    db.set(
      'child',
      new Map([
        ['1.0.0', await makeEntry('child', '1.0.0')],
        ['2.0.0', await makeEntry('child', '2.0.0')],
      ]),
    );
    const vfs = new MemoryVfs();
    await vfs.mkdir('/proj', { recursive: true });
    await install(
      'root',
      '1.0.0',
      { parent: '1.0.0' },
      { vfs, cwd: '/proj', registry: new CountingFakeRegistry(db) },
    );
    const lockPath = joinPath('/proj', 'package-lock.json');
    const lockfile = JSON.parse(await vfs.readFileText(lockPath)) as {
      packages: Record<string, { dependencies?: Record<string, string>; version?: string }>;
    };
    const lockedParent = lockfile.packages['node_modules/parent'];
    if (!lockedParent?.dependencies) throw new Error('seed lockfile missing parent dependencies');
    lockedParent.dependencies.child = '^2.0.0';
    await vfs.writeFile(lockPath, JSON.stringify(lockfile));
    const eddyFetch = vi.fn(async () => {
      throw new Error('expected Eddy probe failure');
    });
    vi.stubGlobal('fetch', eddyFetch);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const registry = new CountingFakeRegistry(db);
      const result = await install(
        'root',
        '1.0.0',
        { parent: '1.0.0' },
        {
          vfs,
          cwd: '/proj',
          registry,
          resolverUrl: 'https://eddy.invalid/resolve',
        },
      );

      expect(eddyFetch).toHaveBeenCalledTimes(1);
      expect(result.source).toBe('standard');
      expect(result.provenance.eddyFallback?.reason).toMatch(/expected Eddy probe failure/);
      expect(result.provenance.resolution).toBe('metadata');
      expect(registry.calls).toEqual({
        packument: ['child'],
        tarball: ['https://fake.test/child/2.0.0'],
      });
      expect(result.lockfile.packages['node_modules/parent']?.version).toBe('1.0.0');
      expect(result.lockfile.packages['node_modules/child']?.version).toBe('2.0.0');
    } finally {
      warn.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  it('asks no resolver, which knows only package.json, for a tree installed with no lock', async () => {
    const db = new Map<string, Map<string, FakeRegistryEntry>>();
    db.set('foo', new Map([['1.0.0', await makeEntry('foo', '1.0.0')]]));
    const vfs = new MemoryVfs();
    await vfs.mkdir('/proj', { recursive: true });
    const eddyFetch = vi.fn(async () => {
      throw new Error('expected Eddy probe failure');
    });
    vi.stubGlobal('fetch', eddyFetch);
    try {
      const again = (options: object = {}) =>
        install(
          'root',
          '1.0.0',
          { foo: '^1.0.0' },
          {
            ...{ vfs, cwd: '/proj', registry: new CountingFakeRegistry(db), packageLock: false },
            ...options,
          },
        );
      await again();
      db.get('foo')!.set('1.1.0', await makeEntry('foo', '1.1.0'));
      const { lockfile } = await again({ resolverUrl: 'https://eddy.invalid/resolve' });
      expect(lockfile.packages['node_modules/foo']?.version).toBe('1.0.0');
      expect(eddyFetch).not.toHaveBeenCalled();
      expect(await vfs.exists('/proj/package-lock.json')).toBe(false);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  // An install without scripts writes npm's record only where it writes no lock.
  it.each([
    ['installed without a lock', { packageLock: false }],
    ['installed with one, which is not read now', {}],
  ] as const)('packageLock false: an uninstall takes all it leaves alone: %s', async (_, first) => {
    const db = new Map<string, Map<string, FakeRegistryEntry>>();
    db.set('foo', new Map([['1.0.0', await makeEntry('foo', '1.0.0', { bar: '1.0.0' })]]));
    db.set('bar', new Map([['1.0.0', await makeEntry('bar', '1.0.0')]]));
    const vfs = new MemoryVfs();
    await vfs.mkdir('/proj', { recursive: true });
    const options = { vfs, cwd: '/proj', registry: new CountingFakeRegistry(db) };
    await install('root', '1.0.0', { foo: '1.0.0' }, { ...options, ...first });
    const lock = await vfs.readFileText('/proj/package-lock.json').catch(() => null);
    await install('root', '1.0.0', {}, { ...options, packageLock: false, uninstall: ['foo'] });
    expect(await vfs.exists('/proj/node_modules/foo')).toBe(false);
    expect(await vfs.exists('/proj/node_modules/bar')).toBe(false);
    expect(await vfs.readFileText('/proj/package-lock.json').catch(() => null)).toBe(lock);
  });

  it('retries a failed root optional without re-resolving the retained required graph', async () => {
    const db = new Map<string, Map<string, FakeRegistryEntry>>();
    db.set('stable', new Map([['1.0.0', await makeEntry('stable', '1.0.0')]]));
    const vfs = new MemoryVfs();
    await vfs.mkdir('/proj', { recursive: true });
    await vfs.writeFile(
      '/proj/package.json',
      JSON.stringify({
        name: 'root',
        version: '1.0.0',
        dependencies: { stable: '1.0.0' },
        optionalDependencies: { missing: '1.0.0' },
      }),
    );
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const seedRegistry = new CountingFakeRegistry(db);
    await install({ vfs, cwd: '/proj', registry: seedRegistry });

    const replayRegistry = new CountingFakeRegistry(db);
    const result = await install({ vfs, cwd: '/proj', registry: replayRegistry });

    expect(replayRegistry.calls.packument.length).toBeGreaterThan(0);
    expect(new Set(replayRegistry.calls.packument)).toEqual(new Set(['missing']));
    expect(replayRegistry.calls.tarball).toEqual([]);
    expect(result.provenance.resolution).toBe('metadata');
    expect(result.packages.map(({ name }) => name)).toEqual(['stable']);
    expect(warn.mock.calls.map(([message]) => String(message))).toContainEqual(
      expect.stringContaining('optional dependency missing@1.0.0 of root could not be installed'),
    );
    warn.mockRestore();
  });

  it('preserves compatible flat and nested pins while resolving only a new root', async () => {
    const db = new Map<string, Map<string, FakeRegistryEntry>>();
    db.set(
      'flat-parent',
      new Map([['1.0.0', await makeEntry('flat-parent', '1.0.0', { shared: '2.0.0' })]]),
    );
    db.set(
      'nested-parent',
      new Map([['1.0.0', await makeEntry('nested-parent', '1.0.0', { shared: '^1.0.0' })]]),
    );
    db.set(
      'shared',
      new Map([
        ['1.0.0', await makeEntry('shared', '1.0.0')],
        ['2.0.0', await makeEntry('shared', '2.0.0')],
      ]),
    );
    const vfs = new MemoryVfs();
    await vfs.mkdir('/proj', { recursive: true });
    const initialRequest = { 'flat-parent': '1.0.0', 'nested-parent': '1.0.0' };
    const seeded = await install('root', '1.0.0', initialRequest, {
      vfs,
      cwd: '/proj',
      registry: new CountingFakeRegistry(db),
    });
    const retainedEntries = Object.fromEntries(
      [
        'node_modules/flat-parent',
        'node_modules/nested-parent',
        'node_modules/shared',
        'node_modules/nested-parent/node_modules/shared',
      ].map((path) => [path, structuredClone(seeded.lockfile.packages[path])]),
    );

    db.get('shared')?.set('1.1.0', await makeEntry('shared', '1.1.0'));
    db.set('newcomer', new Map([['1.0.0', await makeEntry('newcomer', '1.0.0')]]));
    const registry = new CountingFakeRegistry(db);
    const result = await install(
      'root',
      '1.0.0',
      { ...initialRequest, newcomer: '1.0.0' },
      { vfs, cwd: '/proj', registry },
    );

    expect(result.provenance.resolution).toBe('metadata');
    expect(registry.calls).toEqual({
      packument: ['newcomer'],
      tarball: ['https://fake.test/newcomer/1.0.0'],
    });
    for (const [path, entry] of Object.entries(retainedEntries)) {
      expect(result.lockfile.packages[path]).toEqual(entry);
    }
    expect(
      result.lockfile.packages['node_modules/nested-parent/node_modules/shared']?.version,
    ).toBe('1.0.0');
    expect(result.lockfile.packages['node_modules/newcomer']?.version).toBe('1.0.0');
  });

  it('leaves a retained pin its place when a new subgraph conflicts with it', async () => {
    const db = new Map<string, Map<string, FakeRegistryEntry>>();
    db.set(
      'retained-parent',
      new Map([['1.0.0', await makeEntry('retained-parent', '1.0.0', { shared: '1.0.0' })]]),
    );
    db.set('shared', new Map([['1.0.0', await makeEntry('shared', '1.0.0')]]));
    const vfs = new MemoryVfs();
    await vfs.mkdir('/proj', { recursive: true });
    await install(
      'root',
      '1.0.0',
      { 'retained-parent': '1.0.0' },
      {
        vfs,
        cwd: '/proj',
        registry: new CountingFakeRegistry(db),
      },
    );

    db.set(
      'new-parent',
      new Map([['1.0.0', await makeEntry('new-parent', '1.0.0', { shared: '2.0.0' })]]),
    );
    db.get('shared')?.set('2.0.0', await makeEntry('shared', '2.0.0'));
    const registry = new CountingFakeRegistry(db);
    const result = await install(
      'root',
      '1.0.0',
      { 'new-parent': '1.0.0', 'retained-parent': '1.0.0' },
      { vfs, cwd: '/proj', registry },
    );

    expect(registry.calls.packument).toEqual(['new-parent', 'shared']);
    expect(result.lockfile.packages['node_modules/shared']?.version).toBe('1.0.0');
    expect(result.lockfile.packages['node_modules/new-parent/node_modules/shared']?.version).toBe(
      '2.0.0',
    );
  });

  it('lets a new direct root own flat while relocating its retained transitive copy', async () => {
    const db = new Map<string, Map<string, FakeRegistryEntry>>();
    db.set('parent', new Map([['1.0.0', await makeEntry('parent', '1.0.0', { shared: '1.0.0' })]]));
    db.set('shared', new Map([['1.0.0', await makeEntry('shared', '1.0.0')]]));
    const vfs = new MemoryVfs();
    await vfs.mkdir('/proj', { recursive: true });
    await install(
      'root',
      '1.0.0',
      { parent: '1.0.0' },
      {
        vfs,
        cwd: '/proj',
        registry: new CountingFakeRegistry(db),
      },
    );

    db.get('shared')?.set('2.0.0', await makeEntry('shared', '2.0.0'));
    const result = await install(
      'root',
      '1.0.0',
      { shared: '2.0.0', parent: '1.0.0' },
      { vfs, cwd: '/proj', registry: new CountingFakeRegistry(db) },
    );

    expect(result.lockfile.packages['node_modules/shared']?.version).toBe('2.0.0');
    expect(result.lockfile.packages['node_modules/parent/node_modules/shared']?.version).toBe(
      '1.0.0',
    );
    expect(result.lockfile.packages['/node_modules/shared']).toBeUndefined();
  });

  it('lets a later-requested direct root own flat while relocating its retained transitive copy', async () => {
    const db = new Map<string, Map<string, FakeRegistryEntry>>();
    db.set('parent', new Map([['1.0.0', await makeEntry('parent', '1.0.0', { shared: '1.0.0' })]]));
    db.set('shared', new Map([['1.0.0', await makeEntry('shared', '1.0.0')]]));
    const vfs = new MemoryVfs();
    await vfs.mkdir('/proj', { recursive: true });
    await install(
      'root',
      '1.0.0',
      { parent: '1.0.0' },
      {
        vfs,
        cwd: '/proj',
        registry: new CountingFakeRegistry(db),
      },
    );

    db.get('shared')?.set('2.0.0', await makeEntry('shared', '2.0.0'));
    const result = await install(
      'root',
      '1.0.0',
      { parent: '1.0.0', shared: '2.0.0' },
      { vfs, cwd: '/proj', registry: new CountingFakeRegistry(db) },
    );

    expect(result.lockfile.packages['node_modules/shared']?.version).toBe('2.0.0');
    expect(result.lockfile.packages['node_modules/parent/node_modules/shared']?.version).toBe(
      '1.0.0',
    );
    expect(result.lockfile.packages['/node_modules/shared']).toBeUndefined();
  });

  it('leaves a retained pin its place when a changed root brings another version', async () => {
    const db = new Map<string, Map<string, FakeRegistryEntry>>();
    db.set(
      'wrapper',
      new Map([['1.0.0', await makeEntry('wrapper', '1.0.0', { shared: '1.0.0' })]]),
    );
    db.set('shared', new Map([['1.0.0', await makeEntry('shared', '1.0.0')]]));
    const vfs = new MemoryVfs();
    await vfs.mkdir('/proj', { recursive: true });
    await install(
      'root',
      '1.0.0',
      { wrapper: '1.0.0' },
      {
        vfs,
        cwd: '/proj',
        registry: new CountingFakeRegistry(db),
      },
    );

    db.get('wrapper')?.set(
      '2.0.0',
      await makeEntry('wrapper', '2.0.0', { 'new-parent': '1.0.0', shared: '1.0.0' }),
    );
    db.set(
      'new-parent',
      new Map([['1.0.0', await makeEntry('new-parent', '1.0.0', { shared: '2.0.0' })]]),
    );
    db.get('shared')?.set('2.0.0', await makeEntry('shared', '2.0.0'));
    const result = await install(
      'root',
      '1.0.0',
      { wrapper: '2.0.0' },
      { vfs, cwd: '/proj', registry: new CountingFakeRegistry(db) },
    );

    expect(result.lockfile.packages['node_modules/shared']?.version).toBe('1.0.0');
    expect(result.lockfile.packages['node_modules/new-parent/node_modules/shared']?.version).toBe(
      '2.0.0',
    );
  });

  it('keeps retained descendants resolvable from a relocated parent', async () => {
    const db = new Map<string, Map<string, FakeRegistryEntry>>();
    db.set('blocker', new Map([['1.0.0', await makeEntry('blocker', '1.0.0', { dep: '2.0.0' })]]));
    db.set('owner', new Map([['1.0.0', await makeEntry('owner', '1.0.0', { pkg: '1.0.0' })]]));
    db.set('pkg', new Map([['1.0.0', await makeEntry('pkg', '1.0.0', { dep: '1.0.0' })]]));
    db.set(
      'dep',
      new Map([
        ['1.0.0', await makeEntry('dep', '1.0.0')],
        ['2.0.0', await makeEntry('dep', '2.0.0')],
      ]),
    );
    const vfs = new MemoryVfs();
    await vfs.mkdir('/proj', { recursive: true });
    await install(
      'root',
      '1.0.0',
      { blocker: '1.0.0', owner: '1.0.0' },
      { vfs, cwd: '/proj', registry: new CountingFakeRegistry(db) },
    );

    db.get('pkg')?.set('2.0.0', await makeEntry('pkg', '2.0.0'));
    const result = await install(
      'root',
      '1.0.0',
      { pkg: '2.0.0', blocker: '1.0.0', owner: '1.0.0' },
      { vfs, cwd: '/proj', registry: new CountingFakeRegistry(db) },
    );

    expect(result.lockfile.packages['node_modules/pkg']?.version).toBe('2.0.0');
    expect(result.lockfile.packages['node_modules/owner/node_modules/pkg']?.version).toBe('1.0.0');
    expect(result.lockfile.packages['node_modules/owner/node_modules/dep']?.version).toBe('1.0.0');
    expect(result.lockfile.packages['node_modules/dep']?.version).toBe('2.0.0');
    expect(result.lockfile.packages['node_modules/pkg/node_modules/dep']).toBeUndefined();
  });

  it('re-resolves a changed global override without drifting an unrelated retained root', async () => {
    const db = new Map<string, Map<string, FakeRegistryEntry>>();
    db.set('host', new Map([['1.0.0', await makeEntry('host', '1.0.0', { foo: '1.0.0' })]]));
    db.set(
      'bar',
      new Map([
        ['1.0.0', await makeEntry('bar', '1.0.0')],
        ['2.0.0', await makeEntry('bar', '2.0.0')],
      ]),
    );
    db.set('newcomer', new Map([['1.0.0', await makeEntry('newcomer', '1.0.0')]]));
    const vfs = new MemoryVfs();
    await vfs.mkdir('/proj', { recursive: true });
    await install(
      'root',
      '1.0.0',
      { host: '1.0.0' },
      {
        vfs,
        cwd: '/proj',
        registry: new CountingFakeRegistry(db),
        overrides: { foo: 'bar@1.0.0' },
      },
    );
    const before = JSON.parse(await vfs.readFileText(joinPath('/proj', 'package-lock.json'))) as {
      packages: Record<string, unknown>;
    };
    const registry = new CountingFakeRegistry(db);

    const result = await install(
      'root',
      '1.0.0',
      { host: '1.0.0', newcomer: '1.0.0' },
      {
        vfs,
        cwd: '/proj',
        registry,
        overrides: { foo: 'bar@2.0.0' },
      },
    );

    expect(registry.calls.packument.sort()).toEqual(['bar', 'newcomer']);
    expect(result.lockfile.packages['node_modules/host']).toEqual(
      before.packages['node_modules/host'],
    );
    expect(result.lockfile.packages['node_modules/foo']).toMatchObject({
      name: 'bar',
      version: '2.0.0',
    });
    expect(result.lockfile.packages['node_modules/newcomer']?.version).toBe('1.0.0');
  });

  it('does not call an override-drifted lock zero-network when deciding whether to use Eddy', async () => {
    const db = new Map<string, Map<string, FakeRegistryEntry>>();
    db.set('host', new Map([['1.0.0', await makeEntry('host', '1.0.0', { foo: '1.0.0' })]]));
    db.set(
      'bar',
      new Map([
        ['1.0.0', await makeEntry('bar', '1.0.0')],
        ['2.0.0', await makeEntry('bar', '2.0.0')],
      ]),
    );
    const vfs = new MemoryVfs();
    await vfs.mkdir('/proj', { recursive: true });
    await install(
      'root',
      '1.0.0',
      { host: '1.0.0' },
      {
        vfs,
        cwd: '/proj',
        registry: new CountingFakeRegistry(db),
        overrides: { foo: 'bar@1.0.0' },
      },
    );
    const eddyFetch = vi.fn(async () => {
      throw new Error('expected Eddy probe failure');
    });
    vi.stubGlobal('fetch', eddyFetch);
    const originalWarn = console.warn;
    console.warn = () => undefined;
    try {
      const registry = new CountingFakeRegistry(db);
      const result = await install(
        'root',
        '1.0.0',
        { host: '1.0.0' },
        {
          vfs,
          cwd: '/proj',
          registry,
          overrides: { foo: 'bar@2.0.0' },
          resolverUrl: 'https://eddy.invalid/resolve',
        },
      );

      expect(eddyFetch).toHaveBeenCalledTimes(1);
      expect(result.source).toBe('standard');
      expect(result.provenance.eddyFallback?.reason).toMatch(/expected Eddy probe failure/);
      expect(registry.calls.packument).toEqual(['bar']);
      expect(result.lockfile.packages['node_modules/foo']).toMatchObject({
        name: 'bar',
        version: '2.0.0',
      });
    } finally {
      console.warn = originalWarn;
      vi.unstubAllGlobals();
    }
  });

  it.each([
    ['alias first', { foo: '1.0.0', bar: '2.0.0' }],
    ['target first', { bar: '2.0.0', foo: '1.0.0' }],
  ])('puts an overridden name beside its target, each at its own path (%s)', async (_, request) => {
    const db = new Map<string, Map<string, FakeRegistryEntry>>();
    db.set(
      'bar',
      new Map([
        ['1.0.0', await makeEntry('bar', '1.0.0')],
        ['2.0.0', await makeEntry('bar', '2.0.0')],
      ]),
    );
    const vfs = new MemoryVfs();
    await vfs.mkdir('/proj', { recursive: true });
    const registry = new CountingFakeRegistry(db);
    const { lockfile } = await install('root', '1.0.0', request, {
      ...{ vfs, cwd: '/proj', registry, overrides: { foo: 'bar@1.0.0' } },
    });
    expect(lockfile.packages).toMatchObject({
      'node_modules/bar': { version: '2.0.0' },
      'node_modules/foo': { name: 'bar', version: '1.0.0' },
    });
  });

  it('[fault: corrupt-input] keeps retained bytes that are not the locked ones loud and publishes nothing', async () => {
    const db = new Map<string, Map<string, FakeRegistryEntry>>();
    db.set('foo', new Map([['1.0.0', await makeEntry('foo', '1.0.0', { bar: '1.0.0' })]]));
    db.set('bar', new Map([['1.0.0', await makeEntry('bar', '1.0.0')]]));
    db.set('newcomer', new Map([['1.0.0', await makeEntry('newcomer', '1.0.0')]]));
    const vfs = new MemoryVfs();
    await vfs.mkdir('/proj', { recursive: true });
    const run = (request: Record<string, string>) =>
      install('root', '1.0.0', request, {
        ...{ vfs, cwd: '/proj', registry: new CountingFakeRegistry(db) },
      });
    await run({ foo: '1.0.0' });
    await editLock(vfs, (packages) => {
      packages['node_modules/bar']!.integrity = OTHER_BYTES;
    });
    const corruptBytes = await vfs.readFile('/proj/package-lock.json');

    await expect(run({ foo: '1.0.0', newcomer: '1.0.0' })).rejects.toThrow(
      'Integrity mismatch for bar@1.0.0',
    );
    expect(await vfs.readFile('/proj/package-lock.json')).toEqual(corruptBytes);
    expect(await vfs.exists('/proj/node_modules/newcomer')).toBe(false);
  });

  it('[fault: torn-state] settles an earlier acquisition before publishing a later retained-lock failure', async () => {
    const db = new Map<string, Map<string, FakeRegistryEntry>>();
    db.set('foo', new Map([['1.0.0', await makeEntry('foo', '1.0.0', { broken: '1.0.0' })]]));
    db.set('broken', new Map([['1.0.0', await makeEntry('broken', '1.0.0')]]));
    db.set('newcomer', new Map([['1.0.0', await makeEntry('newcomer', '1.0.0')]]));
    const vfs = new MemoryVfs();
    await vfs.mkdir('/proj', { recursive: true });
    await install(
      'root',
      '1.0.0',
      { foo: '1.0.0' },
      { vfs, cwd: '/proj', registry: new CountingFakeRegistry(db) },
    );
    await editLock(vfs, (packages) => {
      packages['node_modules/broken']!.integrity = OTHER_BYTES;
    });

    let releaseGate: (() => void) | undefined;
    let markStarted: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => {
      releaseGate = resolve;
    });
    const started = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    class GatedRegistry extends CountingFakeRegistry {
      override async getTarball(tarballUrl: string): Promise<Uint8Array> {
        if (tarballUrl === 'https://fake.test/newcomer/1.0.0') {
          markStarted?.();
          await gate;
        }
        return await super.getTarball(tarballUrl);
      }
    }
    let outcome: 'pending' | 'resolved' | 'rejected' = 'pending';
    const observed = install(
      'root',
      '1.0.0',
      { newcomer: '1.0.0', foo: '1.0.0' },
      { vfs, cwd: '/proj', registry: new GatedRegistry(db) },
    ).then(
      () => {
        outcome = 'resolved';
        return undefined;
      },
      (error: unknown) => {
        outcome = 'rejected';
        return error;
      },
    );

    await started;
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    expect(outcome).toBe('pending');
    releaseGate?.();
    await expect(observed).resolves.toMatchObject({
      message: expect.stringContaining('Integrity mismatch for broken@1.0.0'),
    });
  });
});

const BAR = 'node_modules/bar';
const ORPHAN = 'node_modules/orphan';
const PEER = 'node_modules/peer';

// npm 11.21.3 installs each as well; the first two entries it leaves as they are.
describe('install — a lock that says less, or more, than the tree needs', () => {
  it.each<[string, (packages: LockPackages) => void, string[]]>([
    ['no integrity', (packages) => Reflect.deleteProperty(packages[BAR]!, 'integrity'), []],
    ['no resolved', (packages) => Reflect.deleteProperty(packages[BAR]!, 'resolved'), ['bar']],
    [
      'an entry nothing asks for',
      (packages) => Object.assign(packages, { [ORPHAN]: packages[BAR] }),
      [],
    ],
    ['no entry for a dependency', (packages) => Reflect.deleteProperty(packages, BAR), ['bar']],
    ['no entry for a peer', (packages) => Reflect.deleteProperty(packages, PEER), ['peer']],
  ])('[fault: corrupt-input] makes good %s', async (_, edit, packument) => {
    const db = new Map<string, Map<string, FakeRegistryEntry>>();
    const peerDependencies = { peer: '1.0.0' };
    db.set(
      'foo',
      new Map([['1.0.0', await makeEntry('foo', '1.0.0', { bar: '1.0.0' }, { peerDependencies })]]),
    );
    db.set('bar', new Map([['1.0.0', await makeEntry('bar', '1.0.0')]]));
    db.set('peer', new Map([['1.0.0', await makeEntry('peer', '1.0.0')]]));
    const vfs = new MemoryVfs();
    await vfs.mkdir('/proj', { recursive: true });
    const run = (registry: RegistryClient) =>
      install('root', '1.0.0', { foo: '1.0.0' }, { vfs, cwd: '/proj', registry });
    const { lockfile } = await run(new CountingFakeRegistry(db));
    await editLock(vfs, edit);
    await vfs.rm('/proj/node_modules', { recursive: true });

    const registry = new CountingFakeRegistry(db);
    expect((await run(registry)).lockfile).toEqual(lockfile);
    expect(registry.calls.packument).toEqual(packument);
    expect(JSON.parse(await vfs.readFileText('/proj/package-lock.json'))).toEqual(lockfile);
    expect((await vfs.readdir('/proj/node_modules')).map(({ name }) => name).sort()).toEqual([
      'bar',
      'foo',
      'peer',
    ]);
  });
});

describe('install — npm-authored lockfile replay', () => {
  it('replays entry optionalDependencies, applies the shared cpu gate, and preserves skipped pins', async () => {
    const db = new Map<string, Map<string, FakeRegistryEntry>>();
    db.set(
      'app',
      new Map([
        [
          '1.0.0',
          await makeEntry(
            'app',
            '1.0.0',
            {},
            {
              optionalDependencies: { wasm: '1.0.0', native: '1.0.0' },
            },
          ),
        ],
      ]),
    );
    db.set('wasm', new Map([['1.0.0', await makeEntry('wasm', '1.0.0', {}, { cpu: ['wasm32'] })]]));
    db.set('native', new Map([['1.0.0', await makeEntry('native', '1.0.0')]]));

    const vfs = new MemoryVfs();
    await vfs.mkdir('/proj', { recursive: true });
    await install(
      'root',
      '1.0.0',
      { app: '1.0.0' },
      {
        vfs,
        cwd: '/proj',
        registry: new CountingFakeRegistry(db),
      },
    );

    const lockPath = joinPath('/proj', 'package-lock.json');
    const lock = JSON.parse(await vfs.readFileText(lockPath)) as {
      packages: Record<string, Record<string, unknown>>;
    };
    lock.packages['node_modules/app']!.optionalDependencies = {
      wasm: '1.0.0',
      native: '1.0.0',
    };
    lock.packages['node_modules/wasm']!.cpu = ['wasm32'];
    lock.packages['node_modules/native']!.cpu = ['x64'];
    await vfs.writeFile(lockPath, JSON.stringify(lock));

    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const replay = await install(
        'root',
        '1.0.0',
        { app: '1.0.0' },
        {
          vfs,
          cwd: '/proj',
          registry: new CountingFakeRegistry(db),
        },
      );

      expect(replay.packages.map(({ name }) => name).sort()).toEqual(['app', 'wasm']);
      expect(replay.lockfile.packages['node_modules/app']?.optionalDependencies).toEqual({
        wasm: '1.0.0',
        native: '1.0.0',
      });
      expect(replay.lockfile.packages['node_modules/native']?.cpu).toEqual(['x64']);
      expect(warn.mock.calls.map(([message]) => String(message))).toContainEqual(
        expect.stringContaining('skipped optional native dependency native@1.0.0'),
      );
    } finally {
      warn.mockRestore();
    }
  });

  it('traverses a peer only when the lockfile pins the peer entry', async () => {
    const db = new Map<string, Map<string, FakeRegistryEntry>>();
    db.set(
      'plugin',
      new Map([
        ['1.0.0', await makeEntry('plugin', '1.0.0', {}, { peerDependencies: { host: '1.0.0' } })],
      ]),
    );
    db.set('host', new Map([['1.0.0', await makeEntry('host', '1.0.0')]]));

    const vfs = new MemoryVfs();
    await vfs.mkdir('/proj', { recursive: true });
    await install(
      'root',
      '1.0.0',
      { plugin: '1.0.0', host: '1.0.0' },
      {
        vfs,
        cwd: '/proj',
        registry: new CountingFakeRegistry(db),
      },
    );
    const lockPath = joinPath('/proj', 'package-lock.json');
    const lock = JSON.parse(await vfs.readFileText(lockPath)) as {
      packages: Record<string, { dependencies?: Record<string, string> }>;
    };
    lock.packages['']!.dependencies = { plugin: '1.0.0' };
    await vfs.writeFile(lockPath, JSON.stringify(lock));

    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const replay = await install(
        'root',
        '1.0.0',
        { plugin: '1.0.0' },
        {
          vfs,
          cwd: '/proj',
          registry: new CountingFakeRegistry(db),
        },
      );

      expect(replay.packages.map(({ name }) => name).sort()).toEqual(['host', 'plugin']);
      expect(warn.mock.calls.map(([message]) => String(message))).not.toContainEqual(
        expect.stringContaining('peer dependency host@1.0.0 required by plugin but not installed'),
      );
    } finally {
      warn.mockRestore();
    }
  });

  it('keeps lock-only descendants of a cpu-skipped optional out of the gate and in the rewrite (sharp shape)', async () => {
    const db = new Map<string, Map<string, FakeRegistryEntry>>();
    db.set(
      'app',
      new Map([
        [
          '1.0.0',
          await makeEntry('app', '1.0.0', {}, { optionalDependencies: { native: '1.0.0' } }),
        ],
      ]),
    );
    db.set('native', new Map([['1.0.0', await makeEntry('native', '1.0.0', { helper: '1.0.0' })]]));
    db.set('helper', new Map([['1.0.0', await makeEntry('helper', '1.0.0')]]));

    const vfs = new MemoryVfs();
    await vfs.mkdir('/proj', { recursive: true });
    await install(
      'root',
      '1.0.0',
      { app: '1.0.0' },
      { vfs, cwd: '/proj', registry: new CountingFakeRegistry(db) },
    );

    const lockPath = joinPath('/proj', 'package-lock.json');
    const lock = JSON.parse(await vfs.readFileText(lockPath)) as {
      packages: Record<string, Record<string, unknown>>;
    };
    lock.packages['node_modules/app']!.optionalDependencies = { native: '1.0.0' };
    lock.packages['node_modules/native']!.cpu = ['x64'];
    expect(lock.packages['node_modules/helper']).toBeDefined();
    await vfs.writeFile(lockPath, JSON.stringify(lock));

    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const replay = await install(
        'root',
        '1.0.0',
        { app: '1.0.0' },
        { vfs, cwd: '/proj', registry: new CountingFakeRegistry(db) },
      );
      expect(replay.packages.map(({ name }) => name)).toEqual(['app']);
      expect(replay.lockfile.packages['node_modules/native']?.cpu).toEqual(['x64']);
      expect(replay.lockfile.packages['node_modules/helper']?.version).toBe('1.0.0');
    } finally {
      warn.mockRestore();
    }
  });

  it('treats a lock-pinned peer under a failed optional boundary as skipped, never unreached', async () => {
    const db = new Map<string, Map<string, FakeRegistryEntry>>();
    db.set(
      'app',
      new Map([
        [
          '1.0.0',
          await makeEntry('app', '1.0.0', {}, { optionalDependencies: { plugin: '1.0.0' } }),
        ],
      ]),
    );
    db.set(
      'plugin',
      new Map([
        ['1.0.0', await makeEntry('plugin', '1.0.0', {}, { peerDependencies: { host: '1.0.0' } })],
      ]),
    );
    db.set('host', new Map([['1.0.0', await makeEntry('host', '1.0.0')]]));

    const vfs = new MemoryVfs();
    await vfs.mkdir('/proj', { recursive: true });
    const warnSeed = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      await install(
        'root',
        '1.0.0',
        { app: '1.0.0', host: '1.0.0' },
        { vfs, cwd: '/proj', registry: new CountingFakeRegistry(db) },
      );
    } finally {
      warnSeed.mockRestore();
    }

    const lockPath = joinPath('/proj', 'package-lock.json');
    const lock = JSON.parse(await vfs.readFileText(lockPath)) as {
      packages: Record<string, Record<string, unknown>>;
    };
    lock.packages['']!.dependencies = { app: '1.0.0' };
    lock.packages['node_modules/app']!.optionalDependencies = { plugin: '1.0.0' };
    lock.packages['node_modules/plugin']!.peerDependencies = { host: '1.0.0' };
    // Not on disk, cache-miss + absent tarball = acquisition failure at the boundary.
    lock.packages['node_modules/plugin']!.integrity = `sha512-${'A'.repeat(86)}==`;
    await vfs.writeFile(lockPath, JSON.stringify(lock));
    await vfs.rm('/proj/node_modules', { recursive: true });
    db.get('plugin')?.delete('1.0.0');

    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const replay = await install(
        'root',
        '1.0.0',
        { app: '1.0.0' },
        { vfs, cwd: '/proj', registry: new CountingFakeRegistry(db) },
      );
      expect(replay.packages.map(({ name }) => name)).toEqual(['app']);
      expect(warn.mock.calls.map(([message]) => String(message))).toContainEqual(
        expect.stringContaining('optional dependency plugin@1.0.0 of app could not be installed'),
      );
      expect(replay.lockfile.packages['node_modules/plugin']).toBeDefined();
      expect(replay.lockfile.packages['node_modules/host']).toBeDefined();
    } finally {
      warn.mockRestore();
    }
  });

  it('warns and skips an optional edge whose target entry npm dropped at write time', async () => {
    const db = new Map<string, Map<string, FakeRegistryEntry>>();
    db.set('app', new Map([['1.0.0', await makeEntry('app', '1.0.0')]]));
    const vfs = new MemoryVfs();
    await vfs.mkdir('/proj', { recursive: true });
    await install(
      'root',
      '1.0.0',
      { app: '1.0.0' },
      { vfs, cwd: '/proj', registry: new CountingFakeRegistry(db) },
    );

    const lockPath = joinPath('/proj', 'package-lock.json');
    const lock = JSON.parse(await vfs.readFileText(lockPath)) as {
      packages: Record<string, Record<string, unknown>>;
    };
    lock.packages['node_modules/app']!.optionalDependencies = { ghost: '1.0.0' };
    await vfs.writeFile(lockPath, JSON.stringify(lock));

    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const replay = await install(
        'root',
        '1.0.0',
        { app: '1.0.0' },
        { vfs, cwd: '/proj', registry: new CountingFakeRegistry(db) },
      );
      expect(replay.packages.map(({ name }) => name)).toEqual(['app']);
      expect(warn.mock.calls.map(([message]) => String(message))).toContainEqual(
        expect.stringContaining('optional dependency ghost@1.0.0 of app could not be installed'),
      );
    } finally {
      warn.mockRestore();
    }
  });

  it('admits a !-negated cpu constraint through the shared predicate', async () => {
    const db = new Map<string, Map<string, FakeRegistryEntry>>();
    db.set(
      'app',
      new Map([
        ['1.0.0', await makeEntry('app', '1.0.0', {}, { optionalDependencies: { neg: '1.0.0' } })],
      ]),
    );
    db.set('neg', new Map([['1.0.0', await makeEntry('neg', '1.0.0')]]));
    const vfs = new MemoryVfs();
    await vfs.mkdir('/proj', { recursive: true });
    await install(
      'root',
      '1.0.0',
      { app: '1.0.0' },
      { vfs, cwd: '/proj', registry: new CountingFakeRegistry(db) },
    );

    const lockPath = joinPath('/proj', 'package-lock.json');
    const lock = JSON.parse(await vfs.readFileText(lockPath)) as {
      packages: Record<string, Record<string, unknown>>;
    };
    lock.packages['node_modules/app']!.optionalDependencies = { neg: '1.0.0' };
    lock.packages['node_modules/neg']!.cpu = ['!arm'];
    await vfs.writeFile(lockPath, JSON.stringify(lock));

    const replay = await install(
      'root',
      '1.0.0',
      { app: '1.0.0' },
      { vfs, cwd: '/proj', registry: new CountingFakeRegistry(db) },
    );
    expect(replay.packages.map(({ name }) => name).sort()).toEqual(['app', 'neg']);
  });

  it('installs an entry demanded both optionally and required exactly once', async () => {
    const db = new Map<string, Map<string, FakeRegistryEntry>>();
    db.set(
      'app',
      new Map([
        [
          '1.0.0',
          await makeEntry('app', '1.0.0', {}, { optionalDependencies: { shared: '1.0.0' } }),
        ],
      ]),
    );
    db.set('other', new Map([['1.0.0', await makeEntry('other', '1.0.0', { shared: '1.0.0' })]]));
    db.set('shared', new Map([['1.0.0', await makeEntry('shared', '1.0.0')]]));
    const vfs = new MemoryVfs();
    await vfs.mkdir('/proj', { recursive: true });
    await install(
      'root',
      '1.0.0',
      { app: '1.0.0', other: '1.0.0' },
      { vfs, cwd: '/proj', registry: new CountingFakeRegistry(db) },
    );

    const lockPath = joinPath('/proj', 'package-lock.json');
    const lock = JSON.parse(await vfs.readFileText(lockPath)) as {
      packages: Record<string, Record<string, unknown>>;
    };
    lock.packages['node_modules/app']!.optionalDependencies = { shared: '1.0.0' };
    await vfs.writeFile(lockPath, JSON.stringify(lock));

    const replay = await install(
      'root',
      '1.0.0',
      { app: '1.0.0', other: '1.0.0' },
      { vfs, cwd: '/proj', registry: new CountingFakeRegistry(db) },
    );
    expect(replay.packages.map(({ name }) => name).sort()).toEqual(['app', 'other', 'shared']);
    expect(replay.packages.filter(({ name }) => name === 'shared')).toHaveLength(1);
  });

  it('traverses a lock-pinned peer chain to its transitive closure', async () => {
    const db = new Map<string, Map<string, FakeRegistryEntry>>();
    db.set(
      'a',
      new Map([['1.0.0', await makeEntry('a', '1.0.0', {}, { peerDependencies: { b: '1.0.0' } })]]),
    );
    db.set(
      'b',
      new Map([['1.0.0', await makeEntry('b', '1.0.0', {}, { peerDependencies: { c: '1.0.0' } })]]),
    );
    db.set('c', new Map([['1.0.0', await makeEntry('c', '1.0.0')]]));
    const vfs = new MemoryVfs();
    await vfs.mkdir('/proj', { recursive: true });
    await install(
      'root',
      '1.0.0',
      { a: '1.0.0', b: '1.0.0', c: '1.0.0' },
      { vfs, cwd: '/proj', registry: new CountingFakeRegistry(db) },
    );
    const lockPath = joinPath('/proj', 'package-lock.json');
    const lock = JSON.parse(await vfs.readFileText(lockPath)) as {
      packages: Record<string, Record<string, unknown>>;
    };
    lock.packages['']!.dependencies = { a: '1.0.0' };
    await vfs.writeFile(lockPath, JSON.stringify(lock));

    const replay = await install(
      'root',
      '1.0.0',
      { a: '1.0.0' },
      { vfs, cwd: '/proj', registry: new CountingFakeRegistry(db) },
    );
    expect(replay.packages.map(({ name }) => name).sort()).toEqual(['a', 'b', 'c']);
  });

  it('terminates a lock-pinned peer cycle via install-path dedup', async () => {
    const db = new Map<string, Map<string, FakeRegistryEntry>>();
    db.set(
      'a',
      new Map([['1.0.0', await makeEntry('a', '1.0.0', {}, { peerDependencies: { b: '1.0.0' } })]]),
    );
    db.set(
      'b',
      new Map([['1.0.0', await makeEntry('b', '1.0.0', {}, { peerDependencies: { a: '1.0.0' } })]]),
    );
    const vfs = new MemoryVfs();
    await vfs.mkdir('/proj', { recursive: true });
    await install(
      'root',
      '1.0.0',
      { a: '1.0.0', b: '1.0.0' },
      { vfs, cwd: '/proj', registry: new CountingFakeRegistry(db) },
    );
    const lockPath = joinPath('/proj', 'package-lock.json');
    const lock = JSON.parse(await vfs.readFileText(lockPath)) as {
      packages: Record<string, Record<string, unknown>>;
    };
    lock.packages['']!.dependencies = { a: '1.0.0' };
    await vfs.writeFile(lockPath, JSON.stringify(lock));

    const replay = await install(
      'root',
      '1.0.0',
      { a: '1.0.0' },
      { vfs, cwd: '/proj', registry: new CountingFakeRegistry(db) },
    );
    expect(replay.packages.map(({ name }) => name).sort()).toEqual(['a', 'b']);
    expect(replay.packages.filter(({ name }) => name === 'a')).toHaveLength(1);
  });

  it('installs a peer that is also required elsewhere exactly once', async () => {
    const db = new Map<string, Map<string, FakeRegistryEntry>>();
    db.set('app', new Map([['1.0.0', await makeEntry('app', '1.0.0', { host: '1.0.0' })]]));
    db.set(
      'plugin',
      new Map([
        ['1.0.0', await makeEntry('plugin', '1.0.0', {}, { peerDependencies: { host: '1.0.0' } })],
      ]),
    );
    db.set('host', new Map([['1.0.0', await makeEntry('host', '1.0.0')]]));
    const vfs = new MemoryVfs();
    await vfs.mkdir('/proj', { recursive: true });
    await install(
      'root',
      '1.0.0',
      { app: '1.0.0', plugin: '1.0.0' },
      { vfs, cwd: '/proj', registry: new CountingFakeRegistry(db) },
    );

    const replay = await install(
      'root',
      '1.0.0',
      { app: '1.0.0', plugin: '1.0.0' },
      { vfs, cwd: '/proj', registry: new CountingFakeRegistry(db) },
    );
    expect(replay.packages.map(({ name }) => name).sort()).toEqual(['app', 'host', 'plugin']);
    expect(replay.packages.filter(({ name }) => name === 'host')).toHaveLength(1);
  });
});

describe('install — npm-authored lockfile replay faults', () => {
  // npm fails on each as well; what it lets through is let through here.
  it.each([
    ['optionalDependencies', { dep: 5 }, 'must provide string spec'],
    ['cpu', 'x64', 'x64'],
    ['os', { linux: true }, 'not iterable'],
  ])(
    '[fault: corrupt-input] fails over a malformed %s with the lock untouched',
    async (field, value, says) => {
      const db = new Map<string, Map<string, FakeRegistryEntry>>();
      db.set('app', new Map([['1.0.0', await makeEntry('app', '1.0.0')]]));
      const vfs = new MemoryVfs();
      await vfs.mkdir('/proj', { recursive: true });
      const run = () =>
        install(
          'root',
          '1.0.0',
          { app: '1.0.0' },
          {
            ...{ vfs, cwd: '/proj', registry: new CountingFakeRegistry(db) },
          },
        );
      await run();
      await editLock(vfs, (packages) => {
        packages['node_modules/app']![field] = value;
      });
      const mutated = await vfs.readFileText('/proj/package-lock.json');

      await expect(run()).rejects.toThrow(says);
      expect(await vfs.readFileText('/proj/package-lock.json')).toBe(mutated);
    },
  );

  it('[fault: poisoned-cache] never pins an optional entry whose tarball fails integrity', async () => {
    const db = new Map<string, Map<string, FakeRegistryEntry>>();
    db.set(
      'app',
      new Map([
        ['1.0.0', await makeEntry('app', '1.0.0', {}, { optionalDependencies: { opt: '1.0.0' } })],
      ]),
    );
    db.set('opt', new Map([['1.0.0', await makeEntry('opt', '1.0.0')]]));
    const vfs = new MemoryVfs();
    await vfs.mkdir('/proj', { recursive: true });
    await install(
      'root',
      '1.0.0',
      { app: '1.0.0' },
      { vfs, cwd: '/proj', registry: new CountingFakeRegistry(db) },
    );

    const lockPath = joinPath('/proj', 'package-lock.json');
    const lock = JSON.parse(await vfs.readFileText(lockPath)) as {
      packages: Record<string, Record<string, unknown>>;
    };
    lock.packages['node_modules/app']!.optionalDependencies = { opt: '1.0.0' };
    lock.packages['node_modules/opt']!.integrity = `sha512-${'A'.repeat(86)}==`;
    await vfs.writeFile(lockPath, JSON.stringify(lock));
    await vfs.rm('/proj/node_modules/opt', { recursive: true });

    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const replay = await install(
        'root',
        '1.0.0',
        { app: '1.0.0' },
        { vfs, cwd: '/proj', registry: new CountingFakeRegistry(db) },
      );
      expect(replay.packages.map(({ name }) => name)).toEqual(['app']);
      expect(warn.mock.calls.map(([message]) => String(message))).toContainEqual(
        expect.stringContaining('Integrity mismatch for opt@1.0.0'),
      );
      expect(await vfs.exists('/proj/node_modules/opt')).toBe(false);
      expect(replay.lockfile.packages['node_modules/opt']).toBeDefined();
    } finally {
      warn.mockRestore();
    }
  });

  it('[fault: torn-state] aborts loudly when peer acquisition fails on a required-demand path', async () => {
    const db = new Map<string, Map<string, FakeRegistryEntry>>();
    db.set('app', new Map([['1.0.0', await makeEntry('app', '1.0.0')]]));
    const vfs = new MemoryVfs();
    await vfs.mkdir('/proj', { recursive: true });
    await install(
      'root',
      '1.0.0',
      { app: '1.0.0' },
      { vfs, cwd: '/proj', registry: new CountingFakeRegistry(db) },
    );
    const lockPath = joinPath('/proj', 'package-lock.json');
    const lock = JSON.parse(await vfs.readFileText(lockPath)) as {
      packages: Record<string, Record<string, unknown>>;
    };
    lock.packages['node_modules/app']!.peerDependencies = { phantom: '1.0.0' };
    lock.packages['node_modules/phantom'] = {
      version: '1.0.0',
      resolved: 'https://fake.test/phantom/1.0.0',
      integrity: `sha512-${'A'.repeat(86)}==`,
    };
    await vfs.writeFile(lockPath, JSON.stringify(lock));
    const mutated = await vfs.readFileText(lockPath);

    await expect(
      install(
        'root',
        '1.0.0',
        { app: '1.0.0' },
        { vfs, cwd: '/proj', registry: new CountingFakeRegistry(db) },
      ),
    ).rejects.toThrow('no tarball for https://fake.test/phantom/1.0.0');
    expect(await vfs.readFileText(lockPath)).toBe(mutated);
    expect(await vfs.exists('/proj/node_modules/phantom')).toBe(false);
  });

  it('replays a rifty-authored lock byte-identically with zero network use', async () => {
    const db = new Map<string, Map<string, FakeRegistryEntry>>();
    db.set('app', new Map([['1.0.0', await makeEntry('app', '1.0.0', { dep: '1.0.0' })]]));
    db.set('dep', new Map([['1.0.0', await makeEntry('dep', '1.0.0')]]));
    db.set('opt', new Map([['1.0.0', await makeEntry('opt', '1.0.0')]]));
    const vfs = new MemoryVfs();
    await vfs.mkdir('/proj', { recursive: true });
    await vfs.writeFile(
      '/proj/package.json',
      JSON.stringify({
        name: 'root',
        version: '1.0.0',
        dependencies: { app: '1.0.0' },
        optionalDependencies: { opt: '1.0.0' },
      }),
    );
    const seeded = await install({ vfs, cwd: '/proj', registry: new CountingFakeRegistry(db) });
    const lockPath = joinPath('/proj', 'package-lock.json');
    const before = await vfs.readFileText(lockPath);

    const registry = new CountingFakeRegistry(db);
    const replay = await install({ vfs, cwd: '/proj', registry });
    expect(registry.calls).toEqual({ packument: [], tarball: [] });
    expect(replay.packages.map(({ name }) => name).sort()).toEqual(
      seeded.packages.map(({ name }) => name).sort(),
    );
    expect(await vfs.readFileText(lockPath)).toBe(before);
  });
});

describe('install — npm 11 probe differential', () => {
  it('replays the committed npm-11 oracle shape: full tree minus exactly the cpu-excluded binding', async () => {
    const probe = JSON.parse(
      readFileSync(
        new URL(
          './_test-fixtures/npm-11-lockfile-replay-probe/npm-11-lockfile-replay-probe-output.json',
          import.meta.url,
        ),
        'utf8',
      ),
    ) as {
      lockfileVersion: number;
      packagePaths: string[];
      optionalDependencies: Record<string, string>;
      optionalCpu: { wasm: string[]; native: string[] };
      peerDependencies: Record<string, string>;
    };
    expect(probe.lockfileVersion).toBe(3);

    const db = new Map<string, Map<string, FakeRegistryEntry>>();
    for (const path of probe.packagePaths) {
      if (path === '') continue;
      const name = path.slice('node_modules/'.length);
      db.set(name, new Map([['1.0.0', await makeEntry(name, '1.0.0')]]));
    }
    const vfs = new MemoryVfs();
    await vfs.mkdir('/proj', { recursive: true });
    const directRoots = Object.fromEntries(
      probe.packagePaths
        .filter((path) => path !== '')
        .map((path) => [path.slice('node_modules/'.length), '1.0.0']),
    );
    await install('root', '1.0.0', directRoots, {
      vfs,
      cwd: '/proj',
      registry: new CountingFakeRegistry(db),
    });

    // Reshape the rifty-seeded lock into the npm-authored form the probe pins:
    // entry-level optionalDependencies + cpu, peer edge instead of root deps.
    const lockPath = joinPath('/proj', 'package-lock.json');
    const lock = JSON.parse(await vfs.readFileText(lockPath)) as {
      packages: Record<string, Record<string, unknown>>;
    };
    const request = { 'optional-host': '1.0.0', 'peer-source': '1.0.0' };
    lock.packages['']!.dependencies = request;
    lock.packages['node_modules/optional-host']!.optionalDependencies = probe.optionalDependencies;
    lock.packages['node_modules/wasm-binding']!.cpu = probe.optionalCpu.wasm;
    lock.packages['node_modules/native-binding']!.cpu = probe.optionalCpu.native;
    lock.packages['node_modules/peer-source']!.peerDependencies = probe.peerDependencies;
    await vfs.writeFile(lockPath, JSON.stringify(lock));

    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const replay = await install('root', '1.0.0', request, {
        vfs,
        cwd: '/proj',
        registry: new CountingFakeRegistry(db),
      });
      const expectedPaths = probe.packagePaths
        .filter((path) => path !== '' && path !== 'node_modules/native-binding')
        .sort();
      expect(replay.packages.map(({ installPath }) => installPath).sort()).toEqual(expectedPaths);
      expect(warn.mock.calls.map(([message]) => String(message))).toContainEqual(
        expect.stringContaining('skipped optional native dependency native-binding@1.0.0'),
      );
      const afterFirst = await vfs.readFileText(lockPath);
      expect(
        (JSON.parse(afterFirst) as { packages: Record<string, unknown> }).packages[
          'node_modules/native-binding'
        ],
      ).toBeDefined();

      // Same lock replayed twice — identical tree, identical bytes.
      const second = await install('root', '1.0.0', request, {
        vfs,
        cwd: '/proj',
        registry: new CountingFakeRegistry(db),
      });
      expect(second.packages.map(({ installPath }) => installPath).sort()).toEqual(expectedPaths);
      expect(await vfs.readFileText(lockPath)).toBe(afterFirst);
    } finally {
      warn.mockRestore();
    }
  });
});

describe('install — fresh-install lock writer records optional edges', () => {
  it('[fault: provenance-lie] round-trips its own written lock through the replay coverage gate', async () => {
    const db = new Map<string, Map<string, FakeRegistryEntry>>();
    db.set(
      'app',
      new Map([
        [
          '1.0.0',
          await makeEntry(
            'app',
            '1.0.0',
            { util: '1.0.0' },
            { optionalDependencies: { wasm: '1.0.0', native: '1.0.0' } },
          ),
        ],
      ]),
    );
    db.set('util', new Map([['1.0.0', await makeEntry('util', '1.0.0')]]));
    db.set(
      'wasm',
      new Map([
        [
          '1.0.0',
          await makeEntry(
            'wasm',
            '1.0.0',
            { helper: '1.0.0' },
            { cpu: ['wasm32'], os: ['linux', 'darwin'] },
          ),
        ],
      ]),
    );
    db.set('helper', new Map([['1.0.0', await makeEntry('helper', '1.0.0')]]));
    db.set(
      'native',
      new Map([['1.0.0', await makeEntry('native', '1.0.0', {}, { cpu: ['x64'] })]]),
    );

    const vfs = new MemoryVfs();
    await vfs.mkdir('/proj', { recursive: true });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const fresh = await install(
        'root',
        '1.0.0',
        { app: '1.0.0' },
        { vfs, cwd: '/proj', registry: new CountingFakeRegistry(db) },
      );
      // Gate skips `native` (cpu x64); `wasm` + closure install and get lock
      // entries. Those entries are reachable ONLY through app's optional edges,
      // so the written lock must carry them — npm records the manifest's
      // optionalDependencies (and cpu/os) on fresh installs too.
      expect(fresh.packages.map(({ name }) => name).sort()).toEqual([
        'app',
        'helper',
        'util',
        'wasm',
      ]);
      expect(fresh.lockfile.packages['node_modules/app']?.optionalDependencies).toEqual({
        wasm: '1.0.0',
        native: '1.0.0',
      });
      expect(fresh.lockfile.packages['node_modules/wasm']?.cpu).toEqual(['wasm32']);
      expect(fresh.lockfile.packages['node_modules/wasm']?.os).toEqual(['linux', 'darwin']);

      // The same lock must pass its own replay coverage gate: wasm + helper are
      // justified by the recorded edges; the never-pinned `native` edge is a
      // write-time-dropped optional (warn-and-skip, npm parity).
      const replayRegistry = new CountingFakeRegistry(db);
      const replay = await install(
        'root',
        '1.0.0',
        { app: '1.0.0' },
        { vfs, cwd: '/proj', registry: replayRegistry },
      );
      expect(replay.packages.map(({ name }) => name).sort()).toEqual([
        'app',
        'helper',
        'util',
        'wasm',
      ]);
      expect(replayRegistry.calls.tarball).toEqual([]);
    } finally {
      warn.mockRestore();
    }
  });
});
