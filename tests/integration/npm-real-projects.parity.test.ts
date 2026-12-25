/**
 * What an ordinary project asks of `npm install`, run by the host's npm and by rifty's npm over one
 * local registry: names in both dependency maps, packages for another OS, a package that is optional
 * for one owner and required by another, `--ignore-scripts` from each source, and `bcrypt`.
 */
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { type Server, createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { RegistryClient, type VersionManifest, computeIntegrity } from '@riftydev/npm-client';
import { Shell } from '@riftydev/shell';
import { MemoryVfs } from '@riftydev/vfs';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { makePackageTarball } from '../../packages/npm-client/src/_test-fixtures/tar-builder.ts';
import { createTestNpmPackageAcquisitionAuthority } from '../../packages/workbench/src/glue/npm-shell-command.test-fixture.ts';
import { createNpmShellCommand } from '../../packages/workbench/src/glue/npm-shell-command.ts';
import { runNestedShellCommand } from '../../packages/workbench/src/glue/run-nested-shell-command.ts';
import { createEddyServer } from '../../services/eddy/src/index.ts';

// A row spawns the host's npm several times; each spawn has its own 30 s limit.
vi.setConfig({ testTimeout: 60_000 });

type Published = Omit<Partial<VersionManifest>, 'dist'> & { name: string; version: string };
const PUBLISHED: readonly Published[] = [
  { name: 'plain', version: '1.0.0' },
  { name: 'plain', version: '1.1.0' },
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
  // fsevents 1's shape: the skipped package has dependencies of its own.
  { name: 'tries-aix-tree', version: '1.0.0', optionalDependencies: { 'aix-tree': '1.0.0' } },
  { name: 'aix-tree', version: '1.0.0', os: ['aix'], dependencies: { common: '1.0.0' } },
  { name: 'aix-tree', version: '2.0.0' },
  { name: 'tries-aix-tree', version: '2.0.0' },
  { name: 'needs-tries', version: '1.0.0', dependencies: { 'tries-aix-tree': '1.0.0' } },
  { name: 'tries-aix-cycle', version: '1.0.0', optionalDependencies: { 'aix-cycle': '1.0.0' } },
  { name: 'aix-cycle', version: '1.0.0', os: ['aix'], dependencies: { 'cycle-a': '1.0.0' } },
  { name: 'cycle-a', version: '1.0.0', dependencies: { 'cycle-b': '1.0.0' } },
  { name: 'cycle-b', version: '1.0.0', dependencies: { 'cycle-a': '1.0.0' } },
  { name: 'cycle-a', version: '2.0.0' },
  { name: 'cycle-b', version: '2.0.0' },
  { name: 'common', version: '1.0.0', dependencies: { plain: '1.0.0' } },
  { name: 'common', version: '2.0.0' },
  // `absent` is not in the registry; `lost` has a manifest, its tarball answers 404.
  { name: 'needs-absent', version: '1.0.0', dependencies: { absent: '1.0.0', plain: '1.0.0' } },
  { name: 'needs-lost', version: '1.0.0', dependencies: { lost: '1.0.0' } },
  { name: 'lost', version: '1.0.0' },
  ...['needs-absent', 'needs-lost'].flatMap((name): Published[] => [
    { name: `a-tries-${name}`, version: '1.0.0', optionalDependencies: { [name]: '1.0.0' } },
    { name: `b-${name}`, version: '1.0.0', dependencies: { [name]: '1.0.0' } },
  ]),
  { name: 'scripted', version: '1.0.0', scripts: { postinstall: 'exit 1' } },
  { name: 'opt-scripted', version: '1.0.0', optionalDependencies: { scripted: '1.0.0' } },
  { name: 'needs-scripted', version: '1.0.0', dependencies: { scripted: '1.0.0' } },
  {
    name: 'a-tries-scripted',
    version: '1.0.0',
    optionalDependencies: { 'needs-scripted': '1.0.0' },
  },
  {
    name: 'peer-scripted',
    version: '1.0.0',
    peerDependencies: { 'needs-scripted': '1.0.0' },
    peerDependenciesMeta: { 'needs-scripted': { optional: true } },
  },
  // A plugin whose peer the project has in another version, and that version cannot be installed.
  { name: 'host', version: '1.0.0', scripts: { postinstall: 'exit 1' } },
  { name: 'host', version: '2.0.0' },
  { name: 'plug', version: '1.0.0', peerDependencies: { host: '^1.0.0' } },
  { name: 'a-tries-plug', version: '1.0.0', optionalDependencies: { plug: '1.0.0' } },
  { name: 'b-plug', version: '1.0.0', dependencies: { plug: '1.0.0' } },
  // For another OS, with no install script to refuse it.
  { name: 'tries-aix-plain', version: '1.0.0', optionalDependencies: { 'aix-plain': '1.0.0' } },
  { name: 'aix-plain', version: '1.0.0', os: ['aix'] },
  { name: 'bcrypt', version: '5.1.1', scripts: { install: 'exit 1' } },
  {
    name: 'bcrypt',
    version: '6.0.0',
    scripts: { install: 'exit 1' },
    dependencies: { 'gyp-build': '1.0.0' },
  },
  // Peers: one the project's `plain` 1.0.0 cannot be, and that one a level down.
  { name: 'wants-newer', version: '1.0.0', peerDependencies: { plain: '^1.1.0' } },
  {
    name: 'has-wants-newer',
    version: '1.0.0',
    dependencies: { 'wants-newer': '1.0.0', plain: '1.0.0' },
  },
  { name: 'gyp-build', version: '1.0.0', bin: { 'gyp-build': 'index.js' } },
  { name: 'bcryptjs', version: '2.4.3' },
  { name: 'bcryptjs', version: '3.0.3', bin: { bcrypt: 'package.json' } },
];

let server: Server;
let origin = '';
let scratch = '';

beforeAll(async () => {
  const tarballs = new Map<string, Uint8Array>();
  for (const { name, version } of PUBLISHED)
    tarballs.set(`/${name}/-/${name}-${version}.tgz`, await makePackageTarball(name, version));
  const manifests = await Promise.all(
    PUBLISHED.map(async (manifest) => {
      const path = `/${manifest.name}/-/${manifest.name}-${manifest.version}.tgz`;
      const integrity = await computeIntegrity(tarballs.get(path) as Uint8Array);
      return { ...manifest, dist: { path, integrity } };
    }),
  );
  server = createServer((request, response) => {
    const path = request.url ?? '/';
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
  /** The commands in `node_modules/.bin`. */
  readonly bins: readonly string[];
}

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
  return {
    bins: (await readdir(join(cwd, 'node_modules/.bin')).catch(() => [])).sort(),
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
    runScript: (_name: string, command: string, ctx: Parameters<typeof runNestedShellCommand>[2]) =>
      runNestedShellCommand(shellWithNpm(ctx.cwd, ctx.env), command, ctx),
  };
  const packageAcquisitionAuthority = createTestNpmPackageAcquisitionAuthority(deps);
  function shellWithNpm(cwd: string, shellEnv?: Files): Shell {
    const shell = new Shell({ cwd, env: { ...shellEnv } });
    shell.registerCommand('npm', createNpmShellCommand({ ...deps, packageAcquisitionAuthority }));
    return shell;
  }
  const result = await shellWithNpm('/project', env).run(line);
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
  const bins = (await vfs.exists('/project/node_modules/.bin'))
    ? await vfs.readdir('/project/node_modules/.bin')
    : [];
  return {
    bins: bins.map((entry) => (typeof entry === 'string' ? entry : entry.name)).sort(),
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
    line: 'npm install',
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
    name: 'the options of napi-postinstall',
    files: { 'package.json': '{}' },
    line: 'npm install --loglevel error --prefer-offline --no-audit --progress=false --cpu=wasm32 --force plain@1.0.0',
    installed: ['plain'],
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
  {
    name: "legacy-peer-deps in the project's .npmrc",
    files: {
      'package.json': manifest({ dependencies: { plain: '1.0.0', 'wants-newer': '1.0.0' } }),
      '.npmrc': 'legacy-peer-deps=true\n',
    },
    line: 'npm install',
    installed: ['plain', 'wants-newer'],
  },
  {
    name: '--legacy-peer-deps',
    files: {
      'package.json': manifest({ dependencies: { plain: '1.0.0', 'wants-newer': '1.0.0' } }),
    },
    line: 'npm install --legacy-peer-deps',
    installed: ['plain', 'wants-newer'],
  },
  {
    name: 'npm_config_legacy_peer_deps',
    files: {
      'package.json': manifest({ dependencies: { plain: '1.0.0', 'wants-newer': '1.0.0' } }),
    },
    line: 'npm install',
    env: { npm_config_legacy_peer_deps: 'true' },
    installed: ['plain', 'wants-newer'],
  },
  {
    name: '--legacy-peer-deps installs no peer by itself',
    files: { 'package.json': manifest({ dependencies: {} }) },
    line: 'npm install --legacy-peer-deps wants-newer',
    installed: ['wants-newer'],
  },
  {
    name: '--legacy-peer-deps at npm uninstall',
    files: {
      'package.json': manifest({
        dependencies: { plain: '1.0.0', 'wants-newer': '1.0.0', watcher: '1.0.0' },
      }),
    },
    line: 'npm uninstall watcher --legacy-peer-deps',
    installed: ['plain', 'wants-newer'],
  },
  {
    name: '--force over a peer conflict',
    files: {
      'package.json': manifest({ dependencies: { plain: '1.0.0', 'wants-newer': '1.0.0' } }),
    },
    line: 'npm install --force',
    installed: ['plain', 'wants-newer'],
  },
  {
    name: '-f with a package of another version',
    files: { 'package.json': manifest({ dependencies: { plain: '1.0.0' } }) },
    line: 'npm install -f wants-newer',
    installed: ['plain', 'wants-newer'],
  },
  {
    name: 'force in .npmrc',
    files: {
      'package.json': manifest({ dependencies: { plain: '1.0.0', 'wants-newer': '1.0.0' } }),
      '.npmrc': 'force=true\n',
    },
    line: 'npm install',
    installed: ['plain', 'wants-newer'],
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

it.each<[string, string, Files, object]>([
  ['a peer conflict of the project', 'npm install', {}, { plain: '1.0.0', 'wants-newer': '1.0.0' }],
  [
    '--no-legacy-peer-deps over .npmrc',
    'npm install --no-legacy-peer-deps',
    { '.npmrc': 'legacy-peer-deps=true' },
    { plain: '1.0.0', 'wants-newer': '1.0.0' },
  ],
  [
    'strict-peer-deps: one a level down',
    'npm install',
    { '.npmrc': 'strict-peer-deps=true' },
    { 'has-wants-newer': '1.0.0', plain: '1.0.0' },
  ],
  [
    '--strict-peer-deps',
    'npm install --strict-peer-deps',
    {},
    { 'has-wants-newer': '1.0.0', plain: '1.0.0' },
  ],
])('fails with ERESOLVE, and nothing is written: %s', async (_name, line, files, dependencies) => {
  const all = { ...files, 'package.json': manifest({ dependencies }) };
  const [node, ours] = [await npm(all, line), await rifty(all, line)];
  // Up to npm's line about its report file.
  const said = node.output.replaceAll(/^npm error ?/gm, '').split('\n\n\n')[0]!;
  expect(said).toMatch(/ERESOLVE.*retry this command with .*--legacy-peer-deps/s);
  expect(ours.output).toContain(said.slice(said.indexOf('While resolving')));
  for (const outcome of [node, ours]) {
    expect(outcome.ok, outcome.output).toBe(false);
    expect(outcome.output).toContain('ERESOLVE');
    expect(outcome.installed).toEqual([]);
  }
});

it('a lock written under --legacy-peer-deps installs again without it, or not, as with npm', async () => {
  const files = {
    'package.json': manifest({ dependencies: { plain: '1.0.0', 'wants-newer': '1.0.0' } }),
  };
  for (const again of ['npm install', 'npm install watcher']) {
    const line = `npm install --legacy-peer-deps && ${again}`;
    const [node, ours] = [await npm(files, line), await rifty(files, line)];
    expect(ours.ok, `${node.output}\n${ours.output}`).toBe(node.ok);
    expect(ours.installed).toEqual(node.installed);
    expect(ours.entries).toEqual(node.entries);
  }
});

it('--force installs no native package', async () => {
  const files = { 'package.json': manifest({ dependencies: { native: '1.0.0' } }) };
  const ours = await rifty(files, 'npm install --force');
  expect(ours.ok).toBe(false);
  expect(ours.output).toContain('ENATIVEUNSUPPORTED');
  expect(ours.installed).toEqual([]);
});

it('without --ignore-scripts a package script is a named refusal that says how to go on', async () => {
  const files = { 'package.json': manifest({ dependencies: { scripted: '1.0.0' } }) };
  for (const line of ['npm install', 'npm install --ignore-scripts=false']) {
    const ours = await rifty(files, line);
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

const locked = async (fields: object): Promise<Files> => {
  const files = { 'package.json': manifest(fields) };
  const { lock, output } = await npm(files, 'npm install');
  if (lock === null) throw new Error(output);
  return { ...files, 'package-lock.json': lock };
};

it('a lock entry naming a platform package in both maps replays as npm replays it', async () => {
  const dependencies = { 'both-maps': '1.0.0' };
  const { 'package-lock.json': written, ...files } = await locked({ dependencies });
  const lock = JSON.parse(written as string);
  lock.packages['node_modules/both-maps'].dependencies.native = '1.0.0';
  const project = { ...files, 'package-lock.json': JSON.stringify(lock) };
  const node = await npm(project, 'npm install');
  const ours = await rifty(project, 'npm install');
  expect(node.ok, node.output).toBe(true);
  expect(ours.ok, ours.output).toBe(true);
  expect(ours.installed).toEqual(node.installed);
});

it.each([
  ['a dependency of a skipped package', { 'tries-aix-tree': '1.0.0' }, 'common@2.0.0'],
  ['the skipped package itself', { 'tries-aix-tree': '1.0.0' }, 'aix-tree@2.0.0'],
  [
    'a cycle under a skipped package',
    { 'tries-aix-cycle': '1.0.0' },
    'cycle-a@2.0.0 cycle-b@2.0.0',
  ],
  [
    'the owner of a skipped package',
    { 'needs-tries': '1.0.0', 'aix-tree': '2.0.0' },
    'tries-aix-tree@2.0.0',
  ],
])(
  "npm install <name> over npm's lock, %s in another version: the lock stays good",
  async (_, dependencies, names) => {
    const files = await locked({ dependencies });
    const ours = await rifty(files, `npm install ${names}`);
    expect(ours.ok, ours.output).toBe(true);
    const project = {
      'package.json': JSON.stringify(ours.manifest),
      'package-lock.json': ours.lock as string,
    };
    for (const [run, line] of [
      [rifty, 'npm install'],
      [npm, 'npm ci'],
    ] as const) {
      const again = await run(project, line);
      expect(again.ok, again.output).toBe(true);
      expect(again.lock).toBe(ours.lock);
    }
  },
);

it('an optional package left incomplete stays so where another package names it as a peer', async () => {
  const dependencies = { 'a-tries-scripted': '1.0.0', 'peer-scripted': '1.0.0' };
  for (const run of [npm, rifty]) {
    let files: Files = { 'package.json': manifest({ dependencies }) };
    for (const line of ['npm install', 'npm install', 'npm install plain']) {
      const result = await run(files, line);
      expect(result.ok, `${line}: ${result.output}`).toBe(true);
      files = {
        'package.json': JSON.stringify(result.manifest),
        'package-lock.json': result.lock as string,
      };
    }
  }
});

it('a peer only an optional package could go without fails the install once it is required', async () => {
  const dependencies = { 'a-tries-plug': '1.0.0', 'b-plug': '1.0.0', host: '^2.0.0' };
  const files = { 'package.json': manifest({ dependencies }) };
  for (const run of [npm, rifty]) {
    const result = await run(files, 'npm install');
    expect(result.ok, result.output).toBe(false);
    expect(result.installed).toEqual([]);
  }
});

it("npm install <name> over npm's lock keeps the entries of the platform packages it skips", async () => {
  const files = await locked({ dependencies: { watcher: '1.0.0', 'both-maps': '1.0.0' } });
  const ours = await rifty(files, 'npm install plain');
  expect(ours.ok, ours.output).toBe(true);
  const project = {
    'package.json': JSON.stringify(ours.manifest),
    'package-lock.json': ours.lock as string,
  };
  const node = await npm(project, 'npm ci');
  expect(node.ok, node.output).toBe(true);
  expect(node.installed).toEqual(ours.installed);
});

it('real npm ci takes the lock of a project with an optional package for another OS', async () => {
  const dependencies = { 'tries-aix-plain': '1.0.0', watcher: '1.0.0' };
  const ours = await rifty(
    { 'package.json': manifest({ dependencies }) },
    'npm install --ignore-scripts',
  );
  expect(ours.ok, ours.output).toBe(true);
  const project = {
    'package.json': JSON.stringify(ours.manifest),
    'package-lock.json': ours.lock as string,
  };
  const node = await npm(project, 'npm ci');
  expect(node.ok, node.output).toBe(true);
  expect(node.installed).toEqual(ours.installed);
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
    const refused = await rifty(
      { 'package.json': manifest({ dependencies: { scripted: '1.0.0' } }) },
      'npm install',
      {},
      url,
    );
    expect(refused.ok).toBe(false);
    expect(refused.output).toContain('scripted@1.0.0 has an install script ("postinstall")');
    expect(refused.output).toContain('--ignore-scripts');
  } finally {
    await eddy.close();
  }
});

it.each(['\t', 4])('npm install <name> writes the lock as npm does, indent %j', async (indent) => {
  const dependencies = { watcher: '1.0.0', plain: '1.0.0' };
  const files = {
    'package.json': `${JSON.stringify({ name: 'app', version: '1.0.0', dependencies }, null, indent)}\n`,
  };
  for (const line of ['npm install common@2.0.0', 'npm install -D common']) {
    const [node, ours] = [await npm(files, line), await rifty(files, line)];
    expect(ours.ok, ours.output).toBe(true);
    expect(ours.manifest).toEqual(node.manifest);
    expect(ours.lock).toBe(node.lock);
  }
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

/** npm's tree, and bcryptjs, which the patched bcrypt.js asks for. */
const withTwin = (installed: readonly string[]) =>
  [...new Set([...installed, 'node_modules/bcryptjs'])].sort();

it.each(['bcrypt', 'bcrypt@5.1.1', 'bcrypt@^5.0.0', '-E bcrypt', '-D bcrypt'])(
  'npm install %s saves the range npm saves and installs its tree with bcryptjs in it',
  async (args) => {
    const files = { 'package.json': manifest({}) };
    const node = await npm(files, `npm install --ignore-scripts ${args}`);
    const ours = await rifty(files, `npm install ${args}`);
    expect(node.ok, node.output).toBe(true);
    expect(ours.ok, ours.output).toBe(true);
    expect(ours.manifest).toEqual(node.manifest);
    expect(ours.installed).toEqual(withTwin(node.installed));
    expect(ours.output).toMatch(/npm: bcrypt@\S+ internals patched from shadow registry/);
    const again = await rifty(
      {
        'package.json': JSON.stringify(ours.manifest),
        'package-lock.json': ours.lock as string,
      },
      'npm install',
    );
    expect(again.ok, again.output).toBe(true);
    expect(again.installed).toEqual(ours.installed);
    expect(again.lock).toBe(ours.lock);
  },
);

it('npm install bcrypt@<no such version> names the version, as npm does', async () => {
  const files = { 'package.json': manifest({}) };
  const node = await npm(files, 'npm install bcrypt@99.0.0');
  const ours = await rifty(files, 'npm install bcrypt@99.0.0');
  expect(node.ok).toBe(false);
  expect(ours.ok).toBe(false);
  const says = 'No matching version found for bcrypt@99.0.0';
  expect(node.output).toContain(says);
  expect(ours.output).toContain(says);
  expect(ours.manifest).toEqual(node.manifest);
  expect(ours.installed).toEqual([]);
});

it('npm install <optional dependency>@<no such tag> fails and leaves package.json', async () => {
  const files = await locked({ optionalDependencies: { plain: '1.0.0' } });
  for (const run of [npm, rifty]) {
    const outcome = await run(files, 'npm install plain@nope');
    expect(outcome.ok, outcome.output).toBe(false);
    expect(outcome.output).toContain('No matching version found for plain@nope');
    expect(outcome.manifest).toEqual(JSON.parse(files['package.json'] as string));
    expect(outcome.lock).toBe(files['package-lock.json']);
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
  expect(node.installed).toContain('node_modules/bcryptjs');
  expect(ours.installed).toEqual(node.installed);
});

it("a project's own alias for bcrypt installs what it names", async () => {
  const files = { 'package.json': manifest({ dependencies: { bcrypt: 'npm:plain@1.0.0' } }) };
  const node = await npm(files, 'npm install');
  const ours = await rifty(files, 'npm install');
  expect(node.entries['node_modules/bcrypt']).toMatchObject({ version: '1.0.0' });
  expect(ours.ok, ours.output).toBe(true);
  expect(ours.entries).toEqual(node.entries);
});

it.each(["npm's own", "rifty's with bcryptjs at its own name"])(
  'bcrypt comes to its name over a lock: %s',
  async (writer) => {
    const packageJson = manifest({ dependencies: { bcrypt: '^6.0.0', plain: '1.0.0' } });
    const { lock, installed } = await npm(
      { 'package.json': packageJson },
      'npm install --ignore-scripts',
    );
    const written = JSON.parse(lock as string);
    if (writer !== "npm's own") {
      const { packages } = JSON.parse(
        (await locked({ dependencies: { bcryptjs: '3.0.3' } }))['package-lock.json'] as string,
      );
      written.packages['node_modules/bcryptjs'] = packages['node_modules/bcryptjs'];
      for (const name of ['bcrypt', 'gyp-build']) delete written.packages[`node_modules/${name}`];
    }
    const project = { 'package.json': packageJson, 'package-lock.json': JSON.stringify(written) };
    const ours = await rifty(project, 'npm install');
    expect(ours.ok, ours.output).toBe(true);
    expect(ours.installed).toEqual(withTwin(installed));
  },
);
