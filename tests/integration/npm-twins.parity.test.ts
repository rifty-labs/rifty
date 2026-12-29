/**
 * Every package rifty puts a twin beside, with `overrides` on either name and with the project's own
 * copy of the twin or of what it depends on: the install ends, the project's packages are where and
 * what npm 11.21.3 makes them, the twin has the version its package runs on. The set is rifty's own (recipes and companions): a new substitution without versions here
 * is red. Metadata is synthetic, npm and rifty read the same.
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { RegistryClient, install } from '@riftydev/npm-client';
import { internalsShims } from '@riftydev/shadow-registry';
import {
  type ShadowRuntimeTier,
  builtinShadowSubstitutionCatalog,
} from '@riftydev/shadow-registry/internal';
import { LinkResolvingFsSync, LinkResolvingVfs, createMemoryFs } from '@riftydev/vfs/internal';
import { expect, it } from 'vitest';
import { makePackageTarball } from '../../packages/npm-client/src/_test-fixtures/tar-builder.ts';
import { cli, withRegistry } from '../browser-unit/fixtures/npm-express/oracle.ts';

type Entries = Readonly<Record<string, { readonly version: string }>>;
type Strings = Readonly<Record<string, string>>;

const { recipes } = builtinShadowSubstitutionCatalog;
const PAIRS = new Map<string, string>([
  ...recipes.flatMap(({ trigger, acquisition }) =>
    acquisition.kind === 'registry' ? [[trigger.name, acquisition.name] as const] : [],
  ),
  ...Object.entries(internalsShims).flatMap(([name, { companions = {} }]) =>
    Object.keys(companions).map((twin) => [name, twin] as const),
  ),
]);

/** Of the package and of its twin: the one rifty runs, then another. */
const VERSIONS: Readonly<Record<string, readonly [string, string]>> = {
  esbuild: ['0.28.0', '0.25.12'],
  'esbuild-wasm': ['0.28.0', '0.25.12'],
  rollup: ['4.30.0', '4.20.0'],
  '@rollup/wasm-node': ['4.30.0', '4.20.0'],
  lightningcss: ['1.32.0', '1.33.0'],
  'lightningcss-wasm': ['1.32.0', '1.33.0'],
  'sass-embedded': ['1.100.0', '1.90.0'],
  sass: ['1.100.0', '1.90.0'],
  bcrypt: ['6.0.0', '5.1.1'],
  bcryptjs: ['3.0.3', '2.4.3'],
};

/** What rifty checks of a twin's metadata before it takes it. */
function fieldsOf(name: string): object {
  for (const { acquisition } of recipes) {
    if (acquisition.kind !== 'registry' || acquisition.name !== name) continue;
    const its = acquisition.dependencyProjection;
    if (!its) continue;
    return {
      dependencies: its.dependencies,
      optionalDependencies: { ...its.optionalDependencies, ...its.omittedOptionalDependencies },
      ...(its.bundledDependencies.length > 0 && { bundleDependencies: its.bundledDependencies }),
    };
  }
  return {};
}

const packument = (origin: string, name: string, versions: readonly string[], fields: object) => ({
  name,
  'dist-tags': { latest: versions[0] },
  versions: Object.fromEntries(
    versions.map((version) => {
      const tarball = `${origin}/${name}/-/${version}.tgz`;
      return [version, { name, version, ...fields, dist: { tarball } }];
    }),
  ),
});

/** `asks-<name>` depends on `<name>`: npm refuses to override what the project itself asks for. */
function published(origin: string, name: string): object {
  if (name.startsWith('asks-')) {
    const of = ASKED.get(name)!;
    return packument(origin, name, ['1.0.0'], { dependencies: { [of]: VERSIONS[of]![0] } });
  }
  const own = PAIRS.has(name) && { dependencies: { [OWN]: '1.0.0' } };
  return packument(origin, name, VERSIONS[name] ?? OTHERS[name]!, { ...fieldsOf(name), ...own });
}
/** What the package itself depends on: in the lock alone where none of its own code runs. */
const OWN = 'its-own';
const REPLACED = new Set(recipes.map(({ trigger }) => trigger.name));
/** What the twins depend on. */
const OTHERS: Readonly<Record<string, readonly string[]>> = {
  'napi-wasm': ['1.1.3'],
  chokidar: ['5.0.0'],
  immutable: ['5.1.5', '4.3.7'],
  'source-map-js': ['1.2.1', '0.6.1'],
  '@parcel/watcher': ['2.4.1'],
  [OWN]: ['1.0.0'],
};

