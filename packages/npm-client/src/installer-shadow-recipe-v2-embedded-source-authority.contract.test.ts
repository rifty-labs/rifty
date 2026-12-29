import { createHash } from 'node:crypto';
import { MemoryVfs } from '@riftydev/vfs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  BUNDLED,
  BUNDLED_VERSION,
  LedgerCache,
  LedgerRegistry,
  LedgerVfs,
  REAL_FILES,
  type RegistryEntry,
  SOURCE,
  SOURCE_INTEGRITY,
  SOURCE_URL,
  SOURCE_VERSION,
  type Scope,
  eddyBundleFor,
  freshScope,
  installFixture,
  parentOnlyCache,
  parentOnlyLockfile,
  registryEntry,
  scopeDependencies,
  scopeEntries,
  scopePaths,
  snapshotTree,
  writeProject,
} from './_test-fixtures/shadow-recipe-v2-embedded-source.ts';
import type { Lockfile, LockfileEntry } from './linker.ts';

const MATERIALIZATION_LINE =
  'npm: lightningcss@^1.32.0 materialized from shadow registry (rifty.shadow-substitution.lightningcss.wasm.v1)';

type EmbeddedLockfileEntry = LockfileEntry & {
  bundleDependencies?: string[];
  inBundle?: boolean;
};

function sha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

function expectedLockPaths(scope: Scope): string[] {
  const paths = scopePaths(scope);
  return scope === 'root'
    ? ['', paths.alias, paths.acquisition, paths.child]
    : [
        '',
        'node_modules/lightningcss-wasm',
        'node_modules/nested-host',
        paths.alias,
        paths.acquisition,
        paths.child,
      ];
}

const SOURCE_FILES = [
  'index.cjs',
  'wasm-node.cjs',
  'browserslistToTargets.js',
  'composeVisitors.js',
  'flags.js',
  'import.meta.url-polyfill.js',
  `node_modules/${BUNDLED}/index.js`,
  `node_modules/${BUNDLED}/package.json`,
  'package.json',
  `node_modules/${BUNDLED}/README.md`,
  'README.md',
  'async.mjs',
  'index.mjs',
  `node_modules/${BUNDLED}/index.mjs`,
  'wasm-node.mjs',
  'ast.d.ts',
  'index.d.ts',
  'targets.d.ts',
  'lightningcss_node.wasm',
] as const;

function aliasMutations(path: string): string[] {
  return ['index.cjs', 'index.mjs', 'package.json'].flatMap((file) => [
    `mkdir:/project/${path}`,
    `write:/project/${path}/${file}`,
  ]);
}

/** By path, as in the lock: what the tarball carries is known before the first write. */
function expectedVfsMutations(scope: Scope, writeLock: boolean): string[] {
  const paths = scopePaths(scope);
  return [
    'mkdir:/project/node_modules',
    ...(scope === 'nested'
      ? [
          `mkdir:/project/node_modules/${SOURCE}`,
          `write:/project/node_modules/${SOURCE}/package.json`,
        ]
      : []),
    `mkdir:/project/${paths.acquisition}`,
    `mkdir:/project/${paths.child}`,
    ...SOURCE_FILES.map((file) => `write:/project/${paths.acquisition}/${file}`),
    ...(scope === 'nested'
      ? [
          'mkdir:/project/node_modules/nested-host',
          'write:/project/node_modules/nested-host/package.json',
        ]
      : []),
    ...aliasMutations(paths.alias),
    ...(writeLock ? ['write:/project/package-lock.json'] : []),
  ];
}

/** In npm's order of the tree: as resolved, or by path from a lock. */
function expectedSources(scope: Scope, isLocked = false) {
  const facts =
    scope === 'root'
      ? [{ name: SOURCE, version: SOURCE_VERSION, url: SOURCE_URL }]
      : [
          { name: SOURCE, version: '1.31.1', url: `https://registry.test/${SOURCE}-1.31.1.tgz` },
          {
            name: 'nested-host',
            version: '1.0.0',
            url: 'https://registry.test/nested-host-1.0.0.tgz',
          },
          { name: SOURCE, version: SOURCE_VERSION, url: SOURCE_URL },
        ];
  if (isLocked && scope === 'nested') facts.push(facts.splice(1, 1)[0]!);
  return {
    cache: facts.map(({ name, version }) => `${name}@${version}`),
    packuments:
      scope === 'root' ? ['lightningcss', SOURCE] : [SOURCE, 'nested-host', 'lightningcss'],
    tarballs: facts.map(({ url }) => url),
  };
}

