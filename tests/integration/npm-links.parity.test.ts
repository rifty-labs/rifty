/**
 * `file:` dependencies on a directory: npm 11.21.3's lock byte for byte and all that is on disk after
 * it, links, commands and the user's own files included, over the same registry.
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
import { RegistryClient, computeIntegrity, install } from '@riftydev/npm-client';
import { LinkResolvingFsSync, LinkResolvingVfs, createMemoryFs } from '@riftydev/vfs/internal';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  TAR_TRAILER,
  buildHeader,
  concat,
  gzip,
  padToBlock,
} from '../../packages/npm-client/src/_test-fixtures/tar-builder.ts';
import { extractNpm } from '../browser-unit/fixtures/npm-express/oracle.ts';
import { type NpmBesideRifty, npmBesideRifty } from './fixtures/npm-beside-rifty.ts';

type Files = Readonly<Record<string, string | object>>;

const REGISTRY: Readonly<Record<string, Readonly<Record<string, object>>>> = {
  leaf: { '1.0.0': {}, '2.0.0': { bin: { leaf: 'index.js' } } },
  tool: { '1.0.0': { dependencies: { leaf: '1.0.0' } } },
  kit: {
    '1.0.0': { dependencies: { leaf: '1.0.0' }, optionalDependencies: { opt: '1.0.0' } },
  },
  opt: { '1.0.0': {} },
  a: { '3.0.0': { bin: { a: 'index.js' } } },
  bcrypt: { '5.1.1': {}, '6.0.0': {} },
  bcryptjs: { '2.4.3': {}, '3.0.3': {} },
  bad: { '1.0.0': { scripts: { postinstall: 'exit 7' } } },
  // A command whose file the tarball lacks.
  ghost: { '1.0.0': { bin: { a: 'none.js' } } },
  ghosted: { '1.0.0': { bin: { a: 'none.js' }, scripts: { postinstall: 'exit 0' } } },
  fades: { '1.0.0': { bin: { a: 'index.js' } }, '2.0.0': { bin: { a: 'none.js' } } },
  // npm closes the cycle through two versions of each with a link.
  ca: { '1.0.0': { dependencies: { cb: '1.0.0' } }, '2.0.0': { dependencies: { cb: '2.0.0' } } },
  cb: { '1.0.0': { dependencies: { ca: '2.0.0' } }, '2.0.0': { dependencies: { ca: '1.0.0' } } },
};

let server: Server;
let origin = '';
let scratch = '';
beforeAll(async () => {
  const tarballs = new Map<string, Uint8Array>();
  const packuments = new Map<string, object>();
  for (const [name, published] of Object.entries(REGISTRY)) {
    const versions: Record<string, object> = {};
    for (const [version, fields] of Object.entries(published)) {
      const member = (path: string, text: string) => {
        const body = new TextEncoder().encode(text);
        return concat(buildHeader(`package/${path}`, body.length), padToBlock(body));
      };
      const bytes = await gzip(
        concat(
          member('package.json', JSON.stringify({ name, version, ...fields })),
          member('index.js', `module.exports = '${name}@${version}';\n`),
          TAR_TRAILER,
        ),
      );
      const path = `/${name}/-/${version}.tgz`;
      tarballs.set(path, bytes);
      const dist = { tarball: path, integrity: await computeIntegrity(bytes) };
      versions[version] = { name, version, ...fields, dist };
    }
    packuments.set(`/${name}`, versions);
  }
  server = createServer((request, response) => {
    const path = decodeURIComponent(request.url ?? '/');
    const tarball = tarballs.get(path);
    if (tarball) return response.end(tarball);
    const versions = packuments.get(path);
    if (!versions) return response.writeHead(404).end('{}');
    const latest = Object.keys(versions).at(-1);
    const text = JSON.stringify({ name: path.slice(1), 'dist-tags': { latest }, versions });
    return response.end(text.replaceAll('"tarball":"/', `"tarball":"${origin}/`));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('no registry address');
  origin = `http://127.0.0.1:${address.port}`;
  scratch = await mkdtemp(join(tmpdir(), 'rifty-npm-links-'));
  extractNpm(scratch); // not the host's: the npm in Node 24.16.0 is 11.13.0
  await mkdir(join(scratch, 'bin'));
  await symlink('../package/bin/npm-cli.js', join(scratch, 'bin/npm'));
});
afterAll(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  await rm(scratch, { recursive: true, force: true });
});

const textOf = (content: string | object) =>
  typeof content === 'string' ? content : JSON.stringify(content);

/** Path → `-> target` or the text, of all but npm's own record. */
type Disk = Record<string, string>;
interface Host {
  /** `-> target`: a link. */
  write(path: string, text: string): Promise<void>;
  remove(path: string): Promise<void>;
  /** The error's first line, or null. */
  npm(command: 'install' | 'ci'): Promise<string | null>;
  disk(): Promise<Disk>;
}

