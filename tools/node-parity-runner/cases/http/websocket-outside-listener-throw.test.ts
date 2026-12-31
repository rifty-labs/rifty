/**
 * A WebSocket to a server outside, over `http.request` with `Upgrade` (the npm `ws` client's way): what
 * a listener of the upgraded socket throws is an uncaught exception, the socket goes on (C32). The
 * server is the npm `ws` one, on a non-loopback address. Each program in a realm of its own; one whose
 * throw nobody hears ends with it. The order against the ticks and jobs the listener queued: browser-unit
 * `outside-upgrade-listener-throw.spec.ts` (this host has no Node tick order, compat `process.md`).
 */
import { networkInterfaces } from 'node:os';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runInNode } from '../../src/run-in-node.ts';
import { runInRifty } from '../../src/run-in-rifty.ts';
import type { ParityCase } from '../../src/types.ts';
import {
  type UpgradeServer,
  type UpgradeTo,
  binaryPrograms,
  upgradePrograms,
  upgradeServer,
} from './websocket-outside-listener-programs.ts';

let server: UpgradeServer;
let to: UpgradeTo;
beforeAll(async () => {
  const host = Object.values(networkInterfaces())
    .flat()
    .find((info) => info?.family === 'IPv4' && !info.internal)?.address;
  if (host === undefined) throw new Error('no non-loopback IPv4 interface');
  server = upgradeServer({ host, port: 0 });
  await new Promise<void>((resolve) => server.once('listening', resolve));
  to = { host, port: server.address().port };
});
afterAll(async () => {
  for (const client of server.clients) client.terminate();
  await new Promise<void>((resolve) => server.close(resolve));
});

type File = keyof ReturnType<typeof upgradePrograms>;
// `write.cjs` in browser-unit only: on this host the socket destroyed after its write callback threw
// never emits 'close' (main too; not a promise of rifty's).
const files = (
  Object.keys(upgradePrograms({ host: '', port: 0 }, { order: false })) as File[]
).filter((file) => file !== 'write.cjs');

describe('a throw of a listener of the upgraded socket is uncaught, and the socket goes on, as in Node', () => {
  for (const file of files) {
    it(file, async () => {
      const program: ParityCase = {
        kind: 'http',
        // A realm of its own: a run's process listeners hear the next one's rejections.
        patchesSharedRealm: true,
        drainCapMs: 10_000,
        code: upgradePrograms(to, { order: false })[file],
      };
      if (file === 'data-rejection.cjs') {
        // Nothing hears the uncaught exception: it ends the process, in Node with exit 1.
        await expect(runInNode(program)).rejects.toThrow(/Node exited 1: [\s\S]*Error: data 1/);
        await expect(runInRifty(program)).rejects.toThrow(/^data 1$/);
        return;
      }
      expect(await runInRifty(program)).toBe(await runInNode(program));
    }, 30_000);
  }
});

describe("a binary frame comes whole past the program's own `WebSocket.prototype.binaryType`, as in Node", () => {
  // `binary-object-value.cjs` in browser-unit only: this host's own WebSocket does not connect then.
  const binary = Object.keys(binaryPrograms({ host: '', port: 0 })).filter(
    (file) => file !== 'binary-object-value.cjs',
  );
  for (const file of binary) {
    it(file, async () => {
      const program: ParityCase = {
        kind: 'http',
        // It replaces a member of the realm's class.
        patchesSharedRealm: true,
        drainCapMs: 10_000,
        code: binaryPrograms(to)[file as keyof ReturnType<typeof binaryPrograms>],
      };
      const node = await runInNode(program);
      expect(node).toContain('U|data 82030100ff\nU|data 82030200ff\nU|close');
      expect(await runInRifty(program)).toBe(node);
    }, 30_000);
  }
});