async function expectEmbeddedAuthority(
  vfs: MemoryVfs,
  result: Awaited<ReturnType<typeof installFixture>>,
  scope: Scope,
): Promise<void> {
  const paths = scopePaths(scope);
  const acquisition = result.lockfile.packages[paths.acquisition] as
    | EmbeddedLockfileEntry
    | undefined;
  const child = result.lockfile.packages[paths.child] as EmbeddedLockfileEntry | undefined;

  expect
    .soft(Object.keys(result.lockfile.packages).sort(), `${scope}: exact lock paths`)
    .toEqual(expectedLockPaths(scope).sort());
  expect.soft(acquisition, `${scope}: acquisition lock fact`).toMatchObject({
    version: SOURCE_VERSION,
    resolved: SOURCE_URL,
    integrity: SOURCE_INTEGRITY,
    dependencies: { [BUNDLED]: '^1.0.1' },
    bundleDependencies: [BUNDLED],
  });
  expect.soft(acquisition, `${scope}: acquired bin suppression`).not.toHaveProperty('bin');
  expect.soft(child, `${scope}: embedded child lock fact`).toEqual({
    version: BUNDLED_VERSION,
    inBundle: true,
    license: 'MIT',
  });
  expect
    .soft(result.lockfile.packages[`node_modules/${BUNDLED}`], `${scope}: no root child lock`)
    .toBeUndefined();
  expect
    .soft(
      result.packages.some(({ name }) => name === BUNDLED),
      `${scope}: no child result`,
    )
    .toBe(false);
  expect
    .soft(
      result.packages.find(({ installPath }) => installPath === paths.acquisition)?.bin,
      `${scope}: acquired result bin suppression`,
    )
    .toBeUndefined();

  for (const file of REAL_FILES) {
    const bytes = await vfs.readFile(`/project/${paths.acquisition}/${file.path}`);
    expect.soft(bytes.byteLength, `${scope}: ${file.path} bytes`).toBe(file.bytes);
    expect.soft(sha256(bytes), `${scope}: ${file.path} sha256`).toBe(file.sha256);
  }
  const embeddedManifest = JSON.parse(
    await vfs.readFileText(`/project/${paths.child}/package.json`),
  ) as Record<string, unknown>;
  expect.soft(embeddedManifest, `${scope}: physical embedded manifest`).toMatchObject({
    name: BUNDLED,
    version: BUNDLED_VERSION,
  });
  await expect
    .soft(vfs.exists(`/project/node_modules/${BUNDLED}`), `${scope}: no standalone tree`)
    .resolves.toBe(false);
  await expect
    .soft(vfs.exists('/project/node_modules/.bin/lightningcss'), `${scope}: acquired bin`)
    .resolves.toBe(false);
  await expect
    .soft(vfs.exists('/project/node_modules/.bin/acquired-only'), `${scope}: acquired-only bin`)
    .resolves.toBe(false);
}

function exactMultiset(
  actual: readonly string[],
  expected: readonly string[],
  label: string,
): void {
  expect.soft([...actual].sort(), label).toEqual([...expected].sort());
  expect.soft(actual, `${label}: duplicate count`).toHaveLength(expected.length);
}

class DelayedFirstNestedTarballRegistry extends LedgerRegistry {
  constructor(
    entries: readonly RegistryEntry[],
    private readonly nestedHostCached: Promise<void>,
  ) {
    super(entries);
  }

  override async getTarball(url: string): Promise<Uint8Array> {
    const bytes = await super.getTarball(url);
    if (url === `https://registry.test/${SOURCE}-1.31.1.tgz`) {
      await this.nestedHostCached;
    }
    return bytes;
  }
}

class SignalingNestedCache extends LedgerCache {
  constructor(private readonly onNestedHostCached: () => void) {
    super();
  }

  override async put(
    name: string,
    version: string,
    integrity: string,
    bytes: Uint8Array,
  ): Promise<string> {
    const path = await super.put(name, version, integrity, bytes);
    if (name === 'nested-host' && version === '1.0.0') this.onNestedHostCached();
    return path;
  }
}

