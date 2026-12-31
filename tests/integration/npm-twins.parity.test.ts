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
import { builtinShadowSubstitutionCatalog } from '@riftydev/shadow-registry/internal';
import { LinkResolvingFsSync, LinkResolvingVfs, createMemoryFs } from '@riftydev/vfs/internal';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  TAR_TRAILER,
  buildHeader,
  concat,
  gzip,
  makePackageTarball,
  padToBlock,
} from '../../packages/npm-client/src/_test-fixtures/tar-builder.ts';
import { extractTarGz } from '../../packages/npm-client/src/unpacker.ts';
import sass from '../../tools/shadow-registry/src/fixtures/sass-1.100.0-registry.json';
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

/** What a twin depends on; where rifty checks it first, as the recipe has it. */
function fieldsOf(name: string): object {
  if (name === 'sass')
    return { dependencies: sass.dependencies, optionalDependencies: sass.optionalDependencies };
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
const tarballs = new Map<string, Promise<Uint8Array>>();
const tarballOf = (name: string, version: string): Promise<Uint8Array> => {
  const id = `${name}-${version}`;
  const made = tarballs.get(id) ?? packed(name, version);
  tarballs.set(id, made);
  return made;
};
async function packed(name: string, version: string): Promise<Uint8Array> {
  if (name !== 'lightningcss-wasm') return makePackageTarball(name, version);
  const path = `tools/shadow-registry/src/fixtures/${name}-${version}.tgz`;
  const files = Object.entries(await extractTarGz(await readFile(path)));
  // No row runs it, and each unpacks it ten times: 11 MB of WebAssembly are left out.
  const light = files.map(([file, bytes]) => {
    const body = file.endsWith('.wasm') ? new Uint8Array() : bytes;
    return concat(buildHeader(`package/${file}`, body.length), padToBlock(body));
  });
  return gzip(concat(...light, TAR_TRAILER));
}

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
          return {
            title: `overrides ${JSON.stringify(overrides)}, ${Object.keys(dependencies)}`,
            steps: [{ dependencies, overrides }],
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
  }));
  const linked = [{}, { [name]: other }].map((beside) => ({
    title: `${name} of a linked directory, beside ${JSON.stringify(beside)}`,
    steps: [{ dependencies: { a: 'file:libs/a', ...beside } }],
    linked: { [name]: own },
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

/** One registry and one npm for the file. */
let dir = '';
let origin = '';
let npmRuns: (args: string[]) => Promise<unknown>;
let close = () => {};
let closed: Promise<void> | undefined;

beforeAll(async () => {
  await new Promise<void>((ready, failed) => {
    closed = withRegistry(
      async (request, response) => {
        const path = decodeURIComponent(request.url ?? '/').slice(1);
        const [, of, version] = /^(.+)\/-\/(.+)\.tgz$/.exec(path) ?? [];
        if (of && version) return response.end(await tarballOf(of, version));
        if (!VERSIONS[path] && !OTHERS[path] && !ASKED.has(path))
          return response.writeHead(404).end();
        return response.end(JSON.stringify(published(origin, path)));
      },
      (at, address, node) => {
        [dir, origin, npmRuns] = [at, address, node];
        ready();
        return new Promise((end) => {
          close = end;
        });
      },
    );
    closed.catch(failed);
  });
}, 60_000);
afterAll(async () => {
  close();
  await closed;
});

async function installsAsNpm(
  [name, twin]: readonly [string, string],
  { title, steps, linked, isLocked, isDev }: Row,
  index: number,
) {
  const manifests = steps.map((step) => JSON.stringify({ name: 'app', ...step }));
  const cwd = join(dir, `${asker(name)}-${index}`);
  const directory = JSON.stringify({
    ...{ name: 'a', version: '1.0.0' },
    [isDev ? 'devDependencies' : 'dependencies']: linked,
  });
  await mkdir(join(cwd, 'libs/a'), { recursive: true });
  if (linked) await writeFile(join(cwd, 'libs/a/package.json'), directory);
  for (const manifest of manifests) {
    await writeFile(join(cwd, 'package.json'), manifest);
    await npmRuns([cli, 'install', '--package-lock-only', '--no-audit', '--prefix', cwd]);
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
}

// A test for each row, a few at a time (Vitest's `maxConcurrency`): together they starved the registry,
// which is in this process, past its reader's 10 s, and one test's 60 s.
for (const pair of PAIRS)
  describe.concurrent(pair.join(' beside '), () => {
    for (const [index, row] of rowsOf(...pair).entries())
      it(row.title, { timeout: 60_000 }, () => installsAsNpm(pair, row, index));
  });

// npm itself keeps the package of its lock here: it reads none through a link. That one cannot run.
it("a member's package that gave way to a twin becomes what an override then names", async () => {
  const root = { name: 'app', workspaces: ['libs/*'] };
  const manifests = [root, { ...root, overrides: { esbuild: 'npm:esbuild-wasm@0.25.12' } }];
  const member = { name: 'a', version: '1.0.0', dependencies: { [asker('esbuild')]: '1.0.0' } };
  const { vfs } = createMemoryFs();
  await vfs.mkdir('/app/libs/a', { recursive: true });
  await vfs.writeFile('/app/libs/a/package.json', JSON.stringify(member));
  const registry = new RegistryClient({ baseUrl: origin, maxRetries: 0 });
  for (const manifest of manifests) {
    await vfs.writeFile('/app/package.json', JSON.stringify(manifest));
    await install({ vfs, cwd: '/app', registry, runtimeTier: 'coi', onSubstitution: () => {} });
  }
  const at = '/app/node_modules/esbuild/package.json';
  expect(JSON.parse(await vfs.readFileText(at))).toMatchObject({
    name: 'esbuild-wasm',
    version: '0.25.12',
  });
});