/** Rifty reads what is inside this one. */
const tarballOf = (name: string, version: string) =>
  name === 'lightningcss-wasm'
    ? readFile(`tools/shadow-registry/src/fixtures/${name}-${version}.tgz`)
    : makePackageTarball(name, version);

/** Of what a twin depends on: a version the twin does not accept. */
const OLDER: Strings = { immutable: '4.3.7', 'source-map-js': '0.6.1' };

const asker = (name: string) => `asks-${name.replace(/^@/, '').replace('/', '.')}`;
const ASKED = new Map([...PAIRS].flat().map((name) => [asker(name), name]));

const versions = (lock: string): Strings =>
  Object.fromEntries(
    Object.entries(JSON.parse(lock).packages as Entries).flatMap(([path, { version }]) =>
      path ? [[path, version]] : [],
    ),
  );

/** What only development needs. */
const devOnly = (lock: string): readonly string[] =>
  Object.entries(JSON.parse(lock).packages as Record<string, { dev?: true }>).flatMap(
    ([path, { dev }]) => (dev ? [path] : []),
  );

/** The others run at the version of their package. */
const FIXED: Strings = { bcryptjs: '3.0.3' };
/** The versions of the package rifty has no twin for (compat ⚠️): refused by name. */
const isRefused = (name: string, spec: string, tier: ShadowRuntimeTier) =>
  name === 'sass-embedded'
    ? spec !== VERSIONS[name]![0]
    : tier === 'no-coi' &&
      /^(esbuild|lightningcss)$/.test(name) &&
      !spec.endsWith(VERSIONS[name]![0]);

interface Row {
  readonly title: string;
  readonly steps: readonly Readonly<{
    dependencies?: Strings;
    overrides?: object;
    workspaces?: readonly string[];
  }>[];
  /** rifty starts from npm's lock. */
  readonly isLocked?: true;
  /** The directory asks for it in `devDependencies`. */
  readonly isDev?: true;
  /** What the directory `libs/a`, which the project depends on, asks for. */
  readonly linked?: Strings;
  /** The version asked for, where that is the replaced package's. */
  readonly wanted?: string;
}

function rowsOf(name: string, twin: string): readonly Row[] {
  const askFor = (...names: string[]) =>
    Object.fromEntries(names.map((of) => [asker(of), '1.0.0']));
  const overridden = [name, twin].flatMap((of) =>
    VERSIONS[of]!.flatMap((version) =>
      [
        { [of]: version },
        { [of]: `^${version}` },
        { [`${of}@>=0.1`]: version },
        { [asker(name)]: { [of]: version } },
      ].flatMap((overrides) =>
        [askFor(name), askFor(name, twin)].map((dependencies) => {
          const wanted = Object.values(overrides)[0]!;
          return {
            title: `overrides ${JSON.stringify(overrides)}, ${Object.keys(dependencies)}`,
            steps: [{ dependencies, overrides }],
            ...(of === name && { wanted: typeof wanted === 'string' ? wanted : version }),
          };
        }),
      ),
    ),
  );
  /** The project's own copy, which its next request leaves alone. */
  const locked = [twin, ...Object.keys(OLDER)].map((of) => {
    const older = OLDER[of] ?? VERSIONS[of]![1];
    return {
      title: `${of} ${older} in the lock`,
      steps: [
        { dependencies: { [of]: older } },
        { dependencies: { [of]: '>=0', ...askFor(name) } },
      ],
    };
  });
  const [own, other] = VERSIONS[name]!;
  const fresh = [own, other].map((version) => ({
    title: `any ${twin} beside ${name} ${version}`,
    steps: [{ dependencies: { [name]: version, [twin]: '>=0' } }],
    wanted: version,
  }));
  // Rules of several levels: the project's for the package holds, whatever another says of its twin.
  const older = VERSIONS[twin]![1];
  const levels = [
    { [name]: other, [asker(name)]: { [twin]: older } },
    { [`${name}@>=0.1`]: other, 'asks-more': { [twin]: older } },
    { [asker(name)]: { [name]: other }, [twin]: older },
    { [asker(name)]: { [name]: other }, [twin]: `$${twin}` },
    { [asker(name)]: { [name]: { '.': other, [`${twin}@>=0`]: older } } },
    { [name]: { [twin]: older } },
  ].map((overrides, index) => ({
    title: `overrides ${JSON.stringify(overrides)}`,
    steps: [
      {
        // npm refuses to override what the project itself asks for, but by `$`.
        dependencies: { ...askFor(name), ...(index === 3 && { [twin]: VERSIONS[twin]![0] }) },
        overrides,
      },
    ],
    wanted: index < 5 ? other : own,
  }));
  const linked = [{}, { [name]: other }].map((beside) => ({
    title: `${name} of a linked directory, beside ${JSON.stringify(beside)}`,
    steps: [{ dependencies: { a: 'file:libs/a', ...beside } }],
    linked: { [name]: own },
    wanted: Object.values(beside)[0] ?? own,
  }));
  const member = [{}, { isDev: true as const }].flatMap((dev) =>
    [asker(name), name].map((of) => ({
      title: `${of} of a member, over npm's lock, ${JSON.stringify(dev)}`,
      steps: [{ workspaces: ['libs/*'] }],
      linked: { [of]: of === name ? own : '1.0.0' },
      isLocked: true as const,
      ...dev,
    })),
  );
  return [...overridden, ...levels, ...locked, ...fresh, ...linked, ...member];
}

