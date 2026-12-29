/**
 * Where a package lands and which copy a dependency finds: the same `package-lock.json`, byte for
 * byte, as npm 11.21.3 writes over the same local registry, on disk what the lock says, and every
 * dependency finds by Node's upward search a version its range admits. The recorded sets are real
 * npm metadata (`fixtures/npm-placement/record.mjs`) over one-file tarballs.
 */
import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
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
import { extractNpm } from '../browser-unit/fixtures/npm-express/oracle.ts';

type Dependencies = Readonly<Record<string, string>>;
interface Manifest {
  readonly dependencies?: Dependencies;
  readonly optionalDependencies?: Dependencies;
  readonly peerDependencies?: Dependencies;
  readonly cpu?: string | readonly string[];
  readonly os?: string | readonly string[];
  readonly deprecated?: string;
  readonly bundleDependencies?: readonly string[];
  readonly link?: true;
  readonly peerDependenciesMeta?: Readonly<Record<string, { readonly optional?: boolean }>>;
}
/** The project's own `bundleDependencies` at each step. */
type Bundles = readonly (readonly string[] | undefined)[];
type Published = Readonly<Record<string, Readonly<Record<string, Manifest>>>>;
/** Install path → what is there. */
type Tree = Readonly<Record<string, Manifest & { readonly version: string }>>;

