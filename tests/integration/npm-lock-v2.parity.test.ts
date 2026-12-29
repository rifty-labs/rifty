/**
 * A project locked by npm 7 or 8 (`lockfileVersion` 2): npm 11.21.3 keeps the version, and with it the
 * `dependencies` section for older npms. All that both leave is compared, the lock byte for byte.
 */
import { RegistryClient, install } from '@riftydev/npm-client';
import { MemoryVfs } from '@riftydev/vfs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  type Files,
  type NpmBesideRifty,
  type Published,
  npmBesideRifty,
} from './fixtures/npm-beside-rifty.ts';

const PUBLISHED: Published = {
  leaf: { '1.0.0': {}, '2.0.0': { bin: { leaf: 'index.js' } } },
  tool: {
    '1.0.0': { dependencies: { leaf: '1.0.0' } },
    '2.0.0': { dependencies: { leaf: '^2.0.0' } },
  },
  host: { '1.0.0': {} },
  plugin: { '1.0.0': { peerDependencies: { host: '1.0.0' } } },
  maybe: { '1.0.0': { optionalDependencies: { leaf: '1.0.0' } } },
  native: { '1.0.0': { os: ['darwin'] } },
  carrier: {
    '1.0.0': { dependencies: { inner: '1.0.0' }, bundleDependencies: ['inner'], bundled: {} },
  },
  inner: { '1.0.0': {} },
  lacks: { '1.0.0': { optionalDependencies: { missing: '1.0.0' } } },
  ca: { '1.0.0': { dependencies: { cb: '1.0.0' } }, '2.0.0': { dependencies: { cb: '2.0.0' } } },
  cb: { '1.0.0': { dependencies: { ca: '2.0.0' } }, '2.0.0': { dependencies: { ca: '1.0.0' } } },
};

let both: NpmBesideRifty;
beforeAll(async () => {
  both = await npmBesideRifty(PUBLISHED);
});
afterAll(() => both.close());

const manifest = (fields: object, indent = 2) =>
  `${JSON.stringify({ name: 'app', version: '1.0.0', ...fields }, null, indent)}\n`;
const A = {
  'libs/a/package.json': '{"name":"a","version":"1.0.0","dependencies":{"leaf":"1.0.0"}}',
};

const LOCK = 'npm install --package-lock-only --lockfile-version=2';
const ROW = { timeout: 60_000 };

/** The same files, the lock npm's; after each command all of it as npm leaves it. */
async function expectSameAsNpm(files: Files, lines: readonly string[]): Promise<void> {
  const theirs = await both.npmProject();
  await theirs.write(files);
  const { code, own: locked } = await theirs.run(LOCK);
  expect(code).toBe(0);
  expect(JSON.parse(locked['package-lock.json']!)).toMatchObject({ lockfileVersion: 2 });
  const tiers = await Promise.all(
    (['coi', 'no-coi'] as const).map((tier) => both.riftyProject(tier)),
  );
  for (const ours of tiers) await ours.write(locked);
  for (const line of lines) {
    const { code, own, installed, commands } = await theirs.run(line);
    for (const ours of tiers)
      expect(await ours.run(line), line).toMatchObject({ code, own, installed, commands });
  }
}

