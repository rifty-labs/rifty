import { installHttpRegistry } from '@riftydev/net';
import { afterAll, beforeAll, expect, it } from 'vitest';
import {
  INDEX,
  type MirrorStand,
  installFromMirror,
  startMirror,
} from './npm-registry-mirror.test-fixture.ts';

let mirror: MirrorStand;
beforeAll(async () => {
  mirror = await startMirror();
  // `packageAcquisition.registryOrigin`, as the owner installs it.
  installHttpRegistry(JSON.stringify({ origin: mirror.origin, base: mirror.registryUrl }));
});
afterAll(() => mirror.close());

it('a mirror named by registryOrigin: its archives go through the host proxy, as its metadata', async () => {
  expect(await installFromMirror(mirror.registryUrl)).toBe(INDEX);
  expect(mirror.seen).toEqual(['proxy /mirrored', 'proxy /mirrored/-/mirrored-1.0.0.tgz']);
});