it.each([...PAIRS])('%s beside %s', { timeout: 60_000 }, async (name, twin) => {
  let origin = '';
  await withRegistry(
    async (request, response) => {
      const path = decodeURIComponent(request.url ?? '/').slice(1);
      const [, of, version] = /^(.+)\/-\/(.+)\.tgz$/.exec(path) ?? [];
      if (of && version) return response.end(await tarballOf(of, version));
      if (!VERSIONS[path] && !OTHERS[path] && !ASKED.has(path))
        return response.writeHead(404).end();
      return response.end(JSON.stringify(published(origin, path)));
    },
    async (dir, address, node) => {
      origin = address;
      const one = async ({ title, steps, wanted, linked, isLocked, isDev }: Row, index: number) => {
        const manifests = steps.map((step) => JSON.stringify({ name: 'app', ...step }));
        const cwd = join(dir, `${index}`);
        const directory = JSON.stringify({
          ...{ name: 'a', version: '1.0.0' },
          [isDev ? 'devDependencies' : 'dependencies']: linked,
        });
        await mkdir(join(cwd, 'libs/a'), { recursive: true });
        if (linked) await writeFile(join(cwd, 'libs/a/package.json'), directory);
        for (const manifest of manifests) {
          await writeFile(join(cwd, 'package.json'), manifest);
          await node([cli, 'install', '--package-lock-only', '--no-audit', '--prefix', cwd]);
        }
        const npmLock = await readFile(join(cwd, 'package-lock.json'), 'utf8');
        const npm = versions(npmLock);
        for (const runtimeTier of ['coi', 'no-coi'] as const) {
          const row = `${title}, ${runtimeTier}`;
          const { vfs: store, fsSync } = createMemoryFs();
          const vfs = new LinkResolvingVfs(store, new LinkResolvingFsSync(fsSync));
          await vfs.mkdir('/app/libs/a', { recursive: true });
          if (linked) await vfs.writeFile('/app/libs/a/package.json', directory);
          if (isLocked) await vfs.writeFile('/app/package-lock.json', npmLock);
          const registry = new RegistryClient({ baseUrl: origin, maxRetries: 0 });
          let outcome = '';
          const again = async () =>
            await install({
              ...{ vfs, cwd: '/app', registry, runtimeTier, onSubstitution: () => {} },
            }).then(() => 'installed', String);
          for (const manifest of manifests) {
            await vfs.writeFile('/app/package.json', manifest);
            outcome = await again();
          }
          if (wanted && isRefused(name, wanted, runtimeTier)) {
            expect(outcome, row).toContain(`Not implemented: ${name}.version`);
            continue;
          }
          expect(outcome, row).toBe('installed');
          const lock = await vfs.readFileText('/app/package-lock.json');
          const rifty = versions(lock);
          expect(rifty, row).toMatchObject(npm);
          expect(devOnly(lock), row).toEqual(expect.arrayContaining(devOnly(npmLock)));
          const version = rifty[`node_modules/${name}`]!;
          const own = rifty[`node_modules/${name}/node_modules/${twin}`];
          expect(own ?? rifty[`node_modules/${twin}`], row).toBe(FIXED[twin] ?? version);
          expect(await vfs.exists(`/app/node_modules/${OWN}`), row).toBe(!REPLACED.has(name));
          expect(await again(), row).toBe('installed');
          expect(await vfs.readFileText('/app/package-lock.json'), row).toBe(lock);
          // Version 2 has the twin in its section for older npms, and no edge that npm knows nothing of.
          const old = lock.replace('"lockfileVersion": 3', '"lockfileVersion": 2');
          await vfs.writeFile('/app/package-lock.json', old);
          for (const time of ['first', 'second']) {
            expect(await again(), row).toBe('installed');
            const { dependencies, ...rest } = JSON.parse(
              await vfs.readFileText('/app/package-lock.json'),
            );
            expect(rest, `${row}, ${time}`).toEqual(JSON.parse(old));
            const { [name]: it, [twin]: beside } = dependencies;
            expect(it?.requires ?? {}, row).not.toHaveProperty([twin]);
            expect((it?.dependencies?.[twin] ?? beside).version, row).toBe(FIXED[twin] ?? version);
          }
        }
      };
      const settled = await Promise.allSettled(rowsOf(name, twin).map(one));
      expect(settled.flatMap((it) => (it.status === 'rejected' ? [`${it.reason}`] : []))).toEqual(
        [],
      );
    },
  );
});

