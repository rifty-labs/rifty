/**
 * What an ordinary project asks of `npm install`, run by the host's npm and by rifty's npm over one
 * local registry: names in both dependency maps, packages for another OS, `--ignore-scripts` from
 * each source, `npm ci`, and the range `npm install bcrypt` saves.
 */
import { execFile } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, readlink, rm, writeFile } from 'node:fs/promises';
import { type Server, createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  type InstallOptions,
  RegistryClient,
  type VersionManifest,
  computeIntegrity,
  install,
} from '@riftydev/npm-client';
import { Shell } from '@riftydev/shell';
import { MemoryVfs } from '@riftydev/vfs';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import {
  TAR_TRAILER,
  buildHeader,
  concat,
  gzip,
  padToBlock,
} from '../../packages/npm-client/src/_test-fixtures/tar-builder.ts';
import { createTestNpmPackageAcquisitionAuthority } from '../../packages/workbench/src/glue/npm-shell-command.test-fixture.ts';
import { createNpmShellCommand } from '../../packages/workbench/src/glue/npm-shell-command.ts';
import { runNestedShellCommand } from '../../packages/workbench/src/glue/run-nested-shell-command.ts';
import { createEddyServer } from '../../services/eddy/src/index.ts';

// A row spawns the host's npm up to nine times; each spawn has its own 30 s limit.
vi.setConfig({ testTimeout: 60_000 });

type Published = Omit<Partial<VersionManifest>, 'dist'> & { name: string; version: string };
const PUBLISHED: readonly Published[] = [
  { name: 'plain', version: '1.0.0' },
  {
    name: 'plain',
    version: '1.1.0',
    license: 'MIT',
    engines: { node: '>=18' },
    funding: 'https://plain.test',
  },
  { name: 'host', version: '1.0.0', dependencies: { plain: '1.0.0' } },
  { name: 'host', version: '2.0.0', dependencies: { plain: '1.0.0' } },
  // typescript 7's shape: every platform package is in both maps. ppc64 matches no host here.
  {
    name: 'both-maps',
    version: '1.0.0',
    dependencies: { native: '1.0.0', plain: '^1.0.0' },
    optionalDependencies: { native: '1.0.0' },
  },
  { name: 'native', version: '1.0.0', os: ['aix'], cpu: ['ppc64'] },
  // fsevents' shape: `os` alone, and an install script.
  { name: 'watcher', version: '1.0.0', optionalDependencies: { 'aix-only': '1.0.0' } },
  { name: 'aix-only', version: '1.0.0', os: ['aix'], scripts: { install: 'exit 1' } },
  { name: 'aix-only', version: '1.1.0', os: ['aix'] },
  { name: 'nester', version: '1.0.0', optionalDependencies: { 'aix-only': '^1.1.0' } },
  { name: 'nester', version: '1.1.0', optionalDependencies: { 'aix-only': '^1.1.0' } },
  {
    name: 'maybe-peer',
    version: '1.0.0',
    peerDependencies: { scripted: '1.0.0' },
    peerDependenciesMeta: { scripted: { optional: true } },
  } as Published,
  ...['1.0.0', '2.0.0'].flatMap((version): Published[] => [
    { name: 'peered', version },
    {
      name: 'peered-dom',
      version,
      dependencies: { plain: version === '1.0.0' ? '1.0.0' : '1.1.0' },
      peerDependencies: { peered: `^${version}` },
    },
  ]),
  ...['1.0.0', '2.0.0'].flatMap((version): Published[] => [
    { name: 'platformed', version, optionalDependencies: { 'platformed-aix': version } },
    { name: 'platformed-aix', version, os: ['aix'] },
    { name: 'aliaser', version, optionalDependencies: { ali: 'npm:plain@1.0.0' } },
  ]),
  {
    name: 'bundler',
    version: '1.0.0',
    dependencies: { plain: '^1.0.0', peered: '1.0.0' },
    bundleDependencies: ['plain'],
  } as Published,
  {
    name: 'bundler',
    version: '2.0.0',
    dependencies: { plain: '^1.0.0', peered: '1.0.0' },
    bundleDependencies: ['plain'],
  } as Published,
  ...([false, true] as const).map(
    (bundleDependencies) =>
      ({
        name: `bundles-${bundleDependencies}`,
        version: '1.0.0',
        dependencies: { plain: '^1.0.0' },
        bundleDependencies,
      }) as Published,
  ),
  { name: 'bundler', version: '3.0.0', dependencies: { plain: '^1.0.0', peered: '1.0.0' } },
  // eslint-config-next beside eslint 10: npm leaves the peer of its plugins out of range.
  {
    name: 'config',
    version: '1.0.0',
    peerDependencies: { peered: '>=1.0.0' },
    dependencies: { 'peered-dom': '1.0.0' },
  },
  { name: 'loose', version: '1.0.0', dependencies: { plain: '^1.0.0' } },
  { name: 'loose-peer', version: '1.0.0', peerDependencies: { plain: '^1.0.0' } },
  { name: 'middle', version: '1.0.0', dependencies: { 'maybe-peer': '1.0.0' } },
  { name: 'middle', version: '2.0.0' },
  { name: 'outer', version: '1.0.0', dependencies: { middle: '1.0.0' } },
  { name: 'maybe-peer', version: '2.0.0' },
  { name: 'uses-a', version: '1.0.0', dependencies: { esbuild: '0.28.0' } },
  { name: 'uses-b', version: '1.0.0', dependencies: { esbuild: '0.25.12' } },
  // `absent` is not in the registry; `lost` has a manifest, its tarball answers 404.
  { name: 'needs-absent', version: '1.0.0', dependencies: { absent: '1.0.0', plain: '1.0.0' } },
  { name: 'needs-lost', version: '1.0.0', dependencies: { lost: '1.0.0' } },
  { name: 'lost', version: '1.0.0' },
  ...['needs-absent', 'needs-lost'].flatMap((name): Published[] => [
    { name: `a-tries-${name}`, version: '1.0.0', optionalDependencies: { [name]: '1.0.0' } },
    { name: `b-${name}`, version: '1.0.0', dependencies: { [name]: '1.0.0' } },
  ]),
  // Vite 7 needs esbuild, Vite 8 has it as an optional peer.
  { name: 'sheds', version: '1.0.0', dependencies: { plain: '^1.0.0' } },
  {
    name: 'sheds',
    version: '2.0.0',
    peerDependencies: { plain: '^1.0.0' },
    peerDependenciesMeta: { plain: { optional: true } },
  } as Published,
  { name: 'grows', version: '1.0.0' },
  { name: 'grows', version: '1.1.0', dependencies: { absent: '1.0.0' } },
  { name: 'b-grows', version: '1.0.0', dependencies: { grows: '^1.0.0' } },
  { name: 'c-tries-grows', version: '1.0.0', optionalDependencies: { grows: '1.1.0' } },
  { name: 'd-grows', version: '1.0.0', dependencies: { grows: '1.1.0' } },
  // fsevents as chokidar's users name it: an optional package that is also an optional peer.
  {
    name: 'x-peer',
    version: '1.0.0',
    optionalDependencies: { native: '1.0.0' },
    peerDependencies: { native: '1.0.0' },
    peerDependenciesMeta: { native: { optional: true } },
  } as Published,
  { name: 'a-tries-x-peer', version: '1.0.0', optionalDependencies: { 'x-peer': '1.0.0' } },
  // Vite's optional peers, as @vitejs/plugin-react reaches them before the project's own sass-embedded.
  {
    name: 'a-sass-peers',
    version: '1.0.0',
    peerDependencies: { sass: '^1.70.0', 'sass-embedded': '^1.70.0' },
    peerDependenciesMeta: { sass: { optional: true }, 'sass-embedded': { optional: true } },
  } as Published,
  { name: 'scripted', version: '1.0.0', scripts: { postinstall: 'exit 1' } },
  { name: 'opt-scripted', version: '1.0.0', optionalDependencies: { scripted: '1.0.0' } },
  { name: 'bcrypt', version: '5.1.1', scripts: { install: 'exit 1' } },
  {
    name: 'bcrypt',
    version: '6.0.0',
    scripts: { install: 'exit 1' },
    dependencies: { 'gyp-build': '1.0.0' },
  },
  { name: 'gyp-build', version: '1.0.0', bin: { 'gyp-build': 'index.js' } },
  { name: 'bcryptjs', version: '2.4.3' },
  { name: 'bcryptjs', version: '3.0.3', bin: { bcrypt: 'package.json' } },
  // Substitutes of the packages in REAL_LOCKS.
  ...['0.21.5', '0.25.12', '0.28.0'].map((version) => ({
    name: 'esbuild-wasm',
    version,
    bin: { esbuild: 'bin/esbuild' },
  })),
  ...['1.32.0', '1.33.0'].map(
    (version) =>
      ({
        name: 'lightningcss-wasm',
        version,
        dependencies: { 'napi-wasm': '^1.0.1' },
        bundleDependencies: ['napi-wasm'],
        exports: { '.': { node: { import: './wasm-node.mjs', require: './wasm-node.cjs' } } },
      }) as Published,
  ),
  { name: 'napi-wasm', version: '1.1.3' },
  // No `exports` entry for Node: it cannot stand in for lightningcss, whose recipe refuses it.
  { name: 'lightningcss', version: '1.33.1' },
  {
    name: 'lightningcss-wasm',
    version: '1.33.1',
    dependencies: { 'napi-wasm': '^1.0.1' },
    bundleDependencies: ['napi-wasm'],
  } as Published,
  { name: 'uses-any-css', version: '1.0.0', dependencies: { lightningcss: '^1.32.0' } },
  { name: 'uses-css', version: '1.0.0', dependencies: { lightningcss: '1.33.0' } },
  { name: 'uses-css-wasm', version: '1.0.0', dependencies: { 'lightningcss-wasm': '1.32.0' } },
  { name: 'tries-css', version: '1.0.0', optionalDependencies: { lightningcss: '1.33.1' } },
  { name: '@rollup/wasm-node', version: '4.71.1', bin: { rollup: 'dist/bin/rollup' } },
];

const tarballPath = ({ name, version }: Published) => `/${name}/-/${name}-${version}.tgz`;

