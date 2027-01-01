/**
 * What a replaced package alone needs: npm's lock has it, rifty neither downloads nor writes it
 * (ADR-0665). The metadata is as sass-embedded, lightningcss and @parcel/watcher publish it.
 */
import { readFile } from 'node:fs/promises';
import { MemoryVfs } from '@riftydev/vfs';
import { expect, it, vi } from 'vitest';
import {
  LedgerTarballCache,
  type RegistryEntry,
  SASS_TRIGGER,
  SASS_TRIGGER_VERSION,
  SassFixtureRegistry,
  auxiliaryRegistryEntry,
  loadOfficialSassEntries,
} from './_test-fixtures/sass-embedded-substitution.ts';
import {
  TAR_TRAILER,
  buildHeader,
  concat,
  gzip,
  padToBlock,
} from './_test-fixtures/tar-builder.ts';
import { type InstallOptions, install } from './installer.ts';
import type { Lockfile } from './linker.ts';
import type { Packument } from './registry.ts';
import { computeIntegrity } from './tarball-cache.ts';

const ROOT = '/app';
const WASM = 'lightningcss-wasm';
const SASS = ['chokidar', 'immutable', 'readdirp', 'sass', 'source-map-js'];
/** Only sass-embedded, or the watcher its recipe leaves out, needs these. */
const REPLACED = [
  ...['@bufbuild/protobuf', '@parcel/watcher', '@parcel/watcher-linux-x64-glibc', 'colorjs.io'],
  ...[
    'detect-libc',
    'rxjs',
    'sass-embedded-all-unknown',
    'sass-embedded-linux-x64',
    'sass-embedded-unknown-all',
    'tslib',
  ],
];

async function entries(): Promise<readonly RegistryEntry[]> {
  const x64 = { os: ['linux'], cpu: ['x64'] };
  const wasm = await readFile(
    new URL(`../../../tools/shadow-registry/src/fixtures/${WASM}-1.32.0.tgz`, import.meta.url),
  );
  const made = await Promise.all([
    auxiliaryRegistryEntry(
      ...([SASS_TRIGGER, SASS_TRIGGER_VERSION] as const),
      {
        '@bufbuild/protobuf': '^2.5.0',
        'colorjs.io': '^0.5.0',
        immutable: '^5.1.5',
        rxjs: '^7.4.0',
      },
      {
        bin: { sass: 'dist/bin/sass.js' },
        optionalDependencies: {
          'sass-embedded-all-unknown': SASS_TRIGGER_VERSION,
          'sass-embedded-linux-x64': SASS_TRIGGER_VERSION,
          'sass-embedded-unknown-all': SASS_TRIGGER_VERSION,
        },
      },
    ),
    auxiliaryRegistryEntry(
      ...(['sass-embedded-all-unknown', SASS_TRIGGER_VERSION] as const),
      { sass: SASS_TRIGGER_VERSION },
      { cpu: ['!arm', '!arm64', '!riscv64', '!x64'] },
    ),
    auxiliaryRegistryEntry(
      ...(['sass-embedded-unknown-all', SASS_TRIGGER_VERSION] as const),
      { sass: SASS_TRIGGER_VERSION },
      { os: ['!android', '!darwin', '!linux', '!win32'] },
    ),
    auxiliaryRegistryEntry('sass-embedded-linux-x64', SASS_TRIGGER_VERSION, {}, x64),
    auxiliaryRegistryEntry('@bufbuild/protobuf', '2.12.0'),
    auxiliaryRegistryEntry('colorjs.io', '0.5.2'),
    auxiliaryRegistryEntry('rxjs', '7.8.2', { tslib: '^2.1.0' }),
    auxiliaryRegistryEntry('tslib', '2.8.1'),
    auxiliaryRegistryEntry(
      ...(['@parcel/watcher', '2.5.6', { 'detect-libc': '^2.0.3' }] as const),
      {
        scripts: { install: 'node scripts/build-from-source.js' },
        optionalDependencies: { '@parcel/watcher-linux-x64-glibc': '2.5.6' },
      },
    ),
    auxiliaryRegistryEntry('@parcel/watcher-linux-x64-glibc', '2.5.6', {}, x64),
    auxiliaryRegistryEntry('detect-libc', '2.1.2'),
    auxiliaryRegistryEntry('lightningcss', '1.32.0', { 'detect-libc': '^2.0.3' }),
    auxiliaryRegistryEntry('needs-rxjs', '1.0.0', { rxjs: '^7.0.0' }),
    // As Vite: glad of sass, asks for nothing.
    auxiliaryRegistryEntry('takes-sass', '1.0.0', {}, optionalPeer('sass', '^1.70.0')),
    auxiliaryRegistryEntry('takes-watcher', '1.0.0', {}, optionalPeer('@parcel/watcher', '^2.0.0')),
    auxiliaryRegistryEntry('needs-sass', '1.0.0', { sass: SASS_TRIGGER_VERSION }),
    auxiliaryRegistryEntry('later', '1.0.0', { 'needs-sass': '1.0.0' }),
    auxiliaryRegistryEntry('needs-both', '1.0.0', {
      ...{ esbuild: '0.28.0', [SASS_TRIGGER]: SASS_TRIGGER_VERSION },
    }),
    auxiliaryRegistryEntry(...(['fails-late', '1.0.0', { rxjs: '^7.0.0' }] as const), {
      scripts: { install: 'false' },
    }),
    bundler('outer', { name: 'inner', version: '1.0.0', peerDependencies: { rxjs: '^7.0.0' } }),
    bundler('has-old', { name: SASS_TRIGGER, version: '1.90.0' }),
    bundler('has-same', {
      ...{ name: SASS_TRIGGER, version: SASS_TRIGGER_VERSION, dependencies: { rxjs: '^7.4.0' } },
    }),
    // As @tailwindcss/oxide-wasm32-wasi.
    bundler('has-tslib', { name: 'tslib', version: '2.8.1' }),
  ]);
  return [
    ...(await loadOfficialSassEntries()),
    ...made,
    {
      manifest: {
        ...{ name: WASM, version: '1.32.0', dependencies: { 'napi-wasm': '^1.0.1' } },
        bundleDependencies: ['napi-wasm'],
        dist: {
          tarball: `https://fixture.invalid/${WASM}-1.32.0.tgz`,
          integrity: await computeIntegrity(wasm),
        },
      },
      tarball: wasm,
    },
  ];
}

