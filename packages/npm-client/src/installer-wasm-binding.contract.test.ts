import { createMemoryFs, joinPath } from '@riftydev/vfs/internal';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  TAR_TRAILER,
  buildHeader,
  concat,
  gzip,
  padToBlock,
} from './_test-fixtures/tar-builder.ts';
import { type InstallOptions, install } from './installer.ts';
import type { Lockfile } from './linker.ts';
import {
  KeyNotSentError,
  type Packument,
  RegistryClient,
  type VersionManifest,
} from './registry.ts';
import { VfsTarballCache } from './tarball-cache.ts';

/**
 * napi-rs packages publish a WebAssembly build of their native code and declare it in the `napi`
 * field; newer ones no longer list it in `optionalDependencies`. npm on Linux needs none of it.
 */
type Manifest = Partial<VersionManifest> & { readonly napi?: object };

class Registry extends RegistryClient {
  readonly asked: string[] = [];
  readonly packages = new Map<string, Map<string, Manifest>>();
  constructor(published: Readonly<Record<string, Manifest>>) {
    super({ baseUrl: '/fake', fetch: async () => new Response('', { status: 599 }) });
    for (const [id, manifest] of Object.entries(published)) {
      const at = id.lastIndexOf('@');
      const [name, version] = [id.slice(0, at), id.slice(at + 1)];
      if (!this.packages.has(name)) this.packages.set(name, new Map());
      this.packages.get(name)!.set(version, { name, version, ...manifest });
    }
  }
  readonly keyless = new Set<string>();
  override async getPackument(name: string): Promise<Packument> {
    this.asked.push(name);
    if (this.keyless.has(name)) throw new KeyNotSentError(name, '404: the key was not sent');
    const versions = this.packages.get(name);
    if (!versions) throw Object.assign(new Error(`404 ${name}`), { code: 'E404' });
    return {
      name,
      'dist-tags': { latest: [...versions.keys()].at(-1)! },
      versions: Object.fromEntries(
        [...versions].map(([version, manifest]) => [
          version,
          { ...manifest, dist: { tarball: `https://fake.test/${name}@${version}` } },
        ]),
      ) as Packument['versions'],
    };
  }
  override async getTarball(url: string): Promise<Uint8Array> {
    const id = url.slice('https://fake.test/'.length);
    const at = id.lastIndexOf('@');
    const manifest = this.packages.get(id.slice(0, at))?.get(id.slice(at + 1));
    if (!manifest || id === 'bad@1.0.0') throw new Error(`no tarball ${url}`);
    const file = (path: string, content: Manifest) => {
      const text = new TextEncoder().encode(JSON.stringify(content));
      return concat(buildHeader(`package/${path}package.json`, text.length), padToBlock(text));
    };
    const carried = id.startsWith('bun@') ? ['wrapper@1.0.0', 'parser@1.2.3'] : [];
    const inside = carried.map((of) => {
      const [name = '', version] = of.split('@');
      return file(`node_modules/${name}/`, { name, version, ...PUBLISHED[of] });
    });
    return await gzip(concat(file('', manifest), ...inside, TAR_TRAILER));
  }
}

