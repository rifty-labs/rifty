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
    // The shell's own reads the process mirror, not this row's files.
    shell.registerCommand('cp', async ([from, to]) => {
      await vfs.writeFile(`${cwd}/${to}`, await vfs.readFile(`${cwd}/${from}`));
      return 0;
    });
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

it("a package beside npm's lock takes the place of one only a skipped platform package needs", async () => {
  const files = await locked({ dependencies: { 'tries-aix-tree': '1.0.0' } });
  const ours = await rifty(files, 'npm install common@2.0.0');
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
    expect(again.installed).toEqual(ours.installed);
    expect(again.lock).toBe(ours.lock);
  }
});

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

it('a package dropped from package.json leaves the lock, where a skipped package needs another version', async () => {
  const kept = { 'tries-aix-tree': '1.0.0' };
  const files = await locked({ dependencies: { ...kept, common: '2.0.0' } });
  const project = { ...files, 'package.json': manifest({ dependencies: kept }) };
  const node = await npm(project, 'npm install');
  const ours = await rifty(project, 'npm install');
  expect(ours.ok, ours.output).toBe(true);
  expect(ours.installed).toEqual(node.installed);
  const versions = (lock: string | null) =>
    Object.values(JSON.parse(lock as string).packages as Record<string, { version: string }>)
      .map(({ version }) => version)
      .sort();
  expect(versions(ours.lock)).toEqual(versions(node.lock));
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

it.each<[npmrc: string, env?: Files]>([
  ['ignore-scripts ; why'],
  ['ignore-scripts='],
  ['ignore-scripts = false # why'],
  ['# ignore-scripts'],
  ['ignore-scripts=${SKIP}', { SKIP: 'true' }],
  ['ignore-scripts=${SKIP}', { SKIP: '' }],
  ['ignore-scripts=${SKIP}'],
  ['ignore-scripts=${SKIP?}'],
  ['ignore-scripts=${SKIP?}', { SKIP: 'true' }],
  ['', { npm_config_ignore_scripts: ' false ' }],
  ['ignore-scripts=true', { npm_config_ignore_scripts: '' }],
  ['', { npm_config_ignore_scripts: '${SKIP?}' }],
])('.npmrc line %j with %j reads as npm reads it', async (line, env) => {
  const files = {
    'package.json': manifest({ scripts: { prea: 'echo PRE', a: 'echo A' } }),
    '.npmrc': `${line}\n`,
  };
  const pre = (outcome: Outcome) => /^PRE$/m.test(outcome.output);
  expect(pre(await rifty(files, 'npm run a', env))).toBe(pre(await npm(files, 'npm run a', env)));
});

it('npm run under ignore-scripts keeps the script and drops its pre and post', async () => {
  const scripts = { prea: 'echo PRE', a: 'echo A', posta: 'echo POST', b: 'npm run a' };
  const files = {
    'package.json': manifest({ scripts }),
    '.npmrc': 'ignore-scripts=true\n',
  };
  const said = (outcome: Outcome) =>
    outcome.output.split('\n').filter((line) => /^(PRE|A|POST)$/.test(line));
  expect(said(await npm(files, 'npm run a'))).toEqual(['A']);
  expect(said(await rifty(files, 'npm run a'))).toEqual(['A']);
  const all = { 'package.json': files['package.json'] };
  expect(said(await npm(all, 'npm run a'))).toEqual(['PRE', 'A', 'POST']);
  expect(said(await rifty(all, 'npm run a'))).toEqual(['PRE', 'A', 'POST']);
  for (const line of ['a --ignore-scripts', '--ignore-scripts a', 'b --ignore-scripts']) {
    expect(said(await npm(all, `npm run ${line}`))).toEqual(['A']);
    expect(said(await rifty(all, `npm run ${line}`))).toEqual(['A']);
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
    const again = await rifty(
      {
        'package.json': JSON.stringify(ours.manifest),
        'package-lock.json': ours.lock as string,
      },
      'npm install',
    );
    expect(again.ok, again.output).toBe(true);
    expect(again.installed).toEqual(['node_modules/bcrypt']);
    expect(again.lock).toBe(ours.lock);
  },
);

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

it("a project's own alias for bcrypt installs what it names", async () => {
  const files = { 'package.json': manifest({ dependencies: { bcrypt: 'npm:plain@1.0.0' } }) };
  const node = await npm(files, 'npm install');
  const ours = await rifty(files, 'npm install');
  expect(node.entries['node_modules/bcrypt']).toMatchObject({ version: '1.0.0' });
  expect(ours.ok, ours.output).toBe(true);
  expect(ours.entries).toEqual(node.entries);
});

it.each([
  ['^6.0.0', 'npm:bcryptjs@3.0.3'],
  ['npm:bcryptjs@3.0.3', '^6.0.0'],
])('bcrypt %s that becomes %s has the commands npm gives it', async (from, to) => {
  const project = (bcrypt: string) => manifest({ dependencies: { bcrypt } });
  const files = { 'package.json': project(from), 'next.json': project(to) };
  const install = 'npm install --ignore-scripts';
  const line = `${install} && cp next.json package.json && ${install} && ${install}`;
  const node = await npm(files, line);
  const ours = await rifty(files, line);
  expect(node.ok, node.output).toBe(true);
  expect(ours.ok, ours.output).toBe(true);
  // The real bcrypt brings gyp-build, its substitute does not.
  expect(ours.bins).toEqual(node.bins.filter((name) => name !== 'gyp-build'));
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

it.each(["npm's own", "rifty's with bcryptjs at its own name"])(
  'bcrypt comes to its name over a lock: %s',
  async (writer) => {
    const packageJson = manifest({ dependencies: { bcrypt: '^6.0.0', plain: '1.0.0' } });
    const { lock } = await npm({ 'package.json': packageJson }, 'npm install --ignore-scripts');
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
    expect(ours.installed).toEqual(['node_modules/bcrypt', 'node_modules/plain']);
  },
);
