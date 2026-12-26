/**
 * Install-time shadow shims (ADR-0188, backlog npm-client/install-time-shadow-shims):
 * internals shims written into the ACTUAL installed dirs (nested included),
 * companion lockstep pins, range gate, and the substitution provenance lines —
 * fresh install AND lockfile replay.
 */
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { internalsShims } from '@riftydev/shadow-registry';
import { MemoryVfs } from '@riftydev/vfs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  inputFixture,
  registryFixture,
  registryUrl,
} from '../../../tests/integration/fixtures/registry/rollup-companions/fixture.mjs';
import {
  TAR_TRAILER,
  buildHeader,
  concat,
  gzip,
  padToBlock,
} from './_test-fixtures/tar-builder.ts';
import { triggerPackument, twinOf } from './_test-fixtures/trigger-packument.mjs';
import { closureHashOf } from './closure-hash.ts';
import { EDDY_BUNDLE_FORMAT, packEddyBundle } from './eddy-bundle.ts';
import { type InstallOptions, install } from './installer.ts';
import { shadowSubstitutionPlanForInstallResult } from './internal/shadow/install-result.ts';
import type { Lockfile } from './linker.ts';
import type { Packument, VersionManifest } from './registry.ts';
import { RegistryClient } from './registry.ts';
import { computeIntegrity } from './tarball-cache.ts';
import { TARBALL_CACHE_ROOT } from './tarball-integrity.ts';

type FixtureManifest = VersionManifest & {
  readonly bundleDependencies?: readonly string[];
};

interface FakeRegistryEntry {
  manifest: FixtureManifest;
  tarball: Uint8Array;
}

interface EntryManifestOptions {
  readonly peerDependencies?: Readonly<Record<string, string>>;
  readonly bundleDependencies?: readonly string[];
}

class FakeRegistry extends RegistryClient {
  private readonly db: Map<string, Map<string, FakeRegistryEntry>>;
  packumentReads = 0;
  tarballReads = 0;

  constructor(db: Map<string, Map<string, FakeRegistryEntry>>) {
    super({ baseUrl: '/fake', fetch: async () => new Response('', { status: 599 }) });
    this.db = db;
  }
  override async getPackument(name: string): Promise<Packument> {
    this.packumentReads++;
    const twin = twinOf(name);
    if (twin && !this.db.has(name)) return triggerPackument(name, this.packument(twin));
    return this.packument(name);
  }
  private packument(name: string): Packument {
    const versions = this.db.get(name);
    if (!versions) throw new Error(`fake registry: no packument for ${name}`);
    const versionsMap: Record<string, VersionManifest> = {};
    for (const [v, entry] of versions) versionsMap[v] = entry.manifest;
    const sorted = [...versions.keys()].sort();
    const latest = sorted[sorted.length - 1] ?? '0.0.0';
    return { name, 'dist-tags': { latest }, versions: versionsMap };
  }
  override async getTarball(tarballUrl: string): Promise<Uint8Array> {
    this.tarballReads++;
    const match = /^https:\/\/fake\.test\/([^/]+)\/(.+)$/.exec(tarballUrl);
    if (!match) throw new Error(`fake registry: bad tarball url ${tarballUrl}`);
    const entry = this.db.get(decodeURIComponent(match[1] ?? ''))?.get(match[2] ?? '');
    if (!entry) throw new Error(`fake registry: no tarball for ${tarballUrl}`);
    return entry.tarball;
  }
}

async function makeEntry(
  name: string,
  version: string,
  dependencies: Record<string, string> = {},
  files: Record<string, string | Uint8Array> = {},
  bin?: VersionManifest['bin'],
  optionalDependencies: Record<string, string> = {},
  manifestOptions: EntryManifestOptions = {},
): Promise<FakeRegistryEntry> {
  const chunks: Uint8Array[] = [];
  const manifestFields = {
    name,
    version,
    dependencies,
    bin,
    optionalDependencies,
    ...(manifestOptions.peerDependencies === undefined
      ? {}
      : { peerDependencies: { ...manifestOptions.peerDependencies } }),
    ...(manifestOptions.bundleDependencies === undefined
      ? {}
      : { bundleDependencies: [...manifestOptions.bundleDependencies] }),
  };
  const packageJson = JSON.stringify(manifestFields);
  for (const [entry, body] of Object.entries({ 'package.json': packageJson, ...files })) {
    const bytes = typeof body === 'string' ? new TextEncoder().encode(body) : body;
    chunks.push(buildHeader(`package/${entry}`, bytes.length), padToBlock(bytes));
  }
  return {
    manifest: {
      ...manifestFields,
      dist: { tarball: `https://fake.test/${encodeURIComponent(name)}/${version}` },
    },
    tarball: await gzip(concat(...chunks, TAR_TRAILER)),
  };
}

function db(
  ...entries: [string, FakeRegistryEntry][]
): Map<string, Map<string, FakeRegistryEntry>> {
  const map = new Map<string, Map<string, FakeRegistryEntry>>();
  for (const [name, entry] of entries) {
    const versions = map.get(name) ?? new Map<string, FakeRegistryEntry>();
    versions.set(entry.manifest.version, entry);
    map.set(name, versions);
  }
  return map;
}

async function readText(vfs: MemoryVfs, path: string): Promise<string> {
  return await vfs.readFileText(path);
}

const REAL_ROLLUP_NATIVE = 'throw new Error("REAL-NATIVE-SENTINEL");';
/** Every rollup since 4 names its native builds. */
const rollup6 = () =>
  makeEntry('rollup', '6.0.0', {}, { 'dist/native.js': REAL_ROLLUP_NATIVE }, undefined, {
    '@rollup/rollup-linux-x64-gnu': '6.0.0',
  });
const rollupWithCompanion = async () =>
  db(
    ['rollup', await makeEntry('rollup', '4.62.2', {}, { 'dist/native.js': REAL_ROLLUP_NATIVE })],
    ['@rollup/wasm-node', await makeEntry('@rollup/wasm-node', '4.62.2')],
  );
const requireFromRegistry = createRequire(
  new URL('../../../tools/shadow-registry/package.json', import.meta.url),
);
const exactEsbuildWasm = new Uint8Array(
  await readFile(requireFromRegistry.resolve('esbuild-wasm/esbuild.wasm')),
);
const exactEsbuildWasmSha256 = createHash('sha256').update(exactEsbuildWasm).digest('hex');

afterEach(() => {
  vi.restoreAllMocks();
});