async function onNode(): Promise<Host> {
  const root = await mkdtemp(join(scratch, 'npm-'));
  const env = {
    PATH: `${join(scratch, 'bin')}:${process.env.PATH}`,
    HOME: scratch,
    npm_config_registry: origin,
    npm_config_cache: join(scratch, 'cache'),
    npm_config_update_notifier: 'false',
  };
  return {
    async write(path, text) {
      await mkdir(dirname(join(root, path)), { recursive: true });
      if (text.startsWith('-> ')) await symlink(text.slice(3), join(root, path));
      else await writeFile(join(root, path), text);
    },
    remove: (path) => rm(join(root, path), { recursive: true, force: true }),
    npm: (command) =>
      new Promise((resolve) => {
        const args = [command, '--no-audit', '--no-fund', '--ignore-scripts'];
        const options = { cwd: join(root, 'app'), env, timeout: 30_000 };
        execFile('npm', args, options, (error, _, stderr) => resolve(error ? stderr : null));
      }),
    async disk() {
      const found: Disk = {};
      const walk = async (dir: string): Promise<void> => {
        for (const entry of await readdir(join(root, dir), { withFileTypes: true })) {
          const at = join(dir, entry.name);
          if (entry.name === '.package-lock.json') continue;
          if (entry.isSymbolicLink()) found[at] = `-> ${await readlink(join(root, at))}`;
          else if (entry.isDirectory()) await walk(at);
          else found[at] = await readFile(join(root, at), 'utf8');
        }
      };
      await walk('');
      return found;
    },
  };
}

function onRifty(): Host {
  const { vfs: store, fsSync } = createMemoryFs();
  // As the product's: a path goes through links.
  const vfs = new LinkResolvingVfs(store, new LinkResolvingFsSync(fsSync));
  return {
    async write(path, text) {
      await vfs.mkdir(dirname(`/w/${path}`), { recursive: true });
      if (text.startsWith('-> ')) await vfs.symlink(text.slice(3), `/w/${path}`);
      else await vfs.writeFile(`/w/${path}`, text);
    },
    remove: (path) => vfs.rm(`/w/${path}`, { recursive: true, force: true }),
    npm: (command) =>
      install({
        ...{ vfs, cwd: '/w/app', runtimeTier: 'coi', ignoreScripts: true },
        registry: new RegistryClient({ baseUrl: origin, maxRetries: 0 }),
        onSubstitution: () => {},
        ...(command === 'ci' && { frozenLockfile: true }),
      }).then(
        () => null,
        (error: Error) => error.message,
      ),
    async disk() {
      const found: Disk = {};
      const walk = async (dir: string): Promise<void> => {
        for (const entry of await vfs.readdir(`/w/${dir}`)) {
          const at = join(dir, entry.name);
          if (entry.name === '.package-lock.json') continue;
          if (entry.isSymbolicLink) found[at] = `-> ${await vfs.readlink(`/w/${at}`)}`;
          else if (entry.isDirectory) await walk(at);
          else found[at] = await vfs.readFileText(`/w/${at}`);
        }
      };
      await walk('');
      return found;
    },
  };
}

const app = (fields: object) => ({
  'app/package.json': { name: 'app', version: '1.0.0', ...fields },
});
const A = {
  'app/libs/a/package.json': {
    name: 'a',
    version: '1.0.0',
    bin: { a: 'cli.js' },
    dependencies: { leaf: '1.0.0' },
  },
  'app/libs/a/cli.js': '#!/usr/bin/env node\nconsole.log(1);\n',
};

/** After each step `install` twice, then `ci`; all leave what npm leaves. A null takes the path away. */
type Step = Readonly<Record<string, string | object | null>>;
async function expectSameAsNpm(steps: readonly Step[]): Promise<void> {
  const [theirs, ours] = [await onNode(), onRifty()];
  for (const files of steps) {
    for (const host of [theirs, ours])
      for (const [path, content] of Object.entries(files))
        await (content === null ? host.remove(path) : host.write(path, textOf(content)));
    for (const command of ['install', 'install', 'ci'] as const) {
      expect(await theirs.npm(command)).toBeNull();
      expect(await ours.npm(command), command).toBeNull();
      expect(await ours.disk(), command).toEqual(await theirs.disk());
    }
  }
}