function optionalPeer(name: string, range: string) {
  return {
    peerDependencies: { [name]: range },
    peerDependenciesMeta: { [name]: { optional: true } },
  };
}

/** Its tarball brings what nobody can see before it is unpacked. */
async function bundler(
  name: string,
  inner: { readonly name: string; readonly version: string } & Record<string, unknown>,
): Promise<RegistryEntry> {
  const manifest = {
    ...{ name, version: '1.0.0', dependencies: { [inner.name]: inner.version } },
    bundleDependencies: [inner.name],
  };
  const file = (path: string, content: object) => {
    const bytes = new TextEncoder().encode(JSON.stringify(content));
    return [buildHeader(`package/${path}`, bytes.length), padToBlock(bytes)];
  };
  const tarball = await gzip(
    concat(
      ...file('package.json', manifest),
      ...file(`node_modules/${inner.name}/package.json`, inner),
      TAR_TRAILER,
    ),
  );
  const dist = {
    tarball: `https://fixture.invalid/${name}-1.0.0.tgz`,
    integrity: await computeIntegrity(tarball),
  };
  return { manifest: { ...manifest, dist }, tarball };
}

const published = await entries();
const nameOf = new Map(published.map(({ manifest }) => [manifest.dist.tarball, manifest.name]));

/** One project, one cache for each step unless it says otherwise. */
async function project(
  dependencies: Readonly<Record<string, string>>,
  optionalDependencies: Readonly<Record<string, string>> = {},
) {
  const vfs = new MemoryVfs();
  await vfs.mkdir(ROOT, { recursive: true });
  await vfs.writeFile(
    `${ROOT}/package.json`,
    JSON.stringify({ name: 'app', dependencies, optionalDependencies }),
  );
  return {
    vfs,
    async npm(options: Partial<InstallOptions> = {}) {
      const registry = new SassFixtureRegistry(published);
      await install({
        ...{ vfs, cwd: ROOT, registry, tarballCache: new LedgerTarballCache() },
        ...{ ignoreScripts: true, onSubstitution: () => {} },
        // As the terminal: packages with install scripts are not refused.
        scripts: {
          remove: (path: string) => vfs.rm(path, { recursive: true, force: true }),
        } as never,
        ...options,
      });
      const { packumentReads, tarballReads } = registry;
      return {
        packuments: [...packumentReads].sort(),
        tarballs: tarballReads.map((url) => nameOf.get(url)!).sort(),
      };
    },
    async locked(): Promise<Lockfile['packages']> {
      return JSON.parse(await vfs.readFileText(`${ROOT}/package-lock.json`)).packages;
    },
    launcher: () => vfs.readlink(`${ROOT}/node_modules/.bin/sass`),
    async there(names: readonly string[]) {
      const found = await Promise.all(
        names.map((name) => vfs.exists(`${ROOT}/node_modules/${name}`)),
      );
      return names.filter((_, index) => found[index]);
    },
  };
}

