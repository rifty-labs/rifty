/**
 * Where a package lands and which copy a dependency finds. Every dependency of every installed
 * package must reach, by Node's upward search, a version its range admits. Small graphs are also
 * compared with the host's npm over the same local registry; the recorded sets are real npm
 * metadata (`fixtures/npm-placement/record.mjs`) over one-file tarballs.
 */
import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { type Server, createServer } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RegistryClient, computeIntegrity, install } from '@riftydev/npm-client';
import { MemoryVfs } from '@riftydev/vfs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  TAR_TRAILER,
  buildHeader,
  concat,
  gzip,
  padToBlock,
} from '../../packages/npm-client/src/_test-fixtures/tar-builder.ts';

type Dependencies = Readonly<Record<string, string>>;
interface Manifest {
  readonly dependencies?: Dependencies;
  readonly optionalDependencies?: Dependencies;
}
type Published = Readonly<Record<string, Readonly<Record<string, Manifest>>>>;
/** Install path → what is there. */
type Tree = Readonly<Record<string, Manifest & { readonly version: string }>>;

const semver = createRequire(new URL('../../packages/runtime-js/package.json', import.meta.url))(
  'semver',
) as {
  compare(a: string, b: string): number;
  satisfies(version: string, range: string, options: { loose: true }): boolean;
};
const fixture = <T>(name: string): T =>
  JSON.parse(readFileSync(new URL(`./fixtures/npm-placement/${name}`, import.meta.url), 'utf8'));

const of = (dependencies: Dependencies): Manifest => ({ dependencies });
const GRAPHS: Published = {
  // `host` nests `tool` 1, which needs the root `zdep` 1, and then nests its own `zdep` 2.
  host: { '1.0.0': of({ tool: '1.0.0', zdep: '2.0.0' }) },
  tool: { '1.0.0': of({ zdep: '1.0.0' }), '2.0.0': {} },
  zdep: { '1.0.0': {}, '2.0.0': {} },
  // npm puts the shared `leaf` 2 beside `one` and `two`; `pair` 1.1 then wants a `one` on `leaf` 1.
  pair: {
    '1.0.0': of({ one: '1.0.0', two: '1.0.0' }),
    '1.1.0': of({ one: '1.1.0', two: '1.0.0' }),
  },
  one: { '1.0.0': of({ leaf: '2.0.0' }), '1.1.0': of({ leaf: '1.0.0' }), '3.0.0': {} },
  two: { '1.0.0': of({ leaf: '2.0.0' }), '3.0.0': {} },
  leaf: { '1.0.0': {}, '2.0.0': {} },
  // `wrapper` 2 brings a package that needs another version of what the root already holds.
  wrapper: { '1.0.0': of({ shared: '1.0.0' }), '2.0.0': of({ extra: '1.0.0', shared: '1.0.0' }) },
  extra: { '1.0.0': of({ shared: '2.0.0' }) },
  shared: { '1.0.0': {}, '2.0.0': {} },
};
const SETS = fixture<Readonly<Record<string, readonly Dependencies[]>>>('sets.json');
const PUBLISHED: Published = { ...fixture<Published>('packuments.json'), ...GRAPHS };

let server: Server;
let origin = '';
let scratch = '';

const tarballs = new Map<string, Uint8Array>();
const dists = new Map<string, { tarball: string; integrity: string }>();

