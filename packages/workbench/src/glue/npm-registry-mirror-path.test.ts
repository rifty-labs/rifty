import { installHttpRegistry } from '@riftydev/net';
import { MemoryVfs } from '@riftydev/vfs';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import {
  INDEX,
  type MirrorProject,
  type MirrorStand,
  installFromMirror,
  integrity,
  mirrorRegistry,
  startMirror,
} from './npm-registry-mirror.test-fixture.ts';

// Artifactory, Nexus, Verdaccio's `url_prefix`: the registry is under a path of the mirror, where
// the host proxy forwards `/npm-registry/`; `registryOrigin` is an origin, the root of which the
// proxy is taken for. The page asks the archives itself. This mirror lets it (CORS).
const PATH = '/artifactory/api/npm/npm-remote';
const ARCHIVE = `${PATH}/mirrored/-/mirrored-1.0.0.tgz`;
const SECRET = 'npm_S3cret';
let mirror: MirrorStand;
beforeAll(async () => {
  mirror = await startMirror(PATH, true);
  installHttpRegistry(JSON.stringify({ origin: mirror.origin, base: mirror.registryUrl }));
});
afterAll(() => mirror.close());
beforeEach(() => {
  mirror.seen.length = 0;
});

it.each<NonNullable<MirrorProject['section']>>(['dependencies', 'optionalDependencies'])(
  'a mirror under a path that a page may read: %s are installed',
  async (section) => {
    const vfs = new MemoryVfs();
    expect(await installFromMirror(mirror.registryUrl, { vfs, section })).toBe(INDEX);
    expect(await vfs.readFileText('/app/node_modules/mirrored/package.json')).toBe(
      '{"name":"mirrored","version":"1.0.0"}',
    );
    const lock = JSON.parse(await vfs.readFileText('/app/package-lock.json'));
    expect(lock.packages['node_modules/mirrored']).toMatchObject({
      ...{ version: '1.0.0', resolved: `${mirror.origin}${ARCHIVE}`, integrity },
    });
    expect(mirror.seen).toEqual([`proxy ${PATH}/mirrored`, `page ${ARCHIVE}`]);
  },
);

// Its key goes nowhere: neither to the proxy nor past it.
it('a key for a mirror under a path is not sent, and npm says so', async () => {
  const npmrc = `//${new URL(mirror.origin).host}/:_authToken=${SECRET}\n`;
  const warnings: string[] = [];
  await expect(
    installFromMirror(mirror.registryUrl, {
      ...{ npmrc, section: 'optionalDependencies' },
      onWarning: (line) => warnings.push(line),
    }),
  ).rejects.toThrow('ENOENT');
  expect(warnings).toEqual([
    expect.stringMatching(/^optional mirrored is left out: .*the key .* was not sent/),
  ]);
  expect(mirror.seen).toEqual([`proxy ${PATH}/mirrored`, `proxy ${PATH}${ARCHIVE}`]);
});

// The way without CORS: the proxy forwards to the mirror's root, npm's settings name the path.
it('a registry that .npmrc names under a path of registryOrigin: its archives go through the proxy', async () => {
  const npmrc = `registry=${mirror.origin}/npm/\n`;
  const registry = await mirrorRegistry(mirror.registryUrl, { npmrc });
  await registry.getTarball(`${mirror.origin}/npm/open/-/open-1.0.0.tgz`).catch(() => {});
  expect(mirror.seen).toEqual([`proxy ${PATH}/npm/open/-/open-1.0.0.tgz`]);
});

it.each([
  ['proxy', '/open/-/open-1.0.0.tgz'],
  ['proxy', '/@acme/open/-/open-1.0.0.tgz'],
  // Verdaccio's.
  ['proxy', '/@acme%2fopen/-/open-1.0.0.tgz'],
  ['proxy', '/-/tarballs/open-1.0.0.tgz'],
  ['proxy', '/download/@acme/open/1.0.0/5f1d'],
  ['page', '/npm/open/-/open-1.0.0.tgz'],
  ['page', '/npm/@acme/open/-/@acme/open-1.0.0.tgz'],
  ['page', '/npm/@acme%2fopen/-/open-1.0.0.tgz'],
  ['page', '/group/-/packages/npm/open/-/open-1.0.0.tgz'],
  ['page', '/group/-/open/-/open-1.0.0.tgz'],
])('the archives of registryOrigin: %s asks %s', async (who, path) => {
  const registry = await mirrorRegistry(mirror.registryUrl);
  // An alias: the project's name of the package is not the address's.
  await registry.getTarball(`${mirror.origin}${path}`, { packageName: 'alias' }).catch(() => {});
  expect(mirror.seen).toEqual([`${who} ${who === 'proxy' ? PATH : ''}${path}`]);
});
