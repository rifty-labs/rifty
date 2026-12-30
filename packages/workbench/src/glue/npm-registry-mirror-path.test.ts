import { installHttpRegistry } from '@riftydev/net';
import { afterAll, beforeAll, expect, it } from 'vitest';
import {
  type MirrorStand,
  installFromMirror,
  startMirror,
} from './npm-registry-mirror.test-fixture.ts';

// Artifactory, Nexus: the registry is under a path of the mirror, where the host proxy forwards
// `/npm-registry/`; `registryOrigin` is an origin, the root of which the proxy is taken for.
const PATH = '/artifactory/api/npm/npm-remote';
let mirror: MirrorStand;
beforeAll(async () => {
  mirror = await startMirror(PATH);
  installHttpRegistry(JSON.stringify({ origin: mirror.origin, base: mirror.registryUrl }));
});
afterAll(() => mirror.close());

it('a mirror under a path: refused by name, never asked from the page', async () => {
  await expect(installFromMirror(mirror.registryUrl)).rejects.toThrow(
    `the registry proxy serves ${mirror.origin}/ (registryOrigin) from its root: a registry under ${PATH}/ is not reached through it`,
  );
  expect(mirror.seen.filter((line) => line.startsWith('page'))).toEqual([]);
});