const ROW = { timeout: 60_000 };
describe('a directory as a dependency', () => {
  it.each<[string, readonly Step[]]>([
    ['with a dependency and a command', [{ ...A, ...app({ dependencies: { a: 'file:libs/a' } }) }]],
    ['`./libs/a`', [{ ...A, ...app({ dependencies: { a: './libs/a' } }) }]],
    [
      'whose dependency is another version than the project has',
      [{ ...A, ...app({ dependencies: { a: 'file:libs/a', leaf: '2.0.0' } }) }],
    ],
    [
      'for development, optional',
      [
        {
          ...A,
          'app/libs/b/package.json': { name: 'b', version: '1.0.0' },
          ...app({
            devDependencies: { a: 'file:libs/a' },
            optionalDependencies: { b: 'file:libs/b' },
          }),
        },
      ],
    ],
    [
      'scoped, and its own devDependencies',
      [
        {
          'app/libs/s/package.json': {
            name: '@s/a',
            version: '1.0.0',
            devDependencies: { tool: '1.0.0' },
          },
          ...app({ dependencies: { '@s/a': 'file:libs/s' } }),
        },
      ],
    ],
    [
      'one of another, under another name',
      [
        {
          ...A,
          'app/libs/b/package.json': {
            name: 'b',
            version: '1.0.0',
            dependencies: { a: 'file:../a' },
          },
          ...app({ dependencies: { other: 'file:libs/b' } }),
        },
      ],
    ],
    [
      'beside the project',
      [
        {
          'lib/package.json': { name: 'lib', version: '1.0.0', dependencies: { leaf: '1.0.0' } },
          'lib/index.js': '',
          ...app({ dependencies: { lib: 'file:../lib', leaf: '2.0.0' } }),
        },
      ],
    ],
    [
      'beside the project, with packages of its own',
      [
        {
          'lib/package.json': { name: 'lib', version: '1.0.0', dependencies: { leaf: '1.0.0' } },
          'lib/node_modules/leaf/package.json': { name: 'leaf', version: '1.0.0' },
          'lib/node_modules/leaf/own.txt': 'own',
          ...app({ dependencies: { lib: 'file:../lib' } }),
        },
        app({ dependencies: { lib: 'file:../lib', leaf: '2.0.0' } }),
        app({ dependencies: { leaf: '2.0.0' } }),
      ],
    ],
    [
      'the user has a link on the way to',
      [
        {
          'real/a/package.json': A['app/libs/a/package.json'],
          'real/a/cli.js': A['app/libs/a/cli.js'],
          'app/libs': '-> ../real',
          ...app({ dependencies: { a: 'file:libs/a', leaf: '2.0.0' } }),
        },
      ],
    ],
    [
      'below the `node_modules` of another directory',
      [
        {
          'app/vendor/node_modules/a/package.json': A['app/libs/a/package.json'],
          'app/vendor/node_modules/a/cli.js': A['app/libs/a/cli.js'],
          ...app({ dependencies: { a: 'file:vendor/node_modules/a' } }),
        },
        app({}),
      ],
    ],
    [
      'the project has a link for its `node_modules`',
      [
        {
          ...A,
          'app/shared/kept.txt': 'x',
          'app/node_modules': '-> shared',
          ...app({ dependencies: { a: 'file:libs/a', leaf: '2.0.0' } }),
        },
      ],
    ],
    [
      'the one around the project',
      [
        {
          'package.json': { name: 'lib', version: '1.0.0', dependencies: { leaf: '1.0.0' } },
          'index.js': '',
          ...app({ dependencies: { lib: 'file:..' } }),
        },
      ],
    ],
    [
      'of another installer, a store in `node_modules`',
      [
        {
          'app/node_modules/.pnpm/a@3.0.0/node_modules/a/package.json': {
            name: 'a',
            version: '3.0.0',
          },
          'app/node_modules/.pnpm/a@3.0.0/node_modules/a/index.js': 'edited',
          'app/node_modules/a': '-> .pnpm/a@3.0.0/node_modules/a',
          ...app({ dependencies: { a: '3.0.0' } }),
        },
      ],
    ],
    [
      'an edited package below it, without a record',
      [
        { ...A, ...app({ dependencies: { a: 'file:libs/a', leaf: '2.0.0' } }) },
        {
          'app/libs/a/node_modules/leaf/index.js': 'edited',
          'app/node_modules/.package-lock.json': null,
        },
      ],
    ],
    [
      'no longer asked for, its packages its own',
      [
        { ...A, ...app({ dependencies: { a: 'file:libs/a', leaf: '2.0.0' } }) },
        { 'app/node_modules': null, ...app({ dependencies: { leaf: '2.0.0' } }) },
      ],
    ],
    [
      'no longer asked for, its link still there',
      [
        { ...A, ...app({ dependencies: { a: 'file:libs/a', leaf: '2.0.0' } }) },
        app({ dependencies: { leaf: '2.0.0' } }),
      ],
    ],
    [
      'in place of a package, and back, and gone',
      [
        { ...A, ...app({ dependencies: { a: '3.0.0' } }) },
        app({ dependencies: { a: 'file:libs/a' } }),
        app({ dependencies: { a: '3.0.0' } }),
        app({ dependencies: { a: 'file:libs/a', tool: '1.0.0' } }),
        app({ dependencies: { tool: '1.0.0' } }),
      ],
    ],
    [
      'whose package.json has changed since',
      [
        { ...A, ...app({ dependencies: { a: 'file:libs/a' } }) },
        {
          'app/libs/a/package.json': {
            name: 'a',
            version: '1.1.0',
            dependencies: { leaf: '2.0.0' },
          },
        },
      ],
    ],
  ])('%s', ROW, (_, steps) => expectSameAsNpm(steps));

  it("a package rifty patches keeps the user's edit below the directory too", ROW, async () => {
    const host = onRifty();
    const own = 'app/libs/a/node_modules/bcrypt';
    const project = {
      'app/libs/a/package.json': { name: 'a', version: '1.0.0', dependencies: { bcrypt: '6.0.0' } },
      ...app({ dependencies: { a: 'file:libs/a', bcrypt: '5.1.1' } }),
    };
    for (const [path, content] of Object.entries(project)) await host.write(path, textOf(content));
    expect(await host.npm('install')).toBeNull();
    const edited = '{"name":"bcrypt","version":"6.0.0","mine":true}';
    await host.write(`${own}/package.json`, edited);
    await host.remove(`${own}/index.js`);
    expect(await host.npm('install')).toBeNull();
    const disk = await host.disk();
    expect(disk[`${own}/package.json`]).toBe(edited);
    expect(disk[`${own}/index.js`]).toBeDefined();
  });

  it('past a link below the directory nothing is written: refused by the path', ROW, async () => {
    const host = onRifty();
    const project = {
      ...A,
      'app/libs/a/node_modules/.pnpm/leaf/index.js': 'theirs',
      'app/libs/a/node_modules/leaf': '-> .pnpm/leaf',
      ...app({ dependencies: { a: 'file:libs/a', leaf: '2.0.0' } }),
    };
    for (const [path, content] of Object.entries(project)) await host.write(path, textOf(content));
    const before = await host.disk();
    expect(await host.npm('install')).toContain('libs/a/node_modules/leaf is a link');
    expect(await host.disk()).toEqual(before);
  });

  it('a cycle through two versions is closed with a link', ROW, () =>
    expectSameAsNpm([app({ dependencies: { ca: '1.0.0' } })]),
  );
});