/** The manifest, a file for each launcher and `node` export, and the packages it bundles. */
async function tarballOf(manifest: Published): Promise<Uint8Array> {
  const { name, version, exports, bin = {} } = manifest;
  const { bundleDependencies } = manifest as { bundleDependencies?: readonly string[] | boolean };
  const all = bundleDependencies === true ? Object.keys(manifest.dependencies ?? {}) : [];
  const files = new Map([['package.json', JSON.stringify({ name, version, exports, bin })]]);
  const entries = (exports as { '.'?: { node?: Record<string, string> } })?.['.']?.node ?? {};
  for (const file of [
    ...(typeof bin === 'string' ? [bin] : Object.values(bin)),
    ...Object.values(entries).map((path) => path.slice('./'.length)),
  ])
    if (!files.has(file)) files.set(file, '');
  for (const bundled of Array.isArray(bundleDependencies) ? bundleDependencies : all)
    files.set(
      `node_modules/${bundled}/package.json`,
      JSON.stringify({ name: bundled, version: version === '1.33.0' ? '1.2.0' : '1.1.3' }),
    );
  const parts = [...files].flatMap(([path, text]) => {
    const bytes = new TextEncoder().encode(text);
    return [buildHeader(`package/${path}`, bytes.length), padToBlock(bytes)];
  });
  return gzip(concat(...parts, TAR_TRAILER));
}

const REAL_LOCKS = new URL('./fixtures/npm-real-locks/', import.meta.url);
type LockPackages = Record<
  string,
  Omit<Partial<VersionManifest>, 'dist'> & Record<string, unknown>
>;
const packageAt = (path: string, entry: LockPackages[string]) =>
  entry.name ?? path.slice(path.lastIndexOf('node_modules/') + 'node_modules/'.length);

/** The packages npm's committed locks name, as a registry manifest each. */
function publishedInRealLocks(): Published[] {
  const published = new Map<string, Published>();
  for (const file of readdirSync(REAL_LOCKS)) {
    const { packages } = JSON.parse(readFileSync(new URL(file, REAL_LOCKS), 'utf8'));
    for (const [path, entry] of Object.entries(packages as LockPackages)) {
      if (path === '') continue;
      const { resolved, integrity, dev, optional, devOptional, peer, hasInstallScript, ...facts } =
        entry;
      const name = packageAt(path, entry);
      published.set(`${name}@${facts.version}`, {
        ...facts,
        ...(hasInstallScript ? { scripts: { install: 'exit 1' } } : {}),
        name,
      } as Published);
    }
  }
  return [...published.values()];
}

/** A committed npm lock with the addresses and integrity of the local registry. */
function realLock(name: string): { lock: string; packageJson: string } {
  const lock = JSON.parse(readFileSync(new URL(`${name}.json`, REAL_LOCKS), 'utf8'));
  for (const [path, entry] of Object.entries(lock.packages as LockPackages)) {
    if (path === '') continue;
    const dist = manifests.find(
      (manifest) => manifest.name === packageAt(path, entry) && manifest.version === entry.version,
    )!.dist;
    Object.assign(entry, { resolved: `${origin}${dist.path}`, integrity: dist.integrity });
  }
  return { lock: `${JSON.stringify(lock, null, 2)}\n`, packageJson: manifest(lock.packages['']) };
}

let manifests: (Published & { dist: { path: string; integrity: string } })[] = [];
let server: Server;
const requests: string[] = [];
let origin = '';
let scratch = '';

