/**
 * What an install takes away: files of the version before, packages and nested copies the new tree
 * does not have, a link where a package goes. npm 11.21.3 and rifty's npm run the same steps over one
 * local registry; every file below `node_modules` is compared.
 */
import { execFile } from 'node:child_process';
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  readlink,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { type Server, createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  type InstallOptions,
  RegistryClient,
  computeIntegrity,
  install,
} from '@riftydev/npm-client';
import type { Vfs } from '@riftydev/vfs';
import { LinkResolvingFsSync, LinkResolvingVfs, createMemoryFs } from '@riftydev/vfs/internal';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import {
  TAR_TRAILER,
  buildHeader,
  concat,
  gzip,
  padToBlock,
} from '../../packages/npm-client/src/_test-fixtures/tar-builder.ts';
import { extractNpm } from '../browser-unit/fixtures/npm-express/oracle.ts';

// Hang guard: a row is up to four npm processes.
vi.setConfig({ testTimeout: 60_000 });

type Dependencies = Readonly<Record<string, string>>;
const PUBLISHED: Readonly<Record<string, Readonly<Record<string, object>>>> = {
  // `tool` 1 and 2 each need the `dep` the project does not have at the top.
  tool: {
    '1.0.0': { dependencies: { dep: '1.0.0' } },
    '2.0.0': { dependencies: { dep: '2.0.0' } },
  },
  dep: { '1.0.0': {}, '2.0.0': {}, '3.0.0': {} },
  // Both versions need the same nested `dep`.
  host: {
    '1.0.0': { dependencies: { dep: '1.0.0' } },
    '2.0.0': { dependencies: { dep: '1.0.0' } },
  },
  // A command that leaves with its package (nodemon), under another one (mime of express 4), with a
  // new version, or for another command (vite 7's rollup, 8's rolldown).
  command: { '1.0.0': { bin: { one: 'only-in-1.0.0.js', two: 'only-in-1.0.0.js' } } },
  server: { '4.0.0': { dependencies: { command: '1.0.0' } }, '5.0.0': {} },
  fewer: {
    '1.0.0': { bin: { kept: 'only-in-1.0.0.js', dropped: 'only-in-1.0.0.js' } },
    '2.0.0': { bin: { kept: 'only-in-2.0.0.js' } },
  },
  'next-command': { '1.0.0': { bin: { next: 'only-in-1.0.0.js' } } },
  builder: {
    '7.0.0': { dependencies: { command: '1.0.0' } },
    '8.0.0': { dependencies: { 'next-command': '1.0.0' } },
  },
  // bcrypt's substitute is bcryptjs.
  bcrypt: { '6.0.0': { scripts: { install: 'exit 1' } } },
  bcryptjs: { '3.0.3': {} },
  // esbuild's is esbuild-wasm, from its own tarball.
  esbuild: {
    '0.28.0': { bin: { esbuild: 'only-in-0.28.0.js' }, scripts: { postinstall: 'exit 1' } },
  },
  lone: { '1.0.0': { dependencies: { under: '1.0.0' } } },
  under: { '1.0.0': {}, '2.0.0': {} },
  other: { '1.0.0': {} },
  '@team/kit': { '1.0.0': {} },
  // Both versions bring `under` 1.0.0, each with a file of its own.
  bundler: {
    '1.0.0': { dependencies: { under: '1.0.0' }, bundleDependencies: ['under'] },
    '2.0.0': { dependencies: { under: '1.0.0' }, bundleDependencies: ['under'] },
  },
  // `app` 1 needs `util` 1 below it; `app` 2 needs `mid` 1 there, whose `util` 2 is at the top.
  app: {
    '1.0.0': { dependencies: { util: '1.0.0' } },
    '2.0.0': { dependencies: { mid: '1.0.0' } },
  },
  mid: { '1.0.0': { dependencies: { util: '2.0.0' } }, '2.0.0': {} },
  util: { '1.0.0': {}, '2.0.0': {} },
  // Metadata npm takes as it is.
  'odd-meta': { '1.0.0': { peerDependenciesMeta: { other: null } } },
  'empty-meta': { '1.0.0': { peerDependenciesMeta: {} } },
  peered: {
    '1.0.0': {
      peerDependencies: { other: '1.0.0' },
      peerDependenciesMeta: { other: { optional: true } },
    },
  },
  // debug's shape: an optional peer named only here.
  'meta-only': { '1.0.0': { peerDependenciesMeta: { other: { optional: true } } } },
};