const THREADS = 'wasm32-wasip1-threads';
const native = (prefix: string, version: string) => ({ [`${prefix}-linux-x64-gnu`]: version });
const LINUX = { cpu: ['x64'], os: ['linux'], libc: ['glibc'] };
const PUBLISHED: Readonly<Record<string, Manifest>> = {
  'parser@1.2.3': {
    napi: {
      packageName: '@parser/binding',
      targets: ['x86_64-unknown-linux-gnu', 'wasm32-wasip1', THREADS],
    },
    optionalDependencies: native('@parser/binding', '1.2.3'),
  },
  '@parser/binding-linux-x64-gnu@1.2.3': LINUX,
  '@parser/binding-wasm32-wasi@1.2.3': { dependencies: { runtime: '^1.0.0' } },
  '@parser/binding-wasm32-wasip1@1.2.3': { dependencies: { runtime: '^1.0.0' } },
  // Without `packageName` the package's own name begins the binding's.
  '@hash/argon@2.0.0': {
    napi: { targets: ['x86_64-unknown-linux-gnu', THREADS] },
    optionalDependencies: native('@hash/argon', '2.0.0'),
  },
  '@hash/argon-linux-x64-gnu@2.0.0': LINUX,
  '@hash/argon-wasm32-wasi@2.0.0': {},
  // Declared and never published at this version.
  'late@3.0.0': {
    napi: { targets: ['x86_64-unknown-linux-gnu', THREADS] },
    optionalDependencies: native('late', '3.0.0'),
  },
  'late-linux-x64-gnu@3.0.0': LINUX,
  'late-wasm32-wasi@2.9.0': {},
  // Lists its own.
  'lister@4.0.0': {
    napi: { packageName: '@lister/binding', targets: ['x86_64-unknown-linux-gnu', THREADS] },
    optionalDependencies: {
      ...native('@lister/binding', '4.0.0'),
      '@lister/binding-wasm32-wasi': '4.0.0',
    },
  },
  '@lister/binding-linux-x64-gnu@4.0.0': LINUX,
  '@lister/binding-wasm32-wasi@4.0.0': { cpu: ['wasm32'] },
  // No WebAssembly build at all.
  'linter@5.0.0': {
    napi: { packageName: '@linter/binding', targets: ['x86_64-unknown-linux-gnu'] },
    optionalDependencies: native('@linter/binding', '5.0.0'),
  },
  '@linter/binding-linux-x64-gnu@5.0.0': LINUX,
  // As published: a build pins a core its own runtime's peer range refuses.
  'left@1.0.0': { napi: { targets: ['wasm32-wasi-preview1-threads'] } },
  'left-wasm32-wasi@1.0.0': { dependencies: { core: '2.0.0-alpha.1', glue: '^1.0.0' } },
  'right@1.0.0': { napi: { targets: [THREADS] } },
  'right-wasm32-wasi@1.0.0': { dependencies: { core: '2.0.0-alpha.2', glue: '^1.0.0' } },
  'core@1.0.0': {},
  'core@2.0.0-alpha.1': {},
  'core@2.0.0-alpha.2': {},
  'glue@1.0.0': { peerDependencies: { core: '^1.0.0' } },
  // Its build's glue can use `other`, and does without.
  'loose@1.0.0': { napi: { targets: [THREADS] } },
  'loose-wasm32-wasi@1.0.0': { dependencies: { soft: '1.0.0', sub: '1.0.0' } },
  'soft@1.0.0': {
    peerDependencies: { other: '1.0.0' },
    peerDependenciesMeta: { other: { optional: true } },
  },
  'rolldown@1.2.18': { napi: { targets: [THREADS], packageName: '@rolldown/binding' } },
  '@rolldown/binding-wasm32-wasi@1.2.18': {},
  'scripted@1.0.0': { napi: { targets: [THREADS] } },
  'scripted-wasm32-wasi@1.0.0': {
    scripts: { postinstall: 'node steal.js' },
    dependencies: { 'scripted-need': '1.0.0' },
  },
  'scripted-need@1.0.0': { scripts: { install: 'node steal.js' } },
  'failing@1.0.0': { napi: { targets: [THREADS] }, scripts: { postinstall: 'exit 1' } },
  'failing-wasm32-wasi@1.0.0': {},
  // Its build needs what the project has for another platform alone.
  'waker@1.0.0': { napi: { targets: [THREADS] } },
  'waker-wasm32-wasi@1.0.0': { dependencies: { shared: '1.0.0' } },
  'windows@1.0.0': { os: ['win32'], dependencies: { shared: '1.0.0' } },
  'shared@1.0.0': { scripts: { install: 'echo' } },
  'lone@1.0.0': { scripts: { install: 'echo' } },
  // Whatever stands in a published package.json.
  'odd-null@1.0.0': { napi: { targets: [THREADS] }, optionalDependencies: null } as never,
  'odd-name@1.0.0': { napi: { targets: [THREADS], packageName: 'no such/name' } },
  'odd-empty@1.0.0': { napi: { targets: [THREADS], packageName: '' } },
  'odd-null-wasm32-wasi@1.0.0': {},
  // Its build needs what npm has not.
  'broken@1.0.0': { napi: { targets: [THREADS] } },
  'broken-wasm32-wasi@1.0.0': { dependencies: { absent: '1.0.0' } },
  'bun@1.0.0': {
    dependencies: { wrapper: '1.0.0', parser: '1.2.3' },
    bundleDependencies: ['wrapper'],
  } as Manifest,
  'wrapper@1.0.0': { dependencies: { parser: '1.2.3' } },
  'runtime@1.0.0': { dependencies: { tslib: '^2.0.0' } },
  'tslib@2.0.0': {},
  'other@1.0.0': { dependencies: { sub: '1.0.0' } },
  'sub@1.0.0': {},
  // Its tarball never comes.
  'bad@1.0.0': {},
  'app-tool@1.0.0': { dependencies: { parser: '1.2.3' } },
};

