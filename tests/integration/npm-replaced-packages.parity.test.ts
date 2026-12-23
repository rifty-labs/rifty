/**
 * What an install takes away: files of the version before, packages and nested copies the new tree
 * does not have, a link where a package goes. npm 11.21.3 and rifty's npm run the same steps over one
 * local registry; every file below `node_modules` is compared.
 */
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { type Server, createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { RegistryClient, computeIntegrity, install } from '@riftydev/npm-client';
import { MemoryVfs } from '@riftydev/vfs';
import { MemoryBackend } from '@riftydev/vfs/internal';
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
  lone: { '1.0.0': { dependencies: { under: '1.0.0' } } },
  under: { '1.0.0': {} },
  other: { '1.0.0': {} },
  '@team/kit': { '1.0.0': {} },
  bundler: { '1.0.0': { dependencies: { under: '1.0.0' }, bundleDependencies: ['under'] } },
  peered: {
    '1.0.0': {
      peerDependencies: { other: '1.0.0' },
      peerDependenciesMeta: { other: { optional: true } },
    },
  },
  // debug's shape: an optional peer named only here.
  'meta-only': { '1.0.0': { peerDependenciesMeta: { other: { optional: true } } } },
};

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
      for (const bundled of (fields as { bundleDependencies?: string[] }).bundleDependencies ?? [])
        files[`node_modules/${bundled}/package.json`] = JSON.stringify({
          name: bundled,
          version: '1.0.0',
        });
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

async function riftyProject(): Promise<Project & { readonly vfs: MemoryVfs }> {
  const backend = new MemoryBackend();
  const vfs = new MemoryVfs(backend);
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
    read: (path) => vfs.readFileText(`/project/${path}`),
    remove: (path) => vfs.rm(`/project/${path}`, { recursive: true, force: true }),
    link: async (target, path) => backend.symlink(`/project/${target}`, `/project/${path}`),
    async install(dependencies, named) {
      await vfs.writeFile('/project/package.json', manifest(dependencies));
      const registry = new RegistryClient({ baseUrl: origin, maxRetries: 0 });
      const updateNames = named === undefined ? {} : { updateNames: [named] };
      await install({ vfs, cwd: '/project', registry, ...updateNames });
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

it('the link of a workspace the lock names stays', async () => {
  const project = await riftyProject();
  await project.install(OLD);
  const lock = JSON.parse(await project.read('package-lock.json'));
  lock.packages['packages/w'] = { name: 'w', version: '1.0.0' };
  lock.packages['node_modules/w'] = { resolved: 'packages/w', link: true };
  await project.write('package-lock.json', JSON.stringify(lock));
  await project.write('packages/w/package.json', '{"name":"w","version":"1.0.0"}');
  await project.link('packages/w', 'node_modules/w');
  await project.install(NEW);
  expect(await project.files()).toEqual([...NEW_TREE, 'node_modules/w'].sort());
  expect(await project.files('packages')).toEqual(['packages/w/package.json']);
});

it('[fault: partial-failure] an install cut short is finished by the next', async () => {
  let cuts = 0;
  for (;;) {
    const project = await riftyProject();
    await project.install(OLD);
    const lock = await project.read('package-lock.json');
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
    expect(await project.read('package-lock.json')).toBe(lock);
    await project.install(NEW);
    expect(await project.files(), `cut ${cuts}`).toEqual(NEW_TREE);
  }
  expect(cuts).toBeGreaterThan(10);
});

it('[fault: missing-response] a tarball that does not come leaves the tree as it was', async () => {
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