const member = (dir: string, name: string, fields: object = {}) => ({
  [`app/${dir}/package.json`]: { name, version: '1.0.0', ...fields },
  [`app/${dir}/index.js`]: '',
});
describe('the members of `workspaces`', () => {
  it.each<[string, readonly Step[]]>([
    [
      'who need each other and packages of two versions',
      [
        {
          ...app({ workspaces: ['packages/*'], devDependencies: { tool: '1.0.0' } }),
          ...member('packages/a', '@s/a', { dependencies: { b: '^1.0.0', leaf: '1.0.0' } }),
          ...member('packages/b', 'b', { bin: 'index.js', dependencies: { leaf: '2.0.0' } }),
        },
        member('packages/c', 'c', { dependencies: { '@s/a': '*', leaf: '2.0.0' } }),
        { 'app/packages/a': null, ...member('packages/c', 'c', { dependencies: { b: '*' } }) },
      ],
    ],
    [
      'by an object, a deep pattern and one that takes away',
      [
        {
          ...app({ workspaces: { packages: ['./apps/**', 'packages/*/', '!packages/no'] } }),
          ...member('apps/deep/web', 'web', { dependencies: { leaf: '1.0.0', a: '1.0.0' } }),
          ...member('packages/a', 'a', { devDependencies: { leaf: '2.0.0' } }),
          ...member('packages/no', 'no', { dependencies: { none: '1.0.0' } }),
          'app/apps/deep/web/node_modules/x/package.json': { name: 'x', version: '1.0.0' },
          'app/packages/empty/note.txt': 'no package here',
        },
      ],
    ],
    [
      "the user's files in their `node_modules`: `ci` takes them",
      [
        {
          ...app({ workspaces: ['packages/*'], dependencies: { leaf: '2.0.0' } }),
          ...member('packages/a', 'a', { dependencies: { leaf: '1.0.0' } }),
          ...member('packages/b', 'b'),
          'app/packages/a/node_modules/.cache/x': 'x',
          'app/packages/a/node_modules/.vite/deps/x.js': 'x',
          'app/packages/b/node_modules/.vite/deps/x.js': 'x',
        },
      ],
    ],
    [
      'a dependency too, and one of another version from the registry',
      [
        {
          ...app({ workspaces: ['packages/*'], dependencies: { a: '*' } }),
          ...member('packages/a', 'a', { dependencies: { tool: '1.0.0', leaf: '1.0.0' } }),
          'app/packages/a/node_modules/.cache/x': 'x',
          ...member('packages/leaf', 'leaf', { version: '3.0.0' }),
        },
      ],
    ],
    [
      'a link of the user leads to one',
      [
        {
          ...app({ workspaces: ['packages/*'] }),
          'real/a/package.json': { name: 'a', version: '1.0.0', dependencies: { leaf: '1.0.0' } },
          'real/a/node_modules/.cache/x': 'x',
          'app/packages/a': '-> ../../real/a',
          ...member('packages/b', 'b', { dependencies: { a: '*' } }),
        },
      ],
    ],
    [
      'no more: the project is one package again',
      [
        {
          ...app({ workspaces: ['packages/*'] }),
          ...member('packages/a', 'a', { dependencies: { leaf: '1.0.0' } }),
        },
        app({ dependencies: { leaf: '2.0.0' } }),
      ],
    ],
  ])('%s', ROW, (_, steps) => expectSameAsNpm(steps));

  it("`ci` takes a link of the user's from a member's `node_modules`", ROW, async () => {
    const files = {
      ...app({ workspaces: ['packages/*'], dependencies: { leaf: '2.0.0' } }),
      ...member('packages/a', 'a', { dependencies: { leaf: '1.0.0' } }),
      'app/own/index.js': 'mine',
    };
    const disks: Disk[] = [];
    for (const host of [await onNode(), onRifty()]) {
      for (const [path, content] of Object.entries(files)) await host.write(path, textOf(content));
      expect(await host.npm('install')).toBeNull();
      await host.remove('app/packages/a/node_modules/leaf');
      await host.write('app/packages/a/node_modules/leaf', '-> ../../../own');
      expect(await host.npm('ci')).toBeNull();
      disks.push(await host.disk());
    }
    expect(disks[1]).toEqual(disks[0]);
    expect(disks[1]).toHaveProperty(['app/own/index.js'], 'mine');
  });

  it('a `node_modules` that is a link stops `ci` before anything is written', ROW, async () => {
    const host = onRifty();
    const files = {
      ...app({ workspaces: ['apps/*'] }),
      ...member('apps/web', 'web', { dependencies: { leaf: '1.0.0' } }),
    };
    for (const [path, content] of Object.entries(files)) await host.write(path, textOf(content));
    expect(await host.npm('install')).toBeNull();
    await host.write('app/own/index.js', 'mine');
    await host.write('app/apps/web/node_modules', '-> ../../own');
    const before = await host.disk();
    expect(await host.npm('ci')).toContain('take apps/web/node_modules away and install again');
    expect(await host.disk()).toEqual(before);
  });

  it('no registry is asked for their names', ROW, async () => {
    const { vfs } = createMemoryFs();
    const asked: string[] = [];
    const files = {
      ...app({ workspaces: ['packages/*'], dependencies: { mine: '*' } }),
      ...member('packages/a', 'mine', { dependencies: { leaf: '1.0.0' } }),
    };
    for (const [path, content] of Object.entries(files)) {
      await vfs.mkdir(dirname(`/${path}`), { recursive: true });
      await vfs.writeFile(`/${path}`, textOf(content));
    }
    const { fetch } = globalThis;
    const registry = new RegistryClient({
      baseUrl: origin,
      maxRetries: 0,
      fetch: (url, init) => {
        asked.push(new URL(String(url)).pathname);
        return fetch(url, init);
      },
    });
    await install({ vfs, cwd: '/app', runtimeTier: 'coi', ignoreScripts: true, registry });
    expect(asked).toEqual(['/leaf', '/leaf/-/1.0.0.tgz']);
  });

  it('are not told to Eddy: it sees no directory', ROW, async () => {
    const { vfs } = createMemoryFs();
    const asked: string[] = [];
    const { fetch } = globalThis;
    const files = {
      ...app({ workspaces: ['packages/*'], dependencies: { a: '*' } }),
      ...member('packages/a', 'a', { dependencies: { leaf: '1.0.0' } }),
    };
    for (const [path, content] of Object.entries(files)) {
      await vfs.mkdir(dirname(`/${path}`), { recursive: true });
      await vfs.writeFile(`/${path}`, textOf(content));
    }
    vi.stubGlobal('fetch', async (url: RequestInfo | URL) => {
      asked.push(String(url));
      return new Response(null, { status: 503 });
    });
    try {
      await install({
        ...{ vfs, cwd: '/app', runtimeTier: 'coi', ignoreScripts: true, onWarning: () => {} },
        registry: new RegistryClient({ baseUrl: origin, maxRetries: 0, fetch }),
        resolverUrl: 'https://eddy.invalid/resolve',
      });
    } finally {
      vi.unstubAllGlobals();
    }
    expect(asked).toEqual([]);
    expect(await vfs.exists('/app/node_modules/leaf/package.json')).toBe(true);
  });

  it("two of one name are refused in npm's words", ROW, async () => {
    for (const host of [await onNode(), onRifty()]) {
      const files = {
        ...app({ workspaces: ['packages/*'] }),
        ...member('packages/a', 'a'),
        ...member('packages/b', 'a'),
      };
      for (const [path, content] of Object.entries(files)) await host.write(path, textOf(content));
      expect(await host.npm('install')).toContain(
        'must not have multiple workspaces with the same name',
      );
      expect(await host.disk()).not.toHaveProperty('app/package-lock.json');
    }
  });
});

