/**
 * `allowScripts` of npm 11.21.3 names a package by the name and version in its archive URL
 * (`<name>/-/<name>-<version>.tgz`), not by the registry's version: where the URL does not carry it
 * (GitHub Packages), a version's `false` blocks and a version's `true` does not allow.
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { archiveIdentity } from '../../packages/workbench/src/glue/npm-install-scripts.ts';
import { extractNpm } from '../browser-unit/fixtures/npm-express/oracle.ts';
import {
  type NpmBesideRifty,
  type Outcome,
  type Project,
  npmBesideRifty,
} from './fixtures/npm-beside-rifty.ts';

/** Each at 1.0.0, with an install script; served where its URL says. */
const SERVED: Readonly<Record<string, (version: string) => string>> = {
  std: (version) => `std/-/std-${version}.tgz`,
  bare: (version) => `bare/-/${version}.tgz`,
  '@s/scoped': (version) => `@s/scoped/-/${version}.tgz`,
  // The URL names another version than the registry's.
  moved: () => 'moved/-/moved-2.0.0.tgz',
  // Another name.
  renamed: (version) => `other/-/other-${version}.tgz`,
  // A version and no name.
  nameless: (version) => `nameless/-${version}.tgz`,
};

let both: NpmBesideRifty;
beforeAll(async () => {
  const fields = { scripts: { install: 'echo built > MARKER' }, hasInstallScript: true };
  both = await npmBesideRifty(
    Object.fromEntries(Object.keys(SERVED).map((name) => [name, { '1.0.0': fields }])),
    {},
    {},
    (name, version) => SERVED[name]!(version),
  );
});
afterAll(() => both.close());

const TIERS = ['coi', 'no-coi'] as const;
const ROW = { timeout: 60_000 };

const seen = (name: string, { code, output, installed }: Outcome) => ({
  code,
  ran: `node_modules/${name}/MARKER` in installed,
  said: output.split('\n').filter((line) => line.startsWith('npm warn install-scripts')),
});

/** What npm does with the policy, and that rifty does the same. `lockOf`: from a lock made of npm's. */
async function asNpm(
  name: string,
  allowScripts: object | undefined,
  line = 'npm install',
  lockOf?: (npms: string) => string,
) {
  const project: Record<string, string> = {
    'package.json': JSON.stringify({
      ...{ name: 'app', version: '1.0.0', dependencies: { [name]: '1.0.0' } },
      ...(allowScripts && { allowScripts }),
    }),
  };
  if (lockOf) {
    const { own } = await both.npm(project, 'npm install --package-lock-only');
    project['package-lock.json'] = lockOf(own['package-lock.json']!);
  }
  const npm = seen(name, await both.npm(project, line));
  expect(npm.code).toBe(0);
  for (const tier of TIERS)
    expect(seen(name, await both.riftyOn(tier)(project, line)), tier).toEqual(npm);
  return npm;
}

it(
  'a name allowed and its other version refused, of an archive without the version: no script, nothing said',
  ROW,
  async () => {
    expect(await asNpm('bare', { bare: true, 'bare@2.0.0': false })).toEqual({
      ...{ code: 0, ran: false, said: [] },
    });
  },
);

it(
  "the registry's version refused, of an archive named for another: the script runs",
  ROW,
  async () => {
    const npm = await asNpm('moved', { 'moved@1.0.0': false });
    expect(npm.ran).toBe(true);
    expect(npm.said).toContain(
      'npm warn install-scripts   moved@2.0.0 (install: echo built > MARKER)',
    );
  },
);

it(
  "the registry's name refused, of an archive named for another: the script runs",
  ROW,
  async () => {
    const npm = await asNpm('renamed', { renamed: false });
    expect(npm.ran).toBe(true);
    expect(npm.said).toContain(
      'npm warn install-scripts   other@1.0.0 (install: echo built > MARKER)',
    );
    expect((await asNpm('renamed', { other: false })).ran).toBe(false);
  },
);

const POLICIES: Readonly<Record<string, (name: string) => object | undefined>> = {
  none: () => undefined,
  'the version refused': (name) => ({ [`${name}@1.0.0`]: false }),
  'another version refused': (name) => ({ [`${name}@2.0.0`]: false }),
  'one of the versions refused': (name) => ({ [`${name}@1.0.0 || 2.0.0`]: false }),
  'the version allowed': (name) => ({ [`${name}@1.0.0`]: true }),
  'another version allowed': (name) => ({ [`${name}@2.0.0`]: true }),
  'the name allowed': (name) => ({ [name]: true }),
  'the name refused': (name) => ({ [name]: false }),
  'the name allowed, another version refused': (name) => ({
    [name]: true,
    [`${name}@2.0.0`]: false,
  }),
};
const OF_ALL = Object.keys(POLICIES);
const FEW = ['none', 'the version refused', 'another version refused', 'the version allowed'];

describe.each([
  ['std', 'name-version.tgz', OF_ALL],
  // The last: the first row.
  ['bare', 'version.tgz', OF_ALL.slice(0, -1)],
  ['@s/scoped', 'a scoped version.tgz', FEW],
  ['moved', 'name-2.0.0.tgz of 1.0.0', FEW.filter((policy) => policy !== 'the version refused')],
  ['nameless', '-version.tgz', [...FEW, 'the name allowed', 'the name refused']],
])('%s, archive %s', (name, _, policies) => {
  it.each(policies)('%s', ROW, async (policy) => {
    await asNpm(name, POLICIES[policy]!(name));
  });
});