it('downloads and writes none of it: cold, again, from the lock, npm ci', async () => {
  const { vfs, npm, locked, there } = await project({ [SASS_TRIGGER]: SASS_TRIGGER_VERSION });
  expect((await npm()).tarballs).toEqual(SASS);
  const lock = await vfs.readFileText(`${ROOT}/package-lock.json`);
  expect(Object.keys(await locked())).toEqual(
    ['', ...[...REPLACED, ...SASS, SASS_TRIGGER].map((name) => `node_modules/${name}`)].sort(),
  );
  expect(await there(REPLACED)).toEqual([]);
  expect(await there([...SASS, SASS_TRIGGER])).toEqual([...SASS, SASS_TRIGGER]);

  for (const options of [{}, { frozenLockfile: true }]) {
    for (const isKept of [true, false]) {
      if (!isKept) await vfs.rm(`${ROOT}/node_modules`, { recursive: true });
      expect(await npm(options)).toEqual({ packuments: [], tarballs: SASS });
      expect(await there(REPLACED)).toEqual([]);
      expect(await vfs.readFileText(`${ROOT}/package-lock.json`)).toBe(lock);
    }
  }
});

it('asks with no URL whether the script of one it wakes for a twin may run, where the lock had none', async () => {
  const chokidar = await auxiliaryRegistryEntry(
    ...(['chokidar', '5.0.0', { readdirp: '^5.0.0' }] as const),
    { scripts: { install: 'echo' } },
  );
  const windows = await auxiliaryRegistryEntry(
    ...(['windows', '1.0.0', { chokidar: '^5.0.0' }] as const),
    { os: ['win32'] },
  );
  // Else it needs sass, and so chokidar, before there is a twin.
  const unknown = await auxiliaryRegistryEntry('sass-embedded-all-unknown', SASS_TRIGGER_VERSION);
  const own = [chokidar, windows, unknown];
  const names = own.map(({ manifest }) => manifest.name);
  const registry = new SassFixtureRegistry([
    ...published.filter(({ manifest }) => !names.includes(manifest.name)),
    ...own,
  ]);
  const { vfs, npm, locked } = await project(
    { [SASS_TRIGGER]: SASS_TRIGGER_VERSION },
    { windows: '1.0.0' },
  );
  await npm({ registry });
  const packages = await locked();
  Reflect.deleteProperty(packages['node_modules/chokidar']!, 'resolved');
  Reflect.deleteProperty(packages, 'node_modules/sass');
  await vfs.writeFile(
    `${ROOT}/package-lock.json`,
    JSON.stringify({ lockfileVersion: 3, packages }),
  );
  await vfs.rm(`${ROOT}/node_modules`, { recursive: true });
  const asked: unknown[] = [];
  const scripts = {
    denies: ({ name, resolved }: { name: string; resolved?: string }) =>
      asked.push([name, resolved]),
  };
  await npm({ registry, ignoreScripts: false, scripts: scripts as never });
  expect(asked).toEqual([['chokidar', '']]);
});

it('leaves the watcher out beside a package with sass as an optional peer', async () => {
  const { npm, there } = await project({
    ...{ [SASS_TRIGGER]: SASS_TRIGGER_VERSION, 'takes-sass': '1.0.0' },
  });
  expect((await npm()).tarballs).toEqual([...SASS, 'takes-sass']);
  expect(await there(REPLACED)).toEqual([]);
});

it('gives the command sass to the replaced package, not to what stands in for it', async () => {
  const replaced = { [SASS_TRIGGER]: SASS_TRIGGER_VERSION };
  // sass-embedded's own platform packages depend on sass; an optional peer takes it.
  for (const dependencies of [replaced, { ...replaced, 'takes-sass': '1.0.0' }]) {
    const { npm, launcher } = await project(dependencies);
    await npm();
    expect(await launcher()).toContain('../sass-embedded/');
  }
});

