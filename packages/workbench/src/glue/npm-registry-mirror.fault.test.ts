import { installHttpRegistry } from '@riftydev/net';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import {
  INDEX,
  type MirrorStand,
  type ProxyFault,
  installFromMirror,
  startMirror,
} from './npm-registry-mirror.test-fixture.ts';

// Network boundary: the archive of a registryOrigin mirror fails on the proxy. The install fails
// loudly and never falls back to the mirror itself, which no page may read.
let mirror: MirrorStand;
beforeAll(async () => {
  mirror = await startMirror();
  installHttpRegistry(JSON.stringify({ origin: mirror.origin, base: mirror.registryUrl }));
});
afterAll(() => mirror.close());
beforeEach(() => {
  mirror.seen.length = 0;
  mirror.fault = undefined;
});

const fromPage = () => mirror.seen.filter((line) => line.startsWith('page'));

// The failure's own words differ by engine; the contract is that it fails and where it went.
it.each<[string, ProxyFault, RegExp]>([
  ['the connection drops', (response) => response.socket?.destroy(), /./],
  [
    'the body is cut',
    (response, archive) => {
      response.writeHead(200, { 'content-length': archive.length });
      response.write(archive.subarray(0, archive.length >> 1), () => response.socket?.destroy());
    },
    /./,
  ],
  [
    'the body is corrupt',
    (response, archive) => {
      const corrupt = Buffer.from(archive);
      corrupt[corrupt.length >> 1]! ^= 0xff;
      response.end(corrupt);
    },
    /integrity|EINTEGRITY|sha512/i,
  ],
])('%s: the install fails, the mirror is not asked from the page', async (_name, fault, said) => {
  mirror.fault = fault;
  await expect(installFromMirror(mirror.registryUrl)).rejects.toThrow(said);
  expect(fromPage()).toEqual([]);
});

it('once the proxy answers again, the next install gets the bytes through it', async () => {
  mirror.fault = (response) => response.socket?.destroy();
  await expect(installFromMirror(mirror.registryUrl)).rejects.toThrow();
  mirror.fault = undefined;
  expect(await installFromMirror(mirror.registryUrl)).toBe(INDEX);
  expect(fromPage()).toEqual([]);
});