const withoutUrls = (lock: string) =>
  JSON.stringify(JSON.parse(lock, (key, value) => (key === 'resolved' ? undefined : value)));

// npm's omit-lockfile-registry-resolved writes such a lock.
describe.each(['npm ci', 'npm install'])('%s, a lock without archive URLs', (line) => {
  it.each([...FEW, 'the name allowed', 'the name allowed, another version refused'])(
    '%s',
    ROW,
    async (policy) => {
      await asNpm('std', POLICIES[policy]!('std'), line, withoutUrls);
    },
  );
});

// Not npm's: `npm install` writes the URLs into such a lock, and the next install goes by them.
it.each<[string, object, string]>([
  ['std', { std: true, 'std@2.0.0': false }, 'ran'],
  ['moved', { 'moved@1.0.0': false }, 'ran, warned'],
  ['renamed', { renamed: false }, 'ran, warned'],
])(
  'declared: npm ci after npm install, a lock without archive URLs: %s %j',
  ROW,
  async (name, allowScripts, declared) => {
    const files = {
      'package.json': JSON.stringify({
        ...{ name: 'app', version: '1.0.0', dependencies: { [name]: '1.0.0' }, allowScripts },
      }),
    };
    const { own } = await both.npm(files, 'npm install --package-lock-only');
    const lock = withoutUrls(own['package-lock.json']!);
    const answers = async (project: Project) => {
      await project.write({ ...files, 'package-lock.json': lock });
      const all: string[] = [];
      for (const line of ['npm install', 'npm ci']) {
        const { code, ran, said } = seen(name, await project.run(line));
        expect(code).toBe(0);
        all.push(`${ran ? 'ran' : 'not run'}${said.length > 0 ? ', warned' : ''}`);
      }
      return all;
    };
    expect(await answers(await both.npmProject())).toEqual(['not run', 'not run']);
    for (const tier of TIERS)
      expect(await answers(await both.riftyProject(tier)), tier).toEqual(['not run', declared]);
  },
);

it.each(['another version refused', 'the version allowed'])(
  "npm ci, npm's lock of an archive without the version: %s",
  ROW,
  async (policy) => {
    await asNpm('bare', POLICIES[policy]!('bare'), 'npm ci', (npms) => npms);
  },
);

it("reads an archive URL as npm's version-from-tgz.js", async () => {
  const dir = await mkdtemp(join(tmpdir(), 'rifty-npm-tgz-'));
  try {
    extractNpm(dir);
    const fromTgz = createRequire(import.meta.url)(
      join(dir, 'package/node_modules/@npmcli/arborist/lib/version-from-tgz.js'),
    ) as (name: string, url: string) => unknown;
    const urls = [
      'https://r.example/demo/-/demo-1.0.0.tgz',
      'http://r.example/demo/-/demo-1.0.0.tgz',
      'https://r.example/demo-js/-/demo-js-1.2.3.tgz',
      'https://r.example/@s/demo/-/demo-1.0.0.tgz',
      'https://r.example/@s%2fdemo/-/demo-1.0.0.tgz',
      'https://r.example/@s%2Fdemo/-/demo-1.0.0.tgz',
      'https://r.example/s/demo/-/demo-1.0.0.tgz',
      'https://r.example/demo/-/1.0.0.tgz',
      'https://r.example/@s/demo/-/1.0.0.tgz',
      'https://r.example/demo/-/demo-2.0.0.tgz',
      'https://r.example/demo/-/other-1.0.0.tgz',
      'https://npm.pkg.github.com/download/@s/demo/1.0.0/0a1b2c3d4e5f',
      'https://r.example/demo/-/demo-1.0.0.tgz?token=x',
      'https://r.example/demo/-/demo-1.0.0.tgz#x',
      'https://r.example/demo/-/demo-1.0.0.tgz/',
      'https://r.example/demo/-/demo-1.0.0.tar.gz',
      'https://r.example/demo/-/demo-1.0.0.TGZ',
      'https://r.example/mirror/npm/demo/-/demo-1.0.0.tgz',
      'https://r.example/a/-/b/demo/-/demo-1.0.0.tgz',
      'https://r.example/demo/-/sub/demo-1.0.0.tgz',
      'https://r.example/demo/-/demo-1.0.0-beta.1.tgz',
      'https://r.example/demo/-/demo-1.0.0+build.5.tgz',
      'https://r.example/demo/-/demo-v1.0.0.tgz',
      'https://r.example/demo/-/demo-01.0.0.tgz',
      'https://r.example/demo/-/demo-1.0.tgz',
      'https://r.example/d%20o/-/d%20o-1.0.0.tgz',
      'https://r.example/-1.0.0.tgz',
      'https://r.example/-/-1.0.0.tgz',
      'file:///x/demo-1.0.0.tgz',
      'file:///x/-1.0.0.tgz',
    ];
    expect(urls.map((url) => [url, archiveIdentity(url)])).toEqual(
      urls.map((url) => [url, fromTgz('', url)]),
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
