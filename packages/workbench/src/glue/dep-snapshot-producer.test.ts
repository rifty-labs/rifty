import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { brotliDecompressSync, gunzipSync } from 'node:zlib';
import { compress } from 'brotli-compress';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { triggerPackument } from '../../../npm-client/src/_test-fixtures/trigger-packument.mjs';
import * as workbench from '../index.ts';
import { decodeDepSnapshotTar } from './dep-snapshot-tar.ts';

interface ProducerOptions {
  readonly encoding?: 'gzip' | 'br';
  readonly templateId: string;
  readonly packageJsonText: string;
  readonly packageLockText: string;
  readonly registryUrl: string;
}
interface Produced {
  readonly contentEncoding: 'gzip' | 'br';
  readonly archive: Uint8Array;
  readonly snapshotId: string;
  readonly installArtifactIdentity: string;
}
function producer(): (options: ProducerOptions) => Promise<Produced> {
  const produce = (
    workbench as unknown as {
      produceDependencySnapshot?: (options: ProducerOptions) => Promise<Produced>;
    }
  ).produceDependencySnapshot;
  expect(produce, 'public dependency snapshot producer').toBeTypeOf('function');
  if (!produce) throw new Error('public producer absent');
  return produce;
}
const dependencies = { ms: '^2.0.0' };
const manifest = { name: 'snapshot-consumer', version: '1.0.0', dependencies };
const registryUrl = 'https://configured-registry.test';
const fixtureRoot = new URL('../../../../tests/integration/fixtures/registry/', import.meta.url);
const directories: string[] = [];
async function inputs() {
  const meta = JSON.parse(await readFile(new URL('ms-2.0.0.json', fixtureRoot), 'utf8')) as {
    dist: { upstreamTarball: string; upstreamIntegrity: string };
  };
  const lock = {
    name: manifest.name,
    version: manifest.version,
    lockfileVersion: 3,
    requires: true,
    packages: {
      '': manifest,
      'node_modules/ms': {
        version: '2.0.0',
        resolved: meta.dist.upstreamTarball,
        integrity: meta.dist.upstreamIntegrity,
      },
    } as Record<string, Record<string, unknown>>,
  };
  return {
    lock,
    options: {
      templateId: 'ms-project',
      packageJsonText: JSON.stringify(manifest),
      packageLockText: JSON.stringify(lock),
      registryUrl,
    },
  };
}
async function registry(corrupt = false): Promise<string[]> {
  const requests: string[] = [];
  const versions = ['2.0.0', '2.1.3'];
  const metadata = await Promise.all(
    versions.map(async (version) => {
      const filename = version === '2.0.0' ? 'ms-2.0.0.json' : 'ms.json';
      return JSON.parse(await readFile(new URL(filename, fixtureRoot), 'utf8')) as {
        dist: { upstreamTarball: string; upstreamIntegrity: string };
      };
    }),
  );
  vi.stubGlobal('fetch', async (input: string | URL | Request) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    requests.push(url);
    if (url === `${registryUrl}/ms`)
      return Response.json({
        name: 'ms',
        'dist-tags': { latest: '2.1.3' },
        versions: Object.fromEntries(
          versions.map((version, index) => [
            version,
            {
              name: 'ms',
              version,
              dependencies: {},
              dist: {
                tarball: metadata[index]!.dist.upstreamTarball,
                integrity: metadata[index]!.dist.upstreamIntegrity,
              },
            },
          ]),
        ),
      });
    for (const version of versions) {
      if (url === `${registryUrl}/ms/-/ms-${version}.tgz`) {
        const bytes = await readFile(new URL(`ms-${version}.tgz`, fixtureRoot));
        if (corrupt) bytes[bytes.length - 1] = (bytes[bytes.length - 1] ?? 0) ^ 1;
        return new Response(new Uint8Array(bytes).buffer);
      }
    }
    throw new Error(`Unexpected producer network ${url}`);
  });
  return requests;
}
afterEach(async () => {
  vi.unstubAllGlobals();
  await Promise.all(
    directories.splice(0).map((root) => rm(root, { recursive: true, force: true })),
  );
});
/** The package alone: its own dependencies are no matter of these rows. */
const bareEntry = ({ version, resolved, integrity }: Record<string, unknown>) => ({
  ...{ version, resolved, integrity },
});