const CWD = '/app';
const LOCK = `${CWD}/package-lock.json`;

async function project(manifest: Readonly<Record<string, unknown>>) {
  const { vfs } = createMemoryFs();
  await vfs.mkdir(CWD, { recursive: true });
  await vfs.writeFile(
    `${CWD}/package.json`,
    JSON.stringify({ name: 'app', version: '1.0.0', ...manifest }),
  );
  const registry = new Registry(PUBLISHED);
  const lines: string[] = [];
  const warnings: string[] = [];
  const run = (options: Partial<InstallOptions> = {}) =>
    install({
      ...{ vfs, cwd: CWD, registry, runtimeTier: 'coi' as const },
      onSubstitution: (line) => lines.push(line),
      onWarning: (line) => warnings.push(line),
      ...options,
    });
  const has = (name: string) => vfs.exists(`${CWD}/node_modules/${name}/package.json`);
  const lock = async () => JSON.parse(await vfs.readFileText(LOCK)) as Lockfile;
  return { vfs, registry, run, has, lock, lines, warnings };
}

let warn: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => warn.mockRestore());

describe('the WebAssembly binding a napi-rs package declares and does not list', () => {
  it('is installed beside it with what it needs, and is not in the lock', async () => {
    const app = await project({ dependencies: { parser: '^1.0.0', '@hash/argon': '2.0.0' } });
    const result = await app.run();
    expect(await app.has('@parser/binding-wasm32-wasi')).toBe(true);
    expect(await app.has('@parser/binding-wasm32-wasip1')).toBe(false);
    expect(await app.has('@hash/argon-wasm32-wasi')).toBe(true);
    expect(await app.has('runtime')).toBe(true);
    expect(await app.has('tslib')).toBe(true);
    const lock = await app.lock();
    expect(Object.keys(lock.packages)).toEqual([
      '',
      'node_modules/@hash/argon',
      'node_modules/@hash/argon-linux-x64-gnu',
      'node_modules/@parser/binding-linux-x64-gnu',
      'node_modules/parser',
    ]);
    expect(lock.packages['node_modules/parser']!.optionalDependencies).toEqual({
      '@parser/binding-linux-x64-gnu': '1.2.3',
    });
    expect(result.lockfile).toEqual(lock);
    expect(app.lines).toEqual([
      'npm: @hash/argon@2.0.0 runs on its WebAssembly build @hash/argon-wasm32-wasi@2.0.0, which it does not list',
      'npm: parser@1.2.3 runs on its WebAssembly build @parser/binding-wasm32-wasi@1.2.3, which it does not list',
    ]);
  });

  it('without cross-origin isolation is the one without threads, where there is one', async () => {
    const app = await project({ dependencies: { parser: '1.2.3', '@hash/argon': '2.0.0' } });
    await app.run({ runtimeTier: 'no-coi' });
    expect(await app.has('@parser/binding-wasm32-wasip1')).toBe(true);
    expect(await app.has('@parser/binding-wasm32-wasi')).toBe(false);
    expect(await app.has('@hash/argon-wasm32-wasi')).toBe(true);
  });

  it('leaves what the project shares with it as npm writes it', async () => {
    const alone = await project({ devDependencies: { tslib: '2.0.0' } });
    await alone.run();
    const app = await project({
      dependencies: { parser: '1.2.3' },
      devDependencies: { tslib: '2.0.0' },
    });
    await app.run();
    const path = 'node_modules/tslib';
    expect((await app.lock()).packages[path]).toEqual((await alone.lock()).packages[path]);
    expect((await app.lock()).packages[path]).toMatchObject({ dev: true });
  });

  it('comes with `npm ci` too, from a lock made on Linux, and the lock stays', async () => {
    const made = await project({ dependencies: { 'app-tool': '1.0.0' } });
    await made.run();
    const text = await made.vfs.readFileText(LOCK);
    const app = await project({ dependencies: { 'app-tool': '1.0.0' } });
    await app.vfs.writeFile(LOCK, text);
    await app.run({ frozenLockfile: true });
    expect(await app.has('@parser/binding-wasm32-wasi')).toBe(true);
    expect(await app.has('runtime')).toBe(true);
    expect(await app.vfs.readFileText(LOCK)).toBe(text);
    // The package's own tarball says what it declares: npm is asked for the binding alone.
    expect(app.registry.asked.sort()).toEqual(['@parser/binding-wasm32-wasi', 'runtime', 'tslib']);
  });

  it('stays through a second install, which asks npm nothing', async () => {
    const app = await project({ dependencies: { parser: '1.2.3' } });
    await app.run();
    const text = await app.vfs.readFileText(LOCK);
    app.registry.asked.length = 0;
    const result = await app.run({ packumentCache: new Map() });
    expect(app.registry.asked).toEqual([]);
    expect(await app.has('@parser/binding-wasm32-wasi')).toBe(true);
    expect(await app.has('runtime')).toBe(true);
    expect(await app.vfs.readFileText(LOCK)).toBe(text);
    expect(result.provenance.resolution).toBe('lockfile');
  });

  const PAIR = { dependencies: { left: '1.0.0', right: '1.0.0' } };

  it('with conflicts among what the builds need: none is told, none stops the install', async () => {
    const app = await project(PAIR);
    await app.run({ npmOptions: { strictPeerDeps: true } });
    expect(await app.has('left-wasm32-wasi')).toBe(true);
    expect(await app.has('right-wasm32-wasi')).toBe(true);
    expect(app.warnings).toEqual([]);
    expect(Object.keys((await app.lock()).packages)).toEqual([
      '',
      'node_modules/left',
      'node_modules/right',
    ]);
  });

  it('with such conflicts a second install asks npm nothing, and one offline keeps them', async () => {
    const app = await project(PAIR);
    await app.run();
    const read = () => app.vfs.readFileText(`${CWD}/node_modules/.package-lock.json`);
    const record = await read();
    app.registry.asked.length = 0;
    await app.run({ packumentCache: new Map() });
    expect(app.registry.asked).toEqual([]);
    expect(await read()).toBe(record);
    await app.run({ packumentCache: new Map(), registry: undefined });
    expect(await app.has('left-wasm32-wasi')).toBe(true);
    expect(await app.has('right-wasm32-wasi')).toBe(true);
    expect(await read()).toBe(record);
    expect(app.warnings).toEqual([]);
  });

  it('comes to a tree whose record says nothing', async () => {
    const app = await project({ dependencies: { parser: '1.2.3' } });
    await app.run();
    for (const record of ['{}', '[]', '{"packages":[]}', '{']) {
      await app.vfs.writeFile(`${CWD}/node_modules/.package-lock.json`, record);
      await app.run();
      expect(await app.has('@parser/binding-wasm32-wasi'), record).toBe(true);
    }
  });

  it('is no matter of a package that a tarball brings in another’s place', async () => {
    const app = await project({ dependencies: { bun: '1.0.0' } });
    await app.run();
    expect(await app.has('bun/node_modules/parser')).toBe(true);
    expect(app.warnings).toEqual([]);
  });

  it('that cannot have all it needs is told so, and the install goes on', async () => {
    const app = await project({ dependencies: { broken: '1.0.0' } });
    await app.run();
    expect(await app.has('broken')).toBe(true);
    expect(await app.has('broken-wasm32-wasi')).toBe(false);
    expect(app.warnings).toEqual([
      'broken@1.0.0 declares a WebAssembly build, and broken-wasm32-wasi@1.0.0 could not be installed (404 absent): loading it fails here',
    ]);
  });

  it('goes with its package', async () => {
    const app = await project({ dependencies: { parser: '1.2.3', tslib: '2.0.0' } });
    await app.run();
    await app.vfs.writeFile(
      `${CWD}/package.json`,
      JSON.stringify({ name: 'app', version: '1.0.0', dependencies: { tslib: '2.0.0' } }),
    );
    await app.run({ uninstall: ['parser'] });
    expect(await app.has('@parser/binding-wasm32-wasi')).toBe(false);
    expect(await app.has('runtime')).toBe(false);
    expect(await app.has('tslib')).toBe(true);
  });

  it('is told by name where npm has none, and the install goes on', async () => {
    const app = await project({ dependencies: { late: '3.0.0' } });
    await app.run();
    expect(await app.has('late')).toBe(true);
    expect(app.warnings).toEqual([
      'late@3.0.0 declares a WebAssembly build, and npm has no late-wasm32-wasi@3.0.0: loading it fails here',
    ]);
    expect(app.lines).toEqual([]);
  });

  it('stays when another package goes, and that one goes whole', async () => {
    const app = await project({ dependencies: { left: '1.0.0', right: '1.0.0', other: '1.0.0' } });
    await app.run();
    expect(await app.has('sub')).toBe(true);
    await app.vfs.writeFile(
      `${CWD}/package.json`,
      JSON.stringify({ name: 'app', version: '1.0.0', ...PAIR }),
    );
    app.registry.asked.length = 0;
    await app.run({ uninstall: ['other'], packumentCache: new Map() });
    expect([await app.has('other'), await app.has('sub')]).toEqual([false, false]);
    expect(await app.has('left-wasm32-wasi')).toBe(true);
    expect(app.registry.asked).toEqual([]);
  });

  it('keeps neither an optional peer the project drops, nor the install from ending', async () => {
    const both = { loose: '1.0.0', sub: '1.0.0', other: '1.0.0' };
    const app = await project({ dependencies: both });
    await app.run();
    const drop = (dependencies: object) =>
      app.vfs.writeFile(
        `${CWD}/package.json`,
        JSON.stringify({ name: 'app', version: '1.0.0', dependencies }),
      );
    await drop({ loose: '1.0.0', sub: '1.0.0' });
    await app.run({ uninstall: ['other'] });
    expect(await app.has('other')).toBe(false);
    // What the build needs is gone from the disk, the cache and npm.
    await drop({ loose: '1.0.0' });
    await app.vfs.rm('/.rifty', { recursive: true, force: true });
    await app.vfs.rm(`${CWD}/node_modules/sub`, { recursive: true });
    app.registry.packages.delete('sub');
    await app.run({ uninstall: ['sub'] });
    expect(await app.has('loose')).toBe(true);
    expect(app.warnings).toHaveLength(1);
  });

  // npm installs nothing for a folder outside the project.
  it.each([
    ['`file:packages/tool`', 'packages/tool', { tool: 'file:packages/tool' }, true],
    ['`file:../tool`', '../tool', { tool: 'file:../tool' }, false],
    ['a member', 'packages/tool', {}, true],
  ])(
    'comes to what a linked folder has installed, and leaves the folder alone: %s',
    async (_, folder, linked, isIn) => {
      const at = joinPath(CWD, folder);
      const own = { name: 'tool', version: '1.0.0', dependencies: { parser: '1.2.3' } };
      const app = await project({
        dependencies: { ...linked, sub: '1.0.0' },
        ...(!('tool' in linked) && { workspaces: ['packages/*'] }),
      });
      await app.vfs.mkdir(at, { recursive: true });
      await app.vfs.writeFile(`${at}/package.json`, JSON.stringify(own));
      await app.vfs.writeFile(`${at}/mine.txt`, 'mine');
      const near = async (name: string) =>
        (await app.has(name)) || app.vfs.exists(`${at}/node_modules/${name}/package.json`);
      await app.run();
      const lock = await app.vfs.readFileText(LOCK);
      expect(lock).not.toContain('wasm32');
      expect(await near('parser')).toBe(isIn);
      expect(await near('@parser/binding-wasm32-wasi')).toBe(isIn);
      expect(await near('runtime')).toBe(isIn);
      app.registry.asked.length = 0;
      await app.run({ packumentCache: new Map() });
      expect(app.registry.asked).toEqual([]);
      expect(await app.vfs.readFileText(LOCK)).toBe(lock);
      await app.run({ frozenLockfile: true });
      expect(await near('@parser/binding-wasm32-wasi')).toBe(isIn);
      await app.vfs.writeFile(
        `${CWD}/package.json`,
        JSON.stringify({ name: 'app', version: '1.0.0', dependencies: { sub: '1.0.0' } }),
      );
      await app.run({ uninstall: ['tool'] });
      expect(await app.has('tool')).toBe(false);
      expect(await app.has('@parser/binding-wasm32-wasi')).toBe(false);
      expect(await app.vfs.readFileText(`${at}/mine.txt`)).toBe('mine');
      expect(await app.vfs.exists(`${at}/package.json`)).toBe(true);
      expect(app.warnings).toEqual([]);
    },
  );

  it('of rolldown is told of without isolation, where it will not run', async () => {
    const app = await project({ dependencies: { rolldown: '1.2.18' } });
    await app.run({ runtimeTier: 'no-coi' });
    expect(await app.has('@rolldown/binding-wasm32-wasi')).toBe(true);
    expect(app.warnings).toEqual([expect.stringMatching(/^rolldown will not run on this page: /)]);
  });

  it('keeps a lock of version 2 without the builds', async () => {
    const app = await project({ dependencies: { parser: '1.2.3' } });
    await app.run();
    const three = JSON.parse(await app.vfs.readFileText(LOCK));
    await app.vfs.rm(`${CWD}/node_modules`, { recursive: true });
    await app.vfs.writeFile(LOCK, JSON.stringify({ ...three, lockfileVersion: 2 }, null, 2));
    await app.run();
    const text = await app.vfs.readFileText(LOCK);
    const two = JSON.parse(text);
    expect(two.lockfileVersion).toBe(2);
    expect(two.packages).toEqual(three.packages);
    expect(text).not.toContain('wasm32');
    expect(await app.has('@parser/binding-wasm32-wasi')).toBe(true);
    app.registry.asked.length = 0;
    await app.run({ packumentCache: new Map() });
    expect(app.registry.asked).toEqual([]);
    await app.run({ frozenLockfile: true });
    expect(await app.has('@parser/binding-wasm32-wasi')).toBe(true);
    expect(await app.vfs.readFileText(LOCK)).toBe(text);
  });

  it('that npm does not have is not asked for again beside a linked folder', async () => {
    const app = await project({ dependencies: { late: '3.0.0' }, workspaces: ['packages/*'] });
    await app.vfs.mkdir(`${CWD}/packages/tool`, { recursive: true });
    await app.vfs.writeFile(`${CWD}/packages/tool/package.json`, '{"name":"tool"}');
    await app.run();
    app.registry.asked.length = 0;
    await app.run({ packumentCache: new Map() });
    expect(app.registry.asked).toEqual([]);
  });

  it('runs no install script, its own or of what it needs', async () => {
    const lines: string[] = [];
    const scripts = {
      run: async ({ script }: { script: string }) => void lines.push(script),
      remove: async () => {},
      rename: async () => {},
    } as never;
    const app = await project({ dependencies: { scripted: '1.0.0' } });
    const { installScripts } = await app.run({ scripts });
    await app.run({ scripts, frozenLockfile: true });
    expect(await app.has('scripted-need')).toBe(true);
    expect(installScripts).toEqual([]);
    expect(lines).toEqual([]);
  });

  it.each([false, true])(
    'asks whether a script may run with no URL where the lock had none, frozen: %s',
    async (frozenLockfile) => {
      const app = await project({
        dependencies: { waker: '1.0.0', lone: '1.0.0' },
        optionalDependencies: { windows: '1.0.0' },
      });
      await app.run({ ignoreScripts: true });
      const lock = await app.lock();
      Reflect.deleteProperty(lock.packages['node_modules/shared']!, 'resolved');
      await app.vfs.writeFile(LOCK, JSON.stringify(lock));
      await app.vfs.rm(`${CWD}/node_modules`, { recursive: true });
      const asked: Record<string, string | undefined> = {};
      const scripts = {
        remove: (path: string) => app.vfs.rm(path, { recursive: true, force: true }),
        denies: ({ name, resolved }: { name: string; resolved?: string }) => {
          asked[name] = resolved;
          return true;
        },
      } as never;
      await app.run({ scripts, frozenLockfile });
      expect(asked).toEqual({ shared: '', lone: 'https://fake.test/lone@1.0.0' });
    },
  );

  it('asks with no URL of an optional package neither the lock nor the registry has one for', async () => {
    const app = await project({ optionalDependencies: { lone: '1.0.0' } });
    const tarballCache = new VfsTarballCache(app.vfs);
    await app.run({ ignoreScripts: true, tarballCache });
    const lock = await app.lock();
    Reflect.deleteProperty(lock.packages['node_modules/lone']!, 'resolved');
    await app.vfs.writeFile(LOCK, JSON.stringify(lock));
    await app.vfs.rm(`${CWD}/node_modules`, { recursive: true });
    app.registry.keyless.add('lone');
    const asked: unknown[] = [];
    const scripts = {
      denies: ({ resolved }: object & { resolved?: string }) => asked.push(resolved),
    };
    await app.run({ scripts: scripts as never, tarballCache });
    expect(await app.has('lone')).toBe(true);
    expect(asked).toEqual(['']);
  });

  it('goes with an optional package whose own script fails, and is not told of', async () => {
    const app = await project({ optionalDependencies: { failing: '1.0.0' } });
    const scripts = {
      run: async () => ({ code: 1, signal: null }),
      remove: (path: string) => app.vfs.rm(path, { recursive: true, force: true }),
      rename: async () => {},
    } as never;
    await app.run({ scripts });
    expect(await app.has('failing')).toBe(false);
    expect(await app.has('failing-wasm32-wasi')).toBe(false);
    expect(app.lines).toEqual([]);
  });

  it('is no matter where a package.json declares nonsense, and the install goes on', async () => {
    const app = await project({
      dependencies: { 'odd-null': '1.0.0', 'odd-name': '1.0.0', 'odd-empty': '1.0.0' },
    });
    await app.run();
    expect(await app.has('odd-null-wasm32-wasi')).toBe(true);
    expect(await app.has('odd-name')).toBe(true);
    expect(app.warnings).toEqual([]);
  });

  it('is not judged by the tree of another project', async () => {
    const app = await project({ dependencies: { late: '3.0.0', parser: '1.2.3' } });
    await app.run();
    app.registry.packages.get('late-wasm32-wasi')!.set('3.0.0', {
      ...{ name: 'late-wasm32-wasi', version: '3.0.0' },
    });
    app.registry.asked.length = 0;
    await app.run({ foreignTree: true, replacesTree: true });
    expect(await app.has('late-wasm32-wasi')).toBe(true);
    expect(app.registry.asked).toContain('@parser/binding-wasm32-wasi');
  });

  it('behind a key that was not sent is told so, and asked for again', async () => {
    const app = await project({ dependencies: { parser: '1.2.3' } });
    app.registry.keyless.add('@parser/binding-wasm32-wasi');
    await app.run();
    expect(app.warnings).toEqual([
      'parser@1.2.3 declares a WebAssembly build, and @parser/binding-wasm32-wasi@1.2.3 could not be installed (404: the key was not sent): loading it fails here',
    ]);
    app.registry.keyless.clear();
    await app.run({ packumentCache: new Map() });
    expect(await app.has('@parser/binding-wasm32-wasi')).toBe(true);
  });

  it('stays offline beside an optional package that never comes', async () => {
    const app = await project({ ...PAIR, optionalDependencies: { bad: '1.0.0' } });
    await app.run();
    await app.run({ packumentCache: new Map(), registry: undefined });
    expect(await app.has('left-wasm32-wasi')).toBe(true);
    expect(await app.has('right-wasm32-wasi')).toBe(true);
  });

  it('makes room for what the project adds', async () => {
    const app = await project(PAIR);
    await app.run();
    const { dependencies } = PAIR;
    await app.vfs.writeFile(
      `${CWD}/package.json`,
      JSON.stringify({
        ...{ name: 'app', version: '1.0.0' },
        dependencies: { ...dependencies, core: '1.0.0', other: '1.0.0' },
      }),
    );
    await app.run();
    const { packages } = JSON.parse(
      await app.vfs.readFileText(`${CWD}/node_modules/.package-lock.json`),
    ) as Lockfile;
    expect(packages['node_modules/core']?.version).toBe('1.0.0');
    const cores = Object.entries(packages).filter(([path]) => path.endsWith('/core'));
    expect(cores.map(([, { version }]) => version).sort()).toEqual([
      '1.0.0',
      '2.0.0-alpha.1',
      '2.0.0-alpha.2',
    ]);
  });

  it('that comes to npm later is found once the tree changes', async () => {
    const app = await project({ dependencies: { late: '3.0.0' } });
    await app.run();
    app.registry.packages.get('late-wasm32-wasi')!.set('3.0.0', {
      ...{ name: 'late-wasm32-wasi', version: '3.0.0' },
    });
    await app.vfs.writeFile(
      `${CWD}/package.json`,
      JSON.stringify({
        ...{ name: 'app', version: '1.0.0' },
        dependencies: { late: '3.0.0', sub: '1.0.0' },
      }),
    );
    await app.run();
    expect(await app.has('late-wasm32-wasi')).toBe(true);
  });

  it('that npm has not is asked for once, and costs the others nothing', async () => {
    const app = await project({ dependencies: { late: '3.0.0', left: '1.0.0', right: '1.0.0' } });
    await app.run();
    app.registry.asked.length = 0;
    await app.run({ packumentCache: new Map() });
    expect(app.registry.asked).toEqual([]);
    await app.run({ packumentCache: new Map(), registry: undefined });
    expect(await app.has('left-wasm32-wasi')).toBe(true);
    expect(app.warnings).toHaveLength(3);
    expect(new Set(app.warnings).size).toBe(1);
  });

  it('is npm’s own matter where the package lists it, or has none', async () => {
    const app = await project({ dependencies: { lister: '4.0.0', linter: '5.0.0' } });
    await app.run();
    expect(await app.has('@lister/binding-wasm32-wasi')).toBe(true);
    expect((await app.lock()).packages['node_modules/@lister/binding-wasm32-wasi']).toBeDefined();
    expect(app.lines).toEqual([]);
    expect(app.warnings).toEqual([]);
  });

  it('is not added where the project has one itself', async () => {
    const app = await project({
      dependencies: { parser: '1.2.3', '@parser/binding-wasm32-wasi': '1.2.3' },
    });
    await app.run({ runtimeTier: 'no-coi' });
    expect(await app.has('@parser/binding-wasm32-wasi')).toBe(true);
    expect(await app.has('@parser/binding-wasm32-wasip1')).toBe(false);
    expect(app.lines).toEqual([]);
  });
});
