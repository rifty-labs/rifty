/**
 * An outside upgraded socket `unref()`ed or destroyed lets the process end as Node's does (C34); after
 * `end()` what the server still sends is read as in Node, the hold until it closes is declared. The faults
 * around it: the server closes it meanwhile, a destroy in the handshake, a last write cut off, several sockets; the npm `ws` client 7 and 8 from original tarballs (`terminate()` of a connection whose
 * server reads nothing, as of a dead one). Programs: `websocket-outside-hold-programs.ts`.
 */
import { type Server, createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { networkInterfaces } from 'node:os';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { npmTreeFiles } from '../../src/npm-tree-files.ts';
import { runInNode } from '../../src/run-in-node.ts';
import { runInRifty } from '../../src/run-in-rifty.ts';
import type { ParityCase } from '../../src/types.ts';
import {
  type HoldProgram,
  type HoldServer,
  type HoldTo,
  holdNames,
  holdPrograms,
  holdServer,
} from './websocket-outside-hold-programs.ts';

let http: Server;
let server: HoldServer;
let to: HoldTo;
beforeAll(async () => {
  const host = Object.values(networkInterfaces())
    .flat()
    .find((info) => info?.family === 'IPv4' && !info.internal)?.address;
  if (host === undefined) throw new Error('no non-loopback IPv4 interface');
  http = createServer();
  server = holdServer(http);
  await new Promise<void>((resolve) => http.listen(0, host, resolve));
  to = { host, port: (http.address() as AddressInfo).port };
});
afterAll(async () => {
  await server.close();
  await new Promise<void>((resolve) => http.close(() => resolve()));
});

/** The program's output and the bytes its server read of its messages. */
async function heldRun(run: () => Promise<string>): Promise<{ out: string; bytes: number }> {
  const release = server.hold();
  let out: string;
  try {
    out = await run();
  } finally {
    release();
  }
  return { out, bytes: await server.received() };
}

const trees = (tree: 'v7' | 'v8') =>
  npmTreeFiles(new URL('../../fixtures/npm/ws/', import.meta.url), tree);

describe('an outside upgraded socket holds the process as Node’s, faults around it', () => {
  // Those three are `websocket-outside-hold.test.ts`'s on this host.
  for (const name of holdNames.slice(3)) {
    it(name, async () => {
      const { code, ws, declared, sends } = holdPrograms(to)[name] as HoldProgram;
      const program: ParityCase = {
        kind: 'http',
        patchesSharedRealm: true,
        drainCapMs: 10_000,
        code,
        ...(ws === undefined ? {} : { setup: { files: trees(ws) } }),
      };
      const node = await heldRun(() => runInNode(program));
      expect(node.out).toMatch(/^H\|/);
      const rifty = await heldRun(() => runInRifty(program));
      expect(rifty.out).toBe(declared?.(node.out) ?? node.out);
      if (sends === undefined) return;
      expect(node.bytes).toBe(sends.bytes);
      expect(rifty.bytes).toBe(sends.lost ?? sends.bytes);
    }, 30_000);
  }
});