describe('public caller-pinned dependency snapshot producer', () => {
  it('composes frozen contents with Brotli without changing the decoded v5 snapshot', async () => {
    const { options } = await inputs();
    await registry();
    const frozenOptions = { ...options, profile: 'frozen' as const };
    const gzip = await producer()(frozenOptions);
    const br = await producer()({ ...frozenOptions, encoding: 'br' });
    const tar = gunzipSync(gzip.archive);
    expect(br.contentEncoding).toBe('br');
    expect(brotliDecompressSync(br.archive)).toEqual(tar);
    expect(br.snapshotId).toBe(gzip.snapshotId);
    expect(decodeDepSnapshotTar(tar)).toMatchObject({
      version: 5,
      profile: 'frozen',
      tarballCache: { files: [] },
    });
  });
  it('takes a lock of version 2 and keeps it', async () => {
    const { options, lock } = await inputs();
    await registry();
    const { version, resolved, integrity } = lock.packages['node_modules/ms']!;
    const old = {
      ...lock,
      lockfileVersion: 2,
      dependencies: { ms: { version, resolved, integrity } },
    };
    const { archive } = await producer()({ ...options, packageLockText: JSON.stringify(old) });
    const { lockfile } = decodeDepSnapshotTar(gunzipSync(archive)) as { lockfile: string };
    expect(JSON.parse(lockfile)).toMatchObject(old);
  });
  it.each(['unknown', 'compact'])(
    'rejects the unknown snapshot profile %s before registry acquisition',
    async (profile) => {
      const { options } = await inputs();
      const requests = await registry();
      await expect(producer()({ ...options, ...{ profile } })).rejects.toThrow(/profile/i);
      expect(requests).toEqual([]);
    },
  );

  it('produces native-decodable Brotli with the same TAR and identities as default gzip', async () => {
    const { options } = await inputs();
    await registry();
    const gzip = await producer()(options);
    const br = await producer()({ ...options, encoding: 'br' });
    const repeated = await producer()({ ...options, encoding: 'br' });
    expect(gzip.contentEncoding).toBe('gzip');
    expect(br.contentEncoding).toBe('br');
    expect(brotliDecompressSync(br.archive)).toEqual(gunzipSync(gzip.archive));
    expect(br.snapshotId).toBe(gzip.snapshotId);
    expect(br.installArtifactIdentity).toBe(gzip.installArtifactIdentity);
    expect(br.archive).toEqual(repeated.archive);
    // The archive is the encoder's one-shot q11 bytes (ADR-0546), though produced in turns.
    expect(br.archive).toEqual(await compress(gunzipSync(gzip.archive), { quality: 11 }));
    expect(Object.isFrozen(br)).toBe(true);
  });
  it('rejects unsupported encoding before registry acquisition', async () => {
    const { options } = await inputs();
    const requests = await registry();
    await expect(producer()({ ...options, encoding: 'zstd' as 'br' })).rejects.toThrow(/encoding/i);
    expect(requests).toEqual([]);
  });
  it('[fault: corrupt-input] Brotli preserves pin and registry-integrity refusal', async () => {
    const { options, lock } = await inputs();
    await registry(true);
    await expect(producer()({ ...options, encoding: 'br' })).rejects.toThrow(/integrity/i);
    await registry();
    Reflect.deleteProperty(lock.packages, 'node_modules/ms');
    await expect(
      producer()({ ...options, encoding: 'br', packageLockText: JSON.stringify(lock) }),
    ).rejects.toThrow(/pin|lock/i);
  });

  it('bakes real locked bytes from the configured registry and emits inspectable reproducible identities', async () => {
    const produce = producer();
    const { options } = await inputs();
    const requests = await registry();
    const first = await produce(options);
    const second = await produce(options);
    expect(first.archive).toEqual(second.archive);
    expect(first.snapshotId).toBe(second.snapshotId);
    const tar = gunzipSync(first.archive);
    expect(first.snapshotId).toBe(`sha256:${createHash('sha256').update(tar).digest('hex')}`);
    expect(first.installArtifactIdentity).toMatch(/^sha256:[0-9a-f]{64}$/);
    const root = await mkdtemp(join(tmpdir(), 'rifty-producer-proof-'));
    directories.push(root);
    await writeFile(join(root, 'snapshot.tar.gz'), first.archive);
    execFileSync('tar', ['-xzf', join(root, 'snapshot.tar.gz'), '-C', root]);
    const installed = JSON.parse(
      await readFile(join(root, 'payload/node_modules/ms/package.json'), 'utf8'),
    ) as { version: string };
    expect(installed.version).toBe('2.0.0');
    const originalFile = execFileSync('tar', [
      '-xzOf',
      new URL('ms-2.0.0.tgz', fixtureRoot).pathname,
      'package/index.js',
    ]);
    expect(await readFile(join(root, 'payload/node_modules/ms/index.js'))).toEqual(originalFile);
    const control = JSON.parse(await readFile(join(root, 'rifty/manifest.json'), 'utf8')) as {
      installArtifactIdentity: string;
    };
    expect(control.installArtifactIdentity).toBe(first.installArtifactIdentity);
    expect(requests.every((url) => url.startsWith(registryUrl))).toBe(true);
    expect(requests.some((url) => url.includes('2.1.3'))).toBe(false);
  });
  // As `npm ci --ignore-scripts`: core-js alone refused every such project in 0.14.0 (#1861).
  it('installs packages and a project that have install scripts, and runs none', async () => {
    const root = await mkdtemp(join(tmpdir(), 'rifty-producer-scripts-'));
    directories.push(root);
    const scripts = { postinstall: "node -e \"fs.writeFileSync('ran', '')\"" };
    const scripted = { name: 'scripted', version: '1.0.0', scripts };
    await mkdir(join(root, 'package'));
    await writeFile(join(root, 'package/package.json'), JSON.stringify(scripted));
    execFileSync('tar', ['-czf', join(root, 'scripted.tgz'), '-C', root, 'package']);
    const tgz = await readFile(join(root, 'scripted.tgz'));
    const tarball = `${registryUrl}/scripted/-/scripted-1.0.0.tgz`;
    vi.stubGlobal('fetch', async (input: string | URL | Request) => {
      const url = input instanceof Request ? input.url : String(input);
      if (url === tarball) return new Response(new Uint8Array(tgz).buffer);
      throw new Error(`Unexpected producer network ${url}`);
    });
    const project = {
      ...{ name: 'scripts-consumer', version: '1.0.0', dependencies: { scripted: '1.0.0' } },
      scripts: { postinstall: 'node setup.js', prepare: 'husky' },
    };
    const entry = {
      version: '1.0.0',
      resolved: tarball,
      integrity: `sha512-${createHash('sha512').update(tgz).digest('base64')}`,
      hasInstallScript: true,
    };
    const { scripts: _own, ...rootEntry } = project;
    const { archive } = await producer()({
      templateId: 'scripts-project',
      packageJsonText: JSON.stringify(project),
      packageLockText: JSON.stringify({
        ...{ name: project.name, version: project.version, lockfileVersion: 3, requires: true },
        packages: { '': rootEntry, 'node_modules/scripted': entry },
      }),
      registryUrl,
    });
    await writeFile(join(root, 'snapshot.tar.gz'), archive);
    execFileSync('tar', ['-xzf', join(root, 'snapshot.tar.gz'), '-C', root]);
    expect(await readdir(join(root, 'payload/node_modules/scripted'))).toEqual(['package.json']);
    const lock = JSON.parse(await readFile(join(root, 'payload/package-lock.json'), 'utf8')) as {
      packages: Record<string, unknown>;
    };
    expect(lock.packages['node_modules/scripted']).toEqual(entry);
  });
  it('refuses an unpinned ordinary output even when root request maps match', async () => {
    const produce = producer();
    const { options, lock } = await inputs();
    Reflect.deleteProperty(lock.packages, 'node_modules/ms');
    await registry();
    await expect(produce({ ...options, packageLockText: JSON.stringify(lock) })).rejects.toThrow(
      /pin|lock/i,
    );
  });
  it('rejects a newly resolved nested ordinary pin while the old hoisted pin remains', async () => {
    const produce = producer();
    const { options, lock } = await inputs();
    const deps = { ms: '2.0.0', debug: '4.4.1' };
    const metadata = JSON.parse(
      await readFile(new URL('debug-4.4.1.json', fixtureRoot), 'utf8'),
    ) as {
      dist: { upstreamTarball: string; upstreamIntegrity: string };
      dependencies: Record<string, string>;
    };
    lock.packages[''] = { ...manifest, dependencies: deps };
    lock.packages['node_modules/debug'] = {
      version: '4.4.1',
      resolved: metadata.dist.upstreamTarball,
      integrity: metadata.dist.upstreamIntegrity,
      dependencies: metadata.dependencies,
    };
    await registry();
    const msFetch = globalThis.fetch;
    vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url === `${registryUrl}/debug/-/debug-4.4.1.tgz`) {
        return new Response(
          new Uint8Array(await readFile(new URL('debug-4.4.1.tgz', fixtureRoot))).buffer,
        );
      }
      return msFetch(input, init);
    });
    await expect(
      produce({
        ...options,
        packageJsonText: JSON.stringify({ ...manifest, dependencies: deps }),
        packageLockText: JSON.stringify(lock),
      }),
    ).rejects.toThrow(/pin|lock/i);
  });
  it('admits only attested native-source replacement and its real bundled bytes', async () => {
    const produce = producer();
    const { options, lock } = await inputs();
    const realLock = JSON.parse(
      await readFile(
        new URL(
          '../../../../tests/e2e/fixtures/npm-lock-replay/vite8/package-lock.json',
          import.meta.url,
        ),
        'utf8',
      ),
    ) as {
      packages: Record<string, Record<string, unknown>>;
    };
    const deps = { lightningcss: '^1.32.0' };
    lock.packages = {
      '': { ...manifest, dependencies: deps },
      'node_modules/lightningcss': bareEntry(realLock.packages['node_modules/lightningcss']!),
    };
    const sourceRoot = new URL('../../../../tools/shadow-registry/src/fixtures/', import.meta.url);
    const source = JSON.parse(
      await readFile(new URL('lightningcss-wasm-1.32.0-registry.json', sourceRoot), 'utf8'),
    ) as {
      dist: { integrity: string };
      name: string;
      version: string;
    };
    const tarball = `${registryUrl}/lightningcss-wasm/-/lightningcss-wasm-1.32.0.tgz`;
    const twin = {
      name: source.name,
      'dist-tags': { latest: source.version },
      versions: { [source.version]: { ...source, dist: { ...source.dist, tarball } } },
    };
    const requests: string[] = [];
    vi.stubGlobal('fetch', async (input: string | URL | Request) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      requests.push(url);
      if (url === `${registryUrl}/lightningcss-wasm`) return Response.json(twin);
      if (url === `${registryUrl}/lightningcss`)
        return Response.json(triggerPackument('lightningcss', twin));
      if (url === tarball)
        return new Response(
          new Uint8Array(await readFile(new URL('lightningcss-wasm-1.32.0.tgz', sourceRoot)))
            .buffer,
        );
      throw new Error(`Unexpected shadow producer fetch ${url}`);
    });
    const result = await produce({
      ...options,
      packageJsonText: JSON.stringify({ ...manifest, dependencies: deps }),
      packageLockText: JSON.stringify(lock),
    });
    const root = await mkdtemp(join(tmpdir(), 'rifty-producer-shadow-'));
    directories.push(root);
    await writeFile(join(root, 'snapshot.tar.gz'), result.archive);
    execFileSync('tar', ['-xzf', join(root, 'snapshot.tar.gz'), '-C', root]);
    const restoredLock = JSON.parse(
      await readFile(join(root, 'payload/package-lock.json'), 'utf8'),
    ) as { packages: Record<string, { version: string; inBundle?: boolean }> };
    expect(restoredLock.packages['node_modules/lightningcss-wasm']?.version).toBe('1.32.0');
    expect(
      restoredLock.packages['node_modules/lightningcss-wasm/node_modules/napi-wasm']?.inBundle,
    ).toBe(true);
    expect(requests).toEqual([
      `${registryUrl}/lightningcss`,
      `${registryUrl}/lightningcss-wasm`,
      tarball,
    ]);
    const expected = execFileSync('tar', [
      '-xzOf',
      new URL('lightningcss-wasm-1.32.0.tgz', sourceRoot).pathname,
      'package/node_modules/napi-wasm/package.json',
    ]);
    expect(
      await readFile(
        join(root, 'payload/node_modules/lightningcss-wasm/node_modules/napi-wasm/package.json'),
      ),
    ).toEqual(expected);
    // Real tar/wasm production is CPU/I/O work; the CI default 5s is not an acceptance bound.
  }, 30_000);
  it('rejects a manifest/lock request mismatch', async () => {
    const produce = producer();
    const { options } = await inputs();
    await registry();
    await expect(
      produce({
        ...options,
        packageJsonText: JSON.stringify({ ...manifest, dependencies: { ms: '^9.0.0' } }),
      }),
    ).rejects.toThrow(/lock/i);
  });
  it.each([1, 2, 4])(
    'rejects unsupported lockfile v%i without producing an archive',
    async (lockfileVersion) => {
      const produce = producer();
      const { options, lock } = await inputs();
      await registry();
      await expect(
        produce({ ...options, packageLockText: JSON.stringify({ ...lock, lockfileVersion }) }),
      ).rejects.toThrow(/lockfile/i);
    },
  );
  it('[fault: poisoned-artifact] rejects tarball integrity failure before emitting bytes', async () => {
    const produce = producer();
    const { options } = await inputs();
    await registry(true);
    await expect(produce(options)).rejects.toThrow(/integrity/i);
  });
  // A twin the caller pinned is replaced by nobody: whatever this install would put there instead is
  // refused, another version (0.0.0 runs in no tier) or another `resolved`.
  it.each([
    ['version the recipe cannot run (0.0.0)', '0.0.0', 'tarball'],
    ['runnable version, moved resolved (mirror)', '1.32.0', 'mirror'],
  ] as const)(
    'rejects a retained acquisition pin drift before emitting an archive: %s',
    async (_case, pin, at) => {
      const produce = producer();
      const { options, lock } = await inputs();
      const realLock = JSON.parse(
        await readFile(
          new URL(
            '../../../../tests/e2e/fixtures/npm-lock-replay/vite8/package-lock.json',
            import.meta.url,
          ),
          'utf8',
        ),
      ) as {
        packages: Record<string, Record<string, unknown>>;
      };
      const deps = { lightningcss: '^1.32.0' };
      lock.packages = {
        '': { ...manifest, dependencies: deps },
        'node_modules/lightningcss': bareEntry(realLock.packages['node_modules/lightningcss']!),
      };
      const sourceRoot = new URL(
        '../../../../tools/shadow-registry/src/fixtures/',
        import.meta.url,
      );
      const source = JSON.parse(
        await readFile(new URL('lightningcss-wasm-1.32.0-registry.json', sourceRoot), 'utf8'),
      ) as {
        dist: { integrity: string };
        name: string;
        version: string;
      };
      const tarball = `${registryUrl}/lightningcss-wasm/-/lightningcss-wasm-1.32.0.tgz`;
      const mirror = `${registryUrl}/mirror/lightningcss-wasm-1.32.0.tgz`;
      const twin = {
        name: source.name,
        'dist-tags': { latest: source.version },
        versions: { [source.version]: { ...source, dist: { ...source.dist, tarball } } },
      };
      const requests: string[] = [];
      vi.stubGlobal('fetch', async (input: string | URL | Request) => {
        const url =
          typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        requests.push(url);
        if (url === `${registryUrl}/lightningcss-wasm`) return Response.json(twin);
        if (url === `${registryUrl}/lightningcss`)
          return Response.json(triggerPackument('lightningcss', twin));
        if (url === tarball || url === mirror)
          return new Response(
            new Uint8Array(await readFile(new URL('lightningcss-wasm-1.32.0.tgz', sourceRoot)))
              .buffer,
          );
        throw new Error(`Unexpected shadow producer fetch ${url}`);
      });
      lock.packages['node_modules/lightningcss-wasm'] = {
        version: pin,
        resolved: at === 'mirror' ? mirror : tarball,
        integrity: source.dist.integrity,
      };
      const outcome = await produce({
        ...options,
        packageJsonText: JSON.stringify({ ...manifest, dependencies: deps }),
        packageLockText: JSON.stringify(lock),
      }).then(
        () => 'emitted',
        (error: unknown) => String(error),
      );
      expect(outcome).toBe(
        'Error: Dependency snapshot requires a caller lockfile pin for node_modules/lightningcss-wasm; refusing newly resolved or changed identity',
      );
    },
  );
});