const semver = createRequire(new URL('../../packages/runtime-js/package.json', import.meta.url))(
  'semver',
) as {
  compare(a: string, b: string): number;
  validRange(range: string, options: { loose: true }): string | null;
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
  scoped: { '1.0.0': of({ '@s/leaf': '1.0.0' }) },
  '@s/leaf': { '1.0.0': {}, '2.0.0': {} },
  // `wrapper` 2 brings a package that needs another version of what the root already holds.
  wrapper: { '1.0.0': of({ shared: '1.0.0' }), '2.0.0': of({ extra: '1.0.0', shared: '1.0.0' }) },
  extra: { '1.0.0': of({ shared: '2.0.0' }) },
  shared: { '1.0.0': {}, '2.0.0': {} },
  // A cycle through two versions of each; one through a range anybody satisfies.
  ca: { '1.0.0': of({ cb: '1.0.0' }), '2.0.0': of({ cb: '2.0.0' }) },
  cb: { '1.0.0': of({ ca: '2.0.0' }), '2.0.0': of({ ca: '1.0.0' }) },
  cc: { '1.0.0': of({ dd: '1.0.0' }) },
  dd: { '1.0.0': of({ cc: '*' }) },
  // `peered` stands where the `core` it asks for is, not where another one is.
  peered: { '1.0.0': of({ inside: '1.0.0', core: '2.0.0' }) },
  inside: { '1.0.0': of({ plugin: '1.0.0', core: '1.0.0' }) },
  plugin: { '1.0.0': { peerDependencies: { core: '1.0.0' } } },
  core: { '1.0.0': of({ leaf: '1.0.0' }), '2.0.0': of({ leaf: '1.0.0' }) },
  // `right` nests `mid` 1 beside its own `leaf` 1, and `mid` 1 needs the root's `leaf` 2.
  left: { '1.0.0': of({ mid: '2.0.0', leaf: '2.0.0' }) },
  right: { '1.0.0': of({ mid: '1.0.0', leaf: '1.0.0' }) },
  mid: { '1.0.0': of({ leaf: '2.0.0' }), '2.0.0': {} },
  // `outer` brings `plugin`, whose peer 1 the project's own `core` 2 cannot be.
  outer: { '1.0.0': of({ plugin: '1.0.0' }) },
  // `grows` 2 asks for a peer that `grows` 1 did not (prisma 6 to 8).
  grows: { '1.0.0': {}, '2.0.0': { peerDependencies: { core: '1.0.0' } } },
  // `maybe` is optional, needs `gone`, and nobody has its tarball.
  needs: { '1.0.0': { ...of({ asks: '1.0.0' }), optionalDependencies: { maybe: '1.0.0' } } },
  asks: { '1.0.0': of({ maybe: '1.0.0' }) },
  maybe: { '1.0.0': of({ gone: '1.0.0', leaf: '1.0.0' }) },
  gone: { '1.0.0': {}, '2.0.0': {} },
  // `guest` works without `leaf`; `placer` brings one it does not accept.
  guest: {
    '1.0.0': {
      peerDependencies: { leaf: '1.0.0' },
      peerDependenciesMeta: { leaf: { optional: true } },
    },
  },
  placer: { '1.0.0': of({ leaf: '*' }) },
  // Two such packages, each with its own failure, share `leaf`.
  tries: { '1.0.0': { optionalDependencies: { maybe: '1.0.0', perhaps: '1.0.0' } } },
  perhaps: { '1.0.0': of({ lost: '1.0.0', leaf: '1.0.0' }) },
  lost: { '1.0.0': {} },
  // `any` takes every version; the project or a neighbour asks for one nobody would pick afresh.
  any: { '1.0.0': of({ old: '*', rc: '*' }) },
  old: { '1.0.0': {}, '1.1.0': { deprecated: 'use 1.0.0' } },
  rc: { '1.0.0': {}, '1.1.0-rc.1': {} },
  'asks-old': { '1.0.0': of({ old: '^1.1.0' }) },
  'asks-tag': { '1.0.0': of({ old: 'latest' }) },
  // Only prereleases and no usable `latest`: what `*` finds depends on who was placed before.
  only: { '1.1.0-rc.1': {} },
  'any-only': { '1.0.0': of({ only: '*' }) },
  'one-only': { '1.0.0': of({ only: '1.1.0-rc.1' }) },
  'deep-any': { '1.0.0': of({ 'any-only': '1.0.0' }) },
  'deep-one': { '1.0.0': of({ 'one-only': '1.0.0' }) },
  // `leaf` 1 comes in the tarball, the registry's newest is 2.
  carrier: { '1.0.0': { ...of({ leaf: '*' }), bundleDependencies: ['leaf'] } },
  // The one in the tarball is not the one the package asks for.
  misfit: { '1.0.0': { ...of({ leaf: '2.0.0' }), bundleDependencies: ['leaf'] } },
  // `clip` carries what `keeper` needs beside its own dependency of that name, one version off.
  clip: { '1.0.0': { ...of({ keeper: '1.0.0', leaf: '1.0.0' }), bundleDependencies: ['keeper'] } },
  keeper: { '1.0.0': of({ leaf: '2.0.0' }) },
  // `crate` carries a `grade` it does not accept, published with what its authors tested it with.
  crate: {
    '1.0.0': { ...of({ filler: '1.0.0', grade: '1.0.0' }), bundleDependencies: ['filler'] },
  },
  filler: { '1.0.0': of({ grade: '^1.0.0' }) },
  grade: { '1.0.0': {}, '1.1.0': { devDependencies: { tool: '1.0.0' } }, '2.0.0': {} },
  // `packs` 1.1 brings in its tarball what 1.0 took from outside.
  packs: {
    '1.0.0': of({ leaf: '1.0.0' }),
    '1.1.0': { ...of({ leaf: '1.0.0' }), bundleDependencies: ['leaf'] },
  },
  // `chest` carries a `keeper` and, beside it, the `leaf` it refuses.
  chest: {
    '1.0.0': {
      ...of({ keeper: '1.0.0', leaf: '1.0.0' }),
      bundleDependencies: ['keeper', 'leaf'],
    },
  },
  // Its bundled `keeper` finds `leaf` outside.
  trunk: { '1.0.0': { ...of({ keeper: '1.0.0' }), bundleDependencies: ['keeper'] } },
  'tries-carrier': { '1.0.0': { optionalDependencies: { carrier: '1.0.0' } } },
  // `suite` 2 needs an extension that asks for `suite` 1; others hold another `extension` and `suite`.
  suite: { '1.0.0': {}, '1.1.0': {}, '2.0.0': of({ extension: '^1.0.0' }) },
  picky: { '1.0.0': {}, '1.1.0': { engines: { node: '>=99' } } },
  // `wrench` 2 goes to the top for `broad`, which then finds the copy its `helper` needs.
  broad: { '1.0.0': of({ wrench: '*', helper: '1.0.0' }) },
  helper: { '1.0.0': of({ wrench: '1.0.0' }), '2.0.0': {} },
  wrench: { '1.0.0': {}, '2.0.0': { bin: { wrench: 'package.json' } } },
  extension: { '1.0.0': { peerDependencies: { suite: '^1.0.0' } }, '2.0.0': {} },
  'uses-suite': { '1.0.0': of({ suite: '>=1.1.0', extension: '2.0.0' }) },
  'tries-suite': { '1.0.0': { optionalDependencies: { suite: '1.0.0' } } },
  // npm keeps a one-string `os`/`cpu` as it is.
  linux: { '1.0.0': { os: 'linux' } },
  native: { '1.0.0': { cpu: 'x64', os: 'linux' } },
  platforms: { '1.0.0': { ...of({ linux: '1.0.0' }), optionalDependencies: { native: '1.0.0' } } },
};
/** `latest` where it is not the highest version. */
const LATEST: Dependencies = { old: '1.0.0', rc: '1.0.0', only: '' };
/** What a tarball carries below its own `node_modules`. */
const CARRIED: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  'carrier@1.0.0': { leaf: '1.0.0' },
  'misfit@1.0.0': { leaf: '1.0.0' },
  'crate@1.0.0': { filler: '1.0.0', grade: '1.1.0' },
  'clip@1.0.0': { keeper: '1.0.0', leaf: '2.0.0' },
  'packs@1.1.0': { leaf: '1.0.0' },
  'trunk@1.0.0': { keeper: '1.0.0' },
  'chest@1.0.0': { keeper: '1.0.0', leaf: '1.0.0' },
};
const NO_TARBALL = ['/gone/-/1.0.0.tgz', '/lost/-/1.0.0.tgz'];
const SETS = fixture<Readonly<Record<string, readonly Dependencies[]>>>('sets.json');
const PUBLISHED: Published = { ...fixture<Published>('packuments.json'), ...GRAPHS };