it('gives the command to sass once the project asks for it, as npm does', async () => {
  const replaced = { [SASS_TRIGGER]: SASS_TRIGGER_VERSION, 'takes-sass': '1.0.0' };
  const { vfs, npm, launcher } = await project(replaced);
  await npm();
  const dependencies = { ...replaced, sass: SASS_TRIGGER_VERSION };
  await vfs.writeFile(`${ROOT}/package.json`, JSON.stringify({ name: 'app', dependencies }));
  await npm({ updateNames: ['sass'] });
  expect(await launcher()).toContain('../sass/');
});

it('leaves the command where it is when a package that asked for sass comes back', async () => {
  const { vfs, npm, launcher } = await project({ 'needs-sass': '1.0.0' });
  await npm();
  const dependencies = { 'needs-sass': '1.0.0', [SASS_TRIGGER]: SASS_TRIGGER_VERSION };
  await vfs.writeFile(`${ROOT}/package.json`, JSON.stringify({ name: 'app', dependencies }));
  await npm({ updateNames: [SASS_TRIGGER] });
  expect(await launcher()).toContain('../sass-embedded/');
  await vfs.rm(`${ROOT}/node_modules/needs-sass`, { recursive: true });
  await npm();
  expect(await launcher()).toContain('../sass-embedded/');
});

it('leaves out the dependencies of a replaced lightningcss', async () => {
  const { npm, locked, there } = await project({ lightningcss: '1.32.0' });
  expect((await npm()).tarballs).toEqual([WASM]);
  expect(await locked()).toHaveProperty('node_modules/detect-libc');
  expect(await there(['detect-libc'])).toEqual([]);
});

it('installs what somebody else needs too', async () => {
  const wanted = ['@parcel/watcher', 'detect-libc', 'needs-rxjs', 'rxjs', 'tslib'];
  const { npm, there } = await project({
    ...{ [SASS_TRIGGER]: SASS_TRIGGER_VERSION, 'needs-rxjs': '1.0.0' },
    sass: SASS_TRIGGER_VERSION,
  });
  expect((await npm()).tarballs).toEqual([...SASS, ...wanted].sort());
  expect(await there([...REPLACED, 'needs-rxjs'].sort())).toEqual(wanted);
});

it('installs the watcher for whoever asks for sass, also where the replaced package came first', async () => {
  const { npm, there } = await project({ [SASS_TRIGGER]: SASS_TRIGGER_VERSION, later: '1.0.0' });
  await npm();
  expect(await there(REPLACED)).toEqual(['@parcel/watcher', 'detect-libc']);
});

it('says nothing of the watcher it leaves out', async () => {
  const warned = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const { npm } = await project({ [SASS_TRIGGER]: SASS_TRIGGER_VERSION });
  await npm();
  expect(warned.mock.calls.flat().filter((line) => `${line}`.includes('watcher'))).toEqual([]);
  warned.mockRestore();
});

it('installs what a package bundled in a tarball needs too', async () => {
  const { npm, there } = await project({ [SASS_TRIGGER]: SASS_TRIGGER_VERSION, outer: '1.0.0' });
  await npm();
  expect(await there([...REPLACED, 'outer/node_modules/inner'])).toEqual([
    ...['rxjs', 'tslib', 'outer/node_modules/inner'],
  ]);
});

it('writes no package a tarball brings itself', async () => {
  const { npm, there } = await project({
    ...{ [SASS_TRIGGER]: SASS_TRIGGER_VERSION, 'has-tslib': '1.0.0' },
  });
  for (let run = 0; run < 2; run++) {
    await npm();
    expect(await there([...REPLACED, 'has-tslib/node_modules/tslib'])).toEqual([
      'has-tslib/node_modules/tslib',
    ]);
  }
});

it('replaces nothing a tarball brings, and installs what that needs', async () => {
  const old = await project({ 'has-old': '1.0.0' });
  await old.npm();
  expect(await old.there(['has-old/node_modules/sass-embedded'])).toHaveLength(1);
  const both = await project({ [SASS_TRIGGER]: SASS_TRIGGER_VERSION, 'has-same': '1.0.0' });
  for (let run = 0; run < 2; run++) {
    await both.npm();
    expect(await both.there(REPLACED)).toEqual(['rxjs', 'tslib']);
  }
});