// no-COI has no twin for the version npm's lock pins, and the range allows the one it has.
it('a package of a member whose pin is out of reach is picked again', async () => {
  const manifest = (name: string, fields: object) =>
    JSON.stringify({ name, version: '1.0.0', ...fields });
  const metadata = (origin: string, path: string) =>
    path === 'asks-any'
      ? packument(origin, path, ['1.0.0'], { dependencies: { esbuild: '>=0.20' } })
      : published(origin, path);
  let origin = '';
  await withRegistry(
    async (request, response) => {
      const path = decodeURIComponent(request.url ?? '/').slice(1);
      const [, of, version] = /^(.+)\/-\/(.+)\.tgz$/.exec(path) ?? [];
      if (of && version) return response.end(await tarballOf(of, version));
      if (!VERSIONS[path] && !OTHERS[path] && path !== 'asks-any')
        return response.writeHead(404).end();
      return response.end(JSON.stringify(metadata(origin, path)));
    },
    async (dir, address, node) => {
      origin = address;
      const cwd = join(dir, 'pinned');
      const member = manifest('a', { dependencies: { 'asks-any': '1.0.0' } });
      await mkdir(join(cwd, 'libs/a'), { recursive: true });
      await writeFile(join(cwd, 'libs/a/package.json'), member);
      const root = { workspaces: ['libs/*'] };
      for (const fields of [{ ...root, dependencies: { esbuild: '0.25.12' } }, root]) {
        await writeFile(join(cwd, 'package.json'), manifest('app', fields));
        await node([cli, 'install', '--package-lock-only', '--no-audit', '--prefix', cwd]);
      }
      const lock = await readFile(join(cwd, 'package-lock.json'), 'utf8');
      expect(versions(lock)['node_modules/esbuild']).toBe('0.25.12');
      const { vfs } = createMemoryFs();
      await vfs.mkdir('/app/libs/a', { recursive: true });
      await vfs.writeFile('/app/libs/a/package.json', member);
      await vfs.writeFile('/app/package.json', manifest('app', root));
      await vfs.writeFile('/app/package-lock.json', lock);
      const registry = new RegistryClient({ baseUrl: origin, maxRetries: 0 });
      await install({
        ...{ vfs, cwd: '/app', registry, runtimeTier: 'no-coi', onSubstitution: () => {} },
      });
      expect(versions(await vfs.readFileText('/app/package-lock.json'))).toMatchObject({
        'node_modules/esbuild': '0.28.0',
        'node_modules/esbuild-wasm': '0.28.0',
      });
      expect(await vfs.exists('/app/node_modules/esbuild/package.json')).toBe(true);
    },
  );
});