describe('install-time shadow shims — rollup internals patch + companion', () => {
  const BIN_TARGET = 'dist/bin/rollup';
  const ROLLUP_BIN = { rollup: BIN_TARGET };
  const launcher = (owner: string) => `#!/usr/bin/env node\nimport('../${owner}/${BIN_TARGET}');\n`;

  async function cliEntry(
    name: string,
    version: string,
    dependencies: Record<string, string> = {},
    command = 'rollup',
    optionalDependencies: Record<string, string> = {},
  ) {
    return makeEntry(
      name,
      version,
      dependencies,
      {
        [BIN_TARGET]: '#!/usr/bin/env node\n',
        ...(name === 'rollup' ? { 'dist/native.js': REAL_ROLLUP_NATIVE } : {}),
      },
      { [command]: BIN_TARGET },
      optionalDependencies,
    );
  }

  function putEntry(
    entries: Map<string, Map<string, FakeRegistryEntry>>,
    name: string,
    entry: FakeRegistryEntry,
  ): void {
    entries.set(name, new Map([[entry.manifest.version, entry]]));
  }

  async function installFixture(
    entries: Map<string, Map<string, FakeRegistryEntry>>,
    dependencies: Record<string, string>,
    vfs = new MemoryVfs(),
  ) {
    await vfs.mkdir('/proj', { recursive: true });
    const registry = new FakeRegistry(entries);
    const result = await install('root', '1.0.0', dependencies, {
      vfs,
      cwd: '/proj',
      registry,
    });
    return { registry, result, vfs };
  }

  async function rollupDb(version = '4.62.2') {
    return db(
      ['rollup', await makeEntry('rollup', version, {}, { 'dist/native.js': REAL_ROLLUP_NATIVE })],
      ['@rollup/wasm-node', await makeEntry('@rollup/wasm-node', version)],
    );
  }

  async function claimDb(wasmCommand = 'rollup', wasmDependencies: Record<string, string> = {}) {
    return db(
      ['rollup', await cliEntry('rollup', '4.62.2')],
      [
        '@rollup/wasm-node',
        await cliEntry('@rollup/wasm-node', '4.62.2', wasmDependencies, wasmCommand),
      ],
    );
  }

  it('patches rollup/dist/native.js in place and installs the same-version companion', async () => {
    const vfs = new MemoryVfs();
    await vfs.mkdir('/proj', { recursive: true });
    const lines: string[] = [];
    const result = await install(
      'root',
      '1.0.0',
      { rollup: '4.62.2' },
      {
        vfs,
        cwd: '/proj',
        registry: new FakeRegistry(await rollupDb()),
        onSubstitution: (line) => lines.push(line),
      },
    );

    const native = await readText(vfs, '/proj/node_modules/rollup/dist/native.js');
    expect(native).toContain("require('@rollup/wasm-node/dist/native.js')");
    expect(native).not.toContain('REAL-NATIVE-SENTINEL');
    // Companion joined the walk: installed AND pinned in the lockfile.
    expect(result.lockfile.packages['node_modules/@rollup/wasm-node']?.version).toBe('4.62.2');
    expect(await vfs.exists('/proj/node_modules/@rollup/wasm-node/package.json')).toBe(true);
    expect(lines).toContain('npm: rollup@4.62.2 internals patched from shadow registry');
  });

  // A program beside the install (the starter's Vite) that loads the file unpatched has the owner
  // download the twin node_modules already has, and fails where nobody answers (#1605).
  describe.each([
    ['rollup', '4.62.2', '@rollup/wasm-node', '4.62.2', 'dist/native.js'],
    ['bcrypt', '5.1.1', 'bcryptjs', '3.0.3', 'bcrypt.js'],
  ])('%s has only its patched file on disk', (name, version, twin, twinVersion, file) => {
    const path = `/proj/node_modules/${name}/${file}`;
    const patch = internalsShims[name]!.files[file]!;

    // With a host npm's record of the tree is kept: what it names is not written again.
    const scripts = {
      run: async () => ({ code: 0, signal: null, stdout: '', stderr: '' }),
      rename: async () => {},
      remove: async () => {},
    };

    /** `cut`: the write that fails. Also says what the file was after each write. */
    async function run(
      vfs: MemoryVfs,
      runtimeTier: 'coi' | 'no-coi',
      cut = Number.NaN,
      more: Partial<InstallOptions> = {},
    ) {
      const registry = new FakeRegistry(
        db(
          [name, await makeEntry(name, version, {}, { [file]: REAL_ROLLUP_NATIVE })],
          [twin, await makeEntry(twin, twinVersion)],
        ),
      );
      const seen = new Set<string>();
      let writes = 0;
      const written: string[] = [];
      const writeFile = vfs.writeFile.bind(vfs);
      const spy = vi.spyOn(vfs, 'writeFile').mockImplementation(async (at, data) => {
        if (++writes === cut) throw new Error('cut off');
        await writeFile(at, data);
        written.push(at);
        if (await vfs.exists(path)) seen.add(await readText(vfs, path));
      });
      const options = {
        vfs,
        cwd: '/proj',
        registry,
        runtimeTier,
        onSubstitution: () => {},
        ...more,
      };
      const done = await install('root', '1.0.0', { [name]: version }, options).catch((error) => {
        if (!(writes >= cut)) throw error;
      });
      spy.mockRestore();
      return { seen: [...seen], done, written };
    }
    async function project() {
      const vfs = new MemoryVfs();
      await vfs.mkdir('/proj', { recursive: true });
      return vfs;
    }

    it.each(['coi', 'no-coi'] as const)('in a first and a second install: %s', async (tier) => {
      const vfs = await project();
      expect((await run(vfs, tier)).seen).toEqual([patch]);
      // The published file is what an install of an older rifty, cut off, may have left.
      await vfs.writeFile(path, REAL_ROLLUP_NATIVE);
      expect((await run(vfs, tier)).seen.at(-1)).toBe(patch);
      const again = await run(vfs, tier);
      expect(again.seen).toEqual([patch]);
      // The lock keeps the hash of the tarball, not of what is written in its place.
      const { integrity } = again.done!.lockfile.packages[`node_modules/${name}`]!;
      const { tarball } = await makeEntry(name, version, {}, { [file]: REAL_ROLLUP_NATIVE });
      expect(integrity).toBe(await computeIntegrity(tarball, 'sha512'));
    });

    it('whatever an older rifty wrote there, also where the package is not placed anew', async () => {
      const vfs = await project();
      await run(vfs, 'coi', undefined, { scripts });
      await vfs.writeFile(path, 'an older patch');
      const { written } = await run(vfs, 'coi', undefined, { scripts });
      expect(await readText(vfs, path)).toBe(patch);
      expect(written.filter((at) => at.startsWith(`/proj/node_modules/${name}/`))).toEqual([path]);
    });

    it('in an install cut off at any write, and in the next one', async () => {
      for (const over of ['nothing', 'its own tree']) {
        for (let cut = 1; ; cut += 1) {
          const vfs = await project();
          if (over !== 'nothing') await run(vfs, 'coi');
          const first = await run(vfs, 'coi', cut);
          expect(first.seen, `${over}, write ${cut}`).not.toContain(REAL_ROLLUP_NATIVE);
          if (first.done) break;
          const next = await run(vfs, 'coi');
          expect(next.seen, `${over}, after write ${cut}`).toEqual([patch]);
          expect(await readText(vfs, path)).toBe(patch);
        }
      }
    });
  });

  // `"r": "npm:rollup@5"`, and what an override to `npm:rollup@…` resolves to. Without the shim
  // the alias's own native.js runs, and a browser has no binding for it.
  it('patches a rollup installed under an npm: alias, each version with its own companion', async () => {
    const entries = db();
    for (const name of ['rollup', '@rollup/wasm-node']) {
      const published = await Promise.all(
        ['4.62.2', '5.2.1'].map((version) => cliEntry(name, version)),
      );
      entries.set(name, new Map(published.map((entry) => [entry.manifest.version, entry])));
    }
    const dependencies = { r: 'npm:rollup@^5', rollup: '^4' };
    const { vfs, result: fresh } = await installFixture(entries, dependencies);
    const { result: replayed } = await installFixture(entries, dependencies, vfs);
    expect(replayed.lockfile).toEqual(fresh.lockfile);
    const versionOf = (path: string) => fresh.lockfile.packages[path]?.version;
    for (const [path, version] of [
      ['node_modules/r', '5.2.1'],
      ['node_modules/rollup', '4.62.2'],
    ] as const) {
      expect(versionOf(path)).toBe(version);
      const native = await readText(vfs, `/proj/${path}/dist/native.js`);
      expect(native).toContain("require('@rollup/wasm-node/dist/native.js')");
      // What that `require` finds from the package's own directory.
      expect(
        versionOf(`${path}/node_modules/@rollup/wasm-node`) ??
          versionOf('node_modules/@rollup/wasm-node'),
      ).toBe(version);
    }
    // One command, two claimants: npm 11 gives it to the first path (ADR-0633).
    expect(await readText(vfs, '/proj/node_modules/.bin/rollup')).toBe(launcher('r'));
  });

  // Vite 5 and rollup 4 to rollup 5, or one of two rollups brought to the other's version.
  it('an update that hoists the companion leaves no older one for the rollup to find first', async () => {
    const entries = db();
    for (const name of ['rollup', '@rollup/wasm-node']) {
      const published = await Promise.all(
        ['4.62.2', '5.2.1'].map((version) => cliEntry(name, version)),
      );
      entries.set(name, new Map(published.map((entry) => [entry.manifest.version, entry])));
    }
    const nested = '/proj/node_modules/rollup/node_modules/@rollup/wasm-node';
    const { vfs } = await installFixture(entries, { r: 'npm:rollup@5.2.1', rollup: '4.62.2' });
    expect(await vfs.exists(nested)).toBe(true);
    await installFixture(entries, { r: 'npm:rollup@5.2.1', rollup: '5.2.1' }, vfs);
    expect(await vfs.exists(nested)).toBe(false);
  });

  // No published rollup brings one; the shim would load it.
  it('refuses a rollup that bundles a companion of its own', async () => {
    const rollup = await makeEntry(
      'rollup',
      '4.62.2',
      { '@rollup/wasm-node': '*' },
      {},
      undefined,
      {},
      { bundleDependencies: ['@rollup/wasm-node'] },
    );
    await expect(installFixture(db(['rollup', rollup]), { rollup: '4.62.2' })).rejects.toThrow(
      'npm-client.bundled-twin',
    );
  });

  it('refuses an aliased rollup outside the proven range', async () => {
    const entries = db(['rollup', await rollup6()]);
    await expect(installFixture(entries, { r: 'npm:rollup@6.0.0' })).rejects.toThrow(
      'shadow-registry.rollup@6.0.0',
    );
  });

  it('leaves another package installed as `rollup` as published', async () => {
    const wasm = await makeEntry(
      '@rollup/wasm-node',
      '4.62.2',
      {},
      { 'dist/native.js': REAL_ROLLUP_NATIVE },
    );
    const { vfs, result } = await installFixture(db(['@rollup/wasm-node', wasm]), {
      rollup: 'npm:@rollup/wasm-node@4.62.2',
    });
    expect(await readText(vfs, '/proj/node_modules/rollup/dist/native.js')).toBe(
      REAL_ROLLUP_NATIVE,
    );
    expect(Object.keys(result.lockfile.packages)).toEqual(['', 'node_modules/rollup']);
  });

  it('a resolver reads an aliased package outside a shim range as the walk does: as published', async () => {
    const entries = db(['lightningcss-wasm', await makeEntry('lightningcss-wasm', '1.30.1')]);
    const dependencies = { x: 'npm:lightningcss-wasm@1.30.1' };
    const { vfs, result, registry } = await installFixture(entries, dependencies);
    const again = await install('root', '1.0.0', dependencies, {
      vfs,
      cwd: '/proj',
      registry,
      resolverUrl: 'http://eddy.test',
    });
    expect(again.lockfile).toEqual(result.lockfile);
  });

  // As the registry has them: most rollups before 4 name fsevents in both dependency maps.
  it.each([
    ['2.79.1', { fsevents: '~2.3.2' }],
    ['2.80.0', {}],
    ['3.0.0', { fsevents: '~2.3.2' }],
    ['3.29.4', { fsevents: '~2.3.2' }],
    ['3.29.5', {}],
  ])(
    'installs rollup %s as published: it has no native build to replace',
    async (version, dependencies) => {
      const fsevents = await makeEntry('fsevents', '2.3.3');
      Object.assign(fsevents.manifest, {
        os: ['darwin'],
        scripts: { install: 'node-gyp rebuild' },
      });
      const entries = db(
        [
          'rollup',
          await cliEntry('rollup', version, dependencies, 'rollup', { fsevents: '~2.3.2' }),
        ],
        ['host', await makeEntry('host', '1.0.0', { rollup: version })],
        ['fsevents', fsevents],
      );
      const installed = async (dependencies: Record<string, string>, vfs?: MemoryVfs) => {
        const run = await installFixture(entries, dependencies, vfs);
        expect(Object.keys(run.result.lockfile.packages).sort()).toEqual(
          ['', 'node_modules/fsevents', 'node_modules/host', 'node_modules/rollup'].filter(
            (path) => path !== 'node_modules/host' || dependencies.host,
          ),
        );
        expect(await run.vfs.exists('/proj/node_modules/fsevents')).toBe(false);
        expect(await readText(run.vfs, '/proj/node_modules/rollup/dist/native.js')).toBe(
          REAL_ROLLUP_NATIVE,
        );
        return run.vfs;
      };
      await installed({ rollup: version });
      const project = await installed({ host: '1.0.0' });
      await installed({ host: '1.0.0' }, project);
    },
  );

  it('[fault: provenance-lie / sibling-drift] keeps auto-only metadata truthful across replay and restores ordinary lock demand', async () => {
    const entries = await claimDb('rollup', { helper: '1.0.0' });
    putEntry(entries, 'helper', await cliEntry('helper', '1.0.0', {}, 'helper'));
    const vfs = new MemoryVfs();
    const writes = vi.spyOn(vfs, 'writeFile');
    const { result: fresh } = await installFixture(entries, { rollup: '4.62.2' }, vfs);
    const rollupWrites = () =>
      writes.mock.calls.filter(([path]) => path === '/proj/node_modules/.bin/rollup');
    expect.soft(rollupWrites()).toHaveLength(1);
    expect.soft(await readText(vfs, '/proj/node_modules/.bin/rollup')).toBe(launcher('rollup'));
    expect(await readText(vfs, '/proj/node_modules/.bin/helper')).toBe(launcher('helper'));
    const packageNames = ['rollup', '@rollup/wasm-node'] as const;
    const commandsOf = ({ packages }: typeof fresh) =>
      packageNames.map((name) => packages.find((pkg) => pkg.name === name)?.bin);
    // The companion is rifty's: its manifest and the lock name a command it does not bring.
    expect(commandsOf(fresh)).toEqual([ROLLUP_BIN, undefined]);
    for (const name of packageNames) {
      expect(fresh.lockfile.packages[`node_modules/${name}`]?.bin).toEqual(ROLLUP_BIN);
      expect(
        JSON.parse(await readText(vfs, `/proj/node_modules/${name}/package.json`)),
      ).toMatchObject({ bin: ROLLUP_BIN });
    }
    const metadataPaths = [
      '/proj/package-lock.json',
      ...packageNames.map((name) => `/proj/node_modules/${name}/package.json`),
    ];
    const freshMetadata = await Promise.all(metadataPaths.map((path) => readText(vfs, path)));
    writes.mockClear();
    const { registry: replayRegistry, result: replay } = await installFixture(
      entries,
      { rollup: '4.62.2' },
      vfs,
    );
    expect([replayRegistry.packumentReads, replayRegistry.tarballReads]).toEqual([0, 0]);
    expect.soft(rollupWrites()).toHaveLength(1);
    expect.soft(await readText(vfs, '/proj/node_modules/.bin/rollup')).toBe(launcher('rollup'));
    expect(replay.lockfile).toEqual(fresh.lockfile);
    expect(await Promise.all(metadataPaths.map((path) => readText(vfs, path)))).toEqual(
      freshMetadata,
    );
    expect(commandsOf(replay)).toEqual([ROLLUP_BIN, undefined]);

    const { registry: ordinaryRegistry, result: ordinary } = await installFixture(
      entries,
      { '@rollup/wasm-node': '4.62.2' },
      vfs,
    );
    expect([ordinaryRegistry.packumentReads, ordinaryRegistry.tarballReads]).toEqual([0, 0]);
    expect(await readText(vfs, '/proj/node_modules/.bin/rollup')).toBe(
      launcher('@rollup/wasm-node'),
    );
    expect(ordinary.packages[0]?.bin).toEqual(ROLLUP_BIN);
    expect(ordinary.lockfile.packages['node_modules/@rollup/wasm-node']?.bin).toEqual(ROLLUP_BIN);
  });

  // npm 11.21.3, two packages with one command: the first by path, or the one it did not have before.
  it.each<[string, readonly Record<string, string>[]]>([
    ['together', [{ rollup: '4.62.2', '@rollup/wasm-node': '4.62.2' }]],
    ['later', [{ rollup: '4.62.2' }, { rollup: '4.62.2', '@rollup/wasm-node': '4.62.2' }]],
  ])('a companion the project asks for %s takes the command', async (_, steps) => {
    const vfs = new MemoryVfs();
    for (const step of steps) await installFixture(await claimDb(), step, vfs);
    expect(await readText(vfs, '/proj/node_modules/.bin/rollup')).toBe(
      launcher('@rollup/wasm-node'),
    );
  });

  it.each([
    ['auto then required', { auto: '1.0.0', ordinary: '1.0.0' }, false],
    ['required then auto', { ordinary: '1.0.0', auto: '1.0.0' }, false],
    ['auto then optional', { auto: '1.0.0', ordinary: '1.0.0' }, true],
  ] as const)(
    '[fault: observable-order] retains a later/earlier ordinary edge: %s',
    async (_name, roots, optional) => {
      const entries = await claimDb('wasm-rollup');
      putEntry(entries, 'auto', await makeEntry('auto', '1.0.0', { rollup: '4.62.2' }));
      putEntry(
        entries,
        'ordinary',
        await makeEntry(
          'ordinary',
          '1.0.0',
          optional ? {} : { '@rollup/wasm-node': '4.62.2' },
          {},
          undefined,
          optional ? { '@rollup/wasm-node': '4.62.2' } : {},
        ),
      );
      const { result, vfs } = await installFixture(entries, roots);
      expect(await readText(vfs, '/proj/node_modules/.bin/rollup')).toBe(launcher('rollup'));
      expect(await readText(vfs, '/proj/node_modules/.bin/wasm-rollup')).toBe(
        launcher('@rollup/wasm-node'),
      );
      expect(result.packages.filter(({ name }) => name === '@rollup/wasm-node')).toHaveLength(1);
    },
  );

  it('[fault: lossy-aggregate] tells a companion from the same package asked for, by install path', async () => {
    const entries = db(
      ['rollup', await cliEntry('rollup', '4.63.0')],
      ['rollup', await cliEntry('rollup', '4.62.2')],
      ['@rollup/wasm-node', await cliEntry('@rollup/wasm-node', '4.63.0', {}, 'wasm-rollup')],
      ['@rollup/wasm-node', await cliEntry('@rollup/wasm-node', '4.62.2', {}, 'wasm-rollup')],
      [
        'host',
        await makeEntry('host', '1.0.0', { rollup: '4.62.2', '@rollup/wasm-node': '4.62.2' }),
      ],
    );
    const roots = { rollup: '4.63.0', host: '1.0.0' };
    const vfs = new MemoryVfs();
    for (const _ of ['fresh', 'replay']) {
      const { result } = await installFixture(entries, roots, vfs);
      // npm hoists the one `host` asks for; the other goes under the rollup it is for.
      expect(await readText(vfs, '/proj/node_modules/.bin/wasm-rollup')).toBe(
        launcher('@rollup/wasm-node'),
      );
      expect(await vfs.exists('/proj/node_modules/rollup/node_modules/.bin')).toBe(false);
      expect(
        result.packages
          .filter(({ name }) => name === '@rollup/wasm-node')
          .map(({ installPath, bin }) => [installPath, bin !== undefined]),
      ).toEqual([
        ['node_modules/@rollup/wasm-node', true],
        ['node_modules/rollup/node_modules/@rollup/wasm-node', false],
      ]);
    }
  });

  it('patches a NESTED rollup copy at its actual install path with a lockstep companion', async () => {
    const vfs = new MemoryVfs();
    await vfs.mkdir('/proj', { recursive: true });
    const registry = new FakeRegistry(
      db(
        [
          'rollup',
          await makeEntry('rollup', '4.63.0', {}, { 'dist/native.js': REAL_ROLLUP_NATIVE }),
        ],
        [
          'rollup',
          await makeEntry('rollup', '4.62.2', {}, { 'dist/native.js': REAL_ROLLUP_NATIVE }),
        ],
        ['@rollup/wasm-node', await makeEntry('@rollup/wasm-node', '4.63.0')],
        ['@rollup/wasm-node', await makeEntry('@rollup/wasm-node', '4.62.2')],
        ['uses-old-rollup', await makeEntry('uses-old-rollup', '1.0.0', { rollup: '4.62.2' })],
      ),
    );
    const lines: string[] = [];
    await install(
      'root',
      '1.0.0',
      { rollup: '4.63.0', 'uses-old-rollup': '1.0.0' },
      {
        vfs,
        cwd: '/proj',
        registry,
        onSubstitution: (line) => lines.push(line),
      },
    );

    const nestedNative = await readText(
      vfs,
      '/proj/node_modules/uses-old-rollup/node_modules/rollup/dist/native.js',
    );
    expect(nestedNative).toContain("require('@rollup/wasm-node/dist/native.js')");
    // Each copy got its own same-version companion, resolvable by walk-up.
    expect(await vfs.exists('/proj/node_modules/@rollup/wasm-node/package.json')).toBe(true);
    expect(
      await vfs.exists(
        '/proj/node_modules/uses-old-rollup/node_modules/@rollup/wasm-node/package.json',
      ),
    ).toBe(true);
    expect(lines).toContain('npm: rollup@4.63.0 internals patched from shadow registry');
    expect(lines).toContain('npm: rollup@4.62.2 internals patched from shadow registry');
  });

  it('throws NotImplementedError for a rollup version outside the proven shim range', async () => {
    const vfs = new MemoryVfs();
    await vfs.mkdir('/proj', { recursive: true });
    const registry = new FakeRegistry(db(['rollup', await rollup6()]));
    await expect(
      install('root', '1.0.0', { rollup: '6.0.0' }, { vfs, cwd: '/proj', registry }),
    ).rejects.toMatchObject({
      name: 'NotImplementedError',
      message: expect.stringContaining('shadow-registry.rollup@6.0.0'),
    });
  });

  it('keeps a locked unsupported root optional non-fatal with Eddy configured', async () => {
    const vfs = new MemoryVfs();
    await vfs.mkdir('/proj', { recursive: true });
    const stable = await makeEntry('stable', '1.0.0');
    const unsupported = await rollup6();
    const registry = new FakeRegistry(db(['stable', stable], ['rollup', unsupported]));
    await install('root', '1.0.0', { stable: '1.0.0' }, { vfs, cwd: '/proj', registry });
    const lockfile = JSON.parse(await readText(vfs, '/proj/package-lock.json')) as {
      packages: Record<
        string,
        {
          version: string;
          dependencies?: Record<string, string>;
          optionalDependencies?: Record<string, string>;
          resolved?: string;
          integrity?: string;
        }
      >;
    };
    const root = lockfile.packages[''];
    if (!root) throw new Error('test setup: root lockfile entry missing');
    root.dependencies = { ...root.dependencies, rollup: '6.0.0' };
    lockfile.packages['node_modules/rollup'] = {
      version: '6.0.0',
      optionalDependencies: unsupported.manifest.optionalDependencies,
      resolved: unsupported.manifest.dist.tarball,
      integrity: await computeIntegrity(unsupported.tarball),
    };
    await vfs.writeFile('/proj/package-lock.json', JSON.stringify(lockfile));
    await vfs.writeFile(
      '/proj/package.json',
      JSON.stringify({
        name: 'root',
        version: '1.0.0',
        dependencies: { stable: '1.0.0' },
        optionalDependencies: { rollup: '6.0.0' },
      }),
    );
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('expected Eddy fallback'));

    const result = await install({
      vfs,
      cwd: '/proj',
      registry,
      resolverUrl: 'https://eddy.invalid/resolve',
    });

    expect(result.packages.map(({ name }) => name)).toEqual(['stable']);
    expect(await vfs.exists('/proj/node_modules/rollup/package.json')).toBe(false);
    expect(warn.mock.calls.map(([message]) => String(message))).toContainEqual(
      expect.stringContaining('optional dependency rollup@6.0.0 of root could not be installed'),
    );
  });

  it('[fault: provenance-lie] declines an Eddy bundle missing a surviving optional root tarball', async () => {
    const vfs = new MemoryVfs();
    await vfs.mkdir('/proj', { recursive: true });
    await vfs.writeFile(
      '/proj/package.json',
      JSON.stringify({
        name: 'root',
        version: '1.0.0',
        optionalDependencies: { 'optional-root': '1.0.0' },
      }),
    );
    const optionalRoot = await makeEntry('optional-root', '1.0.0');
    const lockfile: Lockfile = {
      name: 'root',
      version: '1.0.0',
      lockfileVersion: 3,
      requires: true,
      packages: {
        '': { version: '1.0.0', optionalDependencies: { 'optional-root': '1.0.0' } },
        'node_modules/optional-root': {
          version: '1.0.0',
          resolved: optionalRoot.manifest.dist.tarball,
          integrity: await computeIntegrity(optionalRoot.tarball),
        },
      },
    };
    const closureHash = await closureHashOf(lockfile);
    const bundle = packEddyBundle({
      manifest: {
        format: EDDY_BUNDLE_FORMAT,
        npmClientVersion: '0.1.0-test',
        asOf: {
          resolvedAt: '2026-07-19T00:00:00.000Z',
          registry: 'https://registry.test',
          closureHash,
        },
        tarballs: [],
      },
      lockfileText: JSON.stringify(lockfile),
      tarballs: [],
    });
    const registry = new FakeRegistry(db(['optional-root', optionalRoot]));
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(bundle as unknown as BodyInit));
    vi.spyOn(console, 'warn').mockImplementation(() => {});

    const result = await install({
      vfs,
      cwd: '/proj',
      registry,
      resolverUrl: 'https://eddy.invalid/resolve',
    });

    expect(result.source ?? 'standard').toBe('standard');
    expect(result.provenance.eddyFallback?.reason).toBe(
      'post: bundle omits the tarball for optional-root@1.0.0',
    );
    expect(result.provenance.packages).toContainEqual({
      name: 'optional-root',
      version: '1.0.0',
      transport: 'registry',
    });
    expect(result.packages.map(({ name }) => name)).toEqual(['optional-root']);
  });

  it('[fault: provenance-lie] leaves out an optional package with all it brought when a dependency of it is refused', async () => {
    const vfs = new MemoryVfs();
    await vfs.mkdir('/proj', { recursive: true });
    await vfs.writeFile(
      '/proj/package.json',
      JSON.stringify({
        name: 'root',
        version: '1.0.0',
        optionalDependencies: { 'optional-root': '1.0.0' },
        overrides: { foo: 'bar@2.0.0' },
      }),
    );
    const optionalRoot = await makeEntry('optional-root', '1.0.0', {
      foo: '1.0.0',
      rollup: '6.0.0',
    });
    const bar = await makeEntry('bar', '2.0.0');
    const unsupported = await rollup6();
    const optionalIntegrity = await computeIntegrity(optionalRoot.tarball);
    const lockfile: Lockfile = {
      name: 'root',
      version: '1.0.0',
      lockfileVersion: 3,
      requires: true,
      packages: {
        '': { version: '1.0.0', dependencies: { 'optional-root': '1.0.0' } },
        'node_modules/optional-root': {
          version: '1.0.0',
          // Order is the fault: `foo` proves metadata ownership before the
          // later unsupported child stops the optional traversal.
          dependencies: { foo: '1.0.0', rollup: '6.0.0' },
          resolved: optionalRoot.manifest.dist.tarball,
          integrity: optionalIntegrity,
        },
        'node_modules/rollup': {
          version: '6.0.0',
          dependencies: {},
          optionalDependencies: unsupported.manifest.optionalDependencies,
          resolved: unsupported.manifest.dist.tarball,
          integrity: await computeIntegrity(unsupported.tarball),
        },
      },
    };
    const tarballEntry = {
      file: 'tarballs/optional-root-1.0.0.tgz',
      name: 'optional-root',
      version: '1.0.0',
      integrity: optionalIntegrity,
    };
    const bundle = packEddyBundle({
      manifest: {
        format: EDDY_BUNDLE_FORMAT,
        npmClientVersion: '0.1.0-test',
        asOf: {
          resolvedAt: '2026-07-19T00:00:00.000Z',
          registry: 'https://registry.test',
          closureHash: await closureHashOf(lockfile),
        },
        tarballs: [tarballEntry],
      },
      lockfileText: JSON.stringify(lockfile),
      tarballs: [{ entry: tarballEntry, bytes: optionalRoot.tarball }],
    });
    const registry = new FakeRegistry(
      db(['optional-root', optionalRoot], ['bar', bar], ['rollup', unsupported]),
    );
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(bundle as unknown as BodyInit));
    vi.spyOn(console, 'warn').mockImplementation(() => {});

    const result = await install({
      vfs,
      cwd: '/proj',
      registry,
      resolverUrl: 'https://eddy.invalid/resolve',
    });

    expect(result.source ?? 'standard').toBe('standard');
    expect(result.provenance.eddyFallback?.reason).toMatch(
      /bundle lockfile does not cover the request|override forces a re-resolve/,
    );
    expect(result.packages).toEqual([]);
    expect(await vfs.readdir('/proj/node_modules')).toEqual([]);
  });

  it('acquires a missing pre-shim companion through the configured registry (ADR-0399)', async () => {
    const vfs = new MemoryVfs();
    await vfs.mkdir('/proj', { recursive: true });
    const input = await inputFixture('root');
    await vfs.writeFile('/proj/package.json', input.packageJsonText);
    await vfs.writeFile('/proj/package-lock.json', input.packageLockText);
    const http = await registryFixture();
    const result = await install({
      vfs,
      cwd: '/proj',
      registry: new RegistryClient({ baseUrl: registryUrl, fetch: http.fetch, maxRetries: 0 }),
    });
    expect(result.provenance.resolution).toBe('metadata');
    expect(result.lockfile.packages['node_modules/@rollup/wasm-node']?.version).toBe('4.63.1');
    expect(http.requests.some(({ url }) => url.endsWith('/wasm-node-4.63.1.tgz'))).toBe(true);
  });

  it.each([
    '{"optionalDependencies":{"rollup":"4.63.1"}}',
    '{"optionalDependencies":{"r":"npm:rollup@4.63.1"}}',
  ])('%s, its companion cannot be downloaded: fails before beforeLink', async (packageJson) => {
    const vfs = new MemoryVfs();
    await vfs.mkdir('/proj', { recursive: true });
    await vfs.writeFile('/proj/package.json', packageJson);
    const http = await registryFixture();
    const beforeLink = vi.fn();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const fetch = async (url: string, init?: RequestInit) =>
      url.includes('wasm-node') ? new Response('down', { status: 503 }) : http.fetch(url, init);

    await expect(
      install({
        vfs,
        cwd: '/proj',
        beforeLink,
        registry: new RegistryClient({ baseUrl: registryUrl, fetch, maxRetries: 0 }),
      }),
    ).rejects.toSatisfy(
      // Not EBROKENLOCK: no lock is at fault, and that code tells the user to delete theirs.
      (error: Error & { code?: string }) =>
        /@rollup\/wasm-node@4\.63\.1.*could not be downloaded/.test(error.message) &&
        error.code === undefined,
    );

    expect(beforeLink).not.toHaveBeenCalled();
    expect(await vfs.exists('/proj/node_modules')).toBe(false);
  });

  it('a sound lock whose optional companion cannot be downloaded: says so, before bins and beforeLink', async () => {
    const packageJson = '{"optionalDependencies":{"rollup":"4.63.1"}}';
    const http = await registryFixture();
    const first = new MemoryVfs();
    await first.mkdir('/proj', { recursive: true });
    await first.writeFile('/proj/package.json', packageJson);
    const online = new RegistryClient({ baseUrl: registryUrl, fetch: http.fetch, maxRetries: 0 });
    await install({ vfs: first, cwd: '/proj', registry: online });
    const vfs = new MemoryVfs();
    await vfs.mkdir('/proj', { recursive: true });
    await vfs.writeFile('/proj/package.json', packageJson);
    const lock = await first.readFileText('/proj/package-lock.json');
    await vfs.writeFile('/proj/package-lock.json', lock);
    const beforeLink = vi.fn();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const fetch = async (url: string, init?: RequestInit) =>
      url.includes('wasm-node') ? new Response('down', { status: 503 }) : http.fetch(url, init);

    await expect(
      install({
        vfs,
        cwd: '/proj',
        beforeLink,
        registry: new RegistryClient({ baseUrl: registryUrl, fetch, maxRetries: 0 }),
      }),
    ).rejects.toSatisfy(
      (error: Error & { code?: string }) =>
        /@rollup\/wasm-node@4\.63\.1.*could not be downloaded/.test(error.message) &&
        error.code === undefined,
    );

    expect(beforeLink).not.toHaveBeenCalled();
    expect(await vfs.readFileText('/proj/package-lock.json')).toBe(lock);
    await install({ vfs, cwd: '/proj', registry: online });
    expect(await vfs.exists('/proj/node_modules/@rollup/wasm-node')).toBe(true);
  });
});