describe('a lock of version 2', () => {
  it.each<[string, Files, readonly string[]]>([
    [
      'stays as it is while nothing changes',
      { 'package.json': manifest({ dependencies: { tool: '1.0.0', leaf: '2.0.0' } }) },
      ['npm install', 'npm install', 'npm ci', 'npm install'],
    ],
    [
      'gets what is added, for each kind, and loses what is removed',
      { 'package.json': manifest({ dependencies: { tool: '1.0.0' } }) },
      [
        'npm install leaf@2.0.0',
        'npm install -D plugin',
        'npm install maybe',
        'npm ci',
        'npm uninstall tool',
        'npm uninstall plugin maybe leaf',
        'npm install host',
      ],
    ],
    [
      'another name, a peer, another platform, a bundled package, a cycle',
      {
        'package.json': manifest({
          dependencies: { other: 'npm:leaf@1.0.0', plugin: '1.0.0', carrier: '1.0.0', ca: '1.0.0' },
          devDependencies: { leaf: '2.0.0' },
          optionalDependencies: { native: '1.0.0', maybe: '1.0.0' },
        }),
      },
      ['npm install', 'npm ci', 'npm install tool@2.0.0', 'npm uninstall ca'],
    ],
    [
      'overrides',
      {
        'package.json': manifest({
          dependencies: { tool: '1.0.0' },
          overrides: { tool: { leaf: '2.0.0' } },
        }),
      },
      ['npm install', 'npm install maybe', 'npm ci'],
    ],
    [
      'a directory',
      { ...A, 'package.json': manifest({ dependencies: { a: 'file:libs/a', leaf: '2.0.0' } }) },
      ['npm install', 'npm install host', 'npm ci', 'npm uninstall a'],
    ],
    [
      'laid out with tabs',
      {
        'package.json': JSON.stringify(
          { name: 'app', dependencies: { tool: '1.0.0' } },
          null,
          '\t',
        ),
      },
      ['npm install', 'npm install host'],
    ],
    [
      'peers left alone',
      {
        '.npmrc': 'legacy-peer-deps=true\n',
        'package.json': manifest({ dependencies: { plugin: '1.0.0', tool: '1.0.0' } }),
      },
      ['npm install', 'npm install leaf@2.0.0', 'npm uninstall tool', 'npm ci'],
    ],
    [
      'optional packages the registry has not',
      {
        'package.json': manifest({
          dependencies: { lacks: '1.0.0' },
          optionalDependencies: { missing: '1.0.0' },
        }),
      },
      ['npm install', 'npm install', 'npm ci', 'npm install host'],
    ],
    [
      'a name an override has, installed by that version',
      { 'package.json': manifest({ overrides: { leaf: '1.0.0' } }) },
      ['npm install leaf@1.0.0'],
    ],
    ['of no packages', { 'package.json': manifest({}) }, ['npm install', 'npm install leaf']],
  ])('%s', ROW, (_, files, lines) => expectSameAsNpm(files, lines));

  it('package.json edited by hand', ROW, async () => {
    const theirs = await both.npmProject();
    await theirs.write({ 'package.json': manifest({ dependencies: { tool: '1.0.0' } }) });
    const { own } = await theirs.run(LOCK);
    const edited = {
      'package.json': manifest({ dependencies: { tool: '2.0.0', plugin: '1.0.0' } }),
    };
    await theirs.write(edited);
    const expected = await theirs.run('npm install');
    for (const tier of ['coi', 'no-coi'] as const) {
      const ours = await both.riftyProject(tier);
      await ours.write({ ...own, ...edited });
      const { code, own: left, installed } = await ours.run('npm install');
      expect({ code, left, installed }).toEqual({
        ...{ code: 0, left: expected.own, installed: expected.installed },
      });
      // The record of the tree is of version 3, as npm's.
      await ours.reopen();
      expect((await ours.run('npm install')).own).toEqual(left);
    }
  });

  // npm refuses these; rifty installs them (compat: `package.json#overrides`), whatever the lock.
  it.each<[string, object]>([
    ['a direct dependency', { leaf: '2.0.0' }],
    ['`parent>name`', { 'tool>leaf': '2.0.0' }],
    ['another package', { leaf: 'inner' }],
  ])('overrides rifty alone takes, %s: as with version 3', ROW, async (_, overrides) => {
    const dependencies = { leaf: '1.0.0', tool: '1.0.0' };
    const { own } = await both.npm({ 'package.json': manifest({ dependencies }) }, LOCK);
    const { dependencies: __, ...rest } = JSON.parse(own['package-lock.json']!);
    const [two, three] = await Promise.all(
      [own['package-lock.json']!, JSON.stringify({ ...rest, lockfileVersion: 3 })].map((lock) =>
        both.riftyOn('coi')(
          { 'package.json': manifest({ dependencies, overrides }), 'package-lock.json': lock },
          'npm install',
        ),
      ),
    );
    expect([two!.code, three!.code]).toEqual([0, 0]);
    expect(two!.installed).toEqual(three!.installed);
    const { dependencies: section, ...left } = JSON.parse(two!.own['package-lock.json']!);
    expect({ ...left, lockfileVersion: 3 }).toEqual(JSON.parse(three!.own['package-lock.json']!));
    expect(section.leaf.version).toContain(left.packages['node_modules/leaf'].version);
  });

  it('without `packages` it is refused by name, and nothing changes', ROW, async () => {
    const theirs = await both.npmProject();
    await theirs.write({ 'package.json': manifest({ dependencies: { leaf: '1.0.0' } }) });
    const { own } = await theirs.run(LOCK);
    const { packages: _, ...lock } = JSON.parse(own['package-lock.json']!);
    const files = { ...own, 'package-lock.json': JSON.stringify(lock) };
    for (const line of ['npm install', 'npm ci']) {
      const { code, own: left, installed, output } = await both.riftyOn('coi')(files, line);
      expect({ code, left, installed }).toEqual({ code: 1, left: files, installed: {} });
      expect(output).toContain('npm-client.lockfile.v2');
    }
  });

  it("the caller's overrides are in the section for older npms too", ROW, async () => {
    const dependencies = { tool: '1.0.0' };
    const overrides = { leaf: '2.0.0' };
    const locked = await both.npm({ 'package.json': manifest({ dependencies }) }, LOCK);
    const theirs = await both.npm(
      { ...locked.own, 'package.json': manifest({ dependencies, overrides }) },
      'npm install',
    );
    const vfs = new MemoryVfs();
    await vfs.mkdir('/p');
    for (const [path, text] of Object.entries(locked.own)) await vfs.writeFile(`/p/${path}`, text);
    const registry = new RegistryClient({ baseUrl: both.origin, maxRetries: 0 });
    await install({ vfs, cwd: '/p', registry, overrides, ignoreScripts: true });
    expect(await vfs.readFileText('/p/package-lock.json')).toBe(theirs.own['package-lock.json']);
  });

  it('`npm ci` refuses one that is behind package.json', ROW, async () => {
    const theirs = await both.npmProject();
    await theirs.write({ 'package.json': manifest({ dependencies: { tool: '1.0.0' } }) });
    const { own } = await theirs.run(LOCK);
    const files = { ...own, 'package.json': manifest({ dependencies: { tool: '2.0.0' } }) };
    const npm = await both.npm(files, 'npm ci');
    const rifty = await both.riftyOn('coi')(files, 'npm ci');
    expect(npm.code).toBe(1);
    expect(rifty).toMatchObject({ code: 1, own: npm.own, installed: {} });
    expect(rifty.output).toContain('Invalid: lock file');
  });
});