// npm reads a lock along its edges, and goes through no link: what is missing beyond one stays so.
describe('a lock that lacks what a package below a link needs', () => {
  const directory = { version: '1.0.0', dependencies: { kit: '1.0.0' } };
  it.each(
    (['ci', 'install'] as const).flatMap((command) =>
      ['leaf', 'opt'].flatMap((lacks) =>
        [
          ['a directory', { dependencies: { a: 'file:libs/a' } }] as const,
          ['a member', { workspaces: ['libs/*'] }] as const,
        ].map(([of, fields]) => [command, lacks, of, fields] as const),
      ),
    ),
  )('%s without %s, of %s', ROW, async (command, lacks, _, fields) => {
    const files = { ...app(fields), ...member('libs/a', 'a', directory) };
    const [theirs, ours] = [await onNode(), onRifty()];
    for (const host of [theirs, ours])
      for (const [path, content] of Object.entries(files)) await host.write(path, textOf(content));
    expect(await theirs.npm('install')).toBeNull();
    const lock = JSON.parse((await theirs.disk())['app/package-lock.json']!);
    delete lock.packages[`node_modules/${lacks}`];
    await theirs.remove('app/node_modules');
    for (const host of [theirs, ours]) {
      await host.write('app/package-lock.json', JSON.stringify(lock, null, 2));
      expect(await host.npm(command)).toBeNull();
    }
    expect(await ours.disk()).toEqual(await theirs.disk());
    expect(await ours.disk()).not.toHaveProperty(`app/node_modules/${lacks}/package.json`);
  });
});

