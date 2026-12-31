/**
 * An outside WebSocket open holds the process, as Node's socket: the npm `ws` server holds its Close
 * until the run has ended, or a bound of the test's own. A rifty that ends with the socket open
 * prints nothing of what the Close brings (#2220: on this host only the stdout grace caught it).
 * Programs: `websocket-outside-listener-programs.ts`.
 */
import { createRequire } from 'node:module';
import { networkInterfaces } from 'node:os';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { runInNode } from '../../src/run-in-node.ts';
import { runInRifty } from '../../src/run-in-rifty.ts';
import type { ParityCase } from '../../src/types.ts';
import { type UpgradeTo, upgradePrograms } from './websocket-outside-listener-programs.ts';

interface Peer {
  on(event: 'message', listener: () => void): unknown;
  close(code: number, reason: string): void;
  terminate(): void;
}
interface Wss {
  once(event: 'listening', listener: () => void): unknown;
  on(event: 'connection', listener: (peer: Peer) => void): unknown;
  address(): { readonly port: number };
  readonly clients: Set<Peer>;
  close(done: () => void): void;
}
const { WebSocketServer } = createRequire(import.meta.url)('ws') as {
  WebSocketServer: new (options: { host: string; port: 0 }) => Wss;
};

/** From the program's frame on: what holds nothing has ended by then. */
const BOUND_MS = 1_000;
let wss: Wss;
let to: UpgradeTo;
let ended: Promise<void> = Promise.resolve();
beforeAll(async () => {
  const host = Object.values(networkInterfaces())
    .flat()
    .find((info) => info?.family === 'IPv4' && !info.internal)?.address;
  if (host === undefined) throw new Error('no non-loopback IPv4 interface');
  wss = new WebSocketServer({ host, port: 0 });
  wss.on('connection', (peer) => {
    peer.on('message', () => {
      const bound = new Promise<void>((resolve) => setTimeout(resolve, BOUND_MS));
      void Promise.race([ended, bound]).then(() => peer.close(1000, 'bye'));
    });
  });
  await new Promise<void>((resolve) => wss.once('listening', resolve));
  to = { host, port: wss.address().port };
});
afterAll(async () => {
  for (const peer of wss.clients) peer.terminate();
  await new Promise<void>((resolve) => wss.close(resolve));
});

/** The run, with the server's Close held until it has ended. */
async function heldRun(run: () => Promise<string>): Promise<string> {
  let end!: () => void;
  ended = new Promise<void>((resolve) => {
    end = resolve;
  });
  try {
    return await run();
  } finally {
    end();
  }
}

for (const file of ['close.cjs', 'end.cjs'] as const) {
  it(`${file}: the Close held, the process waits for it`, async () => {
    const program: ParityCase = {
      kind: 'http',
      patchesSharedRealm: true,
      drainCapMs: 10_000,
      code: upgradePrograms(to, { order: false })[file],
    };
    const node = await heldRun(() => runInNode(program));
    expect(node).toContain('U|data bye\nU|end\n');
    expect(await heldRun(() => runInRifty(program))).toBe(node);
  }, 30_000);
}