beforeAll(async () => {
  for (const [name, published] of Object.entries(PUBLISHED)) {
    for (const [version, fields] of Object.entries(published)) {
      const body = new TextEncoder().encode(JSON.stringify({ name, version, ...fields }));
      const header = buildHeader('package/package.json', body.length);
      const bytes = await gzip(concat(header, padToBlock(body), TAR_TRAILER));
      const path = `/${name}/-/${version}.tgz`;
      tarballs.set(path, bytes);
      dists.set(`${name}@${version}`, { tarball: path, integrity: await computeIntegrity(bytes) });
    }
  }
  server = createServer((request, response) => {
    const path = decodeURIComponent(request.url ?? '/');
    const tarball = tarballs.get(path);
    if (tarball) return response.end(tarball);
    const name = path.slice(1);
    const published = PUBLISHED[name];
    if (!published) return response.writeHead(404).end('{}');
    const latest = Object.keys(published).sort(semver.compare).at(-1);
    const versions = Object.fromEntries(
      Object.entries(published).map(([version, fields]) => [
        version,
        { name, version, ...fields, dist: dists.get(`${name}@${version}`) },
      ]),
    );
    return response.end(JSON.stringify({ name, 'dist-tags': { latest }, versions }));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('no registry address');
  origin = `http://127.0.0.1:${address.port}`;
  for (const dist of dists.values()) dist.tarball = `${origin}${dist.tarball}`;
  scratch = await mkdtemp(join(tmpdir(), 'rifty-npm-placement-'));
});

afterAll(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  await rm(scratch, { recursive: true, force: true });
});

const manifest = (dependencies: Dependencies) =>
  JSON.stringify({ name: 'app', version: '1.0.0', dependencies });

function runNpm(cwd: string, command: 'install' | 'ci'): Promise<void> {
  const env = {
    PATH: process.env.PATH,
    HOME: scratch,
    npm_config_registry: origin,
    npm_config_cache: join(cwd, '.cache'),
    npm_config_update_notifier: 'false',
  };
  return new Promise((resolve, reject) => {
    execFile(
      'npm',
      [command, '--no-audit', '--no-fund'],
      { cwd, env, timeout: 30_000 },
      (error, stdout, stderr) =>
        error ? reject(new Error(`${stdout}${stderr}`, { cause: error })) : resolve(),
    );
  });
}

/** The host npm's lock after each step of one project. */
async function npm(steps: readonly Dependencies[]): Promise<{ text: string; tree: Tree }[]> {
  const cwd = await mkdtemp(join(scratch, 'npm-'));
  const locks: { text: string; tree: Tree }[] = [];
  for (const dependencies of steps) {
    await writeFile(join(cwd, 'package.json'), manifest(dependencies));
    await runNpm(cwd, 'install');
    const text = await readFile(join(cwd, 'package-lock.json'), 'utf8');
    const { '': _root, ...tree } = JSON.parse(text).packages;
    locks.push({ text, tree });
  }
  return locks;
}

async function project() {
  const vfs = new MemoryVfs();
  await vfs.mkdir('/project', { recursive: true });
  const registry = new RegistryClient({ baseUrl: origin, maxRetries: 0 });
  const onSubstitution = () => {};
  return {
    vfs,
    async install(dependencies: Dependencies): Promise<Tree> {
      await vfs.writeFile('/project/package.json', manifest(dependencies));
      await install({ vfs, cwd: '/project', registry, runtimeTier: 'coi', onSubstitution });
      return installed(vfs, '');
    },
  };
}

/** Every package on disk below `at`. */
async function installed(vfs: MemoryVfs, at: string): Promise<Tree> {
  const modules = `${at && `${at}/`}node_modules`;
  if (!(await vfs.exists(`/project/${modules}`))) return {};
  const tree: Record<string, Manifest & { version: string }> = {};
  for (const { name } of await vfs.readdir(`/project/${modules}`)) {
    if (name.startsWith('.')) continue;
    const scoped = name.startsWith('@')
      ? (await vfs.readdir(`/project/${modules}/${name}`)).map((entry) => `${name}/${entry.name}`)
      : [name];
    for (const found of scoped) {
      const path = `${modules}/${found}`;
      tree[path] = JSON.parse(await vfs.readFileText(`/project/${path}/package.json`));
      Object.assign(tree, await installed(vfs, path));
    }
  }
  return tree;
}

const versions = (tree: Tree) =>
  Object.fromEntries(
    Object.entries(tree)
      .map(([path, { version }]) => [path, version] as const)
      .sort(([a], [b]) => (a < b ? -1 : 1)),
  );

/** Each dependency whose nearest copy up the tree is absent or outside its range. */
function wrongDependencies(root: Dependencies, tree: Tree): string[] {
  const wrong: string[] = [];
  const everyone = { '': { version: '1.0.0', dependencies: root }, ...tree } as Tree;
  for (const [at, { dependencies = {}, optionalDependencies = {} }] of Object.entries(everyone)) {
    for (const [name, spec] of Object.entries({ ...dependencies, ...optionalDependencies })) {
      let from = at;
      while (from && !tree[`${from}/node_modules/${name}`])
        from = from.slice(0, Math.max(0, from.lastIndexOf('/node_modules/')));
      const found = tree[`${from && `${from}/`}node_modules/${name}`];
      if (!found && name in optionalDependencies) continue;
      const range = spec.startsWith('npm:') ? spec.slice(spec.lastIndexOf('@') + 1) : spec;
      if (!found || !semver.satisfies(found.version, range, { loose: true }))
        wrong.push(`${at || 'app'} needs ${name}@${spec}, finds ${found?.version}`);
    }
  }
  return wrong;
}

// Hang guard: a row is up to two npm processes.
const ROW = { timeout: 60_000 };

describe('small graphs land where npm puts them', () => {
  it('a copy nested later hides none a deeper package already found', ROW, async () => {
    const steps = [{ host: '1.0.0', tool: '2.0.0', zdep: '1.0.0' }];
    const tree = await (await project()).install(steps[0]!);
    expect(versions(tree)).toEqual(versions((await npm(steps))[0]!.tree));
    expect(wrongDependencies(steps[0]!, tree)).toEqual([]);
  });

  it('an update keeps the root copy the project already has', ROW, async () => {
    const steps = [{ wrapper: '1.0.0' }, { wrapper: '2.0.0' }];
    const app = await project();
    await app.install(steps[0]!);
    const tree = await app.install(steps[1]!);
    expect(versions(tree)).toEqual(versions((await npm(steps))[1]!.tree));
    expect(wrongDependencies(steps[1]!, tree)).toEqual([]);
  });

  it("an update over npm's lock hides none either", ROW, async () => {
    const others = { one: '3.0.0', two: '3.0.0', leaf: '1.0.0' };
    const [before] = await npm([{ pair: '1.0.0', ...others }]);
    expect(before!.tree['node_modules/pair/node_modules/leaf']?.version).toBe('2.0.0');
    const app = await project();
    await app.vfs.writeFile('/project/package-lock.json', before!.text);
    await app.install({ pair: '1.0.0', ...others });
    const tree = await app.install({ pair: '1.1.0', ...others });
    expect(wrongDependencies({ pair: '1.1.0', ...others }, tree)).toEqual([]);
  });
});

describe('recorded sets', () => {
  for (const [name, steps] of Object.entries(SETS)) {
    it(name, ROW, async () => {
      const app = await project();
      for (const step of steps) {
        const tree = await app.install(step);
        expect(Object.keys(tree).length).toBeGreaterThan(90);
        expect(wrongDependencies(step, tree)).toEqual([]);
      }
    });
  }

  it("the host's `npm ci` accepts the lock written for NestJS 11", ROW, async () => {
    const [step] = SETS['NestJS 11']!;
    const app = await project();
    const tree = await app.install(step!);
    const cwd = await mkdtemp(join(scratch, 'ci-'));
    for (const file of ['package.json', 'package-lock.json'])
      await writeFile(join(cwd, file), await app.vfs.readFileText(`/project/${file}`));
    await runNpm(cwd, 'ci');
    const { packages } = JSON.parse(
      await readFile(join(cwd, 'node_modules/.package-lock.json'), 'utf8'),
    );
    expect(versions(packages)).toEqual(versions(tree));
  });

  it('installing again repairs the NestJS tree an earlier rifty left', ROW, async () => {
    const [step] = SETS['NestJS 11']!;
    const app = await project();
    const before = fixture<Tree>('nest-tree-before.json');
    for (const [path, entry] of Object.entries(before)) {
      await app.vfs.mkdir(`/project/${path}`, { recursive: true });
      await app.vfs.writeFile(`/project/${path}/package.json`, JSON.stringify(entry));
    }
    const locked = Object.entries(before).map(([path, entry]) => {
      const dist = dists.get(
        `${path.slice(path.lastIndexOf('node_modules/') + 13)}@${entry.version}`,
      );
      return [path, { ...entry, resolved: dist?.tarball, integrity: dist?.integrity }];
    });
    const root = { name: 'app', version: '1.0.0', dependencies: step };
    const packages = { '': root, ...Object.fromEntries(locked) };
    await app.vfs.writeFile(
      '/project/package-lock.json',
      JSON.stringify({ name: 'app', lockfileVersion: 3, packages }),
    );
    expect(wrongDependencies(step!, before)).toEqual([
      'node_modules/express/node_modules/type-is needs content-type@^2.0.0, finds 1.0.5',
    ]);
    expect(wrongDependencies(step!, await app.install(step!))).toEqual([]);
  });
});