beforeAll(async () => {
  const tarballs = new Map<string, Uint8Array>();
  const published = [...PUBLISHED, ...publishedInRealLocks()];
  for (const manifest of published) tarballs.set(tarballPath(manifest), await tarballOf(manifest));
  manifests = await Promise.all(
    published.map(async (manifest) => {
      const path = tarballPath(manifest);
      const integrity = await computeIntegrity(tarballs.get(path) as Uint8Array);
      return { ...manifest, dist: { path, integrity } };
    }),
  );
  server = createServer((request, response) => {
    const path = decodeURIComponent(request.url ?? '/');
    requests.push(path);
    const tarball = tarballs.get(path);
    if (tarball && path !== '/lost/-/lost-1.0.0.tgz') return response.end(tarball);
    const versions = manifests.filter(({ name }) => `/${name}` === path);
    if (versions.length === 0) return response.writeHead(404).end('{}');
    response.setHeader('content-type', 'application/json');
    return response.end(
      JSON.stringify({
        name: path.slice(1),
        'dist-tags': { latest: versions.at(-1)?.version },
        versions: Object.fromEntries(
          versions.map(({ dist, ...manifest }) => [
            manifest.version,
            { ...manifest, dist: { integrity: dist.integrity, tarball: `${origin}${dist.path}` } },
          ]),
        ),
      }),
    );
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('no registry address');
  origin = `http://127.0.0.1:${address.port}`;
  scratch = await mkdtemp(join(tmpdir(), 'rifty-npm-real-projects-'));
});

afterAll(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  await rm(scratch, { recursive: true, force: true });
});

type Files = Readonly<Record<string, string>>;
interface Outcome {
  readonly ok: boolean;
  readonly output: string;
  readonly manifest: unknown;
  readonly lock: string | null;
  readonly entries: Readonly<Record<string, unknown>>;
  /** Every path under node_modules with a file the case may assert on. */
  readonly installed: readonly string[];
  /** Command → the package its launcher runs. */
  readonly bins: Readonly<Record<string, string | undefined>>;
}
const binOwner = (launcher: string) => /\.\.\/((?:@[^/]+\/)?[^/]+)\//u.exec(launcher)?.[1];

/** The lock facts of installed packages: rifty records no skipped optional and fewer npm fields. */
function lockEntries(lock: string | null, installed: readonly string[]) {
  const packages = lock === null ? {} : JSON.parse(lock).packages;
  return Object.fromEntries(
    installed
      .filter((path) => path in packages)
      .map((path) => {
        const { version, hasInstallScript, dependencies, optionalDependencies } = packages[path];
        return [
          path,
          {
            version,
            hasInstallScript: hasInstallScript ?? false,
            dependencies: dependencies ?? {},
            optionalDependencies: optionalDependencies ?? {},
          },
        ];
      }),
  );
}

let run = 0;
async function npm(files: Files, line: string, env: Files = {}): Promise<Outcome> {
  const cwd = join(scratch, String(run++));
  for (const [path, text] of Object.entries(files)) {
    await mkdir(dirname(join(cwd, path)), { recursive: true });
    await writeFile(join(cwd, path), text);
  }
  const [result, output] = await new Promise<[boolean, string]>((resolve) => {
    execFile(
      '/bin/sh',
      ['-c', line],
      {
        cwd,
        timeout: 30_000,
        env: {
          PATH: process.env.PATH,
          HOME: scratch,
          npm_config_registry: origin,
          npm_config_cache: join(scratch, 'cache'),
          npm_config_update_notifier: 'false',
          npm_config_fetch_retries: '0',
          ...env,
        },
      },
      (error, stdout, stderr) => resolve([error === null, `${stdout}${stderr}`]),
    );
  });
  const read = (path: string) => readFile(join(cwd, path), 'utf8').catch(() => null);
  const names = await readdir(join(cwd, 'node_modules')).catch(() => [] as string[]);
  const installed = names
    .filter((name) => !name.startsWith('.'))
    .map((name) => `node_modules/${name}`)
    .sort();
  const lock = await read('package-lock.json');
  const bins: Record<string, string | undefined> = {};
  for (const name of await readdir(join(cwd, 'node_modules/.bin')).catch(() => [] as string[]))
    bins[name] = binOwner(await readlink(join(cwd, 'node_modules/.bin', name)));
  return {
    bins,
    ok: result,
    output,
    manifest: JSON.parse((await read('package.json')) ?? 'null'),
    lock,
    entries: lockEntries(lock, installed),
    installed,
  };
}

async function rifty(
  files: Files,
  line: string,
  env: Files = {},
  resolverUrl?: string,
  runtimeTier?: InstallOptions['runtimeTier'],
): Promise<Outcome> {
  const vfs = new MemoryVfs();
  await vfs.mkdir('/project', { recursive: true });
  for (const [path, text] of Object.entries(files)) {
    await vfs.mkdir(dirname(`/project/${path}`), { recursive: true });
    await vfs.writeFile(`/project/${path}`, text);
  }
  const deps = {
    vfs,
    registry: new RegistryClient({ baseUrl: origin, maxRetries: 0 }),
    ...(resolverUrl === undefined ? {} : { resolverUrl }),
    ...(runtimeTier === undefined ? {} : { runtimeTier }),
    runScript: (_name: string, command: string, ctx: Parameters<typeof runNestedShellCommand>[2]) =>
      runNestedShellCommand(new Shell({ cwd: ctx.cwd, env: ctx.env }), command, ctx),
  };
  const packageAcquisitionAuthority = createTestNpmPackageAcquisitionAuthority(deps);
  const shell = new Shell({ cwd: '/project', env });
  shell.registerCommand('npm', createNpmShellCommand({ ...deps, packageAcquisitionAuthority }));
  const result = await shell.run(line);
  await packageAcquisitionAuthority.quiesce();
  const read = async (path: string) =>
    (await vfs.exists(`/project/${path}`)) ? await vfs.readFileText(`/project/${path}`) : null;
  const names = (await vfs.exists('/project/node_modules'))
    ? await vfs.readdir('/project/node_modules')
    : [];
  const installed = names
    .map((entry) => (typeof entry === 'string' ? entry : entry.name))
    .filter((name) => !name.startsWith('.'))
    .map((name) => `node_modules/${name}`)
    .sort();
  const lock = await read('package-lock.json');
  const bins: Record<string, string | undefined> = {};
  if (await vfs.exists('/project/node_modules/.bin'))
    for (const entry of await vfs.readdir('/project/node_modules/.bin')) {
      const name = typeof entry === 'string' ? entry : entry.name;
      bins[name] = binOwner((await read(`node_modules/.bin/${name}`)) ?? '');
    }
  return {
    bins,
    ok: result.exitCode === 0,
    output: `${result.stdout}${result.stderr}`,
    manifest: JSON.parse((await read('package.json')) ?? 'null'),
    lock,
    entries: lockEntries(lock, installed),
    installed,
  };
}

const manifest = (fields: object) =>
  `${JSON.stringify({ name: 'app', version: '1.0.0', ...fields }, null, 2)}\n`;
const failing = { preinstall: 'exit 1', postinstall: 'exit 1', prepare: 'exit 1' };

/** `ok` and `installed` are npm's own; the row states them so a broken oracle cannot pass. */
const INSTALLS: readonly {
  readonly name: string;
  readonly files: Files;
  readonly line: string;
  readonly env?: Files;
  readonly installed: readonly string[];
}[] = [
  {
    name: 'a registry manifest naming a platform package in both maps',
    files: { 'package.json': manifest({ devDependencies: { 'both-maps': '1.0.0' } }) },
    line: 'npm install',
    installed: ['both-maps', 'plain'],
  },
  {
    name: 'a package.json naming a platform package in both maps',
    files: {
      'package.json': manifest({
        dependencies: { native: '1.0.0', plain: '1.0.0' },
        optionalDependencies: { native: '1.0.0' },
      }),
    },
    line: 'npm install --no-audit --no-fund',
    installed: ['plain'],
  },
  {
    name: 'an optional package for another OS, by `os` alone',
    files: { 'package.json': manifest({ dependencies: { watcher: '1.0.0' } }) },
    line: 'npm install --ignore-scripts',
    installed: ['watcher'],
  },
  {
    name: '--ignore-scripts over package and project scripts',
    files: { 'package.json': manifest({ scripts: failing, dependencies: { scripted: '1.0.0' } }) },
    line: 'npm install --ignore-scripts',
    installed: ['scripted'],
  },
  {
    name: '--ignore-scripts before a named package',
    files: { 'package.json': manifest({ scripts: failing }) },
    line: 'npm install --ignore-scripts true scripted',
    installed: ['scripted'],
  },
  {
    name: '--ignore-scripts with nothing to install',
    files: { 'package.json': manifest({ scripts: failing }) },
    line: 'npm install --ignore-scripts',
    installed: [],
  },
  {
    name: "ignore-scripts in the project's .npmrc",
    files: {
      'package.json': manifest({ scripts: failing, dependencies: { scripted: '1.0.0' } }),
      '.npmrc': '; team settings\nignore-scripts = "true" ; no scripts\n',
    },
    line: 'npm install',
    installed: ['scripted'],
  },
  {
    name: 'npm_config_ignore_scripts over .npmrc',
    files: {
      'package.json': manifest({ scripts: failing, dependencies: { scripted: '1.0.0' } }),
      '.npmrc': 'ignore-scripts=false\n',
    },
    line: 'npm install',
    env: { npm_config_ignore_scripts: 'true' },
    installed: ['scripted'],
  },
];

it.each(INSTALLS)('$name', async ({ files, line, env, installed }) => {
  const node = await npm(files, line, env);
  expect(node.ok, node.output).toBe(true);
  expect(node.installed).toEqual(installed.map((name) => `node_modules/${name}`));
  const ours = await rifty(files, line, env);
  expect(ours.ok, ours.output).toBe(true);
  expect(ours.installed).toEqual(node.installed);
  expect(ours.entries).toEqual(node.entries);
  expect(ours.manifest).toEqual(node.manifest);
});

it('without --ignore-scripts a package script is a named refusal that says how to go on', async () => {
  const files = { 'package.json': manifest({ dependencies: { scripted: '1.0.0' } }) };
  for (const line of ['npm install', 'npm install --ignore-scripts=false']) {
    const ours = await rifty({ ...files, '.npmrc': 'ignore-scripts=false\n' }, line);
    expect(ours.ok).toBe(false);
    expect(ours.output).toContain('npm-client.lifecycle.postinstall');
    expect(ours.output).toContain('scripted@1.0.0 has an install script ("postinstall")');
    expect(ours.output).toContain('--ignore-scripts');
    expect(ours.installed).toEqual([]);
  }
});

it.each([
  ['needs-absent', 'absent'],
  ['needs-lost', 'lost'],
])(
  '%s, tried as optional and then required, fails the install without its %s',
  async (name, dep) => {
    const files = (dependencies: object) => ({ 'package.json': manifest({ dependencies }) });
    const optional = { [`a-tries-${name}`]: '1.0.0' };
    for (const run of [npm, rifty]) {
      const alone = await run(files(optional), 'npm install');
      expect(alone.ok, alone.output).toBe(true);
      const both = await run(files({ ...optional, [`b-${name}`]: '1.0.0' }), 'npm install');
      expect(both.ok, both.output).toBe(false);
      expect(both.output).toContain(dep);
      expect(both.installed).toEqual([]);
    }
  },
);

it.each([
  ['alone', ['b-grows']],
  ['before an optional edge', ['b-grows', 'c-tries-grows', 'd-grows']],
  ['after an optional edge', ['c-tries-grows', 'b-grows', 'd-grows']],
])(
  'a required edge to an optional root the lock had older, %s, fails without its dependency',
  async (_order, names) => {
    const base = await locked({ dependencies: { grows: '1.0.0' } });
    const dependencies = Object.fromEntries(names.map((name) => [name, '1.0.0']));
    const files = {
      ...base,
      'package.json': manifest({ dependencies, optionalDependencies: { grows: '1.1.0' } }),
    };
    for (const run of [npm, rifty]) {
      const outcome = await run(files, 'npm install');
      expect(outcome.ok, outcome.output).toBe(false);
      expect(outcome.output).toContain('absent');
    }
  },
);

it.each([[['x-peer']], [['a-tries-x-peer', 'x-peer']]])(
  'an optional peer for another platform is skipped from the lock: %j',
  async (names) => {
    const dependencies = Object.fromEntries(names.map((name) => [name, '1.0.0']));
    const { 'node_modules/stale/index.js': _, ...files } = await locked({ dependencies });
    for (const line of ['npm install', 'npm ci']) {
      const [real, ours] = [await npm(files, line), await rifty(files, line)];
      expect(real.ok, real.output).toBe(true);
      expect(ours.ok, ours.output).toBe(true);
      expect(ours.installed).toEqual(real.installed);
      expect(ours.lock).toBe(real.lock);
    }
  },
);

it('a lock entry naming a platform package in both maps replays as npm replays it', async () => {
  const packageJson = manifest({ dependencies: { 'both-maps': '1.0.0' } });
  const written = await npm({ 'package.json': packageJson }, 'npm install');
  const lock = JSON.parse(written.lock as string);
  lock.packages['node_modules/both-maps'].dependencies.native = '1.0.0';
  const files = { 'package.json': packageJson, 'package-lock.json': JSON.stringify(lock) };
  for (const line of ['npm install', 'npm ci']) {
    const node = await npm(files, line);
    expect(node.ok, node.output).toBe(true);
    const ours = await rifty(files, line);
    expect(ours.ok, ours.output).toBe(true);
    expect(ours.installed).toEqual(node.installed);
    if (line === 'npm ci') expect(ours.lock).toBe(files['package-lock.json']);
  }
});

const locked = async (fields: object, ...flags: string[]) => {
  const files = { 'package.json': manifest(fields) };
  const { lock, output } = await npm(files, ['npm install', ...flags].join(' '));
  if (lock === null) throw new Error(output);
  return { ...files, 'package-lock.json': lock, 'node_modules/stale/index.js': 'stale' };
};

it('npm ci: replaces node_modules, keeps the lock bytes, takes a moved range the lock satisfies', async () => {
  const files = {
    ...(await locked({ dependencies: { watcher: '1.0.0', plain: '^1.0.0' } }, '--ignore-scripts')),
    'package.json': manifest({ dependencies: { watcher: '1.0.0', plain: '^1.1.0' } }),
  };
  const node = await npm(files, 'npm ci');
  const ours = await rifty(files, 'npm ci');
  expect(node.ok, node.output).toBe(true);
  expect(ours.ok, ours.output).toBe(true);
  expect(node.installed).toEqual(['node_modules/plain', 'node_modules/watcher']);
  expect(ours.installed).toEqual(node.installed);
  expect(node.lock).toBe(files['package-lock.json']);
  expect(ours.lock).toBe(files['package-lock.json']);
});

it('npm ci: clears a project whose last dependency went', async () => {
  const files = {
    ...(await locked({ dependencies: { plain: '1.0.0' } })),
    'package.json': manifest({}),
  };
  const node = await npm(files, 'npm ci');
  const ours = await rifty(files, 'npm ci');
  expect([node.ok, node.installed]).toEqual([true, []]);
  expect([ours.ok, ours.installed], ours.output).toEqual([true, []]);
  expect(ours.lock).toBe(node.lock);
});

it('npm ci: refuses a missing lock and a lock out of sync, before it touches node_modules', async () => {
  const base = await locked({ dependencies: { plain: '1.0.0' } });
  const { 'package-lock.json': _lock, ...withoutLock } = base;
  const rows: [Files, string][] = [
    [withoutLock, 'can only install with an existing package-lock.json'],
    [
      { ...base, 'package.json': manifest({ dependencies: { plain: '1.1.0' } }) },
      "Invalid: lock file's plain@1.0.0 does not satisfy plain@1.1.0",
    ],
    [
      {
        ...base,
        'package.json': manifest({ dependencies: { plain: '1.0.0', scripted: '1.0.0' } }),
      },
      'Missing: scripted@1.0.0 from lock file',
    ],
    [
      {
        ...base,
        'package.json': manifest({
          dependencies: { plain: '1.0.0' },
          optionalDependencies: { watcher: '1.0.0' },
        }),
      },
      'Missing: watcher@1.0.0 from lock file',
    ],
  ];
  for (const [files, message] of rows) {
    const node = await npm(files, 'npm ci');
    const ours = await rifty(files, 'npm ci');
    expect(node.ok).toBe(false);
    // npm wraps the text at 80 columns with an `npm error` prefix on each line.
    expect(node.output.replace(/\nnpm error ?/g, ' ')).toContain(message);
    expect(ours.ok).toBe(false);
    expect(ours.output).toContain(message);
    expect(node.installed).toEqual(['node_modules/stale']);
    expect(ours.installed).toEqual(node.installed);
    expect(ours.lock).toBe(node.lock);
  }
});

it.each([
  ['a substituted package', { bcrypt: '5.1.1' }, { bcrypt: '6.0.0' }, {}],
  ['an alias', { plain: '1.0.0' }, { plain: '1.0.0', x: 'npm:plain@1.1.0' }, {}],
  ['an override', { 'both-maps': '1.0.0' }, { 'both-maps': '1.0.0' }, { plain: '1.0.0' }],
])('npm ci: refuses %s out of sync with the lock', async (_name, before, after, overrides) => {
  const base = await locked({ dependencies: before }, '--ignore-scripts');
  const files = { ...base, 'package.json': manifest({ dependencies: after, overrides }) };
  for (const run of [npm, rifty]) {
    const outcome = await run(files, 'npm ci --ignore-scripts');
    expect(outcome.ok, outcome.output).toBe(false);
    expect(outcome.output).toMatch(/(?:Missing|Invalid): /);
    expect(outcome.installed).toEqual(['node_modules/stale']);
    expect(outcome.lock).toBe(files['package-lock.json']);
  }
});

it('[fault: corrupt-input] npm ci: a tarball unlike the lock fails with node_modules and lock as they were', async () => {
  const base = await locked({ dependencies: { plain: '1.0.0' } });
  const lock = JSON.parse(base['package-lock.json']);
  lock.packages['node_modules/plain'].integrity = await computeIntegrity(new Uint8Array([1]));
  const files = { ...base, 'package-lock.json': JSON.stringify(lock) };
  const node = await npm(files, 'npm ci');
  const ours = await rifty(files, 'npm ci');
  expect([node.ok, ours.ok]).toEqual([false, false]);
  expect(node.output).toContain('EINTEGRITY');
  expect(ours.output).toContain('integrity mismatch for plain');
  expect(ours.installed).toEqual(['node_modules/stale']);
  expect(ours.lock).toBe(files['package-lock.json']);
});

it('npm ci: an install script the lock records needs --ignore-scripts, from any source', async () => {
  const files = await locked({ dependencies: { scripted: '1.0.0' } }, '--ignore-scripts');
  const refused = await rifty(files, 'npm ci');
  expect(refused.ok).toBe(false);
  expect(refused.output).toContain('npm-client.lifecycle.install');
  expect(refused.output).toContain('scripted@1.0.0');
  expect(refused.installed).toEqual(['node_modules/stale']);
  const rows: [Files, string][] = [
    [files, 'npm ci --ignore-scripts'],
    [{ ...files, '.npmrc': 'ignore-scripts\n' }, 'npm ci'],
  ];
  for (const [project, line] of rows) {
    const node = await npm(project, line);
    const ours = await rifty(project, line);
    expect(node.ok, node.output).toBe(true);
    expect(ours.ok, ours.output).toBe(true);
    expect(ours.installed).toEqual(node.installed);
    expect(ours.lock).toBe(files['package-lock.json']);
  }
});

it('npm install of a package leaves a lock npm ci takes: skipped optionals and optional peers stay recorded', async () => {
  const dependencies = { watcher: '1.0.0', 'both-maps': '1.0.0', 'maybe-peer': '1.0.0' };
  const base = await locked({ dependencies }, '--ignore-scripts');
  const { 'node_modules/stale/index.js': _stale, ...files } = base;
  const ours = await rifty(files, 'npm install --ignore-scripts plain');
  expect(ours.ok, ours.output).toBe(true);
  const project = { 'package.json': JSON.stringify(ours.manifest), 'package-lock.json': ours.lock };
  for (const run of [npm, rifty]) {
    const again = await run(project as Files, 'npm ci --ignore-scripts');
    expect(again.ok, again.output).toBe(true);
    expect(again.installed).toEqual(ours.installed);
  }
});

it('--ignore-scripts with Eddy configured installs the optional package Eddy leaves out', async () => {
  const eddy = createEddyServer({ registryBaseUrl: origin, fetch });
  await eddy.listen(0);
  try {
    const address = eddy.address();
    if (!address || typeof address === 'string') throw new Error('no Eddy address');
    const files = {
      'package.json': manifest({
        dependencies: { 'opt-scripted': '1.0.0' },
      }),
    };
    const node = await npm(files, 'npm install --ignore-scripts');
    const url = `http://127.0.0.1:${address.port}`;
    const ours = await rifty(files, 'npm install --ignore-scripts', {}, url);
    expect(ours.ok, ours.output).toBe(true);
    expect(node.installed).toEqual(['node_modules/opt-scripted', 'node_modules/scripted']);
    expect(ours.installed).toEqual(node.installed);
  } finally {
    await eddy.close();
  }
});

it('bcrypt installs beside bcryptjs, whose launcher has the name bcrypt', async () => {
  const files = {
    'package.json': manifest({ dependencies: { bcrypt: '^6.0.0', bcryptjs: '^3.0.0' } }),
  };
  const node = await npm(files, 'npm install --ignore-scripts');
  const ours = await rifty(files, 'npm install');
  expect(node.ok, node.output).toBe(true);
  expect(ours.ok, ours.output).toBe(true);
  expect(ours.installed).toEqual(['node_modules/bcrypt', 'node_modules/bcryptjs']);
});

it('a lock that moved on owns no launcher of a package node_modules does not have yet', async () => {
  const packageJson = manifest({ dependencies: { bcrypt: '^6.0.0', plain: '1.0.0' } });
  const { lock } = await npm({ 'package.json': packageJson }, 'npm install --ignore-scripts');
  const ours = await rifty(
    {
      'package.json': packageJson,
      'package-lock.json': lock as string,
      'node_modules/plain/package.json': '{"name":"plain","version":"1.0.0"}',
    },
    'npm install',
  );
  expect(ours.ok, ours.output).toBe(true);
  expect(ours.installed).toEqual(['node_modules/bcrypt', 'node_modules/plain']);
});

it("a project's own alias for bcrypt installs what it names", async () => {
  const files = { 'package.json': manifest({ dependencies: { bcrypt: 'npm:plain@1.0.0' } }) };
  const node = await npm(files, 'npm install');
  const ours = await rifty(files, 'npm install');
  expect(node.entries['node_modules/bcrypt']).toMatchObject({ version: '1.0.0' });
  expect(ours.ok, ours.output).toBe(true);
  expect(ours.entries).toEqual(node.entries);
});

it.each([
  ['npm install bcrypt', 'bcrypt', 'npm:bcryptjs@2.4.3'],
  ['npm install -E mine', 'mine', 'npm:plain@^1.0.0'],
  ['npm install mine', 'mine', 'npm:plain'],
  ['npm install mine', 'mine', 'npm:plain@1.0.0 || 1.1.0'],
])('%s keeps %s: %s an alias in package.json', async (line, name, spec) => {
  const files = { 'package.json': manifest({ dependencies: { [name]: spec } }) };
  const node = await npm(files, line);
  const ours = await rifty(files, line);
  expect(ours.ok, ours.output).toBe(true);
  expect(JSON.stringify(node.manifest)).toContain('"npm:');
  expect(ours.manifest).toEqual(node.manifest);
});

it('install({ frozenLockfile, updateNames }) refreshes nothing the lock pins', async () => {
  const packageJson = manifest({ dependencies: { plain: '^1.0.0' } });
  const old = manifest({ dependencies: { plain: '1.0.0' } });
  const { lock } = await npm({ 'package.json': old }, 'npm install');
  const vfs = new MemoryVfs();
  await vfs.mkdir('/project', { recursive: true });
  await vfs.writeFile('/project/package.json', packageJson);
  await vfs.writeFile('/project/package-lock.json', lock as string);
  const registry = new RegistryClient({ baseUrl: origin, maxRetries: 0 });
  const options = { vfs, registry, cwd: '/project', frozenLockfile: true, updateNames: ['plain'] };
  const { packages } = await install(options);
  expect(packages.map(({ version }) => version)).toEqual(['1.0.0']);
});

it.each([
  'ignore-scripts ; why',
  'ignore-scripts=',
  'ignore-scripts = false # why',
  '# ignore-scripts',
])('.npmrc line %j reads as npm reads it', async (line) => {
  const files = {
    'package.json': manifest({ scripts: { prea: 'echo PRE', a: 'echo A' } }),
    '.npmrc': `${line}\n`,
  };
  const pre = (outcome: Outcome) => /^PRE$/m.test(outcome.output);
  expect(pre(await rifty(files, 'npm run a'))).toBe(pre(await npm(files, 'npm run a')));
});

it('npm run under ignore-scripts keeps the script and drops its pre and post', async () => {
  const files = {
    'package.json': manifest({ scripts: { prea: 'echo PRE', a: 'echo A', posta: 'echo POST' } }),
    '.npmrc': 'ignore-scripts=true\n',
  };
  const said = (outcome: Outcome) =>
    outcome.output.split('\n').filter((line) => /^(PRE|A|POST)$/.test(line));
  expect(said(await npm(files, 'npm run a'))).toEqual(['A']);
  expect(said(await rifty(files, 'npm run a'))).toEqual(['A']);
  const all = { 'package.json': files['package.json'] };
  expect(said(await npm(all, 'npm run a'))).toEqual(['PRE', 'A', 'POST']);
  expect(said(await rifty(all, 'npm run a'))).toEqual(['PRE', 'A', 'POST']);
  for (const line of ['npm run a --ignore-scripts', 'npm run --ignore-scripts a']) {
    expect(said(await npm(all, line))).toEqual(['A']);
    expect(said(await rifty(all, line))).toEqual(['A']);
  }
});

it.each(['bcrypt', 'bcrypt@5.1.1', 'bcrypt@^5.0.0', '-E bcrypt', '-D bcrypt'])(
  'npm install %s saves the range npm saves and installs bcryptjs at node_modules/bcrypt',
  async (args) => {
    const files = { 'package.json': manifest({}) };
    const node = await npm(files, `npm install --ignore-scripts ${args}`);
    const ours = await rifty(files, `npm install ${args}`);
    expect(node.ok, node.output).toBe(true);
    expect(ours.ok, ours.output).toBe(true);
    expect(ours.manifest).toEqual(node.manifest);
    expect(ours.installed).toEqual(['node_modules/bcrypt']);
    expect(ours.output).toMatch(/npm: bcrypt@\S+ → bcryptjs@3\.0\.3 \(substituted/);
    // The project npm would read back: both forms of a second install replay the substitute.
    const project = {
      'package.json': JSON.stringify(ours.manifest),
      'package-lock.json': ours.lock as string,
    };
    for (const line of ['npm install', 'npm ci']) {
      const again = await rifty(project, line);
      expect(again.ok, again.output).toBe(true);
      expect(again.installed).toEqual(['node_modules/bcrypt']);
      expect(again.lock).toBe(ours.lock);
    }
  },
);

it("a project checked out with npm's own lock installs bcryptjs for its bcrypt and keeps that lock", async () => {
  const packageJson = manifest({ dependencies: { bcrypt: '^6.0.0', plain: '1.0.0' } });
  const { lock } = await npm({ 'package.json': packageJson }, 'npm install --ignore-scripts');
  const files = { 'package.json': packageJson, 'package-lock.json': lock as string };
  expect(files['package-lock.json']).toContain('node_modules/gyp-build');
  for (const line of ['npm install', 'npm ci']) {
    const ours = await rifty(files, line);
    expect(ours.ok, ours.output).toBe(true);
    expect(ours.output).toContain('bcryptjs@3.0.3 (substituted');
    expect(ours.installed).toEqual(['node_modules/bcrypt', 'node_modules/plain']);
    expect(ours.lock).toBe(lock);
    const again = await rifty({ ...files, 'package-lock.json': ours.lock as string }, 'npm ci');
    expect(again.ok, again.output).toBe(true);
    expect(again.lock).toBe(ours.lock);
  }
});

/** The packages rifty installs beside or instead of npm's: only `rifty` in the lock names them. */
const RECIPE_ENTRIES: Readonly<Record<string, readonly string[]>> = {
  vite5: ['node_modules/@rollup/wasm-node', 'node_modules/esbuild', 'node_modules/esbuild-wasm'],
  vite7: ['node_modules/@rollup/wasm-node', 'node_modules/esbuild', 'node_modules/esbuild-wasm'],
  vite8: [
    'node_modules/lightningcss',
    'node_modules/lightningcss-wasm',
    'node_modules/lightningcss-wasm/node_modules/napi-wasm',
  ],
  esbuild: ['node_modules/esbuild', 'node_modules/esbuild-wasm'],
  lightningcss: [
    'node_modules/lightningcss',
    'node_modules/lightningcss-wasm',
    'node_modules/lightningcss-wasm/node_modules/napi-wasm',
  ],
  'sass-embedded': ['node_modules/sass', 'node_modules/sass-embedded'],
  alias: [],
  nodemon: [],
};

it.each(Object.keys(RECIPE_ENTRIES))(
  "npm's lock of %s stays npm's through ci, install, install <name> and removals",
  async (name) => {
    const { lock, packageJson } = realLock(name);
    let node = { 'package.json': packageJson, 'package-lock.json': lock };
    let ours = node;
    const [first] = Object.keys({
      ...JSON.parse(packageJson).dependencies,
      ...JSON.parse(packageJson).devDependencies,
    });
    for (const line of [
      'ci',
      'install',
      'install plain',
      'uninstall plain',
      `uninstall ${first}`,
    ]) {
      // The built-in npm has no `uninstall`: the project drops the dependency and installs.
      const removes = line.startsWith('uninstall');
      // Real `npm ci` never writes the lock.
      if (line !== 'ci') {
        const theirs = await npm(node, `npm ${line} --ignore-scripts --package-lock-only`);
        expect(theirs.ok, theirs.output).toBe(true);
        if (line === 'install') expect(JSON.parse(theirs.lock as string)).toEqual(JSON.parse(lock));
        node = {
          'package.json': JSON.stringify(theirs.manifest),
          'package-lock.json': theirs.lock as string,
        };
      }
      const got = await rifty(
        removes ? { ...ours, 'package.json': node['package.json'] } : ours,
        `npm ${removes ? 'install' : line} --ignore-scripts`,
        {},
        undefined,
        'coi',
      );
      expect(got.ok, got.output).toBe(true);
      expect(got.manifest).toEqual(JSON.parse(node['package.json']));
      ours = {
        'package.json': JSON.stringify(got.manifest),
        'package-lock.json': got.lock as string,
      };
      const { rifty: own, ...npms } = JSON.parse(got.lock as string);
      expect(npms, line).toEqual(JSON.parse(node['package-lock.json']));
      expect(Object.keys(own?.packages ?? {}).sort(), line).toEqual(
        line === `uninstall ${first}` ? [] : RECIPE_ENTRIES[name],
      );
      const real = await npm(ours, 'npm ci --ignore-scripts');
      expect(real.ok, `${line}: ${real.output}`).toBe(true);
    }
  },
);

it('an upgraded package keeps the nested copy it still needs in the lock', async () => {
  const fields = { version: '1.1.0', dependencies: { host: '1.0.0', plain: '1.1.0' } };
  const packageJson = manifest(fields);
  const { lock } = await npm({ 'package.json': packageJson }, 'npm install');
  const files = {
    'package.json': manifest({ ...fields, version: '1.2.0' }),
    'package-lock.json': lock as string,
  };
  const node = await npm(files, 'npm install host@2');
  const ours = await rifty(files, 'npm install host@2');
  expect(ours.ok, ours.output).toBe(true);
  const theirs = JSON.parse(node.lock as string);
  expect(theirs.packages).toHaveProperty(['node_modules/host/node_modules/plain']);
  expect(JSON.parse(ours.lock as string)).toEqual(theirs);
});

it('npm install <name> moves dev and optional marks in the lock as npm does', async () => {
  // `scripted` is a dev dependency and an optional peer; `plain` is needed by a dev package only.
  const packageJson = manifest({
    dependencies: { 'maybe-peer': '1.0.0' },
    devDependencies: { host: '1.0.0', scripted: '1.0.0' },
  });
  const { lock } = await npm({ 'package.json': packageJson }, 'npm install --ignore-scripts');
  const files = { 'package.json': packageJson, 'package-lock.json': lock as string };
  const line = 'npm install --ignore-scripts plain@1.0.0';
  const node = JSON.parse((await npm(files, line)).lock as string);
  const ours = await rifty(files, line);
  expect(ours.ok, ours.output).toBe(true);
  expect(JSON.parse(lock as string).packages['node_modules/plain'].dev).toBe(true);
  expect(node.packages['node_modules/plain'].dev).toBeUndefined();
  expect(node.packages['node_modules/scripted'].devOptional).toBe(true);
  expect(JSON.parse(ours.lock as string)).toEqual(node);
});

const one = '1.0.0';
/** What `package.json` was when npm wrote the lock, and what it is at the install compared. */
const MOVED_ON: readonly (readonly [string, object, object])[] = [
  [
    'an override over a nested copy',
    { dependencies: { outer: one, middle: '2.0.0' } },
    { dependencies: { outer: one, middle: '2.0.0' }, overrides: { middle: '2.0.0' } },
  ],
  [
    'a package in devDependencies and peerDependencies',
    { devDependencies: { plain: one }, peerDependencies: { plain: one } },
    {
      devDependencies: { plain: one },
      peerDependencies: { plain: one },
      dependencies: { scripted: one },
    },
  ],
  [
    'a dev package becomes an optional peer of a dependency',
    { devDependencies: { scripted: one } },
    { devDependencies: { scripted: one }, dependencies: { 'maybe-peer': one } },
  ],
  [
    'a package leaves package.json and stays as a peer',
    { dependencies: { 'peered-dom': one, peered: one } },
    { dependencies: { 'peered-dom': one } },
  ],
  [
    'an install beside an override of a skipped platform package',
    { dependencies: { platformed: one }, overrides: { 'platformed-aix': '2.0.0' } },
    {
      dependencies: { platformed: one, scripted: one },
      overrides: { 'platformed-aix': '2.0.0' },
    },
  ],
  [
    'an upgrade of a package with an optional alias',
    { dependencies: { aliaser: one } },
    { dependencies: { aliaser: '2.0.0' } },
  ],
  [
    'an upgrade of a package others have as a peer',
    { dependencies: { 'loose-peer': one, plain: one } },
    { dependencies: { 'loose-peer': one, plain: '1.1.0' } },
  ],
  [
    'an install beside a peer npm left out of its range',
    { dependencies: { config: one, peered: '2.0.0' } },
    { dependencies: { config: one, peered: '2.0.0', scripted: one } },
  ],
  [
    'a version came to package.json',
    { version: undefined, dependencies: { plain: one } },
    { version: '1.2.0', dependencies: { plain: one } },
  ],
  [
    'the version left package.json',
    { dependencies: { plain: one } },
    { version: undefined, dependencies: { plain: one } },
  ],
  [
    'an upgrade to a version that has its dependency as an optional peer',
    { dependencies: { sheds: one } },
    { dependencies: { sheds: '2.0.0' } },
  ],
  [
    'an upgrade of a package others depend on',
    { dependencies: { loose: one, plain: one } },
    { dependencies: { loose: one, plain: '1.1.0' } },
  ],
];

it.each(MOVED_ON)(
  'npm install after %s writes the lock npm writes',
  async (_name, before, after) => {
    const { lock } = await npm(
      { 'package.json': manifest(before) },
      'npm install --ignore-scripts',
    );
    const files = { 'package.json': manifest(after), 'package-lock.json': lock as string };
    const node = await npm(files, 'npm install --ignore-scripts');
    expect(node.lock, node.output).not.toBe(lock);
    const ours = await rifty(files, 'npm install --ignore-scripts');
    expect(ours.ok, ours.output).toBe(true);
    expect(ours.installed).toEqual(node.installed);
    expect(JSON.parse(ours.lock as string)).toEqual(JSON.parse(node.lock as string));
    const again = await rifty(
      { ...files, 'package-lock.json': ours.lock as string },
      'npm ci --ignore-scripts',
    );
    expect(again.ok, again.output).toBe(true);
  },
);

it('a lock where npm left a peer out of its range replays as written', async () => {
  const packageJson = manifest({ dependencies: { config: one, peered: '2.0.0' } });
  const { lock } = await npm({ 'package.json': packageJson }, 'npm install');
  const files = { 'package.json': packageJson, 'package-lock.json': lock as string };
  for (const line of ['npm ci', 'npm install']) {
    const node = await npm(files, line);
    const ours = await rifty(files, line);
    expect(node.ok, node.output).toBe(true);
    expect(ours.ok, ours.output).toBe(true);
    expect(ours.installed).toEqual(node.installed);
    expect(node.lock).toBe(lock);
    expect(ours.lock).toBe(lock);
  }
});

it('npm ci: refuses a lock whose own dependency edge names another version', async () => {
  const base = await locked({ dependencies: { loose: one, plain: one } });
  const lock = JSON.parse(base['package-lock.json']);
  lock.packages['node_modules/loose'].dependencies.plain = '1.1.0';
  const files = { ...base, 'package-lock.json': JSON.stringify(lock) };
  for (const run of [npm, rifty]) {
    const outcome = await run(files, 'npm ci');
    expect(outcome.ok, outcome.output).toBe(false);
    expect(outcome.output).toMatch(/(?:Missing|Invalid): /);
    expect(outcome.installed).toEqual(['node_modules/stale']);
  }
});

it('an upgraded package that bundles another installs over its old bundled entries', async () => {
  // Tailwind 4: @tailwindcss/oxide-wasm32-wasi bundles tslib.
  const before = { 'package.json': manifest({ dependencies: { bundler: one } }) };
  const { lock } = await npm(before, 'npm install');
  const files = { ...before, 'package-lock.json': lock as string };
  const node = await npm(files, 'npm install bundler@2');
  const ours = await rifty(files, 'npm install bundler@2');
  expect(ours.ok, ours.output).toBe(true);
  expect(JSON.parse(ours.lock as string).packages).toEqual(
    JSON.parse(node.lock as string).packages,
  );
});

it.each([
  ['esbuild', '0.28.0'],
  ['sass-embedded', '1.100.0'],
])(
  "a new %s has npm's record in the lock: real npm ci names what is missing",
  async (name, version) => {
    const before = manifest({ dependencies: { plain: one } });
    const { lock } = await npm({ 'package.json': before }, 'npm install');
    const files = {
      'package.json': manifest({ dependencies: { plain: one, [name]: version } }),
      'package-lock.json': lock as string,
    };
    const path = `node_modules/${name}`;
    const node = await npm(files, 'npm install --ignore-scripts');
    const ours = await rifty(files, 'npm install --ignore-scripts', {}, undefined, 'coi');
    expect(ours.ok, ours.output).toBe(true);
    const written = JSON.parse(ours.lock as string);
    expect(written.packages[path]).toEqual(JSON.parse(node.lock as string).packages[path]);
    expect(written.rifty.packages[path]).toHaveProperty('riftyShadowRecipe');
    const project = { ...files, 'package-lock.json': ours.lock as string };
    // TODO(backlog: npm-client/lock-differs-from-npm-after-a-change) — npm's lock has them.
    const real = await npm(project, 'npm ci --ignore-scripts');
    expect(real.ok).toBe(false);
    expect(real.output).toMatch(/Missing: \S+ from lock file/);
    const again = await rifty(project, 'npm ci --ignore-scripts', {}, undefined, 'coi');
    expect(again.ok, again.output).toBe(true);
    expect(again.lock).toBe(ours.lock);
  },
);

it('an upgrade to a version that bundles nothing records the dependency it now installs', async () => {
  const before = { 'package.json': manifest({ dependencies: { bundler: one } }) };
  const { lock } = await npm(before, 'npm install');
  const files = { ...before, 'package-lock.json': lock as string };
  const ours = await rifty(files, 'npm install bundler@3');
  expect(ours.ok, ours.output).toBe(true);
  expect(ours.installed).toContain('node_modules/plain');
  expect(ours.lock).not.toContain('inBundle');
  const project = {
    'package.json': JSON.stringify(ours.manifest),
    'package-lock.json': ours.lock as string,
  };
  for (const [run, line] of [
    [npm, 'npm ci'],
    [rifty, 'npm ci'],
    [rifty, 'npm install'],
  ] as const) {
    const again = await run(project, line);
    expect(again.ok, again.output).toBe(true);
    expect(again.installed).toEqual(ours.installed);
    expect(again.lock).toBe(ours.lock);
  }
});

it.each([
  ['a packument without the version', { versions: {} }, /esbuild@0\.28\.0/],
  [
    'a manifest without a tarball',
    { versions: { '0.28.0': { name: 'esbuild', version: '0.28.0' } } },
    /dist\.tarball/,
  ],
  ['no registry', undefined, /registry unavailable for esbuild/],
])(
  'a new esbuild whose own record is not to be had is refused before any write: %s',
  async (_name, packument, message) => {
    const vfs = new MemoryVfs();
    await vfs.mkdir('/project', { recursive: true });
    const { lock } = await npm({ 'package.json': manifest({}) }, 'npm install');
    await vfs.writeFile('/project/package.json', manifest({ dependencies: { esbuild: '0.28.0' } }));
    await vfs.writeFile('/project/package-lock.json', lock as string);
    const registry = new RegistryClient({ baseUrl: origin, maxRetries: 0 });
    const twin = await registry.getPackument('esbuild-wasm');
    const packumentCache = new Map([['esbuild-wasm', twin]]);
    if (packument) packumentCache.set('esbuild', { name: 'esbuild', ...packument } as typeof twin);
    const tarball = await registry.getTarball(twin.versions['0.28.0']!.dist.tarball);
    const failed = install({
      vfs,
      cwd: '/project',
      runtimeTier: 'coi',
      packumentCache,
      tarballCache: { get: async () => tarball, put: async () => '' },
      ...(packument ? { registry } : {}),
    });
    await expect(failed).rejects.toThrow(message);
    expect(await vfs.exists('/project/node_modules')).toBe(false);
    expect(await vfs.readFileText('/project/package-lock.json')).toBe(lock);
  },
);

it("a package that moves keeps npm's record of its optional peers", async () => {
  const dependencies = { outer: one, 'maybe-peer': '2.0.0' };
  const before = manifest({ dependencies });
  const { lock } = await npm({ 'package.json': before }, 'npm install');
  expect(lock).toContain('node_modules/middle/node_modules/maybe-peer');
  const files = { 'package.json': before, 'package-lock.json': lock as string };
  const ours = await rifty(files, 'npm install middle@2');
  expect(ours.ok, ours.output).toBe(true);
  expect(ours.lock).toContain('node_modules/outer/node_modules/middle/node_modules/maybe-peer');
  // Real npm asks for a peer the lock does not call optional.
  const project = { 'package.json': JSON.stringify(ours.manifest), 'package-lock.json': ours.lock };
  const real = await npm(project as Files, 'npm ci');
  expect(real.ok, real.output).toBe(true);
});

it('an upgraded package leaves no lock entry of its old platform package', async () => {
  const before = manifest({ dependencies: { platformed: one } });
  const { lock } = await npm({ 'package.json': before }, 'npm install');
  expect(JSON.parse(lock as string).packages).toHaveProperty(['node_modules/platformed-aix']);
  const files = { 'package.json': before, 'package-lock.json': lock as string };
  const ours = await rifty(files, 'npm install platformed@2');
  expect(ours.ok, ours.output).toBe(true);
  expect(Object.keys(JSON.parse(ours.lock as string).packages)).toEqual([
    '',
    'node_modules/platformed',
  ]);
  const again = await rifty(
    { 'package.json': JSON.stringify(ours.manifest), 'package-lock.json': ours.lock as string },
    'npm ci',
  );
  expect(again.ok, again.output).toBe(true);
});

it("two versions of a substituted package stay where npm's lock has them", async () => {
  const packageJson = manifest({ dependencies: { 'uses-b': one, 'uses-a': one } });
  const { lock } = await npm({ 'package.json': packageJson }, 'npm install --ignore-scripts');
  const { packages } = JSON.parse(lock as string);
  expect(packages['node_modules/esbuild'].version).toBe('0.28.0');
  const files = { 'package.json': packageJson, 'package-lock.json': lock as string };
  for (const line of ['npm install --ignore-scripts', 'npm ci --ignore-scripts']) {
    const ours = await rifty(files, line, {}, undefined, 'coi');
    expect(ours.ok, ours.output).toBe(true);
    const written = JSON.parse(ours.lock as string);
    expect(written.packages, line).toEqual(packages);
    expect(ours.entries['node_modules/esbuild']).toMatchObject({ version: '0.28.0' });
    expect(written.rifty.packages['node_modules/uses-b/node_modules/esbuild'].version).toBe(
      '0.25.12',
    );
  }
});

it('a lock with bundled packages installs them from the tarball of their owner', async () => {
  const packageJson = manifest({ dependencies: { bundler: one, plain: one } });
  const { lock } = await npm({ 'package.json': packageJson }, 'npm install');
  const bundled = 'node_modules/bundler/node_modules/plain';
  expect(JSON.parse(lock as string).packages[bundled]).toMatchObject({ inBundle: true });
  const files = { 'package.json': packageJson, 'package-lock.json': lock as string };
  for (const line of ['npm install', 'npm ci']) {
    const ours = await rifty(files, line);
    expect(ours.ok, ours.output).toBe(true);
    expect(ours.installed).toEqual([
      'node_modules/bundler',
      'node_modules/peered',
      'node_modules/plain',
    ]);
    expect(ours.lock).toBe(lock);
  }
  const node = await npm(files, 'npm install scripted --ignore-scripts');
  const ours = await rifty(files, 'npm install scripted --ignore-scripts');
  expect(ours.ok, ours.output).toBe(true);
  expect(JSON.parse(ours.lock as string)).toEqual(JSON.parse(node.lock as string));
});

it('npm ci that records a recipe adds nothing to the lock but its `rifty`', async () => {
  const { lock, packageJson } = realLock('esbuild');
  const moved = packageJson.replace('"0.28.0"', '"^0.28.0"');
  expect(moved).not.toBe(packageJson);
  const files = { 'package.json': moved, 'package-lock.json': lock };
  const ours = await rifty(files, 'npm ci --ignore-scripts', {}, undefined, 'coi');
  expect(ours.ok, ours.output).toBe(true);
  const { rifty: own, ...npms } = JSON.parse(ours.lock as string);
  expect(own.packages['node_modules/esbuild']).toHaveProperty('riftyShadowRecipe');
  expect(npms).toEqual(JSON.parse(lock));
});

it("no-COI's fixed lightningcss 1.32.0 leaves npm's record of 1.33.0 in the lock", async () => {
  const { lock, packageJson } = realLock('vite8');
  const files = { 'package.json': packageJson, 'package-lock.json': lock };
  for (const line of ['npm install --ignore-scripts', 'npm ci --ignore-scripts']) {
    const ours = await rifty(files, line, {}, undefined, 'no-coi');
    expect(ours.ok, ours.output).toBe(true);
    const { rifty: own, ...npms } = JSON.parse(ours.lock as string);
    expect(npms).toEqual(JSON.parse(lock));
    expect(own.packages['node_modules/lightningcss'].version).toBe('1.32.0');
    const again = await rifty(
      { ...files, 'package-lock.json': ours.lock as string },
      line,
      {},
      undefined,
      'no-coi',
    );
    expect(again.ok, again.output).toBe(true);
    expect(again.lock).toBe(ours.lock);
  }
});

it('an upgraded package keeps the lock entry of its own copy of a skipped optional', async () => {
  const optionalDependencies = { 'aix-only': '1.0.0' };
  const before = manifest({ dependencies: { nester: '1.0.0' }, optionalDependencies });
  const { lock } = await npm({ 'package.json': before }, 'npm install --ignore-scripts');
  expect(lock).toContain('node_modules/nester/node_modules/aix-only');
  const files = {
    'package.json': manifest({ dependencies: { nester: '1.1.0' }, optionalDependencies }),
    'package-lock.json': lock as string,
  };
  const node = await npm(files, 'npm install --ignore-scripts');
  const ours = await rifty(files, 'npm install --ignore-scripts');
  expect(ours.ok, ours.output).toBe(true);
  expect(JSON.parse(ours.lock as string)).toEqual(JSON.parse(node.lock as string));
});

it("npm install with Eddy configured keeps npm's lock of a bcrypt project", async () => {
  const eddy = createEddyServer({ registryBaseUrl: origin, fetch });
  await eddy.listen(0);
  try {
    const address = eddy.address();
    if (!address || typeof address === 'string') throw new Error('no Eddy address');
    const url = `http://127.0.0.1:${address.port}`;
    const before = { 'package.json': manifest({ dependencies: { bcrypt: '^6.0.0' } }) };
    const { lock } = await npm(before, 'npm install --ignore-scripts');
    const same = { ...before, 'package-lock.json': lock as string };
    const ours = await rifty(same, 'npm install', {}, url);
    expect(ours.ok, ours.output).toBe(true);
    expect(ours.lock).toBe(lock);
    // A package.json that moved on resolves through Eddy; npm's record of bcrypt still holds.
    const moved = {
      ...same,
      'package.json': manifest({ dependencies: { bcrypt: '^6.0.0', plain: '1.1.0' } }),
    };
    const node = await npm(moved, 'npm install --ignore-scripts');
    const again = await rifty(moved, 'npm install', {}, url);
    expect(again.ok, again.output).toBe(true);
    // Eddy sends no license, engines or funding of the packages it resolved.
    const facts = (written: string | null) =>
      Object.entries(JSON.parse(written as string).packages as LockPackages).map(
        ([path, { license: _l, engines: _e, funding: _f, ...entry }]) => [path, entry],
      );
    expect(facts(again.lock)).toEqual(facts(node.lock));
    expect(JSON.parse(again.lock as string).packages['node_modules/bcrypt']).toEqual(
      JSON.parse(lock as string).packages['node_modules/bcrypt'],
    );
  } finally {
    await eddy.close();
  }
});

it('npm ci after a recipe package left package.json keeps a lock the next install reads', async () => {
  // A lock rifty wrote from scratch names the recipe in `packages` too.
  const before = { 'package.json': manifest({ dependencies: { esbuild: '0.28.0' } }) };
  const { lock } = await rifty(before, 'npm install --ignore-scripts', {}, undefined, 'coi');
  expect(lock).toContain('riftyShadowRecipe');
  const files = { 'package.json': manifest({}), 'package-lock.json': lock as string };
  const ci = await rifty(files, 'npm ci', {}, undefined, 'coi');
  expect(ci.ok, ci.output).toBe(true);
  expect(ci.installed).toEqual([]);
  expect(ci.lock).toBe(lock);
  const again = await rifty(files, 'npm install', {}, undefined, 'coi');
  expect(again.ok, again.output).toBe(true);
  expect(JSON.parse(again.lock as string).packages).toEqual({ '': { version: '1.0.0' } });
});

it('npm ci of another tier keeps no recipe mark whose trace it dropped', async () => {
  const go = (files: Files, line: string, tier: InstallOptions['runtimeTier']) =>
    rifty(files, line, {}, undefined, tier);
  const dependencies = { esbuild: '0.28.0', lightningcss: '1.32.0' };
  const before = { 'package.json': manifest({ dependencies }) };
  const { lock } = await go(before, 'npm install --ignore-scripts', 'no-coi');
  const files = {
    'package.json': manifest({ dependencies: { esbuild: '0.28.0' } }),
    'package-lock.json': lock as string,
  };
  const ci = await go(files, 'npm ci --ignore-scripts', 'coi');
  expect(ci.ok, ci.output).toBe(true);
  for (const line of ['npm ci --ignore-scripts', 'npm install --ignore-scripts']) {
    const again = await go({ ...files, 'package-lock.json': ci.lock as string }, line, 'coi');
    expect(again.ok, again.output).toBe(true);
  }
});

it.each(['coi', 'no-coi'] as const)(
  'a lock with a recipe inside `packages` (rifty before `rifty.packages`) installs as it is: %s',
  async (tier) => {
    const go = (files: Files, line: string) => rifty(files, line, {}, undefined, tier);
    const dependencies = { esbuild: '0.28.0' };
    const before = { 'package.json': manifest({ dependencies }) };
    const lock = (await go(before, 'npm install --ignore-scripts')).lock as string;
    expect(JSON.parse(lock).packages).toHaveProperty(['node_modules/esbuild-wasm']);
    expect(JSON.parse(lock).rifty).not.toHaveProperty('packages');
    const old = { ...before, 'package-lock.json': lock };
    for (const line of ['npm install --ignore-scripts', 'npm ci --ignore-scripts']) {
      const same = await go(old, line);
      expect(same.ok, same.output).toBe(true);
      expect(same.lock).toBe(lock);
    }
    const added = await go(old, 'npm install --ignore-scripts plain');
    expect(added.ok, added.output).toBe(true);
    const next = JSON.parse(added.lock as string);
    expect(Object.keys(next.packages)).toEqual(['', 'node_modules/esbuild', 'node_modules/plain']);
    expect(Object.keys(next.rifty.packages)).toEqual(['node_modules/esbuild-wasm']);
    const project = {
      'package.json': JSON.stringify(added.manifest),
      'package-lock.json': added.lock as string,
    };
    const ci = await go(project, 'npm ci --ignore-scripts');
    expect(ci.ok, ci.output).toBe(true);
    expect(ci.installed).toContain('node_modules/esbuild-wasm');
    expect(ci.lock).toBe(added.lock);
  },
);

it("react and react-dom raised together replace the lock's old pair, as npm does", async () => {
  // react-dom's shape: an exact-major peer beside an ordinary dependency.
  const pair = (version: string) =>
    manifest({ dependencies: { peered: version, 'peered-dom': version } });
  const { lock } = await npm({ 'package.json': pair('^1.0.0') }, 'npm install');
  const files = { 'package.json': pair('^2.0.0'), 'package-lock.json': lock as string };
  const node = await npm(files, 'npm install');
  const ours = await rifty(files, 'npm install');
  expect(ours.ok, ours.output).toBe(true);
  const theirs = JSON.parse(node.lock as string);
  expect(theirs.packages['node_modules/peered'].version).toBe('2.0.0');
  expect(JSON.parse(ours.lock as string)).toEqual(theirs);
});

it('a new override drops from the lock what only the replaced package needed', async () => {
  const fields = { dependencies: { host: '1.0.0' } };
  const { lock } = await npm({ 'package.json': manifest(fields) }, 'npm install');
  expect(lock).toContain('node_modules/plain');
  const overridden = manifest({ ...fields, overrides: { host: 'npm:maybe-peer@1.0.0' } });
  const files = { 'package.json': overridden, 'package-lock.json': lock as string };
  const ours = await rifty(files, 'npm install');
  expect(ours.ok, ours.output).toBe(true);
  expect(ours.lock).not.toContain('node_modules/plain');
  const again = await rifty({ ...files, 'package-lock.json': ours.lock as string }, 'npm install');
  expect(again.ok, again.output).toBe(true);
});

it('npm install bcrypt@<no such version> names the version, as npm does', async () => {
  const files = { 'package.json': manifest({}) };
  const node = await npm(files, 'npm install bcrypt@99.0.0');
  const ours = await rifty(files, 'npm install bcrypt@99.0.0');
  expect(node.ok).toBe(false);
  expect(node.output).toContain('bcrypt@99.0.0');
  expect(ours.ok).toBe(false);
  expect(ours.output).toContain('No matching version for bcrypt@99.0.0');
  expect(ours.manifest).toEqual(node.manifest);
  expect(ours.installed).toEqual([]);
});

it.each([
  ['esbuild', 'esbuild-wasm', '0.28.0'],
  ['lightningcss', 'lightningcss-wasm', '1.32.0'],
  ['sass-embedded', 'sass', '1.100.0'],
])(
  '%s and its substitute %s install both, whichever package.json names first',
  async (name, twin, version) => {
    const trees = [];
    for (const [field, names] of [
      ['dependencies', [name, twin]],
      ['dependencies', [twin, name]],
      ['devDependencies', [twin, name]],
      ['optionalDependencies', [name, twin]],
      ['optionalDependencies', [twin, name]],
    ] as const) {
      let files: Files = {
        'package.json': manifest({
          [field]: Object.fromEntries(names.map((n) => [n, version])),
        }),
      };
      const real = await npm(files, 'npm install --ignore-scripts');
      for (const _ of ['first', 'again']) {
        const ours = await rifty(files, 'npm install --ignore-scripts', {}, undefined, 'coi');
        expect(ours.ok, ours.output).toBe(true);
        expect(ours.installed, `${field} ${names}`).toEqual(
          expect.arrayContaining([`node_modules/${name}`, `node_modules/${twin}`]),
        );
        const { packages, rifty: own } = JSON.parse(ours.lock as string);
        const versions = Object.entries<{ version?: string }>(packages).map(([p, e]) => [
          p,
          e.version,
        ]);
        expect(ours.bins, `${field} ${names}`).toEqual(real.bins);
        trees.push({ installed: ours.installed, versions, own });
        files = { ...files, 'package-lock.json': ours.lock as string };
      }
      files = { ...files, 'package-lock.json': real.lock as string };
      for (const line of ['npm install', 'npm install', 'npm ci']) {
        const run = `${line} --ignore-scripts`;
        const ours = await rifty(files, run, {}, undefined, 'coi');
        expect(ours.ok, `${field} ${names} ${line}: ${ours.output}`).toBe(true);
        expect(ours.installed).toContain(`node_modules/${name}`);
        expect(ours.bins, `${field} ${names} ${line}`).toEqual(real.bins);
        const { rifty: _own, ...npms } = JSON.parse(ours.lock as string);
        expect(npms).toEqual(JSON.parse(real.lock as string));
        files = { ...files, 'package-lock.json': ours.lock as string };
      }
    }
    for (const tree of trees) expect(tree).toEqual(trees[0]);
  },
);

it("a substituted package an optional peer's substitute precedes installs from npm's lock", async () => {
  const devDependencies = { 'a-sass-peers': '1.0.0', 'sass-embedded': '1.100.0' };
  const packageJson = manifest({ devDependencies });
  const theirs = await npm({ 'package.json': packageJson }, 'npm install --package-lock-only');
  let files: Files = { 'package.json': packageJson, 'package-lock.json': theirs.lock as string };
  for (const line of ['npm install', 'npm install', 'npm ci']) {
    const ours = await rifty(files, line, {}, undefined, 'coi');
    expect(ours.ok, ours.output).toBe(true);
    expect(ours.installed, line).toContain('node_modules/sass-embedded');
    files = { ...files, 'package-lock.json': ours.lock as string };
    const { rifty: _own, ...npms } = JSON.parse(ours.lock as string);
    expect(npms).toEqual(JSON.parse(theirs.lock as string));
  }
});

it.each(
  ['dependencies', 'devDependencies', 'optionalDependencies'].flatMap((field) => [
    [field, 'lightningcss-wasm alone', { 'lightningcss-wasm': '1.32.0' }] as const,
    [field, 'both', { lightningcss: '1.32.0', 'lightningcss-wasm': '1.32.0' }] as const,
  ]),
)(
  'the substitute installed for lightningcss becomes a package of the project: %s, %s',
  async (field, _, dependencies) => {
    const before = manifest({ [field]: { lightningcss: '1.32.0' } });
    const after = manifest({ [field]: dependencies });
    const theirs = await npm({ 'package.json': before }, 'npm install --package-lock-only');
    const first = await rifty(
      { 'package.json': before, 'package-lock.json': theirs.lock as string },
      'npm install',
    );
    expect(first.ok, first.output).toBe(true);
    const wanted = await npm(
      { 'package.json': after, 'package-lock.json': theirs.lock as string },
      'npm install --package-lock-only',
    );
    let files: Files = { 'package.json': after, 'package-lock.json': first.lock as string };
    for (const line of ['npm install', 'npm install', 'npm ci']) {
      const ours = await rifty(files, line);
      expect(ours.ok, `${line}: ${ours.output}`).toBe(true);
      files = { ...files, 'package-lock.json': ours.lock as string };
      const { rifty: _own, ...npms } = JSON.parse(ours.lock as string);
      expect(npms).toEqual(JSON.parse(wanted.lock as string));
    }
  },
);

it("npm's marks on a bundled package of a substitute do not break its lock", async () => {
  const dependencies = { lightningcss: '1.32.0', 'lightningcss-wasm': '1.32.0' };
  const packageJson = manifest({ devDependencies: dependencies });
  const theirs = await npm({ 'package.json': packageJson }, 'npm install --package-lock-only');
  const lock = JSON.parse(theirs.lock as string);
  // npm records it from the bundled package.json; the tarballs here have none.
  lock.packages['node_modules/lightningcss-wasm/node_modules/napi-wasm'].license = 'MIT';
  let files: Files = { 'package.json': packageJson, 'package-lock.json': JSON.stringify(lock) };
  for (const line of ['npm install', 'npm install', 'npm ci']) {
    const ours = await rifty(files, line);
    expect(ours.ok, `${line}: ${ours.output}`).toBe(true);
    files = { ...files, 'package-lock.json': ours.lock as string };
    const { rifty: _own, ...npms } = JSON.parse(ours.lock as string);
    expect(npms).toEqual(lock);
  }
  // npm refuses it too: `Missing: plain@1.0.0 from lock file`.
  const edited = JSON.parse(files['package-lock.json'] as string);
  edited.packages['node_modules/lightningcss-wasm/node_modules/napi-wasm'].dependencies = {
    plain: '1.0.0',
  };
  for (const line of ['npm install', 'npm ci']) {
    const ours = await rifty({ ...files, 'package-lock.json': JSON.stringify(edited) }, line);
    expect(ours.ok).toBe(false);
    expect(ours.output).toContain('EBROKENLOCK');
  }
});

it('another version of a substitute asked for by name does not get the old bundled packages', async () => {
  const before = manifest({ dependencies: { lightningcss: '1.32.0' } });
  const theirs = await npm({ 'package.json': before }, 'npm install --package-lock-only');
  const first = await rifty(
    { 'package.json': before, 'package-lock.json': theirs.lock as string },
    'npm install',
  );
  expect(first.lock).toContain('"1.1.3"');
  const files = {
    'package.json': manifest({ dependencies: { 'lightningcss-wasm': '1.33.0' } }),
    'package-lock.json': first.lock as string,
  };
  const ours = await rifty(files, 'npm install');
  expect(ours.ok, ours.output).toBe(true);
  // TODO(backlog: npm-client/lock-differs-from-npm-after-a-change) — npm records 1.2.0 there.
  expect(JSON.parse(ours.lock as string).packages).not.toHaveProperty([
    'node_modules/lightningcss-wasm/node_modules/napi-wasm',
  ]);
});

it('a substitute met before the package it replaces costs no second look at an optional one', async () => {
  for (const names of [
    ['esbuild-wasm', 'esbuild'],
    ['esbuild', 'esbuild-wasm'],
  ]) {
    const dependencies = Object.fromEntries(names.map((name) => [name, '0.28.0']));
    const files = {
      'package.json': manifest({ dependencies, optionalDependencies: { absent: '1.0.0' } }),
    };
    requests.length = 0;
    const ours = await rifty(files, 'npm install --ignore-scripts', {}, undefined, 'coi');
    expect(ours.ok, ours.output).toBe(true);
    expect(requests.filter((path) => path === '/absent')).toHaveLength(1);
  }
});

it.each([[['lightningcss-wasm', 'tries-css']], [['tries-css', 'lightningcss-wasm']]])(
  'an optional package whose substitute is refused leaves the substitute asked for by name: %j',
  async (names) => {
    const versions: Record<string, string> = {
      'lightningcss-wasm': '1.33.1',
      'tries-css': '1.0.0',
    };
    const dependencies = Object.fromEntries(names.map((name) => [name, versions[name]]));
    const files = { 'package.json': manifest({ dependencies }) };
    const ours = await rifty(files, 'npm install', {}, undefined, 'coi');
    expect(ours.ok, ours.output).toBe(true);
    expect(ours.installed).toEqual(expect.arrayContaining(names.map((n) => `node_modules/${n}`)));
    expect(JSON.parse(ours.lock as string)).not.toHaveProperty('rifty');
  },
);

it.each([
  ['sass-embedded', 'sass', '1.100.0'],
  ['esbuild', 'esbuild-wasm', '0.28.0'],
])(
  '%s in place, then its substitute %s by name: the command goes where npm puts it',
  async (name, twin, version) => {
    const files = { 'package.json': manifest({ dependencies: { [name]: version } }) };
    const steps = ['npm install', `npm install ${twin}@${version}`, 'npm install'];
    for (const [i] of steps.entries()) {
      const line = steps.slice(0, i + 1).map((step) => `${step} --ignore-scripts`);
      const real = await npm(files, line.join(' && '));
      const ours = await rifty(files, line.join(' && '), {}, undefined, 'coi');
      expect(ours.ok, ours.output).toBe(true);
      expect(ours.bins, steps[i]).toEqual(real.bins);
      // Real `npm ci` makes the command of the lock's `bin`.
      const bin = (lock: string | null) =>
        JSON.parse(lock as string).packages[`node_modules/${twin}`]?.bin;
      if (i > 0) expect(bin(ours.lock), steps[i]).toEqual(bin(real.lock));
    }
  },
);

it.each(['', ' -D'])(
  'lightningcss added after its substitute keeps the lock usable:%s',
  async (flag) => {
    const files = { 'package.json': manifest({}) };
    const adds = ['lightningcss-wasm@1.32.0', 'lightningcss@1.32.0', 'plain@1.0.0'];
    const line = [
      ...adds.map((name) => `npm install${flag} ${name}`),
      'npm install',
      'npm ci',
    ].join(' && ');
    const [real, ours] = [await npm(files, line), await rifty(files, line)];
    expect(real.ok, real.output).toBe(true);
    expect(ours.ok, ours.output).toBe(true);
    const twin = Object.entries(JSON.parse(real.lock as string).packages).filter(([path]) =>
      path.startsWith('node_modules/lightningcss-wasm'),
    );
    expect(twin).toHaveLength(2);
    expect(JSON.parse(ours.lock as string).packages).toMatchObject(Object.fromEntries(twin));
  },
);

it('two versions of a substitute, one asked for by name, replay from the lock rifty wrote', async () => {
  const dependencies = { 'uses-css': '1.0.0', 'uses-css-wasm': '1.0.0' };
  const packageJson = manifest({ dependencies });
  const theirs = await npm({ 'package.json': packageJson }, 'npm install --package-lock-only');
  const files = { 'package.json': packageJson, 'package-lock.json': theirs.lock as string };
  const line = 'npm install && npm install && npm ci';
  const ours = await rifty(files, line, {}, undefined, 'coi');
  expect(ours.ok, ours.output).toBe(true);
  // TODO(backlog: npm-client/lock-differs-from-npm-after-a-change) — the version by name is nested.
  const real = await npm({ ...files, 'package-lock.json': ours.lock as string }, 'npm ci');
  expect(real.ok, real.output).toBe(true);
});

it('a package whose `bundleDependencies` is a boolean is added over a lock', async () => {
  const files = await locked({ dependencies: { peered: '1.0.0' } });
  for (const name of ['bundles-false', 'bundles-true']) {
    const line = `npm install ${name}@1.0.0 && npm install && npm ci`;
    const [real, ours] = [await npm(files, line), await rifty(files, line)];
    expect(real.ok, real.output).toBe(true);
    expect(ours.ok, ours.output).toBe(true);
    const [theirs, written] = [real, ours].map(({ lock }) => JSON.parse(lock as string));
    // TODO(backlog: npm-client/lock-differs-from-npm-after-a-change) — a bundled package is also
    // installed beside its parent.
    if (name === 'bundles-false') expect(written).toEqual(theirs);
    const at = `node_modules/${name}`;
    expect(written.packages[at]).toEqual(theirs.packages[at]);
    const again = {
      'package.json': JSON.stringify(ours.manifest),
      'package-lock.json': ours.lock!,
    };
    const ci = await npm(again, 'npm ci');
    expect(ci.ok, ci.output).toBe(true);
  }
});

it.each([
  ['esbuild', '0.28.0', { 'uses-b': '1.0.0' }],
  ['lightningcss', '1.32.0', { 'uses-css': '1.0.0' }],
])(
  '%s@%s asked for beside a package that has another version of it: the lock names both',
  async (name, version, dependencies) => {
    const packageJson = { 'package.json': manifest({ dependencies }) };
    const line = [`npm install ${name}@${version}`, 'npm install', 'npm ci']
      .map((step) => `${step} --ignore-scripts`)
      .join(' && ');
    const versions = (lock: string | null) =>
      Object.entries<{ version?: string }>(JSON.parse(lock as string).packages)
        .filter(([path]) => path.endsWith(`node_modules/${name}`))
        .map(([path, entry]) => [path, entry.version]);
    const installed = await rifty(packageJson, 'npm install', {}, undefined, 'coi');
    const real = await npm(packageJson, line);
    expect(real.ok, real.output).toBe(true);
    const { lock } = await npm(packageJson, 'npm install --package-lock-only');
    for (const before of [installed.lock, lock]) {
      const files = { ...packageJson, 'package-lock.json': before as string };
      const ours = await rifty(files, line, {}, undefined, 'coi');
      expect(ours.ok, ours.output).toBe(true);
      expect(versions(ours.lock)).toEqual(versions(real.lock));
      expect(ours.bins).toEqual(real.bins);
    }
  },
);

it("npm ci leaves npm's `packages` as they are where a substitute takes another place", async () => {
  const dependencies = { 'uses-b': '1.0.0', 'esbuild-wasm': '0.28.0' };
  const packageJson = manifest({ dependencies });
  const theirs = await npm({ 'package.json': packageJson }, 'npm install --package-lock-only');
  let files: Files = { 'package.json': packageJson, 'package-lock.json': theirs.lock as string };
  for (const _ of ['first', 'again']) {
    const ours = await rifty(files, 'npm ci --ignore-scripts', {}, undefined, 'coi');
    expect(ours.ok, ours.output).toBe(true);
    const { rifty: own, ...npms } = JSON.parse(ours.lock as string);
    expect(npms).toEqual(JSON.parse(theirs.lock as string));
    expect(own.packages).toHaveProperty(['node_modules/uses-b/node_modules/esbuild']);
    files = { ...files, 'package-lock.json': ours.lock as string };
  }
  const next = await rifty(files, 'npm install --ignore-scripts', {}, undefined, 'coi');
  expect(next.ok, next.output).toBe(true);
});

it('no COI: a version the project asks for by name replaces the one in the lock', async () => {
  const files = await locked({ dependencies: { 'uses-any-css': '1.0.0' } });
  const line = 'npm install lightningcss@1.32.0 && npm install && npm ci';
  const [real, ours] = [await npm(files, line), await rifty(files, line, {}, undefined, 'no-coi')];
  expect(real.ok, real.output).toBe(true);
  expect(ours.ok, ours.output).toBe(true);
  const at = (lock: string | null) =>
    JSON.parse(lock as string).packages['node_modules/lightningcss'].version;
  expect(at(files['package-lock.json'])).not.toBe('1.32.0');
  expect(at(real.lock)).toBe('1.32.0');
  expect(at(ours.lock)).toBe('1.32.0');
});