let server: Server;
let origin = '';
let scratch = '';
let metadataRequests = 0;

const tarballs = new Map<string, Uint8Array>();
const dists = new Map<string, { tarball: string; integrity: string }>();

beforeAll(async () => {
  for (const [name, published] of Object.entries(PUBLISHED)) {
    for (const [version, fields] of Object.entries(published)) {
      const member = (path: string, manifest: object) => {
        const body = new TextEncoder().encode(JSON.stringify(manifest));
        return concat(buildHeader(path, body.length), padToBlock(body));
      };
      const carried = Object.entries(CARRIED[`${name}@${version}`] ?? {}).map(([inside, its]) =>
        member(`package/node_modules/${inside}/package.json`, {
          ...{ name: inside, version: its },
          ...PUBLISHED[inside]![its],
        }),
      );
      const own = member('package/package.json', { name, version, ...fields });
      const bytes = await gzip(concat(own, ...carried, TAR_TRAILER));
      const path = `/${name}/-/${version}.tgz`;
      tarballs.set(path, bytes);
      dists.set(`${name}@${version}`, { tarball: path, integrity: await computeIntegrity(bytes) });
    }
  }
  server = createServer((request, response) => {
    const path = decodeURIComponent(request.url ?? '/');
    if (NO_TARBALL.includes(path)) return response.writeHead(404).end();
    const tarball = tarballs.get(path);
    if (tarball) return response.end(tarball);
    const name = path.slice(1);
    const published = PUBLISHED[name];
    metadataRequests++;
    if (!published) return response.writeHead(404).end('{}');
    const latest = LATEST[name] ?? Object.keys(published).sort(semver.compare).at(-1);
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

const manifest = (
  dependencies: Dependencies,
  bundleDependencies?: readonly string[],
  overrides?: object,
) => JSON.stringify({ name: 'app', version: '1.0.0', dependencies, bundleDependencies, overrides });

function runNpm(cwd: string, command: 'install' | 'ci'): Promise<void> {
  const env = {
    PATH: `${join(scratch, 'bin')}:${process.env.PATH}`,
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
async function npm(
  steps: readonly Dependencies[],
  bundles: Bundles = [],
): Promise<{ text: string; tree: Tree; cwd: string }[]> {
  const cwd = await mkdtemp(join(scratch, 'npm-'));
  const locks: { text: string; tree: Tree; cwd: string }[] = [];
  for (const [index, dependencies] of steps.entries()) {
    await writeFile(join(cwd, 'package.json'), manifest(dependencies, bundles[index]));
    await runNpm(cwd, 'install');
    const text = await readFile(join(cwd, 'package-lock.json'), 'utf8');
    const { '': _root, ...tree } = JSON.parse(text).packages;
    locks.push({ text, tree, cwd });
  }
  return locks;
}

async function project() {
  const vfs = new MemoryVfs();
  await vfs.mkdir('/project', { recursive: true });
  const registry = new RegistryClient({ baseUrl: origin, maxRetries: 0 });
  const onSubstitution = () => {};
  const reinstall = () =>
    install({ vfs, cwd: '/project', registry, runtimeTier: 'coi', onSubstitution });
  return {
    vfs,
    reinstall,
    ci: () =>
      install({
        ...{ vfs, cwd: '/project', registry, runtimeTier: 'coi', onSubstitution },
        frozenLockfile: true,
      }),
    lock: () => vfs.readFileText('/project/package-lock.json'),
    async install(dependencies: Dependencies, bundles?: readonly string[]): Promise<Tree> {
      await vfs.writeFile('/project/package.json', manifest(dependencies, bundles));
      await reinstall();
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
      // npm: `*` and a tag are met by whatever has the name.
      const any = range === '*' || !semver.validRange(range, { loose: true });
      if (!found || !(any || semver.satisfies(found.version, range, { loose: true })))
        wrong.push(`${at || 'app'} needs ${name}@${spec}, finds ${found?.version}`);
    }
  }
  return wrong;
}

/** Each step gives npm's lock, that lock's tree on disk, and no dependency its range refuses. */
async function expectSameAsNpm(steps: readonly Dependencies[], bundles?: Bundles): Promise<void> {
  const app = await project();
  const theirs = await npm(steps, bundles);
  for (const [index, step] of steps.entries()) {
    const tree = await app.install(step, bundles?.[index]);
    expect(await app.lock()).toBe(theirs[index]!.text);
    expect(versions(tree)).toEqual(versions(onDisk(theirs[index]!.tree)));
    expect(wrongDependencies(step, tree)).toEqual([]);
  }
  // The lock alone gives the same tree again, or npm's own refusal of its own lock (ESLint 8).
  const { cwd, text, tree } = theirs.at(-1)!;
  await rm(join(cwd, 'node_modules'), { recursive: true });
  metadataRequests = 0;
  const refused = await runNpm(cwd, 'install').then(
    () => null,
    (error: Error) => /npm error code (\w+)/.exec(error.message)![1]!,
  );
  await app.vfs.rm('/project/node_modules', { recursive: true });
  // None, but for an optional package whose peers npm asks about each time.
  const asked = metadataRequests;
  metadataRequests = 0;
  if (refused) return void (await expect(app.reinstall()).rejects.toThrow(refused));
  await app.reinstall();
  expect(metadataRequests).toBe(asked);
  expect(await app.lock()).toBe(text);
  expect(versions(await installed(app.vfs, ''))).toEqual(versions(onDisk(tree)));
}

/** What a lock's entries leave for wasm32. */
const onDisk = (tree: Tree): Tree =>
  Object.fromEntries(
    Object.entries(tree).filter(
      ([, { cpu, os, link }]) =>
        !link &&
        [cpu ?? 'wasm32'].flat().includes('wasm32') &&
        [os ?? 'linux'].flat().includes('linux'),
    ),
  );

// Hang guard: a row is up to three npm processes.
const ROW = { timeout: 60_000 };

describe('small graphs land where npm puts them', () => {
  it.each<[string, readonly Dependencies[]]>([
    [
      'a copy nested later hides none a deeper package already found',
      [{ host: '1.0.0', tool: '2.0.0', zdep: '1.0.0' }],
    ],
    [
      'an update keeps the root copy the project already has',
      [{ wrapper: '1.0.0' }, { wrapper: '2.0.0' }],
    ],
    ['a cycle ends', [{ cc: '1.0.0' }]],
    ['a peer nobody else asks for is at the root, with what it needs', [{ plugin: '1.0.0' }]],
    ['so is the peer of a dependency', [{ outer: '1.0.0' }]],
    ['so is one a new version asks for', [{ grows: '1.0.0' }, { grows: '2.0.0' }]],
    ['a package lands where its peer is the one it asks for', [{ peered: '1.0.0' }]],
    [
      "a peer the project's own copy cannot be nests with who asked",
      [{ outer: '1.0.0', core: '2.0.0' }],
    ],
    [
      "`*` takes the project's deprecated and prerelease copies",
      [{ any: '1.0.0', old: '1.1.0', rc: '1.1.0-rc.1' }],
    ],
    ["`*` takes a neighbour's deprecated copy", [{ any: '1.0.0', 'asks-old': '1.0.0' }]],
    ['a tag takes the copy a range already has', [{ 'asks-tag': '1.0.0', old: '1.1.0' }]],
    [
      'a neighbour asks for `latest`, the project for a range over it',
      [{ 'asks-tag': '1.0.0', 'asks-old': '1.0.0' }],
    ],
    ["`*` takes the project's alias of that name", [{ any: '1.0.0', old: 'npm:leaf@2.0.0' }]],
    ['a copy nested beside another version of its dependency', [{ left: '1.0.0', right: '1.0.0' }]],
    ['the same, the other way round in package.json', [{ right: '1.0.0', left: '1.0.0' }]],
    [
      'a conflict of peers npm passes over and cannot explain',
      [{ 'tries-suite': '1.0.0', 'uses-suite': '1.0.0' }],
    ],
    ['one-string `os` and `cpu`', [{ platforms: '1.0.0' }]],
    [
      'one for another platform, beside a package with a bundled one',
      [{ platforms: '1.0.0', carrier: '1.0.0' }],
    ],
    [
      'what a new version brings in its tarball leaves the top',
      [{ packs: '1.0.0' }, { packs: '1.1.0' }],
    ],
    ['what an optional package bundles is optional', [{ 'tries-carrier': '1.0.0' }]],
    ['a version whose `engines` refuse this Node', [{ picky: '^1.0.0' }]],
    ['an optional peer placed after its asker', [{ guest: '1.0.0', placer: '1.0.0' }]],
  ])('%s', ROW, (_, steps) => expectSameAsNpm(steps));

  it.each<[string, readonly Dependencies[], Bundles]>([
    [
      'what a dropped bundled package shared stays',
      [{ 'asks-old': '1.0.0', any: '1.0.0' }, { 'asks-old': '1.0.0' }],
      [['any']],
    ],
    [
      'a bundled package keeps its locked version',
      [{ wrapper: '1.0.0' }, { wrapper: '>=1.0.0' }],
      [['wrapper'], ['wrapper']],
    ],
  ])("the project's own bundleDependencies: %s", ROW, (_, steps, bundles) =>
    expectSameAsNpm(steps, bundles),
  );

  it("a package's bundled one comes from its tarball, also over npm's lock", ROW, async () => {
    await expectSameAsNpm([{ carrier: '1.0.0' }]);
    const [theirs] = await npm([{ carrier: '1.0.0' }]);
    const path = 'node_modules/carrier/node_modules/leaf';
    expect(theirs!.tree[path]).toEqual({ version: '1.0.0', inBundle: true });
    const app = await project();
    await app.vfs.writeFile('/project/package-lock.json', theirs!.text);
    expect(versions(await app.install({ carrier: '1.0.0' }))[path]).toBe('1.0.0');
    expect(await app.lock()).toBe(theirs!.text);
  });

  it.each<[string, Dependencies, string]>([
    ['', { misfit: '1.0.0' }, 'node_modules/misfit/node_modules/leaf@1.0.0'],
    [
      ' with no devDependencies in the lock',
      { crate: '1.0.0', grade: '2.0.0' },
      'node_modules/crate/node_modules/grade@1.1.0',
    ],
    [
      ' with nothing put below its asker',
      { chest: '1.0.0' },
      'node_modules/chest/node_modules/leaf@1.0.0',
    ],
  ])(
    'a bundled one its package does not accept stays, as in npm%s',
    ROW,
    async (_, dependencies, stays) => {
      const app = await project();
      const [path, version] = stays.split(/@(?=[^@]*$)/);
      // Installed twice.
      for (const { tree, text } of await npm([dependencies, dependencies])) {
        expect(versions(tree)[path!]).toBe(version);
        expect(versions(await app.install(dependencies))).toEqual(versions(tree));
        expect(await app.lock()).toBe(text);
      }
    },
  );

  it(
    'what an optional package bundles needs a dev dependency: neither, as in npm',
    ROW,
    async () => {
      const text = JSON.stringify({
        ...{ name: 'app', version: '1.0.0' },
        optionalDependencies: { trunk: '1.0.0' },
        devDependencies: { leaf: '2.0.0' },
      });
      const cwd = await mkdtemp(join(scratch, 'npm-'));
      await writeFile(join(cwd, 'package.json'), text);
      await runNpm(cwd, 'install');
      const app = await project();
      await app.vfs.writeFile('/project/package.json', text);
      await app.reinstall();
      expect(await app.lock()).toBe(await readFile(join(cwd, 'package-lock.json'), 'utf8'));
    },
  );

  it(
    'two optional packages that do not come take with them what only they share',
    ROW,
    async () => {
      const [theirs] = await npm([{ tries: '1.0.0' }]);
      const app = await project();
      const tree = await app.install({ tries: '1.0.0' });
      expect(await app.lock()).toBe(theirs!.text);
      expect(Object.keys(tree)).toEqual(['node_modules/tries']);
      const left = await readdir(join(theirs!.cwd, 'node_modules'));
      expect(left.filter((name) => !name.startsWith('.'))).toEqual(['tries']);
    },
  );

  it("a bundled copy the package's own request refuses ends the search", ROW, async () => {
    const dependencies = { clip: '1.0.0', leaf: '2.0.0' };
    // npm's first install leaves the refused copy, its next one replaces it.
    const [, settled] = await npm([dependencies, dependencies]);
    const app = await project();
    expect(versions(await app.install(dependencies))).toEqual(versions(settled!.tree));
    expect(await app.lock()).toBe(settled!.text);
  });

  it('a package npm leaves with nobody asking for it keeps its command', ROW, async () => {
    const dependencies = { broad: '1.0.0', helper: '2.0.0' };
    const [theirs] = await npm([dependencies]);
    expect(await readdir(join(theirs!.cwd, 'node_modules/.bin'))).toEqual(['wrench']);
    const app = await project();
    expect(versions(await app.install(dependencies))).toEqual(versions(theirs!.tree));
    expect((await app.vfs.readdir('/project/node_modules/.bin')).map(({ name }) => name)).toEqual([
      'wrench',
    ]);
  });

  it('a cycle through two versions, which npm closes with a link, is refused', ROW, async () => {
    const [theirs] = await npm([{ ca: '1.0.0' }]);
    expect(Object.values(theirs!.tree)).toContainEqual(expect.objectContaining({ link: true }));
    const app = await project();
    await expect(app.install({ ca: '1.0.0' })).rejects.toThrow('npm-client.linked-package');
    expect((await app.vfs.readdir('/project')).map(({ name }) => name)).toEqual(['package.json']);
  });

  it("an update over npm's lock hides none either", ROW, async () => {
    const others = { one: '3.0.0', two: '3.0.0', leaf: '1.0.0' };
    const steps = [
      { pair: '1.0.0', ...others },
      { pair: '1.1.0', ...others },
    ];
    const [before, after] = await npm(steps);
    expect(before!.tree['node_modules/pair/node_modules/leaf']?.version).toBe('2.0.0');
    const app = await project();
    await app.vfs.writeFile('/project/package-lock.json', before!.text);
    await app.install(steps[0]!);
    expect(await app.lock()).toBe(before!.text);
    const tree = await app.install(steps[1]!);
    expect(await app.lock()).toBe(after!.text);
    expect(wrongDependencies(steps[1]!, tree)).toEqual([]);
  });

  it.each([
    [
      'a root peer the project contradicts',
      { plugin: '1.0.0', core: '2.0.0' },
      /ERESOLVE could not resolve|ERESOLVE unable to resolve/,
    ],
    [
      'a required package without a tarball, asked for by an optional one too',
      { needs: '1.0.0', gone: '2.0.0' },
      /404/,
    ],
    [
      '`*` two levels down, beside a neighbour of the only prerelease',
      { 'deep-any': '1.0.0', 'one-only': '1.0.0' },
      /No matching version found for only@/,
    ],
    [
      '`*` before the only prerelease is placed',
      { 'any-only': '1.0.0', 'deep-one': '1.0.0' },
      /No matching version found for only@/,
    ],
  ])('%s fails the install, and nothing is written', ROW, async (_, dependencies, says) => {
    await expect(npm([dependencies])).rejects.toThrow(says);
    const app = await project();
    await expect(app.install(dependencies)).rejects.toThrow(says);
    expect((await app.vfs.readdir('/project')).map(({ name }) => name)).toEqual(['package.json']);
  });
});

describe("the lock is laid out as the project's package.json", () => {
  it.each([
    ['a byte order mark', (text: string) => `\uFEFF${text}`],
    ['another layout', (text: string) => JSON.stringify(JSON.parse(text), null, 4)],
  ])('%s in the lock itself is not kept', ROW, async (_, change) => {
    const text = manifest({ host: '1.0.0' });
    const cwd = await mkdtemp(join(scratch, 'npm-'));
    await writeFile(join(cwd, 'package.json'), text);
    await runNpm(cwd, 'install');
    const changed = change(await readFile(join(cwd, 'package-lock.json'), 'utf8'));
    await writeFile(join(cwd, 'package-lock.json'), changed);
    await runNpm(cwd, 'install');
    const app = await project();
    await app.vfs.writeFile('/project/package.json', text);
    await app.vfs.writeFile('/project/package-lock.json', changed);
    await app.reinstall();
    expect(Buffer.from(await app.vfs.readFile('/project/package-lock.json')).toString('hex')).toBe(
      (await readFile(join(cwd, 'package-lock.json'))).toString('hex'),
    );
  });

  it.each([
    ['tabs', (text: string) => JSON.stringify(JSON.parse(text), null, '\t')],
    ['four spaces', (text: string) => JSON.stringify(JSON.parse(text), null, 4)],
    ['CRLF', (text: string) => JSON.stringify(JSON.parse(text), null, 2).replaceAll('\n', '\r\n')],
  ])('%s', ROW, async (_, layOut) => {
    const text = layOut(manifest({ host: '1.0.0' }));
    const cwd = await mkdtemp(join(scratch, 'npm-'));
    await writeFile(join(cwd, 'package.json'), text);
    await runNpm(cwd, 'install');
    const app = await project();
    await app.vfs.writeFile('/project/package.json', text);
    await app.reinstall();
    expect(await app.lock()).toBe(await readFile(join(cwd, 'package-lock.json'), 'utf8'));
  });
});

describe('recorded sets', () => {
  it.each(Object.entries(SETS))('%s', ROW, (_, steps) => expectSameAsNpm(steps));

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
    const before = Object.fromEntries(
      Object.entries(fixture<Tree>('nest-tree-before.json')).map(([path, entry]) => {
        const name = path.slice(path.lastIndexOf('node_modules/') + 13);
        const { peerDependenciesMeta } = PUBLISHED[name]?.[entry.version] ?? {};
        return [path, { ...entry, ...(peerDependenciesMeta && { peerDependenciesMeta }) }];
      }),
    );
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

/** Dependencies and `overrides` of each step. */
type Overridden = readonly (readonly [Dependencies, object?])[];
const errorOf = async (install: Promise<unknown>): Promise<string> =>
  install.then(
    () => 'installed',
    (error: Error) => error.message,
  );

describe("npm's own `overrides`", () => {
  it.each<[string, Overridden]>([
    ['below one package', [[{ host: '1.0.0' }, { host: { tool: '2.0.0' } }]]],
    ['two levels down', [[{ host: '1.0.0' }, { host: { tool: { zdep: '2.0.0' } } }]]],
    [
      'a package and what is below it',
      [
        [
          { host: '1.0.0', left: '1.0.0' },
          { tool: { '.': '1.0.0', zdep: '2.0.0' }, mid: '1.0.0' },
        ],
      ],
    ],
    ["the project's own version", [[{ host: '1.0.0', zdep: '1.0.0' }, { zdep: '$zdep' }]]],
    [
      'the same of a scoped package',
      [[{ scoped: '1.0.0', '@s/leaf': '2.0.0' }, { '@s/leaf': '$@s/leaf' }]],
    ],
    [
      'the same, below one package',
      [[{ host: '1.0.0', zdep: '1.0.0' }, { host: { zdep: '$zdep' } }]],
    ],
    [
      'a tag, an alias',
      [[{ host: '1.0.0' }, { host: { tool: 'latest', zdep: 'npm:leaf@2.0.0' } }]],
    ],
    [
      'a key with a range',
      [
        [
          { host: '1.0.0', left: '1.0.0', right: '1.0.0' },
          { right: { 'leaf@1': '2.0.0', 'mid@2': '1.0.0' } },
        ],
      ],
    ],
    [
      'the first key that fits is the one',
      [[{ host: '1.0.0' }, { 'zdep@2': { '.': '1.0.0' }, zdep: '2.0.0' }]],
    ],
    [
      'the same, the other way round',
      [[{ host: '1.0.0' }, { zdep: '2.0.0', 'zdep@2': { '.': '1.0.0' } }]],
    ],
    ['a peer', [[{ outer: '1.0.0', core: '2.0.0' }, { outer: { plugin: { core: '$core' } } }]]],
    [
      'added over a lock, changed, taken away',
      [
        [{ host: '1.0.0', left: '1.0.0' }],
        [{ host: '1.0.0', left: '1.0.0' }, { host: { tool: '2.0.0' } }],
        [
          { host: '1.0.0', left: '1.0.0' },
          { host: { zdep: '1.0.0' }, left: { mid: '1.0.0' } },
        ],
        [{ host: '1.0.0', left: '1.0.0' }],
      ],
    ],
  ])('%s', ROW, async (_, steps) => {
    const app = await project();
    const cwd = await mkdtemp(join(scratch, 'npm-'));
    for (const [dependencies, overrides] of steps) {
      const text = manifest(dependencies, undefined, overrides);
      await writeFile(join(cwd, 'package.json'), text);
      await runNpm(cwd, 'install');
      await app.vfs.writeFile('/project/package.json', text);
      await app.reinstall();
      const lock = await readFile(join(cwd, 'package-lock.json'), 'utf8');
      expect(await app.lock()).toBe(lock);
      const { '': _root, ...tree } = JSON.parse(lock).packages;
      const onNode = versions(onDisk(tree));
      expect(versions(await installed(app.vfs, ''))).toEqual(onNode);
      await app.ci();
      expect(versions(await installed(app.vfs, ''))).toEqual(onNode);
    }
  });

  it.each<[string, Dependencies, object]>([
    ['another version of a direct dependency', { host: '1.0.0' }, { host: { '.': '2.0.0' } }],
    ['a reference to nothing', { host: '1.0.0' }, { zdep: '$absent' }],
    ['a tag nobody has', { host: '1.0.0' }, { host: { zdep: 'nope' } }],
  ])('refused in its words: %s', ROW, async (_, dependencies, overrides) => {
    const text = manifest(dependencies, undefined, overrides);
    const cwd = await mkdtemp(join(scratch, 'npm-'));
    await writeFile(join(cwd, 'package.json'), text);
    const theirs = await errorOf(runNpm(cwd, 'install'));
    const app = await project();
    await app.vfs.writeFile('/project/package.json', text);
    const ours = await errorOf(app.reinstall());
    expect(theirs).toContain(ours.split('\n')[0]);
    expect(await app.vfs.exists('/project/package-lock.json')).toBe(false);
  });
});