describe('shadow substitutions — registry twins + retained legacy redirects', () => {
  it.each([
    ['rollup', '@rollup/wasm-node', 'dist/native.js', () => rollupWithCompanion()],
    ['esbuild', 'esbuild-wasm', 'lib/main.cjs', () => esbuildDb()],
  ])(
    'an installed optional %s stays whole when %s cannot be downloaded now',
    async (name, twin, file, entries) => {
      const vfs = new MemoryVfs();
      await vfs.mkdir('/proj', { recursive: true });
      const published = await entries();
      published.set('plain', new Map([['1.0.0', await makeEntry('plain', '1.0.0')]]));
      const registry = new FakeRegistry(published);
      const run = async (dependencies: object) => {
        const optionalDependencies = { [name]: '*' };
        await vfs.writeFile(
          '/proj/package.json',
          JSON.stringify({ dependencies, optionalDependencies }),
        );
        return install({ vfs, cwd: '/proj', registry, onSubstitution: () => {} });
      };
      const first = await run({});
      const patched = await readText(vfs, `/proj/node_modules/${name}/${file}`);
      await vfs.rm(TARBALL_CACHE_ROOT, { recursive: true });
      vi.spyOn(registry, 'getTarball').mockImplementation(async (url) => {
        if (url.includes(encodeURIComponent(twin))) throw new Error('503');
        return (published.get('plain') ?? published.get(name))!.get('1.0.0')!.tarball;
      });
      const second = await run({ plain: '1.0.0' });
      expect(await vfs.exists('/proj/node_modules/plain/package.json')).toBe(true);
      expect(await readText(vfs, `/proj/node_modules/${name}/${file}`)).toBe(patched);
      expect(await vfs.exists(`/proj/node_modules/${twin}/package.json`)).toBe(true);
      for (const path of [name, twin].map((at) => `node_modules/${at}`))
        expect(second.lockfile.packages[path]).toEqual(first.lockfile.packages[path]);
    },
  );

  async function esbuildDb() {
    return db(
      [
        'esbuild-wasm',
        await makeEntry(
          'esbuild-wasm',
          '0.28.0',
          {},
          { 'esbuild.wasm': exactEsbuildWasm },
          undefined,
          {},
          { peerDependencies: {}, bundleDependencies: [] },
        ),
      ],
      ['user-esbuild-target', await makeEntry('user-esbuild-target', '0.28.0')],
      ['viteish', await makeEntry('viteish', '1.0.0', { esbuild: '^0.28.0' })],
      ['viteish-old', await makeEntry('viteish-old', '1.0.0', { esbuild: '0.21.5' })],
    );
  }

  const MATERIALIZE_LINE =
    'npm: esbuild@^0.28.0 materialized from shadow registry (rifty.shadow-substitution.esbuild.v2)';

  it('materializes esbuild over its exact registry twin on fresh + offline replay', async () => {
    const vfs = new MemoryVfs();
    await vfs.mkdir('/proj', { recursive: true });
    const registry = new FakeRegistry(await esbuildDb());
    const fresh: string[] = [];
    await install(
      'root',
      '1.0.0',
      { esbuild: '^0.28.0' },
      {
        vfs,
        cwd: '/proj',
        registry,
        onSubstitution: (line) => fresh.push(line),
      },
    );

    const aliasMain = await readText(vfs, '/proj/node_modules/esbuild/lib/main.cjs');
    expect(aliasMain).toContain('__riftyShadowRegistry?.esbuild');
    expect(await readText(vfs, '/proj/node_modules/esbuild/package.json')).toContain('"esbuild"');
    const wasm = await vfs.readFile('/proj/node_modules/esbuild-wasm/esbuild.wasm');
    expect(wasm.byteLength).toBe(13_918_738);
    expect(createHash('sha256').update(wasm).digest('hex')).toBe(exactEsbuildWasmSha256);
    expect(registry.packumentReads).toBe(2);
    expect(registry.tarballReads).toBe(1);
    expect(fresh).toContain(MATERIALIZE_LINE);

    // Replay (lockfile fast path): same lines, byte-identical shim files.
    const replay: string[] = [];
    await install(
      'root',
      '1.0.0',
      { esbuild: '^0.28.0' },
      {
        vfs,
        cwd: '/proj',
        registry,
        onSubstitution: (line) => replay.push(line),
      },
    );
    expect(replay).toContain(MATERIALIZE_LINE);
    expect(await readText(vfs, '/proj/node_modules/esbuild/lib/main.cjs')).toBe(aliasMain);
    expect(await vfs.readFile('/proj/node_modules/esbuild-wasm/esbuild.wasm')).toEqual(wasm);
    expect(registry.packumentReads).toBe(2);
    expect(registry.tarballReads).toBe(1);
  });

  it.each([
    { 'esbuild-wasm': '0.28.0', esbuild: '^0.28.0' },
    { esbuild: '^0.28.0', 'esbuild-wasm': '0.28.0' },
  ])('beside its twin asked for by the project: %j', async (dependencies) => {
    const vfs = new MemoryVfs();
    await vfs.mkdir('/proj', { recursive: true });
    const registry = new FakeRegistry(await esbuildDb());
    const run = async () => {
      const said: string[] = [];
      const onSubstitution = (line: string) => said.push(line);
      await install('root', '1.0.0', dependencies, {
        ...{ vfs, cwd: '/proj', registry, onSubstitution },
      });
      expect(said).toContain(MATERIALIZE_LINE);
      return await readText(vfs, '/proj/package-lock.json');
    };
    const lock = await run();
    const { packages, rifty } = JSON.parse(lock);
    expect(Object.keys(packages)).toEqual([
      '',
      'node_modules/esbuild',
      'node_modules/esbuild-wasm',
    ]);
    expect(rifty.shadowSubstitutions.applied).toHaveLength(1);
    expect(await run()).toBe(lock);
  });

  it('materializes a transitive registry-twin recipe on fresh AND replay', async () => {
    const vfs = new MemoryVfs();
    await vfs.mkdir('/proj', { recursive: true });
    const registry = new FakeRegistry(await esbuildDb());
    const fresh: string[] = [];
    const first = await install(
      'root',
      '1.0.0',
      { viteish: '1.0.0' },
      {
        vfs,
        cwd: '/proj',
        registry,
        onSubstitution: (line) => fresh.push(line),
      },
    );
    expect(fresh).toContain(MATERIALIZE_LINE);
    const firstMain = await vfs.readFile('/proj/node_modules/esbuild/lib/main.cjs');
    const firstBin = await vfs.readFile('/proj/node_modules/esbuild/bin/esbuild');
    const firstWasm = await vfs.readFile('/proj/node_modules/esbuild-wasm/esbuild.wasm');
    expect(firstWasm.byteLength).toBe(13_918_738);
    expect(createHash('sha256').update(firstWasm).digest('hex')).toBe(exactEsbuildWasmSha256);
    expect(first.lockfile.packages['node_modules/esbuild']).toMatchObject({
      version: '0.28.0',
      bin: { esbuild: 'bin/esbuild' },
      riftyShadowRecipe: 'rifty.shadow-substitution.esbuild.v2',
    });
    expect(first.lockfile.packages['node_modules/esbuild-wasm']).toMatchObject({
      version: '0.28.0',
      resolved: 'https://fake.test/esbuild-wasm/0.28.0',
      integrity: expect.stringMatching(/^sha512-/u),
    });
    expect(first.lockfile.rifty?.shadowSubstitutions.applied).toHaveLength(1);
    expect(shadowSubstitutionPlanForInstallResult(first)).toMatchObject({
      bindings: [
        {
          adapterId: 'rifty.runtime-adapter.esbuild.v1',
          packagePath: 'node_modules/esbuild-wasm',
        },
      ],
    });
    expect(registry.packumentReads).toBe(3);
    expect(registry.tarballReads).toBe(2);

    const replay: string[] = [];
    const second = await install(
      'root',
      '1.0.0',
      { viteish: '1.0.0' },
      {
        vfs,
        cwd: '/proj',
        registry,
        onSubstitution: (line) => replay.push(line),
      },
    );
    expect(replay).toContain(MATERIALIZE_LINE);
    expect(second.lockfile).toEqual(first.lockfile);
    expect(shadowSubstitutionPlanForInstallResult(second)).toEqual(
      shadowSubstitutionPlanForInstallResult(first),
    );
    expect(await vfs.readFile('/proj/node_modules/esbuild/lib/main.cjs')).toEqual(firstMain);
    expect(await vfs.readFile('/proj/node_modules/esbuild/bin/esbuild')).toEqual(firstBin);
    expect(await vfs.readFile('/proj/node_modules/esbuild-wasm/esbuild.wasm')).toEqual(firstWasm);
    expect(registry.packumentReads).toBe(3);
    expect(registry.tarballReads).toBe(2);
  });

  it('attests and replays the registry-backed lightningcss recipe', async () => {
    const vfs = new MemoryVfs();
    await vfs.mkdir('/proj', { recursive: true });
    const recipeId = 'rifty.shadow-substitution.lightningcss.v2';
    const materializeLine = `npm: lightningcss@^1.32.0 materialized from shadow registry (${recipeId})`;
    const registry = new FakeRegistry(
      db(
        [
          'lightningcss-wasm',
          await makeEntry(
            'lightningcss-wasm',
            '1.32.0',
            { 'napi-wasm': '^1.0.1' },
            {
              'index.js': 'module.exports = { transform() {} };',
              'node_modules/napi-wasm/package.json': JSON.stringify({
                name: 'napi-wasm',
                version: '1.1.3',
              }),
              'node_modules/napi-wasm/index.js': 'module.exports = "bundled napi-wasm";\n',
            },
            undefined,
            {},
            { peerDependencies: {}, bundleDependencies: ['napi-wasm'] },
          ),
        ],
        ['napi-wasm', await makeEntry('napi-wasm', '1.1.3')],
      ),
    );

    const freshTrace: string[] = [];
    const first = await install(
      'root',
      '1.0.0',
      { lightningcss: '^1.32.0' },
      { vfs, cwd: '/proj', registry, onSubstitution: (line) => freshTrace.push(line) },
    );
    expect(first.lockfile.packages['node_modules/lightningcss']).toMatchObject({
      version: '1.32.0',
      riftyShadowRecipe: recipeId,
    });
    expect(first.lockfile.packages['node_modules/lightningcss-wasm']).toMatchObject({
      version: '1.32.0',
    });
    expect(
      first.lockfile.rifty?.shadowSubstitutions.applied.map(
        (substitution) => substitution.substitutionId,
      ),
    ).toEqual([recipeId]);
    expect(freshTrace).toContain(materializeLine);
    expect(freshTrace.filter((line) => line.includes('internals patched'))).toEqual([]);
    expect(await readText(vfs, '/proj/node_modules/lightningcss/index.mjs')).toContain(
      "from 'lightningcss-wasm'",
    );
    expect(first.lockfile.rifty?.shadowSubstitutions.applied).toEqual(
      expect.arrayContaining([expect.objectContaining({ substitutionId: recipeId })]),
    );

    const packument = vi.spyOn(registry, 'getPackument');
    const replayTrace: string[] = [];
    const replay = await install(
      'root',
      '1.0.0',
      { lightningcss: '^1.32.0' },
      { vfs, cwd: '/proj', registry, onSubstitution: (line) => replayTrace.push(line) },
    );
    expect(packument).not.toHaveBeenCalled();
    expect(replayTrace).toEqual(freshTrace);
    expect(replay.lockfile.rifty?.shadowSubstitutions).toEqual(
      first.lockfile.rifty?.shadowSubstitutions,
    );
    expect(await readText(vfs, '/proj/node_modules/lightningcss/index.cjs')).toContain(
      "require('lightningcss-wasm')",
    );
  });

  const UNSUPPORTED_REQUEST = '0.21.5';
  const unsupportedRequestError = {
    name: 'NotImplementedError',
    feature: 'esbuild.version',
  };

  it('refuses a direct registry-twin substitution when the request excludes exact esbuild 0.28.0', async () => {
    const vfs = new MemoryVfs();
    await vfs.mkdir('/proj', { recursive: true });
    const lines: string[] = [];

    await expect(
      install(
        'root',
        '1.0.0',
        { esbuild: UNSUPPORTED_REQUEST },
        {
          vfs,
          cwd: '/proj',
          registry: new FakeRegistry(await esbuildDb()),
          onSubstitution: (line) => lines.push(line),
        },
      ),
    ).rejects.toMatchObject(unsupportedRequestError);
    expect(lines).toEqual([]);
    expect(await vfs.exists('/proj/node_modules/esbuild/package.json')).toBe(false);
  });

  it('refuses a direct registry-twin substitution on replay when the request excludes exact esbuild 0.28.0', async () => {
    const vfs = new MemoryVfs();
    await vfs.mkdir('/proj', { recursive: true });
    const registry = new FakeRegistry(await esbuildDb());
    await install('root', '1.0.0', { esbuild: '^0.28.0' }, { vfs, cwd: '/proj', registry });
    const aliasBefore = await readText(vfs, '/proj/node_modules/esbuild/lib/main.cjs');
    const packument = vi.spyOn(registry, 'getPackument');
    const lines: string[] = [];

    await expect(
      install(
        'root',
        '1.0.0',
        { esbuild: UNSUPPORTED_REQUEST },
        { vfs, cwd: '/proj', registry, onSubstitution: (line) => lines.push(line) },
      ),
    ).rejects.toMatchObject(unsupportedRequestError);
    expect(packument).not.toHaveBeenCalled();
    expect(lines).toEqual([]);
    expect(await readText(vfs, '/proj/node_modules/esbuild/lib/main.cjs')).toBe(aliasBefore);
  });

  it('refuses a transitive registry-twin substitution outside its exact recipe', async () => {
    const vfs = new MemoryVfs();
    await vfs.mkdir('/proj', { recursive: true });
    const lines: string[] = [];

    await expect(
      install(
        'root',
        '1.0.0',
        { 'viteish-old': '1.0.0' },
        {
          vfs,
          cwd: '/proj',
          registry: new FakeRegistry(await esbuildDb()),
          onSubstitution: (line) => lines.push(line),
        },
      ),
    ).rejects.toMatchObject(unsupportedRequestError);
    expect(lines).toEqual([]);
    expect(await vfs.exists('/proj/node_modules/esbuild/package.json')).toBe(false);
  });

  it('refuses transitive replay when the recorded request drifts outside the recipe', async () => {
    const vfs = new MemoryVfs();
    await vfs.mkdir('/proj', { recursive: true });
    const registry = new FakeRegistry(await esbuildDb());
    await install('root', '1.0.0', { viteish: '1.0.0' }, { vfs, cwd: '/proj', registry });
    const lockfile = JSON.parse(await readText(vfs, '/proj/package-lock.json')) as {
      packages: Record<string, { dependencies?: Record<string, string> }>;
    };
    const viteish = lockfile.packages['node_modules/viteish'];
    if (!viteish?.dependencies)
      throw new Error('test setup: viteish lockfile dependencies missing');
    viteish.dependencies.esbuild = UNSUPPORTED_REQUEST;
    await vfs.writeFile('/proj/package-lock.json', JSON.stringify(lockfile));
    const aliasBefore = await readText(vfs, '/proj/node_modules/esbuild/lib/main.cjs');
    const packument = vi.spyOn(registry, 'getPackument');
    const lines: string[] = [];

    await expect(
      install(
        'root',
        '1.0.0',
        { viteish: '1.0.0' },
        { vfs, cwd: '/proj', registry, onSubstitution: (line) => lines.push(line) },
      ),
    ).rejects.toMatchObject(unsupportedRequestError);
    expect(packument).not.toHaveBeenCalled();
    expect(lines).toEqual([]);
    expect(await readText(vfs, '/proj/node_modules/esbuild/lib/main.cjs')).toBe(aliasBefore);
  });

  it('lets an explicit user target bypass built-in registry-twin policy without shadow attribution', async () => {
    const vfs = new MemoryVfs();
    await vfs.mkdir('/proj', { recursive: true });
    const registry = new FakeRegistry(await esbuildDb());
    const overrides = { esbuild: 'user-esbuild-target@0.28.0' };
    const fresh: string[] = [];

    await install(
      'root',
      '1.0.0',
      { esbuild: UNSUPPORTED_REQUEST },
      {
        vfs,
        cwd: '/proj',
        registry,
        overrides,
        onSubstitution: (line) => fresh.push(line),
      },
    );
    expect(fresh).toEqual([]);

    const replay: string[] = [];
    await install(
      'root',
      '1.0.0',
      { esbuild: UNSUPPORTED_REQUEST },
      {
        vfs,
        cwd: '/proj',
        registry,
        overrides,
        onSubstitution: (line) => replay.push(line),
      },
    );
    expect(replay).toEqual([]);
    const installed = await readText(vfs, '/proj/node_modules/esbuild/package.json');
    expect(JSON.parse(installed)).toMatchObject({ name: 'user-esbuild-target' });
  });

  it('an override added over a lock with the substitute puts its own target there, and leaves nothing of the substitute', async () => {
    const vfs = new MemoryVfs();
    await vfs.mkdir('/proj', { recursive: true });
    const registry = new FakeRegistry(await esbuildDb());
    const run = async (overrides: Record<string, string>) => {
      const said: string[] = [];
      const onSubstitution = (line: string) => said.push(line);
      await install(
        'root',
        '1.0.0',
        { esbuild: '^0.28.0' },
        {
          ...{ vfs, cwd: '/proj', registry, overrides, onSubstitution },
        },
      );
      const { packages } = JSON.parse(await readText(vfs, '/proj/package-lock.json')) as Lockfile;
      const { name } = JSON.parse(await readText(vfs, '/proj/node_modules/esbuild/package.json'));
      return { said: said.length, name, packages };
    };
    expect(await run({})).toMatchObject({ said: 2, name: 'esbuild' });
    const over = await run({ esbuild: 'user-esbuild-target@0.28.0' });
    expect(over).toMatchObject({ said: 0, name: 'user-esbuild-target' });
    expect(Object.keys(over.packages)).toEqual(['', 'node_modules/esbuild']);
    expect(over.packages['node_modules/esbuild']).not.toHaveProperty('riftyShadowRecipe');
    expect(await vfs.exists('/proj/node_modules/esbuild-wasm')).toBe(false);
    // npm 11.21.3 keeps a target whose version the range admits (`ms: npm:is-odd@2.0.0`, dropped).
    expect(await run({})).toEqual(over);
  });

  it.each<{ left: string; dependencies: Record<string, string> }>([
    { left: 'its own twin', dependencies: { 'esbuild-wasm': '0.28.0' } },
    { left: 'another package', dependencies: { 'user-esbuild-target': '0.28.0' } },
  ])(
    'the last substituted package taken out leaves no trace in the lock: $left stays',
    async ({ dependencies }) => {
      const vfs = new MemoryVfs();
      await vfs.mkdir('/proj', { recursive: true });
      const registry = new FakeRegistry(await esbuildDb());
      const run = async (request: Record<string, string>) => {
        await install('root', '1.0.0', request, { vfs, cwd: '/proj', registry });
        return JSON.parse(await readText(vfs, '/proj/package-lock.json')) as Lockfile;
      };
      expect(await run({ ...dependencies, esbuild: '^0.28.0' })).toHaveProperty('rifty');
      const lock = await run(dependencies);
      expect(lock).not.toHaveProperty('rifty');
      expect(Object.keys(lock.packages)).toEqual([
        '',
        ...Object.keys(dependencies).map((name) => `node_modules/${name}`),
      ]);
      expect(await run(dependencies)).toEqual(lock);
    },
  );

  it('patches bcrypt over bcryptjs and says so', async () => {
    const vfs = new MemoryVfs();
    await vfs.mkdir('/proj', { recursive: true });
    const registry = new FakeRegistry(
      db(
        ['bcrypt', await makeEntry('bcrypt', '5.1.1', {}, { 'bcrypt.js': '// native' })],
        ['bcryptjs', await makeEntry('bcryptjs', '3.0.3')],
      ),
    );
    const lines: string[] = [];
    await install(
      'root',
      '1.0.0',
      { bcrypt: '^5.1.1' },
      {
        vfs,
        cwd: '/proj',
        registry,
        onSubstitution: (line) => lines.push(line),
      },
    );
    expect(lines).toEqual(['npm: bcrypt@5.1.1 internals patched from shadow registry']);
    expect(await readText(vfs, '/proj/node_modules/bcrypt/bcrypt.js')).toContain(
      "require('bcryptjs')",
    );
  });

  it('does NOT attribute a USER override to the shadow registry', async () => {
    const vfs = new MemoryVfs();
    await vfs.mkdir('/proj', { recursive: true });
    const registry = new FakeRegistry(db(['pure', await makeEntry('pure', '1.0.0')]));
    const lines: string[] = [];
    await install(
      'root',
      '1.0.0',
      { native: '1.0.0' },
      {
        vfs,
        cwd: '/proj',
        registry,
        overrides: { native: 'pure@1.0.0' },
        onSubstitution: (line) => lines.push(line),
      },
    );
    expect(lines).toEqual([]);
  });

  it('defaults the substitution sink to console.warn — substitutions are never silent', async () => {
    const vfs = new MemoryVfs();
    await vfs.mkdir('/proj', { recursive: true });
    const registry = new FakeRegistry(await esbuildDb());
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await install('root', '1.0.0', { esbuild: '^0.28.0' }, { vfs, cwd: '/proj', registry });
    expect(warn.mock.calls.map((c) => String(c[0]))).toContain(MATERIALIZE_LINE);
  });

  it('does not attribute an explicit user target outside the builtin recipe', async () => {
    const vfs = new MemoryVfs();
    await vfs.mkdir('/proj', { recursive: true });
    const registry = new FakeRegistry(
      db(['user-esbuild-target', await makeEntry('user-esbuild-target', '0.29.0')]),
    );
    const lines: string[] = [];
    await install(
      'root',
      '1.0.0',
      { esbuild: '*' },
      {
        vfs,
        cwd: '/proj',
        registry,
        overrides: { esbuild: 'user-esbuild-target@0.29.0' },
        onSubstitution: (line) => lines.push(line),
      },
    );
    expect(lines).toEqual([]);
    const installed = await readText(vfs, '/proj/node_modules/esbuild/package.json');
    expect(JSON.parse(installed)).toMatchObject({ name: 'user-esbuild-target' });
  });
});