const ESBUILD_WASM = new URL(
  './fixtures/registry/rollup-companions/packages/esbuild-wasm-0.28.0.tgz',
  import.meta.url,
);

let server: Server;
let origin = '';
let scratch = '';
/** A tarball request that answers 404. */
let missing = '';

beforeAll(async () => {
  const tarballs = new Map<string, Uint8Array>();
  const versions = new Map<string, Record<string, object>>();
  const encode = (text: string) => new TextEncoder().encode(text);
  for (const [name, published] of Object.entries(PUBLISHED)) {
    for (const [version, fields] of Object.entries(published)) {
      const files: Record<string, string> = {
        'package.json': JSON.stringify({ name, version, ...fields }),
        [`only-in-${version}.js`]: '',
      };
      for (const bundled of (fields as { bundleDependencies?: string[] }).bundleDependencies ??
        []) {
        const manifest = JSON.stringify({ name: bundled, version: '1.0.0' });
        files[`node_modules/${bundled}/package.json`] = manifest;
        files[`node_modules/${bundled}/of-${name}-${version}.js`] = '';
      }
      const parts = Object.entries(files).flatMap(([path, text]) => {
        const body = encode(text);
        return [buildHeader(`package/${path}`, body.length), padToBlock(body)];
      });
      const bytes = await gzip(concat(...parts, TAR_TRAILER));
      const path = `/${name}/-/${version}.tgz`;
      tarballs.set(path, bytes);
      versions.set(name, {
        ...versions.get(name),
        [version]: {
          name,
          version,
          ...fields,
          dist: { tarball: path, integrity: await computeIntegrity(bytes) },
        },
      });
    }
  }
  const wasm = new Uint8Array(await readFile(ESBUILD_WASM));
  tarballs.set('/esbuild-wasm/-/0.28.0.tgz', wasm);
  versions.set('esbuild-wasm', {
    '0.28.0': {
      name: 'esbuild-wasm',
      version: '0.28.0',
      bin: { esbuild: 'bin/esbuild' },
      dist: { tarball: '/esbuild-wasm/-/0.28.0.tgz', integrity: await computeIntegrity(wasm) },
    },
  });
  server = createServer((request, response) => {
    const path = decodeURIComponent(request.url ?? '/');
    const tarball = path === missing ? undefined : tarballs.get(path);
    if (tarball) return response.end(tarball);
    const published = versions.get(path.slice(1));
    if (!published) return response.writeHead(404).end('{}');
    const latest = Object.keys(published).at(-1);
    return response.end(
      JSON.stringify({ name: path.slice(1), 'dist-tags': { latest }, versions: published }).replace(
        /"tarball":"/g,
        `"tarball":"${origin}`,
      ),
    );
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('no registry address');
  origin = `http://127.0.0.1:${address.port}`;
  scratch = await mkdtemp(join(tmpdir(), 'rifty-npm-replaced-'));
  // Not the host's: the npm in Node 24.16.0 is 11.13.0.
  extractNpm(scratch);
  await mkdir(join(scratch, 'bin'));
  await symlink('../package/bin/npm-cli.js', join(scratch, 'bin/npm'));
});

afterAll(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  await rm(scratch, { recursive: true, force: true });
});

interface Project {
  write(path: string, text: string): Promise<void>;
  read(path: string): Promise<string>;
  readlink(path: string): Promise<string>;
  remove(path: string): Promise<void>;
  link(target: string, path: string): Promise<void>;
  /** `named`: as `npm install <named>` does it. */
  install(dependencies: Dependencies, named?: string): Promise<void>;
  /** Files, links and empty directories below `dir`; npm's own bookkeeping left out. */
  files(dir?: string): Promise<string[]>;
}

const manifest = (dependencies: Dependencies) =>
  JSON.stringify({ name: 'app', version: '1.0.0', dependencies });

async function runNpm(cwd: string, ...command: string[]): Promise<void> {
  const env = {
    PATH: `${join(scratch, 'bin')}:${process.env.PATH}`,
    HOME: scratch,
    npm_config_registry: origin,
    npm_config_cache: join(scratch, 'cache'),
    npm_config_update_notifier: 'false',
  };
  await new Promise<void>((resolve, reject) => {
    execFile(
      'npm',
      [...command, '--no-audit', '--no-fund'],
      { cwd, env, timeout: 30_000 },
      (error, stdout, stderr) =>
        error ? reject(new Error(`${stdout}${stderr}`, { cause: error })) : resolve(),
    );
  });
}

async function npmProject(): Promise<Project> {
  const cwd = await mkdtemp(join(scratch, 'npm-'));
  // npm trusts its record of the tree unless a directory is newer; a change within the clock's grain
  // is not, so the record goes and npm reads the disk.
  const seen = () => rm(join(cwd, 'node_modules/.package-lock.json'), { force: true });
  const files = async (dir = 'node_modules'): Promise<string[]> => {
    const found: string[] = [];
    for (const entry of await readdir(join(cwd, dir), { withFileTypes: true })) {
      if (entry.name === '.package-lock.json') continue;
      const path = `${dir}/${entry.name}`;
      const below = entry.isDirectory() ? await files(path) : [];
      found.push(...(below.length === 0 ? [path] : below));
    }
    return found.sort();
  };
  return {
    files,
    async write(path, text) {
      await seen();
      await mkdir(dirname(join(cwd, path)), { recursive: true });
      await writeFile(join(cwd, path), text);
    },
    readlink: (path) => readlink(join(cwd, path)),
    read: (path) => readFile(join(cwd, path), 'utf8'),
    async remove(path) {
      await seen();
      await rm(join(cwd, path), { recursive: true, force: true });
    },
    async link(target, path) {
      await seen();
      await symlink(join(cwd, target), join(cwd, path));
    },
    async install(dependencies, named) {
      if (named) return runNpm(cwd, 'install', '-E', `${named}@${dependencies[named]}`);
      await writeFile(join(cwd, 'package.json'), manifest(dependencies));
      await runNpm(cwd, 'install');
    },
  };
}

async function riftyProject(
  options: Pick<InstallOptions, 'packageLock'> = {},
): Promise<Project & { readonly vfs: Vfs }> {
  const { vfs: store, fsSync, backend } = createMemoryFs();
  // As a program has it: paths go through links.
  const vfs = new LinkResolvingVfs(store, new LinkResolvingFsSync(fsSync));
  await vfs.mkdir('/project', { recursive: true });
  const files = async (dir = 'node_modules'): Promise<string[]> => {
    const found: string[] = [];
    for (const entry of await vfs.readdir(`/project/${dir}`)) {
      const path = `${dir}/${entry.name}`;
      const below = entry.isDirectory && !entry.isSymbolicLink ? await files(path) : [];
      found.push(...(below.length === 0 ? [path] : below));
    }
    return found.sort();
  };
  return {
    vfs,
    files,
    async write(path, text) {
      await vfs.mkdir(dirname(`/project/${path}`), { recursive: true });
      await vfs.writeFile(`/project/${path}`, text);
    },
    readlink: (path) => vfs.readlink(`/project/${path}`),
    read: (path) => vfs.readFileText(`/project/${path}`),
    remove: (path) => vfs.rm(`/project/${path}`, { recursive: true, force: true }),
    link: async (target, path) => backend.symlink(`/project/${target}`, `/project/${path}`),
    async install(dependencies, named) {
      await vfs.writeFile('/project/package.json', manifest(dependencies));
      const registry = new RegistryClient({ baseUrl: origin, maxRetries: 0 });
      const updateNames = named === undefined ? {} : { updateNames: [named] };
      await install({
        vfs,
        cwd: '/project',
        registry,
        runtimeTier: 'coi',
        ...updateNames,
        ...options,
      });
    },
  };
}

/** The same steps in both; what each leaves. */
async function both(
  steps: (project: Project) => Promise<void>,
  dir?: string,
): Promise<{ npm: string[]; rifty: string[] }> {
  const [npm, rifty] = [await npmProject(), await riftyProject()];
  await steps(npm);
  await steps(rifty);
  return { npm: await npm.files(dir), rifty: await rifty.files(dir) };
}

const OLD = { tool: '1.0.0', dep: '3.0.0', lone: '1.0.0' };
const NEW = { tool: '2.0.0', dep: '3.0.0' };
const NEW_TREE = [
  'node_modules/dep/only-in-3.0.0.js',
  'node_modules/dep/package.json',
  'node_modules/tool/node_modules/dep/only-in-2.0.0.js',
  'node_modules/tool/node_modules/dep/package.json',
  'node_modules/tool/only-in-2.0.0.js',
  'node_modules/tool/package.json',
];

it('another version and a removed package leave no file behind', async () => {
  const { npm, rifty } = await both(async (project) => {
    await project.install(OLD);
    await project.install(NEW);
  });
  expect(npm).toEqual(NEW_TREE);
  expect(rifty).toEqual(npm);
});

it.each([
  ['deleted', async (project: Project) => project.remove('package-lock.json')],
  [
    "another branch's",
    async (project: Project, dependencies: Dependencies) => {
      const branch = await npmProject();
      await branch.install(dependencies);
      await project.write('package-lock.json', await branch.read('package-lock.json'));
    },
  ],
])('the disk decides when the lock is %s', async (_, change) => {
  const steps = (dependencies: Dependencies) => async (project: Project) => {
    await project.install({ tool: '1.0.0', dep: '3.0.0' });
    await change(project, dependencies);
    await project.install(dependencies);
  };
  // `tool` stays, the copy nested in it goes.
  const nested = await both(steps({ tool: '1.0.0', dep: '1.0.0' }));
  expect(nested.npm).toEqual([
    'node_modules/dep/only-in-1.0.0.js',
    'node_modules/dep/package.json',
    'node_modules/tool/node_modules',
    'node_modules/tool/only-in-1.0.0.js',
    'node_modules/tool/package.json',
  ]);
  expect(nested.rifty).toEqual(nested.npm);
  const all = await both(steps({ tool: '2.0.0', dep: '2.0.0' }));
  expect(all.npm).toEqual([
    'node_modules/dep/only-in-2.0.0.js',
    'node_modules/dep/package.json',
    'node_modules/tool/only-in-2.0.0.js',
    'node_modules/tool/package.json',
  ]);
  expect(all.rifty).toEqual(all.npm);
});

it.each([
  ['a package with a command (nodemon)', { command: '1.0.0', dep: '1.0.0' }, { dep: '1.0.0' }],
  ['a dependency with a command (express 4 → 5)', { server: '4.0.0' }, { server: '5.0.0' }],
  ['a command of a new version', { fewer: '1.0.0' }, { fewer: '2.0.0' }],
  ['a command for another (vite 7 → 8)', { builder: '7.0.0' }, { builder: '8.0.0' }],
])('%s leaves with its launchers', async (_, before: Dependencies, after: Dependencies) => {
  const { npm, rifty } = await both(async (project) => {
    await project.install(before);
    expect((await project.files('node_modules/.bin')).length).toBe(2);
    await project.install(after);
  });
  expect(npm.filter((path) => /one|two|dropped/.test(path))).toEqual([]);
  // rifty leaves the emptied `.bin`.
  const ran = (paths: string[]) => paths.filter((path) => path !== 'node_modules/.bin');
  expect(ran(rifty)).toEqual(ran(npm));
});

it('a substituted package leaves with its substitute and its launcher', async () => {
  const project = await riftyProject();
  await project.install({ esbuild: '0.28.0', dep: '1.0.0' });
  expect(await project.files()).toContain('node_modules/.bin/esbuild');
  await project.install({ dep: '1.0.0' });
  expect((await project.files()).filter((path) => path.includes('esbuild'))).toEqual([]);
});

it('bcrypt leaves after bcryptjs, its substitute here, was installed on its own', async () => {
  const project = await riftyProject();
  await project.install({ bcrypt: '6.0.0' });
  await project.install({ bcrypt: '6.0.0', bcryptjs: '3.0.3' }, 'bcryptjs');
  expect(await project.files()).toContain('node_modules/bcrypt/package.json');
  await project.install({ bcryptjs: '3.0.3' });
  const files = await project.files();
  expect(files).toContain('node_modules/bcryptjs/package.json');
  expect(files.filter((path) => path.startsWith('node_modules/bcrypt/'))).toEqual([]);
});

it('a launcher deleted by hand is back after an install that changes nothing', async () => {
  const { npm, rifty } = await both(async (project) => {
    await project.install({ command: '1.0.0' });
    await project.remove('node_modules/.bin');
    await project.install({ command: '1.0.0' });
  });
  expect(npm).toContain('node_modules/.bin/one');
  expect(rifty).toEqual(npm);
});

it('a package directory without its package.json is replaced', async () => {
  const { npm, rifty } = await both(async (project) => {
    await project.install({ dep: '1.0.0' });
    await project.remove('node_modules/dep/package.json');
    await project.write('node_modules/dep/left.js', '');
    await project.install({ dep: '1.0.0' });
  });
  expect(npm).toEqual(['node_modules/dep/only-in-1.0.0.js', 'node_modules/dep/package.json']);
  expect(rifty).toEqual(npm);
});

it('an unchanged package keeps files added to it, dot directories stay', async () => {
  const added = ['node_modules/.cache/a', 'node_modules/.vite/deps/b', 'node_modules/dep/c'];
  const { npm, rifty } = await both(async (project) => {
    await project.install(OLD);
    for (const path of added) await project.write(path, '');
    await project.install(NEW);
  });
  expect(npm).toEqual([...NEW_TREE, ...added].sort());
  expect(rifty).toEqual(npm);
});

it('an unchanged reinstall removes nothing', async () => {
  const dependencies = { ...OLD, bundler: '1.0.0', '@team/kit': '1.0.0' };
  const added = [
    'node_modules/bundler/node_modules/under/mine.js',
    'node_modules/dep/node_modules/.cache/a',
    'node_modules/dep/node_modules/@team/.keep',
  ];
  const { npm, rifty } = await both(async (project) => {
    await project.install(dependencies);
    for (const path of added) await project.write(path, '');
    await project.install(dependencies);
  });
  expect(npm).toEqual(expect.arrayContaining(added));
  expect(rifty).toEqual(expect.arrayContaining(added));
  const project = await riftyProject();
  await project.install({ ...dependencies, esbuild: '0.28.0' });
  const rm = vi.spyOn(project.vfs, 'rm');
  await project.install({ ...dependencies, esbuild: '0.28.0' });
  // A launcher is written anew each time.
  expect(rm.mock.calls.filter(([path]) => !path.includes('/.bin/'))).toEqual([]);
});

it.each<[string, readonly Dependencies[]]>([
  ['asked for beside it', [{}, { 'esbuild-wasm': '0.28.0' }]],
  ['asked for, installed again', [{}, { 'esbuild-wasm': '0.28.0' }, { 'esbuild-wasm': '0.28.0' }]],
  ['asked for and dropped', [{}, { 'esbuild-wasm': '0.28.0' }, {}, {}]],
  ['asked for from the start', [{ 'esbuild-wasm': '0.28.0' }]],
])("the command esbuild and its stand-in esbuild-wasm, %s: npm's owner", async (_, steps) => {
  const owners = async (project: Project) => {
    // esbuild's own script fails here.
    await project.write('.npmrc', 'ignore-scripts=true');
    for (const step of steps) await project.install({ esbuild: '0.28.0', ...step });
    return (await project.readlink('node_modules/.bin/esbuild')).split('/')[1];
  };
  const npm = await owners(await npmProject());
  expect(['esbuild', 'esbuild-wasm']).toContain(npm);
  expect(await owners(await riftyProject())).toBe(npm);
});

it('a new version keeps the nested copy both versions need, and nothing else', async () => {
  const { npm, rifty } = await both(async (project) => {
    await project.install({ host: '1.0.0', dep: '3.0.0' });
    await project.write('node_modules/host/node_modules/dep/mine.js', '');
    await project.write('node_modules/host/node_modules/.cache/a', '');
    await project.write('node_modules/host/node_modules/notes/a', '');
    await project.write('node_modules/host/left.js', '');
    await project.install({ host: '2.0.0', dep: '3.0.0' });
  }, 'node_modules/host');
  expect(npm).toEqual([
    'node_modules/host/node_modules/dep/mine.js',
    'node_modules/host/node_modules/dep/only-in-1.0.0.js',
    'node_modules/host/node_modules/dep/package.json',
    'node_modules/host/only-in-2.0.0.js',
    'node_modules/host/package.json',
  ]);
  expect(rifty).toEqual(npm);
});

it('[fault: quota-perm-fail] a package that cannot be read is not replaced', async () => {
  const project = await riftyProject();
  await project.install(OLD);
  await project.write('node_modules/dep/mine.js', '');
  const read = project.vfs.readFileText.bind(project.vfs);
  const spy = vi.spyOn(project.vfs, 'readFileText').mockImplementation(async (path) => {
    if (path === '/project/node_modules/dep/package.json') throw new Error('EIO');
    return read(path);
  });
  await expect(project.install(OLD)).rejects.toThrow('EIO');
  spy.mockRestore();
  expect(await project.files()).toContain('node_modules/dep/mine.js');
});

it('a bundled package stays with its owner', async () => {
  const { npm, rifty } = await both(async (project) => {
    await project.install({ bundler: '1.0.0', lone: '1.0.0' });
    await project.install({ bundler: '1.0.0' });
  }, 'node_modules/bundler');
  expect(npm).toContain('node_modules/bundler/node_modules/under/package.json');
  expect(rifty).toEqual(npm);
});

it('a link where a package goes is replaced, its target is not touched', async () => {
  const steps =
    (then: Dependencies) =>
    async (project: Project): Promise<void> => {
      await project.install(OLD);
      await project.write('mine/package.json', '{"name":"tool","version":"1.0.0"}');
      await project.write('mine/node_modules/dep/index.js', '');
      await project.remove('node_modules/tool');
      await project.link('mine', 'node_modules/tool');
      await project.install(then);
    };
  for (const then of [OLD, NEW, { dep: '3.0.0' }]) {
    const tree = await both(steps(then));
    expect(tree.npm.includes('node_modules/tool')).toBe(false);
    expect(tree.rifty).toEqual(tree.npm);
    // npm empties `mine/node_modules`.
    const project = await riftyProject();
    await steps(then)(project);
    expect(await project.files('mine')).toEqual([
      'mine/node_modules/dep/index.js',
      'mine/package.json',
    ]);
  }
});

// With another `under` at the top rifty also places its own copy over the bundled one.
it.each(['1.0.0', '2.0.0'])(
  'a new version of the owner brings its bundled copy whole, `under` %s at the top',
  async (under) => {
    const { npm, rifty } = await both(async (project) => {
      await project.install({ bundler: '1.0.0', under });
      await project.write('node_modules/bundler/node_modules/under/mine.js', '');
      await project.install({ bundler: '2.0.0', under });
    }, 'node_modules/bundler');
    expect(npm).toEqual([
      'node_modules/bundler/node_modules/under/of-bundler-2.0.0.js',
      'node_modules/bundler/node_modules/under/package.json',
      'node_modules/bundler/only-in-2.0.0.js',
      'node_modules/bundler/package.json',
    ]);
    const placed = 'node_modules/bundler/node_modules/under/only-in-1.0.0.js';
    expect(rifty.filter((path) => path !== placed)).toEqual(npm);
  },
);

it('a copy that would hide the right one from a package nested deeper goes', async () => {
  const { npm, rifty } = await both(async (project) => {
    await project.install({ app: '1.0.0', mid: '2.0.0', util: '2.0.0' });
    await project.install({ app: '2.0.0', mid: '2.0.0', util: '2.0.0' });
  });
  expect(npm.filter((path) => path.includes('/util/'))).toEqual([
    'node_modules/util/only-in-2.0.0.js',
    'node_modules/util/package.json',
  ]);
  expect(rifty).toEqual(npm);
});

it.each([
  ['a bundled package', { bundler: '1.0.0' }, 'node_modules/bundler/node_modules/under'],
  ['a substituted package', { esbuild: '0.28.0' }, 'node_modules/esbuild'],
])('a link in the place of %s is replaced too', async (_, dependencies, place) => {
  const project = await riftyProject();
  await project.install(dependencies);
  const before = await project.files();
  await project.write('mine/package.json', '{"name":"mine","version":"1.0.0"}');
  await project.remove(place);
  await project.link('mine', place);
  await project.install(dependencies);
  expect(await project.files()).toEqual(before);
  expect(await project.files('mine')).toEqual(['mine/package.json']);
  expect(await project.read('mine/package.json')).toContain('"mine"');
});

it('a linked scope is replaced, its target is not touched (npm installs into the target)', async () => {
  const project = await riftyProject();
  await project.write('mine/kit/package.json', '{"name":"@team/kit","version":"0.0.1"}');
  await project.write('node_modules/.keep', '');
  await project.link('mine', 'node_modules/@team');
  await project.install({ '@team/kit': '1.0.0' });
  expect(await project.files('mine')).toEqual(['mine/kit/package.json']);
  expect(await project.read('mine/kit/package.json')).toContain('0.0.1');
  expect(await project.files('node_modules/@team')).toEqual([
    'node_modules/@team/kit/only-in-1.0.0.js',
    'node_modules/@team/kit/package.json',
  ]);
  // Taking the package out again leaves the link and what is behind it.
  await project.remove('node_modules/@team');
  await project.link('mine', 'node_modules/@team');
  await project.install({ dep: '1.0.0' });
  expect(await project.files('mine')).toEqual(['mine/kit/package.json']);
  expect(await project.files()).toContain('node_modules/@team');
});

it('an alias turned to another package of the same version has only its files', async () => {
  const { npm, rifty } = await both(async (project) => {
    await project.install({ slot: 'npm:dep@1.0.0' });
    await project.write('node_modules/slot/left.js', '');
    await project.install({ slot: 'npm:other@1.0.0' }, 'slot');
    expect(await project.read('node_modules/slot/package.json')).toContain('"other"');
  });
  expect(npm).toEqual(['node_modules/slot/only-in-1.0.0.js', 'node_modules/slot/package.json']);
  expect(rifty).toEqual(npm);
});

it("the user's own top-level entries stay (npm removes them)", async () => {
  const own = [
    'node_modules/@mine/pkg/package.json',
    'node_modules/a-file',
    'node_modules/notes/todo.txt',
    'node_modules/pkg/package.json',
  ];
  const steps = async (project: Project): Promise<void> => {
    await project.install(OLD);
    for (const path of own) await project.write(path, '{"name":"pkg","version":"1.0.0"}');
    await project.write('lib/package.json', '{"name":"lib","version":"1.0.0"}');
    await project.link('lib', 'node_modules/lib');
    await project.install(NEW);
  };
  const { npm, rifty } = await both(steps);
  expect(npm).toEqual(['node_modules/@mine', ...NEW_TREE].sort());
  expect(rifty).toEqual([...own, 'node_modules/lib', ...NEW_TREE].sort());
});

it('the link of a workspace the lock names and package.json does not goes, its target stays', async () => {
  const steps = async (project: Project): Promise<void> => {
    await project.install(OLD);
    const lock = JSON.parse(await project.read('package-lock.json'));
    lock.packages['packages/w'] = { name: 'w', version: '1.0.0' };
    lock.packages['node_modules/w'] = { resolved: 'packages/w', link: true };
    await project.write('package-lock.json', JSON.stringify(lock));
    await project.write('packages/w/package.json', '{"name":"w","version":"1.0.0"}');
    await project.link('packages/w', 'node_modules/w');
    await project.install(NEW);
  };
  const tree = await both(steps);
  expect(tree.npm).toEqual(NEW_TREE);
  expect(tree.rifty).toEqual(tree.npm);
  const targets = await both(steps, 'packages');
  expect(targets.npm).toEqual(['packages/w/package.json']);
  expect(targets.rifty).toEqual(targets.npm);
});

it.each([{}, { packageLock: false as const }])(
  '[fault: torn-state] an install cut short is finished by the next: %j',
  async (options) => {
    const lockOf = (project: Project) => project.read('package-lock.json').catch(() => null);
    // With no lock npm leaves what package.json no longer names, and so does an install that is not cut.
    const isAsked = (path: string) =>
      options.packageLock !== false || !/\/(?:lone|under|\.package-lock\.json)(?:\/|$)/.test(path);
    let cuts = 0;
    for (;;) {
      const project = await riftyProject(options);
      await project.install(OLD);
      const lock = await lockOf(project);
      const { vfs } = project;
      // The n-th change to the disk fails, for every n the install makes.
      let left = cuts;
      const cut = () => {
        if (left-- === 0) throw new Error('cut');
      };
      const spies = (['rm', 'writeFile', 'mkdir'] as const).map((method) => {
        const real = vfs[method].bind(vfs) as (...args: unknown[]) => Promise<void>;
        return vi.spyOn(vfs, method).mockImplementation(async (...args: unknown[]) => {
          if (args[0] !== '/project/package.json') cut();
          return real(...args);
        });
      });
      const failed = await project.install(NEW).then(
        () => false,
        () => true,
      );
      for (const spy of spies) spy.mockRestore();
      if (!failed) break;
      cuts += 1;
      expect(await lockOf(project)).toBe(lock);
      await project.install(NEW);
      expect((await project.files()).filter(isAsked), `cut ${cuts}`).toEqual(NEW_TREE);
    }
    expect(cuts).toBeGreaterThan(10);
  },
);

it('[fault: torn-state] a tarball that does not come leaves the tree as it was', async () => {
  const project = await riftyProject();
  await project.install(OLD);
  const before = await project.files();
  missing = '/tool/-/2.0.0.tgz';
  try {
    await expect(project.install(NEW)).rejects.toThrow();
  } finally {
    missing = '';
  }
  expect(await project.files()).toEqual(before);
});

it('real `npm ci` takes the first lock of a project with optional peers', async () => {
  const project = await riftyProject();
  const dependencies = { peered: '1.0.0', 'meta-only': '1.0.0' };
  await project.install(dependencies);
  const node = await npmProject();
  await node.install(dependencies);
  const metaOf = (lock: string) =>
    Object.keys(dependencies).map(
      (name) => JSON.parse(lock).packages[`node_modules/${name}`].peerDependenciesMeta,
    );
  const lock = await project.read('package-lock.json');
  expect(metaOf(lock)).toEqual(metaOf(await node.read('package-lock.json')));
  const cwd = await mkdtemp(join(scratch, 'ci-'));
  await writeFile(join(cwd, 'package.json'), manifest(dependencies));
  await writeFile(join(cwd, 'package-lock.json'), lock);
  await runNpm(cwd, 'ci');
  expect((await readdir(join(cwd, 'node_modules'))).filter((name) => name[0] !== '.')).toEqual([
    'meta-only',
    'peered',
  ]);
});

it("a package's unusual peerDependenciesMeta is recorded as npm records it", async () => {
  const dependencies = { 'odd-meta': '1.0.0', 'empty-meta': '1.0.0' };
  const locks = [];
  for (const project of [await npmProject(), await riftyProject()]) {
    await project.install(dependencies);
    await project.install(dependencies);
    const { packages } = JSON.parse(await project.read('package-lock.json'));
    locks.push(
      Object.keys(dependencies).map(
        (name) => packages[`node_modules/${name}`].peerDependenciesMeta,
      ),
    );
  }
  expect(locks[0]).toEqual([{ other: null }, undefined]);
  expect(locks[1]).toEqual(locks[0]);
});