describe('the npm command', () => {
  let both: NpmBesideRifty;
  beforeAll(async () => {
    both = await npmBesideRifty(REGISTRY);
  });
  afterAll(() => both.close());

  const step = (event: string) => `echo ${event} >> ran`;
  const scripts = Object.fromEntries(
    ['preinstall', 'install', 'postinstall', 'prepare'].map((event) => [event, step(event)]),
  );
  const files = (own: object, a: object = {}) => ({
    'package.json': JSON.stringify({ name: 'app', version: '1.0.0', ...own }),
    'libs/a/package.json': JSON.stringify({ ...A['app/libs/a/package.json'], ...a }),
    'libs/a/cli.js': A['app/libs/a/cli.js'],
  });
  const linked = { dependencies: { a: 'file:libs/a' } };
  const monorepo = (own: object) => ({
    'package.json': JSON.stringify({
      ...{ name: 'app', version: '1.0.0', workspaces: ['packages/*'] },
      ...own,
    }),
  });
  const workspace = (name: string, own: object) => ({
    [`packages/${name}/package.json`]: JSON.stringify({ name, version: '1.0.0', ...own }),
    [`packages/${name}/cli.js`]: A['app/libs/a/cli.js'],
  });

  it.each<[string, Readonly<Record<string, string>>, readonly string[]]>([
    ['a typed directory', files({}), ['npm install ./libs/a', 'npm install', 'npm uninstall a']],
    [
      'typed below the project, for development, under another name',
      files({ devDependencies: { tool: '1.0.0' } }),
      ['(cd libs && npm install -D ./a)', 'npm install other@file:libs/a'],
    ],
    ['the project itself', files(linked), ['npm install .']],
    [
      'the scripts of the directory, each time',
      files(linked, { scripts }),
      ['npm install', 'npm install', 'npm ci', 'npm install --ignore-scripts'],
    ],
    [
      'its `prepare` alone',
      files(linked, { scripts: { prepare: step('prepare') } }),
      ['npm install', 'npm install', 'npm ci'],
    ],
    [
      'a script that fails',
      files(
        { dependencies: { tool: '1.0.0', a: 'file:libs/a' } },
        { scripts: { prepare: 'exit 3' } },
      ),
      ['npm install'],
    ],
    [
      'two names of one directory',
      files({ dependencies: { a: 'file:libs/a', b: 'file:libs/a' } }, { scripts }),
      ['npm install', 'npm ci'],
    ],
    [
      'an optional one whose script fails',
      files({ optionalDependencies: { a: 'file:libs/a' } }, { scripts: { prepare: 'exit 3' } }),
      ['npm install', 'npm ci'],
    ],
    [
      'what its scripts are told',
      files(
        { devDependencies: { a: 'file:libs/a' } },
        {
          scripts: {
            prepare:
              'echo "$npm_package_dev|$npm_package_optional|$npm_package_resolved|$npm_package_integrity" > ran',
          },
        },
      ),
      ['npm install'],
    ],
    [
      'a command a package has too',
      files(
        { dependencies: { a: 'file:libs/a', leaf: '2.0.0' } },
        {
          bin: { a: 'cli.js', leaf: 'cli.js' },
          dependencies: {},
          scripts: { preinstall: 'ls ../../node_modules/.bin > seen' },
        },
      ),
      // npm's next `npm install` gives it to the directory, `npm ci` back.
      ['npm install', 'npm ci'],
    ],
    [
      'a command with a Windows line end, and a script that fails',
      {
        ...files(linked, { scripts: { prepare: 'exit 3' } }),
        'libs/a/cli.js': '#!/usr/bin/env node\r\nconsole.log(1);\n',
      },
      ['npm install'],
    ],
    [
      'a command whose file is not there, over a file of the user',
      { ...files(linked, { bin: { a: 'none.js' } }), 'node_modules/.bin/a': 'mine' },
      ['npm install'],
    ],
    [
      'a command whose file is not there, over a file of the user, and a script ran',
      {
        ...files(linked, { bin: { a: 'none.js' }, scripts: { prepare: step('prepare') } }),
        'node_modules/.bin/a': 'mine',
      },
      ['npm install', 'npm install', 'cat node_modules/.bin/a > seen'],
    ],
    [
      'a command over a file of the user, and a script ran',
      {
        ...files(linked, { scripts: { prepare: step('prepare') } }),
        'node_modules/.bin/a': 'mine',
      },
      ['npm install', 'npm install', 'cat node_modules/.bin/a > seen'],
    ],
    [
      'a command over a file of the user',
      { ...files(linked), 'node_modules/.bin/a': 'mine' },
      ['npm install', 'npm install', 'cat node_modules/.bin/a > seen'],
    ],
    [
      'a command its `prepare` makes, over a file of the user',
      {
        ...files(linked, { bin: { a: 'built.js' }, scripts: { prepare: 'cp cli.js built.js' } }),
        'node_modules/.bin/a': 'mine',
      },
      ['npm install', 'npm install', 'cat node_modules/.bin/a > seen'],
    ],
    ...['', ', and a script ran'].flatMap((ran): [string, Record<string, string>, string[]][] => {
      const a = ran ? { scripts: { prepare: step('prepare') } } : {};
      const seen = 'cat node_modules/.bin/a > seen';
      return [
        [
          `a command over a directory of the user${ran}`,
          { ...files(linked, a), 'node_modules/.bin/a/x': 'mine' },
          ['npm install', 'npm install', seen],
        ],
        [
          `a command whose file has gone since${ran}`,
          files(linked, a),
          ['npm install', 'rm libs/a/cli.js && npm install', 'ls node_modules/.bin > seen'],
        ],
        [
          `a command of a package that lacks its file, over a file of the user${ran}`,
          {
            'package.json': JSON.stringify({
              ...{ name: 'app', version: '1.0.0' },
              dependencies: { [ran ? 'ghosted' : 'ghost']: '1.0.0' },
            }),
            'node_modules/.bin/a': 'mine',
          },
          // The next one, where scripts ran: `program-install-small-gaps`.
          ran ? ['npm install', seen] : ['npm install', 'npm install', seen],
        ],
      ];
    }),
    [
      'a command whose file the next version of the package lacks',
      { 'package.json': JSON.stringify({ name: 'app', version: '1.0.0' }) },
      ['npm install fades@1.0.0', 'npm install fades@2.0.0', 'ls node_modules/.bin > seen'],
    ],
    [
      'the command of a package below it, gone with it',
      files(
        { dependencies: { a: 'file:libs/a', leaf: '1.0.0' } },
        { dependencies: { leaf: '2.0.0' } },
      ),
      ['npm install', 'npm uninstall a'],
    ],
    [
      'a cycle closed with a link, scripts on',
      files({ dependencies: { ca: '1.0.0' } }),
      ['npm install', 'npm ci'],
    ],
    [
      'a package in its place, beside one whose script fails',
      {
        'package.json': JSON.stringify({
          ...{ name: 'app', version: '1.0.0' },
          dependencies: { tool: 'file:libs/tool', leaf: '2.0.0' },
        }),
        'libs/tool/package.json': JSON.stringify({ name: 'tool', version: '1.5.0' }),
      },
      ['npm install', 'npm install tool@1.0.0 bad'],
    ],
    [
      'a monorepo: its members, their commands and scripts, a package more and less',
      {
        ...monorepo({ scripts: { postinstall: step('root') } }),
        ...workspace('web', { dependencies: { a: '*', leaf: '1.0.0' }, scripts }),
        ...workspace('a', { bin: 'cli.js', scripts: { prepare: step('prepare') } }),
      },
      ['npm install', 'npm install', 'npm ci', 'npm install tool@1.0.0', 'npm uninstall tool'],
    ],
    [
      'a monorepo: its members as dependencies, by name',
      {
        ...monorepo({ devDependencies: { leaf: '1.0.0' } }),
        ...workspace('a', {}),
        ...workspace('b', { name: '@s/b', version: '2.1.0' }),
        ...workspace('c', { version: undefined }),
      },
      [
        'npm install a',
        'npm install -D @s/b@^2.0.0 tool',
        'npm install c',
        'npm install a',
        'npm ci',
      ],
    ],
    [
      'a monorepo whose member fails to prepare',
      {
        ...monorepo({ dependencies: { tool: '1.0.0' } }),
        ...workspace('a', { scripts: { prepare: 'exit 3' } }),
      },
      ['npm install', 'npm install --ignore-scripts'],
    ],
    [
      'a monorepo with a member of nobody, and no scripts',
      { ...monorepo({}), ...workspace('a', { devDependencies: { none: '1.0.0' } }) },
      ['npm install', 'npm ci'],
    ],
    [
      'a monorepo that says `workspaces` wrong',
      { ...monorepo({ workspaces: 'packages/*' }), ...workspace('a', {}) },
      ['npm install'],
    ],
    [
      "the user's files in its `node_modules`",
      {
        ...files({ dependencies: { a: 'file:libs/a', leaf: '2.0.0' } }),
        'libs/a/node_modules/.cache/x': 'x',
        'libs/a/node_modules/file.txt': 'x',
        'libs/a/node_modules/mine/note.txt': 'x',
      },
      ['npm install', 'npm ci'],
    ],
  ])('%s', ROW, async (_, project, lines) => {
    const theirs = await both.npmProject();
    await theirs.write(project);
    const tiers = await Promise.all(
      (['coi', 'no-coi'] as const).map((tier) => both.riftyProject(tier)),
    );
    for (const ours of tiers) await ours.write(project);
    for (const line of lines) {
      const { code, own, installed, commands } = await theirs.run(line);
      for (const ours of tiers)
        expect(await ours.run(line), line).toMatchObject({ code, own, installed, commands });
    }
  });

  it(
    'a script that fails at `ci` leaves the packages below the directory as they were',
    ROW,
    async () => {
      const project = files(
        { dependencies: { a: 'file:libs/a', leaf: '2.0.0' } },
        { scripts: { prepare: 'test ! -e broken' } },
      );
      for (const host of [await both.npmProject(), await both.riftyProject('coi')]) {
        await host.write(project);
        expect((await host.run('npm install')).code).toBe(0);
        await host.write({ 'libs/a/broken': '' });
        const { code, own } = await host.run('npm ci');
        expect(code).toBe(1);
        expect(own['libs/a/node_modules/leaf/package.json']).toContain('1.0.0');
      }
    },
  );
});
