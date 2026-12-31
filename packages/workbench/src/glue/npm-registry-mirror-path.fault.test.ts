import { installHttpRegistry } from '@riftydev/net';
import { MemoryVfs } from '@riftydev/vfs';
import { afterAll, beforeAll, expect, it } from 'vitest';
import {
  type MirrorStand,
  installFromMirror,
  mirrorRegistry,
  startMirror,
} from './npm-registry-mirror.test-fixture.ts';

// Network boundary: the page asks the archives of a mirror under a path itself, and gets none.
const PATH = '/artifactory/api/npm/npm-remote';
let mirror: MirrorStand;
beforeAll(async () => {
  mirror = await startMirror(PATH);
  installHttpRegistry(JSON.stringify({ origin: mirror.origin, base: mirror.registryUrl }));
});
afterAll(() => mirror.close());

it('a mirror under a path that no page may read: refused by its address, no tree is left', async () => {
  const vfs = new MemoryVfs();
  // The page cannot tell a CORS refusal from a lost connection.
  await expect(installFromMirror(mirror.registryUrl, { vfs })).rejects.toThrow(
    `${mirror.origin}${PATH}/mirrored/-/mirrored-1.0.0.tgz did not reach the page, which asked for it directly: the registry proxy does not serve this address, so it needs CORS headers`,
  );
  expect(await vfs.exists('/app/node_modules')).toBe(false);
  expect(await vfs.exists('/app/package-lock.json')).toBe(false);
});

it('an archive the proxy names by its own address was not asked for past it', async () => {
  mirror.fault = (response) => response.socket?.destroy();
  const registry = await mirrorRegistry(mirror.registryUrl);
  const error = await registry
    .getTarball(`${mirror.registryUrl}mirrored/-/mirrored-1.0.0.tgz`)
    .catch((failure) => failure);
  expect(error.name).toBe('TypeError');
  expect(error.message).not.toContain('CORS');
});
