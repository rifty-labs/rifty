/**
 * `npm uninstall` by npm 11.21.3 and by rifty's npm over one local registry: package.json and what
 * is left in node_modules. The lock lists the tree that is left, and rifty's next `npm install` puts
 * the same tree back from it.
 */
import { execFile } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { type Server, createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  RegistryClient,
  TARBALL_CACHE_ROOT,
  type VersionManifest,
  computeIntegrity,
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
import { createEddyServer } from '../../services/eddy/src/index.ts';
import { extractNpm } from '../browser-unit/fixtures/npm-express/oracle.ts';

// A row spawns npm three times; each spawn has its own 30 s limit.
vi.setConfig({ testTimeout: 60_000 });

type Published = Omit<Partial<VersionManifest>, 'dist'> & { name: string; version: string };
const PUBLISHED: readonly Published[] = [
  { name: 'leaf', version: '1.0.0' },
  { name: 'leaf', version: '1.1.0' },
  { name: 'branch', version: '1.0.0', dependencies: { leaf: '^1.0.0' } },
  { name: 'exact', version: '1.0.0', dependencies: { leaf: '1.1.0' } },
  { name: '@scope/tool', version: '1.0.0', dependencies: { branch: '1.0.0' } },
  { name: 'platformed', version: '1.0.0', optionalDependencies: { 'platformed-aix': '1.0.0' } },
  { name: 'platformed-aix', version: '1.0.0', os: ['aix'], cpu: ['ppc64'] },
  {
    name: 'plugin',
    version: '1.0.0',
    peerDependencies: { branch: '^1.0.0' },
    peerDependenciesMeta: { branch: { optional: true } },
  },
  { name: 'needy', version: '1.0.0', peerDependencies: { branch: '^1.0.0' } },
  // npm gives `inner` its own leaf 1.0.0 beside the project's 1.1.0 (tsconfck of vite-tsconfig-paths).
  { name: 'outer', version: '1.0.0', dependencies: { inner: '1.0.0' } },
  {
    name: 'inner',
    version: '1.0.0',
    peerDependencies: { leaf: '1.0.0' },
    peerDependenciesMeta: { leaf: { optional: true } },
  },
  // The same peer by an alias.
  { name: 'aliased', version: '1.0.0', dependencies: { 'by-alias': '1.0.0' } },
  {
    name: 'by-alias',
    version: '1.0.0',
    peerDependencies: { leaf: 'npm:exact@1.0.0' },
    peerDependenciesMeta: { leaf: { optional: true } },
  },
  // Optional: for another platform with a dependency of its own, and one that is in order.
  {
    name: 'aix-dep',
    version: '1.0.0',
    os: ['aix'],
    cpu: ['ppc64'],
    dependencies: { branch: '1.0.0' },
  },
  { name: 'extra', version: '1.0.0', optionalDependencies: { branch: '1.0.0' } },
  { name: 'tries-leaf', version: '1.0.0', optionalDependencies: { leaf: '1.0.0' } },
  { name: 'tries-new-leaf', version: '1.0.0', optionalDependencies: { leaf: '1.1.0' } },
  // Beside user 2 of the project its user 1 moves, with its optional leaf.
  { name: 'needs-user', version: '1.0.0', dependencies: { user: '1.0.0' } },
  { name: 'user', version: '1.0.0', optionalDependencies: { leaf: '1.0.0' } },
  { name: 'user', version: '2.0.0' },
  {
    name: 'two-leaves',
    version: '1.0.0',
    dependencies: { user: '1.0.0' },
    optionalDependencies: { leaf: '1.1.0' },
  },
  // One version runs here, the other is native.
  { name: 'grown', version: '1.0.0' },
  { name: 'grown', version: '2.0.0', os: ['aix'], cpu: ['ppc64'] },
  { name: 'tries-grown', version: '1.0.0', optionalDependencies: { grown: '1.0.0' } },
  { name: 'tries-new-grown', version: '1.0.0', optionalDependencies: { grown: '2.0.0' } },
  // 1.0.1 is published while the line runs, and its tarball is not there yet.
  { name: 'late', version: '1.0.0' },
  { name: 'late', version: '1.0.1' },
  { name: 'late', version: '2.0.0' },
  { name: 'tries-late', version: '1.0.0', optionalDependencies: { late: '^1.0.0' } },
  // The package that may not come needs an old leaf; or it is a peer of its owner too, in another version.
  { name: 'old-leaf', version: '1.0.0', dependencies: { leaf: '1.0.0' } },
  { name: 'tries-old-leaf', version: '1.0.0', optionalDependencies: { 'old-leaf': '1.0.0' } },
  ...['1.0.0', '1.1.0', '2.0.0'].map((version) => ({ name: 'trio', version })),
  {
    name: 'dual',
    version: '1.0.0',
    optionalDependencies: { trio: '1.0.0' },
    peerDependencies: { trio: '1.1.0' },
  },
  { name: 'maybe-needy', version: '1.0.0', optionalDependencies: { needy: '1.0.0' } },
  { name: 'needs-needy', version: '1.0.0', dependencies: { needy: '1.0.0' } },
  // Commands: of the package itself (typescript) and of a dependency (mime of express 4).
  { name: 'tool', version: '1.0.0', bin: { tool: 'package.json', 'tool-server': 'package.json' } },
  { name: 'tries-tool', version: '1.0.0', optionalDependencies: { tool: '1.0.0' } },
  { name: 'mime', version: '1.0.0', bin: 'package.json' },
  { name: 'server', version: '4.0.0', dependencies: { mime: '1.0.0' } },
];

let server: Server;
/** The registry does not answer for paths that start so. */
let withheld: string | undefined;
const LATE = '/late/-/1.0.1.tgz';
let origin = '';
let scratch = '';

beforeAll(async () => {
  const tarballs = new Map<string, Uint8Array>();
  const packuments = new Map<string, Record<string, unknown>>();
  for (const manifest of PUBLISHED) {
    const bytes = new TextEncoder().encode(JSON.stringify(manifest));
    const tarball = await gzip(
      concat(buildHeader('package/package.json', bytes.length), padToBlock(bytes), TAR_TRAILER),
    );
    const path = `/${manifest.name}/-/${manifest.version}.tgz`;
    tarballs.set(path, tarball);
    packuments.set(manifest.name, {
      ...packuments.get(manifest.name),
      [manifest.version]: {
        ...manifest,
        dist: { path, integrity: await computeIntegrity(tarball) },
      },
    });
  }
  server = createServer((request, response) => {
    const path = decodeURIComponent(request.url ?? '/');
    const tarball = tarballs.get(path);
    if (withheld !== undefined && path.startsWith(withheld)) return response.writeHead(404).end();
    if (tarball) return response.end(tarball);
    const name = path.slice(1);
    const { ...versions } = packuments.get(name);
    if (withheld !== LATE && name === 'late') versions['1.0.1'] = undefined;
    if (!packuments.has(name)) return response.writeHead(404).end('{}');
    response.setHeader('content-type', 'application/json');
    return response.end(
      JSON.stringify({
        name,
        'dist-tags': { latest: Object.keys(versions).at(-1), beta: Object.keys(versions).at(-1) },
        versions,
      }).replace(/"path":"/g, `"tarball":"${origin}`),
    );
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('no registry address');
  origin = `http://127.0.0.1:${address.port}`;
  scratch = await mkdtemp(join(tmpdir(), 'rifty-npm-uninstall-'));
  // Not the host's: the npm in Node 24.16.0 is 11.13.0, and it takes `npm uninstall leaf@1`.
  extractNpm(scratch);
  await mkdir(join(scratch, 'bin'));
  await symlink('../package/bin/npm-cli.js', join(scratch, 'bin/npm'));
});

afterAll(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  await rm(scratch, { recursive: true, force: true });
});

function npm(cwd: string, line: string, cache = 'cache'): Promise<{ ok: boolean; output: string }> {
  return new Promise((resolve) => {
    execFile(
      '/bin/sh',
      ['-c', `${line} --no-audit --no-fund`],
      {
        cwd,
        timeout: 30_000,
        env: {
          PATH: `${join(scratch, 'bin')}:${process.env.PATH}`,
          HOME: scratch,
          npm_config_registry: origin,
          npm_config_cache: join(scratch, cache),
          npm_config_update_notifier: 'false',
          npm_config_fetch_retries: '0',
        },
      },
      (error, stdout, stderr) => resolve({ ok: error === null, output: `${stdout}${stderr}` }),
    );
  });
}

/** `node_modules/a/node_modules/b` → version, from the package.json files on disk. */
async function tree(
  list: (path: string) => Promise<readonly string[]>,
  read: (path: string) => Promise<string>,
  at = 'node_modules',
): Promise<Record<string, string>> {
  const found: Record<string, string> = {};
  for (const name of await list(at)) {
    if (name.startsWith('.')) continue;
    const path = `${at}/${name}`;
    if (name.startsWith('@')) {
      Object.assign(found, await tree(list, read, path));
      continue;
    }
    found[path] = JSON.parse(await read(`${path}/package.json`)).version;
    Object.assign(found, await tree(list, read, `${path}/node_modules`));
  }
  return found;
}

/** Every file under `dir`, with its content, and every link, with its text. Not the install stamp: every install drops it before it starts (ADR-0261). */
async function contents(vfs: MemoryVfs, dir: string): Promise<Record<string, string>> {
  const found: Record<string, string> = {};
  for (const { name, isDirectory, isSymbolicLink } of await vfs.readdir(dir)) {
    const path = `${dir}/${name}`;
    if (name === '.rifty-install-stamp.json') continue;
    if (isDirectory) Object.assign(found, await contents(vfs, path));
    else found[path] = isSymbolicLink ? await vfs.readlink(path) : await vfs.readFileText(path);
  }
  return found;
}

const paths = (versions: object) =>
  Object.fromEntries(
    Object.entries(versions).map(([name, version]) => [`node_modules/${name}`, version]),
  );
const text = (value: object) => `${JSON.stringify(value, null, 2)}\n`;
let run = 0;

/** The project after npm installed `installed`, if given, and then `manifest`. */
async function project(manifest: object, installed?: object): Promise<string> {
  const cwd = join(scratch, String(run++));
  await mkdir(cwd);
  // Once if there is no other: a second install drops what the first one took for an optional peer.
  for (const step of installed ? [installed, manifest] : [manifest]) {
    await writeFile(join(cwd, 'package.json'), text(step));
    const { ok, output } = await npm(cwd, 'npm install --ignore-scripts');
    expect(ok, output).toBe(true);
  }
  return cwd;
}

/**
 * The line in a copy of the project: by the host's npm, and by rifty from npm's files. `edited` is
 * the package.json the user leaves between the install and the line.
 */
async function both(
  cwd: string,
  line: string,
  {
    resolverUrl,
    edited,
    lockDeleted,
    lockOf,
    withheld: missing,
    emptyCache = missing !== undefined,
    deleted,
    ownLock,
    hasRegistry = true,
  }: {
    readonly resolverUrl?: string;
    readonly edited?: object | string;
    readonly lockDeleted?: boolean;
    /** Another project, whose lock replaces this one's before the line. */
    readonly lockOf?: string;
    /** Where the registry does not answer while the line runs, and the cache is empty. */
    readonly withheld?: string;
    readonly emptyCache?: boolean;
    /** Missing from the tree when the line runs. */
    readonly deleted?: string;
    /** rifty starts from the lock it writes itself, not from npm's. */
    readonly ownLock?: boolean;
    /** rifty runs the line with no registry configured. */
    readonly hasRegistry?: boolean;
  } = {},
) {
  const left = typeof edited === 'object' ? text(edited) : edited;
  const files = ['package.json', 'package-lock.json'] as const;
  const native = `${cwd}-npm`;
  await cp(cwd, native, { recursive: true });
  if (left) await writeFile(join(native, files[0]), left);
  if (lockOf) await cp(join(lockOf, files[1]), join(native, files[1]));
  if (lockDeleted)
    for (const lock of [files[1], 'node_modules/.package-lock.json']) await rm(join(native, lock));
  if (deleted) await rm(join(native, deleted), { recursive: true });
  withheld = missing;
  const node = await npm(native, line, missing && `cache-${run}`);
  withheld = undefined;

  const vfs = new MemoryVfs();
  await vfs.mkdir('/project', { recursive: true });
  for (const file of ownLock ? files.slice(0, 1) : files)
    await vfs.writeFile(`/project/${file}`, await readFile(join(cwd, file), 'utf8'));
  const shell = new Shell({ cwd: '/project' });
  /** As after a page reload: nothing the registry said is remembered. */
  const openTerminal = (registry?: RegistryClient) => {
    const deps = {
      vfs,
      ...(registry === undefined ? {} : { registry }),
      ...(resolverUrl === undefined ? {} : { resolverUrl }),
    };
    shell.registerCommand(
      'npm',
      createNpmShellCommand({
        ...deps,
        packageAcquisitionAuthority: createTestNpmPackageAcquisitionAuthority(deps),
      }),
    );
  };
  const newRegistry = () => new RegistryClient({ baseUrl: origin, maxRetries: 0 });
  openTerminal(newRegistry());
  const list = async (path: string) =>
    (await vfs.exists(`/project/${path}`))
      ? (await vfs.readdir(`/project/${path}`)).map((entry) =>
          typeof entry === 'string' ? entry : entry.name,
        )
      : [];
  try {
    const installed = await shell.run('npm install --ignore-scripts');
    expect(installed.exitCode, installed.stderr).toBe(0);
    if (left) await vfs.writeFile(`/project/${files[0]}`, left);
    if (lockOf)
      await vfs.writeFile(`/project/${files[1]}`, await readFile(join(lockOf, files[1]), 'utf8'));
    if (lockDeleted) await vfs.rm(`/project/${files[1]}`);
    if (deleted) await vfs.rm(`/project/${deleted}`, { recursive: true });
    if (emptyCache) await vfs.rm(TARBALL_CACHE_ROOT, { recursive: true });
    const before = await contents(vfs, '/project');
    withheld = missing;
    openTerminal(hasRegistry ? newRegistry() : undefined);
    const ours = await shell.run(line);
    const after = await contents(vfs, '/project');
    const riftyTree = () => tree(list, (path) => vfs.readFileText(`/project/${path}`));
    const rifty = {
      ok: ours.exitCode === 0,
      output: `${ours.stdout}${ours.stderr}`,
      manifest: await vfs.readFileText(`/project/${files[0]}`),
      lock: JSON.parse(after[`/project/${files[1]}`] ?? '{}').packages,
      tree: await riftyTree(),
      commands: (await list('node_modules/.bin')).sort(),
      before,
      after,
    };
    withheld = undefined;
    openTerminal(newRegistry());
    await vfs.rm('/project/node_modules', { recursive: true, force: true });
    const again = await shell.run('npm install --ignore-scripts');
    expect(again.exitCode, again.stderr).toBe(0);
    return {
      npm: {
        ...node,
        manifest: await readFile(join(native, files[0]), 'utf8'),
        lock: JSON.parse(await readFile(join(native, files[1]), 'utf8')).packages,
        tree: await tree(
          (path) => readdir(join(native, path)).catch(() => []),
          (path) => readFile(join(native, path), 'utf8'),
        ),
        commands: (await readdir(join(native, 'node_modules/.bin')).catch(() => [])).sort(),
      },
      rifty: {
        ...rifty,
        reinstalled: await riftyTree(),
      },
    };
  } finally {
    withheld = undefined;
    await shell.dispose();
  }
}

const app = { name: 'app', version: '1.0.0' };
const ROWS: readonly {
  readonly name: string;
  readonly line: string;
  readonly manifest: object;
  /** What the lock was written for, where it holds other versions than a fresh install. */
  readonly installed?: object;
  /** Stated, so a broken oracle cannot pass. */
  readonly left: Readonly<Record<string, string>>;
  readonly commands?: readonly string[];
}[] = [
  {
    name: 'a package and what only it needed',
    line: 'npm uninstall @scope/tool',
    manifest: { ...app, dependencies: { '@scope/tool': '^1.0.0', leaf: '^1.0.0' } },
    left: { 'node_modules/leaf': '1.1.0' },
  },
  {
    name: 'a package another one still needs stays installed',
    line: 'npm rm leaf',
    manifest: { ...app, dependencies: { branch: '^1.0.0', leaf: '^1.0.0' } },
    left: { 'node_modules/branch': '1.0.0', 'node_modules/leaf': '1.1.0' },
  },
  {
    name: 'the versions the lock holds do not move',
    line: 'npm remove platformed',
    manifest: { ...app, dependencies: { branch: '^1.0.0', leaf: '^1.0.0', platformed: '^1.0.0' } },
    installed: { ...app, dependencies: { branch: '1.0.0', leaf: '1.0.0', platformed: '1.0.0' } },
    left: { 'node_modules/branch': '1.0.0', 'node_modules/leaf': '1.0.0' },
  },
  {
    name: 'a nested copy leaves with its owner',
    line: 'npm un exact',
    manifest: { ...app, dependencies: { exact: '1.0.0', leaf: '1.0.0' } },
    left: { 'node_modules/leaf': '1.0.0' },
  },
  {
    name: 'the root copy leaves, the nested one of another package stays',
    line: 'npm r leaf',
    manifest: { ...app, dependencies: { exact: '1.0.0', leaf: '1.0.0' } },
    left: { 'node_modules/exact': '1.0.0', 'node_modules/exact/node_modules/leaf': '1.1.0' },
  },
  {
    name: 'what only a skipped platform package needs goes',
    line: 'npm uninstall branch',
    manifest: {
      ...app,
      dependencies: { branch: '1.0.0' },
      optionalDependencies: { 'aix-dep': '1.0.0' },
    },
    left: {},
  },
  {
    name: 'a package whose platform package is skipped stays without it',
    line: 'npm uninstall leaf',
    manifest: { ...app, dependencies: { leaf: '^1.0.0', platformed: '^1.0.0' } },
    left: { 'node_modules/platformed': '1.0.0' },
  },
  {
    name: 'every section, whatever the save flag says; several names',
    line: 'npm unlink --save-dev leaf exact platformed',
    manifest: {
      ...app,
      dependencies: { branch: '1.0.0', leaf: '1.1.0' },
      devDependencies: { exact: '1.0.0' },
      optionalDependencies: { platformed: '1.0.0' },
      peerDependencies: { leaf: '^1.0.0' },
      bundleDependencies: ['leaf', 'branch'],
    },
    left: { 'node_modules/branch': '1.0.0', 'node_modules/leaf': '1.1.0' },
  },
  {
    name: 'a package that is also a peer of the project',
    line: 'npm uninstall branch',
    manifest: {
      ...app,
      dependencies: { platformed: '1.0.0' },
      devDependencies: { branch: '1.0.0' },
      peerDependencies: { branch: '^1.0.0', leaf: '^1.0.0' },
    },
    left: { 'node_modules/leaf': '1.1.0', 'node_modules/platformed': '1.0.0' },
  },
  {
    name: 'a package that is only a peer of the project',
    line: 'npm uninstall branch',
    manifest: {
      ...app,
      dependencies: { platformed: '1.0.0' },
      peerDependencies: { branch: '^1.0.0' },
    },
    left: { 'node_modules/platformed': '1.0.0' },
  },
  {
    name: 'a peer of the project stays with a name package.json does not have',
    line: 'npm uninstall missing',
    manifest: { ...app, dependencies: { mime: '1.0.0' }, peerDependencies: { leaf: '^1.0.0' } },
    left: { 'node_modules/leaf': '1.1.0', 'node_modules/mime': '1.0.0' },
    commands: ['mime'],
  },
  {
    name: 'an optional peer of the project keeps nothing',
    line: 'npm uninstall branch',
    manifest: {
      ...app,
      dependencies: { branch: '1.0.0', platformed: '1.0.0' },
      peerDependencies: { leaf: '^1.0.0' },
      peerDependenciesMeta: { leaf: { optional: true } },
    },
    left: { 'node_modules/platformed': '1.0.0' },
  },
  {
    name: 'an optional peer of a package that stays keeps nothing',
    line: 'npm uninstall branch',
    manifest: { ...app, dependencies: { branch: '1.0.0', plugin: '1.0.0' } },
    left: { 'node_modules/plugin': '1.0.0' },
  },
  {
    name: 'a nested optional peer of another version goes and does not come back',
    line: 'npm uninstall mime',
    manifest: { ...app, dependencies: { leaf: '1.1.0', mime: '1.0.0', outer: '1.0.0' } },
    left: {
      'node_modules/leaf': '1.1.0',
      'node_modules/outer': '1.0.0',
      'node_modules/outer/node_modules/inner': '1.0.0',
    },
  },
  {
    name: 'a nested optional peer goes with a name package.json does not have',
    line: 'npm uninstall missing',
    manifest: { ...app, dependencies: { leaf: '1.1.0', outer: '1.0.0' } },
    left: {
      'node_modules/leaf': '1.1.0',
      'node_modules/outer': '1.0.0',
      'node_modules/outer/node_modules/inner': '1.0.0',
    },
  },
  {
    name: 'a nested optional peer npm took by an alias goes',
    line: 'npm uninstall mime',
    manifest: { ...app, dependencies: { aliased: '1.0.0', leaf: '1.1.0', mime: '1.0.0' } },
    left: {
      'node_modules/aliased': '1.0.0',
      'node_modules/aliased/node_modules/by-alias': '1.0.0',
      'node_modules/leaf': '1.1.0',
    },
  },
  {
    name: 'a required peer of a package that stays is kept',
    line: 'npm uninstall branch',
    manifest: { ...app, dependencies: { branch: '1.0.0', needy: '1.0.0' } },
    left: {
      'node_modules/branch': '1.0.0',
      'node_modules/leaf': '1.1.0',
      'node_modules/needy': '1.0.0',
    },
  },
  {
    name: 'the sections that stay are sorted',
    line: 'npm uninstall -O exact',
    manifest: {
      ...app,
      devDependencies: { leaf: '1.1.0', branch: '1.0.0', exact: '1.0.0' },
      dependencies: { plugin: '1.0.0', platformed: '1.0.0' },
    },
    left: {
      'node_modules/branch': '1.0.0',
      'node_modules/leaf': '1.1.0',
      'node_modules/platformed': '1.0.0',
      'node_modules/plugin': '1.0.0',
    },
  },
  {
    name: 'bundledDependencies, the other spelling',
    line: 'npm uninstall exact',
    manifest: {
      ...app,
      dependencies: { branch: '1.0.0', exact: '1.0.0' },
      bundledDependencies: ['exact', 'branch'],
    },
    left: { 'node_modules/branch': '1.0.0', 'node_modules/leaf': '1.1.0' },
  },
  {
    name: 'bundleDependencies: true',
    line: 'npm uninstall exact',
    manifest: {
      ...app,
      dependencies: { branch: '1.0.0', exact: '1.0.0' },
      bundleDependencies: true,
    },
    left: { 'node_modules/branch': '1.0.0', 'node_modules/leaf': '1.1.0' },
  },
  {
    name: 'bundleDependencies as an object',
    line: 'npm uninstall exact',
    manifest: {
      ...app,
      dependencies: { branch: '1.0.0', exact: '1.0.0' },
      bundleDependencies: { branch: true, exact: true },
    },
    left: { 'node_modules/branch': '1.0.0', 'node_modules/leaf': '1.1.0' },
  },
  {
    name: 'a package takes its commands with it',
    line: 'npm uninstall tool',
    manifest: { ...app, dependencies: { server: '4.0.0', tool: '1.0.0' } },
    left: { 'node_modules/mime': '1.0.0', 'node_modules/server': '4.0.0' },
    commands: ['mime'],
  },
  {
    name: 'a package takes the command of its dependency with it',
    line: 'npm uninstall server',
    manifest: { ...app, dependencies: { server: '4.0.0', tool: '1.0.0' } },
    left: { 'node_modules/tool': '1.0.0' },
    commands: ['tool', 'tool-server'],
  },
  {
    name: 'the last dependency',
    line: 'npm uninstall branch',
    manifest: { ...app, dependencies: { branch: '^1.0.0' } },
    left: {},
  },
  {
    name: 'a name package.json does not have',
    line: 'npm uninstall missing',
    manifest: { ...app, dependencies: { leaf: '^1.0.0' } },
    left: { 'node_modules/leaf': '1.1.0' },
  },
  {
    name: "the project's scripts do not run",
    line: 'npm uninstall leaf',
    manifest: {
      ...app,
      scripts: { prepare: 'exit 1', postinstall: 'exit 1', postuninstall: 'exit 1' },
      dependencies: { exact: '1.0.0', leaf: '1.1.0' },
    },
    left: { 'node_modules/exact': '1.0.0', 'node_modules/leaf': '1.1.0' },
  },
];

it.each(ROWS)('$name', async ({ line, manifest, installed, left, commands = [] }) => {
  const cwd = await project(manifest, installed);
  const { npm: node, rifty } = await both(cwd, line);
  expect(node.ok, node.output).toBe(true);
  expect(node.tree).toEqual(left);
  expect(node.commands).toEqual(commands);
  expect(rifty.ok, rifty.output).toBe(true);
  expect(rifty.manifest).toBe(node.manifest);
  expect(rifty.tree).toEqual(node.tree);
  expect(rifty.commands).toEqual(node.commands);
  expect(rifty.lock).toEqual(node.lock);
  expect(rifty.reinstalled).toEqual(rifty.tree);
});

// npm fetches nothing for what is installed. rifty fetches what its cache lacks, and here the registry
// does not give it: an optional package stays where it is installed, as in npm.
interface Miss {
  name: string;
  line: string;
  manifest: object;
  /** The package.json the user leaves before the line. */
  edited?: object;
  withheld: string;
  /** Where the installed copy is, and its version. */
  at: string;
  version?: string;
  options?: { lockDeleted?: true; hasRegistry?: false; ownLock?: true; deleted?: string };
  /** The lock is replaced with the package.json: of another checkout. */
  isLockReplaced?: true;
  /** What was installed there was another copy: the package goes. */
  isGivenUp?: true;
}

/** The row's project and what is changed in it before the line. */
async function prepared({ manifest, edited, isLockReplaced, options }: Miss) {
  const left = edited && { ...app, ...edited };
  return {
    cwd: await project({ ...app, ...manifest }),
    options: {
      ...options,
      ...(left && { edited: left }),
      ...(left && isLockReplaced && { lockOf: await project(left) }),
    },
  };
}

const MISSES: readonly Miss[] = [
  {
    name: 'of a dependency',
    line: 'npm install mime',
    manifest: { dependencies: { extra: '1.0.0' } },
    withheld: '/branch/-/1.0.0.tgz',
    at: 'node_modules/branch',
  },
  {
    name: 'of the project, beside a new dependency',
    line: 'npm install --ignore-scripts',
    manifest: { optionalDependencies: { branch: '1.0.0' } },
    edited: { dependencies: { mime: '1.0.0' }, optionalDependencies: { branch: '1.0.0' } },
    withheld: '/branch/-/1.0.0.tgz',
    at: 'node_modules/branch',
  },
  {
    name: 'another version of it is native',
    line: 'npm install mime',
    manifest: { dependencies: { 'tries-grown': '1.0.0', 'tries-new-grown': '1.0.0' } },
    withheld: '/grown/-/1.0.0.tgz',
    at: 'node_modules/grown',
  },
  {
    name: 'the version asked for instead',
    line: 'npm install leaf@1.1.0',
    manifest: { dependencies: { mime: '1.0.0' }, optionalDependencies: { leaf: '1.0.0' } },
    withheld: '/leaf/-/1.1.0.tgz',
    at: 'node_modules/leaf',
    isGivenUp: true,
  },
  {
    name: 'it moves with the package that needs it',
    line: 'npm install --ignore-scripts',
    manifest: { dependencies: { leaf: '1.1.0', 'needs-user': '1.0.0' } },
    edited: { dependencies: { leaf: '1.1.0', 'needs-user': '1.0.0', user: '2.0.0' } },
    withheld: '/leaf/-/1.0.0.tgz',
    at: 'node_modules/user/node_modules/leaf',
    isGivenUp: true,
  },
  {
    name: 'package.json and the lock of another checkout',
    line: 'npm install --ignore-scripts',
    manifest: { dependencies: { leaf: '1.1.0', 'tries-leaf': '1.0.0' } },
    edited: { dependencies: { 'tries-leaf': '1.0.0' } },
    isLockReplaced: true,
    withheld: '/leaf/-/1.0.0.tgz',
    at: 'node_modules/tries-leaf/node_modules/leaf',
    isGivenUp: true,
  },
  {
    name: 'no lock, and its parent was cut short',
    line: 'npm install --ignore-scripts',
    manifest: { dependencies: { leaf: '1.1.0', 'tries-leaf': '1.0.0' } },
    withheld: '/leaf/-/1.0.0.tgz',
    at: 'node_modules/tries-leaf/node_modules/leaf',
    options: { lockDeleted: true, deleted: 'node_modules/tries-leaf/package.json' },
  },
  {
    name: 'no lock, and a newer version has come out',
    line: 'npm install --ignore-scripts',
    manifest: { dependencies: { late: '2.0.0', 'tries-late': '1.0.0' } },
    withheld: LATE,
    at: 'node_modules/tries-late/node_modules/late',
    options: { lockDeleted: true },
  },
  {
    name: 'what it needs keeps its place',
    line: 'npm install exact',
    manifest: { dependencies: { 'tries-old-leaf': '1.0.0' } },
    withheld: '/old-leaf/',
    at: 'node_modules/old-leaf',
  },
  {
    name: 'a peer of its owner too, in another version',
    line: 'npm install --ignore-scripts',
    manifest: { dependencies: { dual: '1.0.0', trio: '2.0.0' } },
    withheld: '/trio/-/1.0.0.tgz',
    at: 'node_modules/dual/node_modules/trio',
  },
  {
    name: 'of a dependency',
    line: 'npm uninstall mime',
    manifest: { dependencies: { extra: '1.0.0', mime: '1.0.0' } },
    withheld: '/branch/-/1.0.0.tgz',
    at: 'node_modules/branch',
  },
  {
    name: 'of the project',
    line: 'npm uninstall -s mime',
    manifest: { dependencies: { mime: '1.0.0' }, optionalDependencies: { branch: '1.0.0' } },
    withheld: '/branch/-/1.0.0.tgz',
    at: 'node_modules/branch',
  },
  {
    name: 'a required dependency of an optional package',
    line: 'npm uninstall mime',
    manifest: { dependencies: { extra: '1.0.0', mime: '1.0.0' } },
    withheld: '/leaf/-/1.1.0.tgz',
    at: 'node_modules/leaf',
    version: '1.1.0',
  },
  {
    name: 'another version of it is native',
    line: 'npm uninstall mime',
    manifest: {
      dependencies: { mime: '1.0.0', 'tries-grown': '1.0.0', 'tries-new-grown': '1.0.0' },
    },
    withheld: '/grown/-/1.0.0.tgz',
    at: 'node_modules/grown',
  },
  {
    name: 'no lock and no answer about the package',
    line: 'npm uninstall mime',
    manifest: { dependencies: { mime: '1.0.0', 'tries-leaf': '1.0.0', 'tries-new-leaf': '1.0.0' } },
    withheld: '/leaf',
    at: 'node_modules/tries-new-leaf/node_modules/leaf',
    version: '1.1.0',
    options: { lockDeleted: true },
  },
  {
    name: 'a copy of its own, beside another one of its parent',
    line: 'npm uninstall mime',
    manifest: { dependencies: { mime: '1.0.0', 'two-leaves': '1.0.0', user: '2.0.0' } },
    withheld: '/leaf/-/1.0.0.tgz',
    at: 'node_modules/two-leaves/node_modules/user/node_modules/leaf',
    options: { ownLock: true },
  },
  {
    name: 'no registry',
    line: 'npm uninstall mime',
    manifest: { dependencies: { mime: '1.0.0' }, optionalDependencies: { branch: '1.0.0' } },
    withheld: '/',
    at: 'node_modules/branch',
    options: { hasRegistry: false },
  },
];

/** From a bare `node_modules` npm writes no `resolved` and `integrity`; rifty asks the registry for them. */
function expectLock(ours: object, npms: object, { options }: Miss) {
  if (!options?.lockDeleted) return expect(ours).toEqual(npms);
  const [mine, theirs] = [ours, npms].map((packages) =>
    JSON.parse(
      JSON.stringify(packages, (key, value) =>
        /^(resolved|integrity)$/.test(key) ? undefined : value,
      ),
    ),
  );
  expect(mine).toEqual(theirs);
}

it.each(MISSES)('not fetched: $line: $name', async (row) => {
  const { line, withheld: missing, at, version = '1.0.0' } = row;
  const { cwd, options } = await prepared(row);
  const { npm: node, rifty } = await both(cwd, line, { ...options, withheld: missing });
  expect(node.ok, node.output).toBe(true);
  expect(node.tree[at] === version, JSON.stringify(node)).toBe(!row.isGivenUp);
  expect(rifty.ok, rifty.output).toBe(true);
  expect(rifty.tree).toEqual(node.tree);
  // With neither lock nor record the launcher of a package that left stays (docs/public/compat/package-tooling.md).
  if (!options.lockDeleted) expect(rifty.commands).toEqual(node.commands);
  expectLock(rifty.lock, node.lock, row);
});

it.each(MISSES)('everything is fetched: $line: $name', async (row) => {
  const { cwd, options } = await prepared(row);
  const { npm: node, rifty } = await both(cwd, row.line, {
    ...options,
    hasRegistry: true,
    emptyCache: true,
  });
  expect(rifty.ok, rifty.output).toBe(true);
  expect(rifty.tree).toEqual(node.tree);
  expectLock(rifty.lock, node.lock, row);
});

it('a package that left with a git pull goes, though a skipped platform package asks for it', async () => {
  const optionalDependencies = { 'aix-dep': '1.0.0' };
  const edited = { ...app, optionalDependencies };
  const { npm: node, rifty } = await both(
    await project({ ...edited, dependencies: { branch: '1.0.0' } }),
    'npm install --ignore-scripts',
    { edited, lockOf: await project(edited) },
  );
  expect(node.tree).toEqual({});
  expect(rifty.tree).toEqual(node.tree);
  expect(rifty.lock).toEqual(node.lock);
});

it('not fetched, over a lock that fits: a bare npm install keeps it with its commands', async () => {
  const cwd = await project({ ...app, dependencies: { 'tries-tool': '1.0.0' } });
  const { npm: node, rifty } = await both(cwd, 'npm install --ignore-scripts', {
    withheld: '/tool',
  });
  expect(node.tree).toEqual(paths({ tool: '1.0.0', 'tries-tool': '1.0.0' }));
  expect(rifty.ok, rifty.output).toBe(true);
  expect(rifty.tree).toEqual(node.tree);
  expect(rifty.commands).toEqual(node.commands);
});

it.each<{ name: string; line: string; manifest: object; missing: string; left: object }>([
  {
    name: 'the package that is removed',
    line: 'npm uninstall branch',
    manifest: { dependencies: { mime: '1.0.0' }, optionalDependencies: { branch: '1.0.0' } },
    missing: 'branch',
    left: { mime: '1.0.0' },
  },
  {
    name: 'a package only the removed one needs',
    line: 'npm uninstall extra',
    manifest: { dependencies: { extra: '1.0.0', mime: '1.0.0' } },
    missing: 'branch',
    left: { mime: '1.0.0' },
  },
])('not refused: $name', async ({ line, manifest, missing, left }) => {
  const cwd = await project({ ...app, ...manifest });
  const { npm: node, rifty } = await both(cwd, line, { withheld: `/${missing}` });
  expect(node.tree).toEqual(paths(left));
  expect(rifty.ok, rifty.output).toBe(true);
  expect(rifty.tree).toEqual(node.tree);
  expect(rifty.commands).toEqual(node.commands);
});

it('a bare npm install drops the commands of a package that is neither there nor fetched', async () => {
  const cwd = await project({ ...app, dependencies: { 'tries-tool': '1.0.0' } });
  const { rifty } = await both(cwd, 'npm install --ignore-scripts', {
    withheld: '/tool',
    deleted: 'node_modules/tool',
  });
  expect(rifty.ok, rifty.output).toBe(true);
  expect(rifty.commands).toEqual([]);
});

it.each(['npm uninstall mime', 'npm install tool'])(
  'packages that came with the project, never fetched, are fetched: %s',
  async (line) => {
    const cwd = await project({ ...app, dependencies: { extra: '1.0.0', mime: '1.0.0' } });
    const { npm: node, rifty } = await both(cwd, line, { emptyCache: true });
    expect(rifty.ok, rifty.output).toBe(true);
    expect(rifty.tree).toEqual(node.tree);
  },
);

it.each([
  ['npm uninstall', 'Must provide a package name to remove'],
  ['npm uninstall leaf@1', 'Remove arguments must only contain package names'],
  ['npm uninstall ./leaf', 'Remove arguments must only contain package names'],
  ['npm uninstall leaf leaf.tgz', 'Remove arguments must only contain package names'],
  ['npm uninstall leaf _leaf', 'Remove arguments must only contain package names'],
  ['npm uninstall leaf node_modules', 'Remove arguments must only contain package names'],
])('%s is refused as npm refuses it, nothing changes', async (line, message) => {
  const cwd = await project({ ...app, dependencies: { leaf: '^1.0.0' } });
  const before = await readFile(join(cwd, 'package.json'), 'utf8');
  const { npm: node, rifty } = await both(cwd, line);
  for (const outcome of [node, rifty]) {
    expect(outcome.ok).toBe(false);
    expect(outcome.output).toContain(message);
    expect(outcome.manifest).toBe(before);
    expect(outcome.tree).toEqual({ 'node_modules/leaf': '1.1.0' });
  }
  expect(rifty.lock).toEqual(node.lock);
  expect(rifty.reinstalled).toEqual(rifty.tree);
});

it.each([
  ['tabs', '\t', '\n'],
  ['four spaces and CRLF', '    ', '\r\n'],
  ['one line', '', ''],
])('package.json keeps its layout: %s', async (_name, indent, newline) => {
  const manifest = { ...app, dependencies: { exact: '1.0.0', leaf: '1.0.0' } };
  const edited = `${JSON.stringify(manifest, null, indent)}\n`.replace(/\n/g, newline);
  const { npm: node, rifty } = await both(await project(manifest), 'npm uninstall exact', {
    edited,
  });
  expect(node.manifest).toBe(edited.replace(/\s*"exact": ?"1.0.0",/, ''));
  expect(rifty.manifest).toBe(node.manifest);
});

it('without a lock the package still leaves node_modules', async () => {
  const cwd = await project({ ...app, dependencies: { exact: '1.0.0', platformed: '1.0.0' } });
  const { npm: node, rifty } = await both(cwd, 'npm uninstall platformed', { lockDeleted: true });
  expect(node.tree).toEqual({ 'node_modules/exact': '1.0.0', 'node_modules/leaf': '1.1.0' });
  expect(rifty.ok, rifty.output).toBe(true);
  expect(rifty.tree).toEqual(node.tree);
});

it.each([
  ['stays optional over a lock rifty wrote', { leaf: { optional: true } }, true, {}],
  ['is required once package.json says so', undefined, false, { 'node_modules/leaf': '1.1.0' }],
])('a peer of the project %s', async (_name, peerDependenciesMeta, ownLock, left) => {
  const manifest = {
    ...app,
    dependencies: { branch: '1.0.0' },
    peerDependencies: { leaf: '^1.0.0' },
    peerDependenciesMeta: { leaf: { optional: true } },
  };
  const { npm: node, rifty } = await both(await project(manifest), 'npm uninstall branch', {
    ownLock,
    edited: { ...manifest, peerDependenciesMeta },
  });
  expect(node.tree).toEqual(left);
  expect(rifty.ok, rifty.output).toBe(true);
  expect(rifty.tree).toEqual(node.tree);
  expect(rifty.lock).toEqual(node.lock);
  expect(rifty.reinstalled).toEqual(rifty.tree);
});

it.each([
  ['over the lock npm wrote', false],
  ['from package.json alone', true],
])('npm install puts a required peer of the project on disk: %s', async (_name, ownLock) => {
  const cwd = await project({ ...app, peerDependencies: { leaf: '^1.0.0' } });
  const { npm: node, rifty } = await both(cwd, 'npm install --ignore-scripts', { ownLock });
  expect(node.tree).toEqual({ 'node_modules/leaf': '1.1.0' });
  expect(rifty.ok, rifty.output).toBe(true);
  expect(rifty.tree).toEqual(node.tree);
});

it('the output tells what left, what another package keeps, and what was not there', async () => {
  const cwd = await project({
    ...app,
    dependencies: { exact: '1.0.0', leaf: '1.1.0', plugin: '1.0.0' },
  });
  const { rifty } = await both(cwd, 'npm uninstall plugin leaf Leaf');
  expect(rifty.output).toContain('npm: removed plugin, left 2 package(s)');
  expect(rifty.output).toContain('npm: leaf left package.json, another package still needs it\n');
  expect(rifty.output).toContain('npm: Leaf is not in package.json\n');
});

it.each([
  ['of a dependency', { extra: '1.0.0' }, 'branch'],
  ['beside another version at the root', { leaf: '1.1.0', 'tries-leaf': '1.0.0' }, 'leaf'],
  // The root copy has left since.
  ['nested alone', { 'tries-leaf': '1.0.0' }, 'leaf', { leaf: '1.1.0', 'tries-leaf': '1.0.0' }],
])('not fetched by an Eddy resolver, it stays: %s', async (_name, dependencies, missing, first) => {
  const eddy = createEddyServer({ registryBaseUrl: origin });
  await eddy.listen(0);
  try {
    const address = eddy.address();
    if (!address || typeof address === 'string') throw new Error('no Eddy address');
    const cwd = await project({ ...app, dependencies }, first && { ...app, dependencies: first });
    const { npm: node, rifty } = await both(cwd, 'npm install', {
      resolverUrl: `http://127.0.0.1:${address.port}`,
      edited: { ...app, dependencies: { ...dependencies, mime: '1.0.0' } },
      withheld: `/${missing}/-/1.0.0.tgz`,
    });
    expect(node.tree).toMatchObject(paths({ ...dependencies, mime: '1.0.0' }));
    expect(rifty.ok, rifty.output).toBe(true);
    expect(rifty.tree).toEqual(node.tree);
  } finally {
    await eddy.close();
  }
});

it('not fetched by an Eddy resolver, it stays at the name its override stands in for', async () => {
  const eddy = createEddyServer({ registryBaseUrl: origin });
  await eddy.listen(0);
  try {
    const address = eddy.address();
    if (!address || typeof address === 'string') throw new Error('no Eddy address');
    const manifest = { ...app, dependencies: { extra: '1.0.0' }, overrides: { branch: 'tool' } };
    const { rifty } = await both(await project(manifest), 'npm install', {
      resolverUrl: `http://127.0.0.1:${address.port}`,
      edited: { ...manifest, dependencies: { extra: '1.0.0', mime: '1.0.0' } },
      ownLock: true,
      withheld: '/tool/-/1.0.0.tgz',
    });
    expect(rifty.ok, rifty.output).toBe(true);
    expect(rifty.tree).toEqual(paths({ extra: '1.0.0', mime: '1.0.0', branch: '1.0.0' }));
    expect(rifty.lock['node_modules/branch']).toMatchObject({ name: 'tool' });
  } finally {
    await eddy.close();
  }
});

it('with an Eddy resolver the versions that stay do not move either', async () => {
  const resolved: string[] = [];
  const eddy = createEddyServer({
    registryBaseUrl: origin,
    fetch: (input, init) => {
      resolved.push(String(input));
      return fetch(input, init);
    },
  });
  await eddy.listen(0);
  try {
    const address = eddy.address();
    if (!address || typeof address === 'string') throw new Error('no Eddy address');
    // `platformed` is in package.json and not in the lock: the lock alone does not cover it.
    const cwd = await project(
      { ...app, dependencies: { branch: '^1.0.0', leaf: '^1.0.0' } },
      { ...app, dependencies: { branch: '1.0.0', leaf: '1.0.0' } },
    );
    const { npm: node, rifty } = await both(cwd, 'npm uninstall branch', {
      resolverUrl: `http://127.0.0.1:${address.port}`,
      edited: {
        ...app,
        dependencies: { branch: '^1.0.0', leaf: '^1.0.0', platformed: '1.0.0' },
      },
    });
    expect(rifty.ok, rifty.output).toBe(true);
    expect(node.tree).toEqual({
      'node_modules/leaf': '1.0.0',
      'node_modules/platformed': '1.0.0',
    });
    expect(rifty.tree).toEqual(node.tree);
    expect(resolved).toEqual([]);
  } finally {
    await eddy.close();
  }
});