it('takes an optional peer for no request', async () => {
  const { npm, there } = await project({
    ...{ [SASS_TRIGGER]: SASS_TRIGGER_VERSION, 'takes-watcher': '1.0.0' },
  });
  expect((await npm()).tarballs).toEqual([...SASS, 'takes-watcher']);
  expect(await there(REPLACED)).toEqual([]);
});

it.each(['needs-sass', 'needs-rxjs'])(
  'leaves out what only %s, optional and not to be had, needed besides',
  async (failing) => {
    const { npm, there } = await project(
      { [SASS_TRIGGER]: SASS_TRIGGER_VERSION },
      { [failing]: '1.0.0' },
    );
    const error = new Error('no such tarball');
    await npm({
      registry: new SassFixtureRegistry(published, { kind: 'throw', packageName: failing, error }),
    });
    expect(await there([...REPLACED, failing])).toEqual([]);
  },
);

it('leaves out what only an optional package whose script failed needed besides', async () => {
  const { vfs, npm, there } = await project(
    { [SASS_TRIGGER]: SASS_TRIGGER_VERSION },
    { 'fails-late': '1.0.0' },
  );
  const scripts = {
    remove: (path: string) => vfs.rm(path, { recursive: true, force: true }),
    run: async () => ({ code: 1 }),
  };
  await npm({ ignoreScripts: false, scripts: scripts as never });
  expect(await there([...REPLACED, 'fails-late'])).toEqual([]);
});

it('leaves out what an optional package without its twin needed, beside a tarball that brings packages', async () => {
  const { npm, there } = await project({ lightningcss: '1.32.0' }, { 'needs-both': '1.0.0' });
  const registry = new (class extends SassFixtureRegistry {
    override async getPackument(name: string): Promise<Packument> {
      if (name === 'esbuild') return ESBUILD;
      if (name === 'esbuild-wasm') throw Object.assign(new Error('404'), { code: 'E404' });
      return await super.getPackument(name);
    }
  })(published);
  await npm({ registry });
  expect(await there([...REPLACED, SASS_TRIGGER, 'sass', 'needs-both'])).toEqual([]);
  expect(registry.tarballReads.map((url) => nameOf.get(url))).toEqual([WASM]);
});

it('removes it once nobody else needs it, and puts it back once somebody does', async () => {
  const both = { [SASS_TRIGGER]: SASS_TRIGGER_VERSION, 'needs-rxjs': '1.0.0' };
  const { vfs, npm, there } = await project(both);
  const ask = (dependencies: object) =>
    vfs.writeFile(`${ROOT}/package.json`, JSON.stringify({ name: 'app', dependencies }));
  await npm();
  expect(await there(['rxjs', 'tslib'])).toEqual(['rxjs', 'tslib']);
  await ask({ [SASS_TRIGGER]: SASS_TRIGGER_VERSION });
  await npm();
  expect(await there(['needs-rxjs', 'rxjs', 'tslib'])).toEqual([]);
  await ask(both);
  await npm();
  expect(await there(['rxjs', 'tslib'])).toEqual(['rxjs', 'tslib']);
});

it('names the first twin that is not there, whichever answer comes first', async () => {
  const late = (name: string) => Object.assign(new Error(`404 ${name}`), { code: 'E404' });
  const { npm } = await project({ esbuild: '0.28.0', lightningcss: '1.32.0' });
  for (const slow of ['esbuild-wasm', WASM]) {
    let answer = () => {};
    const other = new Promise<void>((resolve) => {
      answer = resolve;
    });
    const registry = new (class extends SassFixtureRegistry {
      override async getPackument(name: string): Promise<Packument> {
        if (name !== WASM && name !== 'esbuild-wasm')
          return name === 'esbuild' ? ESBUILD : await super.getPackument(name);
        if (name === slow) await other;
        else answer();
        throw late(name);
      }
    })(published);
    await expect(npm({ registry }), `${slow} answers last`).rejects.toThrow('404 esbuild-wasm');
  }
});

const ESBUILD: Packument = {
  ...{ name: 'esbuild', 'dist-tags': { latest: '0.28.0' } },
  versions: {
    '0.28.0': {
      ...{ name: 'esbuild', version: '0.28.0' },
      dist: { tarball: 'https://fixture.invalid/esbuild-0.28.0.tgz' },
    },
  },
};