async function nestedHostFirstFreshScope() {
  let releaseNestedSource = (): void => {};
  const nestedHostCached = new Promise<void>((resolve) => {
    releaseNestedSource = resolve;
  });
  const entries = await scopeEntries('nested');
  const dependencies = scopeDependencies('nested');
  const registry = new DelayedFirstNestedTarballRegistry(entries, nestedHostCached);
  const cache = new SignalingNestedCache(releaseNestedSource);
  const reports: string[] = [];
  const vfs = new LedgerVfs();
  await writeProject(vfs, dependencies);
  vfs.clearLedger();
  const result = await installFixture(vfs, registry, dependencies, cache, reports);
  return { cache, registry, reports, result, vfs };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('shadow recipe v2 embedded-source authority', () => {
  it('[fault: frozen-assumption] permits nested-host-first cache completion', async () => {
    const fresh = await nestedHostFirstFreshScope();
    const expected = expectedSources('nested');

    await expectEmbeddedAuthority(fresh.vfs, fresh.result, 'nested');
    expect.soft(fresh.registry.packumentReads).toEqual(expected.packuments);
    expect.soft(fresh.registry.tarballReads).toEqual(expected.tarballs);
    expect.soft(fresh.cache.gets).toEqual(expected.cache);
    expect.soft(fresh.vfs.mutations).toEqual(expectedVfsMutations('nested', true));
    expect.soft(fresh.reports).toContain(MATERIALIZATION_LINE);
    expect(fresh.cache.puts[0]).toBe('nested-host@1.0.0');
    exactMultiset(fresh.cache.puts, expected.cache, 'nested: exact cache writes');
  });

  it.each(['root', 'nested'] as const)(
    '[fault: observable-order/provenance-lie] fresh %s consumes the official embedded source without standalone acquisition',
    async (scope) => {
      const fresh = await freshScope(scope);
      const expected = expectedSources(scope);

      await expectEmbeddedAuthority(fresh.vfs, fresh.result, scope);
      expect.soft(fresh.registry.packumentReads).toEqual(expected.packuments);
      expect.soft(fresh.registry.tarballReads).toEqual(expected.tarballs);
      expect.soft(fresh.cache.gets).toEqual(expected.cache);
      exactMultiset(fresh.cache.puts, expected.cache, `${scope}: exact cache writes`);
      expect.soft(fresh.vfs.mutations).toEqual(expectedVfsMutations(scope, true));
      expect.soft(fresh.reports).toContain(MATERIALIZATION_LINE);
    },
  );

  it.each(['root', 'nested'] as const)(
    '[fault: poisoned-cache/provenance-lie] current-protocol %s replay reads the parent cache only and preserves exact bytes',
    async (scope) => {
      const seed = await freshScope(scope);
      const expectedLock = parentOnlyLockfile(seed.result.lockfile, scope);
      const cache = await parentOnlyCache(seed.entries);
      const vfs = new LedgerVfs();
      const lockBytes = await writeProject(vfs, seed.dependencies, expectedLock);
      if (!lockBytes) throw new Error('replay lock bytes are missing');
      vfs.clearLedger();
      const registry = new LedgerRegistry([]);
      const reports: string[] = [];

      const replay = await installFixture(vfs, registry, seed.dependencies, cache, reports);

      await expectEmbeddedAuthority(vfs, replay, scope);
      expect.soft(replay.lockfile, `${scope}: returned lock`).toEqual(expectedLock);
      expect
        .soft(await vfs.readFile('/project/package-lock.json'), `${scope}: raw lock`)
        .toEqual(lockBytes);
      expect.soft(registry.packumentReads, `${scope}: registry packuments`).toEqual([]);
      expect.soft(registry.tarballReads, `${scope}: registry tarballs`).toEqual([]);
      expect
        .soft(cache.gets, `${scope}: exact cache reads`)
        .toEqual(expectedSources(scope, true).cache);
      expect.soft(cache.puts, `${scope}: cache writes`).toEqual([]);
      expect
        .soft(vfs.mutations, `${scope}: exact VFS writes`)
        .toEqual(expectedVfsMutations(scope, false));
      expect.soft(reports, `${scope}: replay reports`).toEqual(seed.reports);
      expect
        .soft(await snapshotTree(vfs, '/project/node_modules'), `${scope}: replay tree`)
        .toEqual(await snapshotTree(seed.vfs, '/project/node_modules'));
    },
  );

  it.each(['root', 'nested'] as const)(
    '[fault: sibling-drift/provenance-lie] generic Eddy %s adopts the parent-only current lock without a child tarball',
    async (scope) => {
      const seed = await freshScope(scope);
      const expectedLock = parentOnlyLockfile(seed.result.lockfile, scope);
      const bundle = await eddyBundleFor(expectedLock, seed.entries);
      const vfs = new LedgerVfs();
      await writeProject(vfs, seed.dependencies);
      vfs.clearLedger();
      const registry = new LedgerRegistry([]);
      const cache = new LedgerCache();
      const reports: string[] = [];
      const fetchSpy = vi
        .spyOn(globalThis, 'fetch')
        .mockResolvedValue(new Response(bundle as unknown as BodyInit));

      const adopted = await installFixture(
        vfs,
        registry,
        seed.dependencies,
        cache,
        reports,
        'https://eddy.test/resolve',
      );

      expect.soft(adopted.source, `${scope}: transport`).toBe('eddy');
      await expectEmbeddedAuthority(vfs, adopted, scope);
      expect.soft(adopted.lockfile, `${scope}: returned lock`).toEqual(expectedLock);
      expect.soft(fetchSpy, `${scope}: one Eddy request`).toHaveBeenCalledTimes(1);
      expect.soft(registry.packumentReads, `${scope}: registry packuments`).toEqual([]);
      expect.soft(registry.tarballReads, `${scope}: registry tarballs`).toEqual([]);
      const expectedCache = expectedSources(scope, true).cache;
      expect
        .soft(cache.gets, `${scope}: exact cache reads`)
        .toEqual([...expectedCache, ...expectedCache]);
      expect.soft(cache.puts, `${scope}: exact cache seeds`).toEqual(expectedCache);
      expect
        .soft(vfs.mutations, `${scope}: exact VFS writes`)
        .toEqual(expectedVfsMutations(scope, true));
      expect.soft(reports, `${scope}: Eddy reports`).toEqual(seed.reports);
      expect
        .soft(await snapshotTree(vfs, '/project/node_modules'), `${scope}: Eddy tree`)
        .toEqual(await snapshotTree(seed.vfs, '/project/node_modules'));
    },
  );

  it.each(
    (['root', 'nested'] as const).flatMap((scope) => [
      {
        scope,
        label: 'version',
        mutate(entry: EmbeddedLockfileEntry): void {
          entry.version = '1.0.2';
        },
      },
      {
        scope,
        label: 'inBundle',
        mutate(entry: EmbeddedLockfileEntry): void {
          entry.inBundle = false;
        },
      },
    ]),
  )(
    '[fault: corrupt-input/provenance-lie] writes $scope child $label as the tarball has it, as npm does',
    async ({ scope, mutate }) => {
      const seed = await freshScope(scope);
      const expectedLock = parentOnlyLockfile(seed.result.lockfile, scope);
      const lock = structuredClone(expectedLock);
      const child = lock.packages[scopePaths(scope).child] as EmbeddedLockfileEntry | undefined;
      if (!child) throw new Error(`${scope} corruption fixture lacks its child lock fact`);
      mutate(child);
      const vfs = new MemoryVfs();
      await writeProject(vfs, seed.dependencies, lock);
      const registry = new LedgerRegistry([]);

      const replay = await installFixture(
        vfs,
        registry,
        seed.dependencies,
        await parentOnlyCache(seed.entries),
        [],
      );

      await expectEmbeddedAuthority(vfs, replay, scope);
      expect(registry.packumentReads).toEqual([]);
      expect(registry.tarballReads).toEqual([]);
      expect(JSON.parse(await vfs.readFileText('/project/package-lock.json'))).toEqual(
        expectedLock,
      );
    },
  );

  // Two installs for each write.
  it(
    '[fault: torn-state] a first install cut off at any write ends in the same tree the next time',
    { timeout: 60_000 },
    async () => {
      const entries = await scopeEntries('nested');
      const dependencies = scopeDependencies('nested');
      /** `cut`: from this write on nothing reaches the disk. */
      const installed = async (cut = Number.POSITIVE_INFINITY) => {
        const vfs = new MemoryVfs();
        await writeProject(vfs, dependencies);
        let [writes, last] = [0, cut];
        for (const change of ['mkdir', 'writeFile', 'rm'] as const) {
          const real = vfs[change].bind(vfs) as (...args: unknown[]) => Promise<void>;
          Object.assign(vfs, {
            [change]: async (...args: unknown[]) => {
              if (writes++ >= last) throw new Error('cut off');
              return real(...args);
            },
          });
        }
        const run = () =>
          installFixture(vfs, new LedgerRegistry(entries), dependencies, new LedgerCache(), []);
        const outcome = await run().then(() => 'installed', String);
        const made = writes;
        if (cut < made) {
          expect(outcome).toContain('cut off');
          last = Number.POSITIVE_INFINITY;
          await run();
        }
        return { tree: Object.keys(await snapshotTree(vfs, '/project')).sort(), made };
      };
      const { tree, made } = await installed();
      expect(made).toBeGreaterThan(20);
      for (let cut = 0; cut < made; cut++)
        expect((await installed(cut)).tree, `${cut}`).toEqual(tree);
    },
  );

  it.each([
    ['of another protocol', { shadowSubstitutions: { protocol: 'bad', applied: [] } }],
    ['that is missing', undefined],
  ])('[fault: provenance-lie] Eddy adopts no complete bundle with a trace %s', async (_, rifty) => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const seed = await freshScope('root');
    const adopt = async (lock: Lockfile) => {
      const vfs = new MemoryVfs();
      await writeProject(vfs, seed.dependencies);
      const bundle = await eddyBundleFor(lock, seed.entries);
      vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(bundle as unknown as BodyInit));
      const registry = new LedgerRegistry(seed.entries);
      return installFixture(
        vfs,
        registry,
        seed.dependencies,
        new LedgerCache(),
        [],
        'https://eddy.test/resolve',
      );
    };
    expect((await adopt(seed.result.lockfile)).source).toBe('eddy');
    const { rifty: _own, ...lock } = seed.result.lockfile as Lockfile & { rifty?: unknown };
    const { source, closureHash } = await adopt({ ...lock, ...(rifty && { rifty }) } as Lockfile);
    expect([source, closureHash]).toEqual(['standard', undefined]);
  });

  it.each(['raw inBundle', 'malformed shadow trace'] as const)(
    '[fault: provenance-lie] generic Eddy keeps %s outside the plan-proven completeness exception',
    async (guard) => {
      vi.spyOn(console, 'warn').mockImplementation(() => {});
      const parent = await registryEntry('embedded-parent', '1.0.0', {
        dependencies: { 'embedded-child': '1.0.0' },
      });
      const child = await registryEntry('embedded-child', '1.0.0');
      const lock = {
        name: 'fixture',
        version: '1.0.0',
        lockfileVersion: 3,
        requires: true,
        packages: {
          '': { version: '1.0.0', dependencies: { 'embedded-parent': '1.0.0' } },
          'node_modules/embedded-parent': {
            version: '1.0.0',
            resolved: parent.manifest.dist.tarball,
            integrity: parent.manifest.dist.integrity,
            dependencies: { 'embedded-child': '1.0.0' },
          },
          'node_modules/embedded-parent/node_modules/embedded-child': {
            version: '1.0.0',
            inBundle: true,
          },
        },
        ...(guard === 'malformed shadow trace'
          ? { rifty: { shadowSubstitutions: { protocol: 'malformed', applied: [] } } }
          : {}),
      } as unknown as Lockfile;
      const bundle = await eddyBundleFor(lock, [parent]);
      const dependencies = { 'embedded-parent': '1.0.0' };
      const vfs = new MemoryVfs();
      await writeProject(vfs, dependencies);
      const registry = new LedgerRegistry([parent, child]);
      const cache = new LedgerCache();
      const reports: string[] = [];
      vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(bundle as unknown as BodyInit));

      const result = await installFixture(
        vfs,
        registry,
        dependencies,
        cache,
        reports,
        'https://eddy.test/resolve',
      );

      expect.soft(result.source).toBe('standard');
      expect.soft(result.closureHash).toBeUndefined();
      expect.soft(registry.packumentReads).toContain('embedded-child');
      expect.soft(registry.tarballReads).toContain(child.manifest.dist.tarball);
      expect.soft(cache.puts).toContain('embedded-child@1.0.0');
      await expect
        .soft(vfs.exists('/project/node_modules/embedded-child/package.json'))
        .resolves.toBe(true);
    },
  );
});
