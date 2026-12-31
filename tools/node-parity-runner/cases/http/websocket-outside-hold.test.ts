/**
 * An outside WebSocket holds the process while it is open, as Node's socket, and lets it end once it
 * is closed (#2220). The npm `ws` server holds each connection until the run has ended, or a bound of
 * the test's own; a timer the program `unref()`s tells whether something still held the process.
 * Global `WebSocket` and `http.request` with `Upgrade` (the npm `ws` client's way).
 */
import { createRequire } from 'node:module';
import { networkInterfaces } from 'node:os';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runInNode } from '../../src/run-in-node.ts';
import { runInRifty } from '../../src/run-in-rifty.ts';
import type { ParityCase } from '../../src/types.ts';

interface Peer {
  readonly _socket: { pause(): void; resume(): void };
  close(code: number, reason: string): void;
  terminate(): void;
}
interface Wss {
  once(event: 'listening', listener: () => void): unknown;
  on(event: 'connection', listener: (peer: Peer, req: { readonly url?: string }) => void): unknown;
  address(): { readonly port: number };
  readonly clients: Set<Peer>;
  close(done: () => void): void;
}
const { WebSocketServer } = createRequire(import.meta.url)('ws') as {
  WebSocketServer: new (options: { host: string; port: 0 }) => Wss;
};

/** Only bounds the test: what is held is released when the run ends, whatever this is. */
const BOUND_MS = 3_000;
let wss: Wss;
let to: To;
let held: Promise<void> = Promise.resolve();
beforeAll(async () => {
  const host = Object.values(networkInterfaces())
    .flat()
    .find((info) => info?.family === 'IPv4' && !info.internal)?.address;
  if (host === undefined) throw new Error('no non-loopback IPv4 interface');
  wss = new WebSocketServer({ host, port: 0 });
  // `/drop`: gone at once, no Close. `/mute`: reads nothing (a Close of the client stays unanswered).
  wss.on('connection', (peer, req) => {
    if (req.url === '/drop') return peer.terminate();
    if (req.url === '/mute') peer._socket.pause();
    void held.then(() => {
      peer._socket.resume();
      peer.close(1000, 'bye');
    });
  });
  await new Promise<void>((resolve) => wss.once('listening', resolve));
  to = { host, port: wss.address().port };
});
afterAll(async () => {
  for (const peer of wss.clients) peer.terminate();
  await new Promise<void>((resolve) => wss.close(resolve));
});

interface To {
  readonly host: string;
  readonly port: number;
}

async function heldRun(run: () => Promise<string>): Promise<string> {
  let ended!: () => void;
  const end = new Promise<void>((resolve) => {
    ended = resolve;
  });
  held = Promise.race([end, new Promise<void>((resolve) => setTimeout(resolve, BOUND_MS))]);
  try {
    return await run();
  } finally {
    ended();
  }
}

const head = `const http = require('node:http');
const { Buffer } = require('node:buffer');
const log = (line) => console.log('H|' + line);
setTimeout(() => log('held'), 300).unref();
`;
const global = (to: To, path: string, body: string) => `${head}
const url = ${JSON.stringify(`ws://${to.host}:${to.port}${path}`)};
${body}`;
const upgrade = (to: To, path: string, body: string) => `${head}
const req = http.request({
  host: ${JSON.stringify(to.host)}, port: ${to.port}, path: ${JSON.stringify(path)},
  headers: {
    Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Version': '13',
    'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==',
  },
});
req.on('upgrade', (res, socket) => {
  log('upgraded');
  // A Close of the server is answered (a masked one, its key 0), as the npm \`ws\` client does.
  socket.on('data', (data) => {
    if ((data[0] & 15) === 8) socket.write(Buffer.from([0x88, 0x82, 0, 0, 0, 0, 0x03, 0xe8]));
  });
  socket.on('error', (e) => log('error ' + e.message));
  socket.on('close', () => log('close'));
  ${body}
});
req.end();`;
const onClose = "(e) => log('close ' + e.code)";

/** `declared`: Node's stdout as rifty gives it, its backlog item named. */
const rows = (to: To): Record<string, { code: string; declared?: (node: string) => string }> => ({
  'global, open, no listeners': { code: global(to, '/', 'new WebSocket(url);') },
  'global, closed by the client': {
    code: global(
      to,
      '/',
      `const ws = new WebSocket(url);\nws.onopen = () => ws.close();\nws.onclose = ${onClose};`,
    ),
  },
  'global, closed by the client, the server does not answer': {
    code: global(
      to,
      '/mute',
      `const ws = new WebSocket(url);\nws.onopen = () => ws.close();\nws.onclose = ${onClose};`,
    ),
  },
  'global, the server gone without a Close': {
    code: global(
      to,
      '/drop',
      `const ws = new WebSocket(url);\nws.onerror = () => {};\nws.onclose = ${onClose};`,
    ),
  },
  'global, two of them': {
    code: global(to, '/', `for (let i = 0; i < 2; i++) new WebSocket(url).onclose = ${onClose};`),
  },
  'upgrade, open': { code: upgrade(to, '/', '') },
  'upgrade, unref() then ref()': { code: upgrade(to, '/', 'socket.unref();\n  socket.ref();') },
  'upgrade, unref()': {
    code: upgrade(to, '/', 'socket.unref();'),
    // backlog net/outside-upgrade-socket-hold: the browser's WebSocket holds it, not the socket.
    declared: (node) => `${node}H|held\nH|close\n`,
  },
  'upgrade, end()': {
    code: upgrade(to, '/', "socket.removeAllListeners('data').resume().end();"),
    // backlog net/outside-upgrade-socket-hold: the browser's WebSocket stays open.
    declared: (node) => node.replace('H|close\n', 'H|held\nH|close\n'),
  },
  'upgrade, the server gone without a Close': {
    code: upgrade(to, '/drop', ''),
    // backlog net/outside-upgrade-socket-hold: undici's `error` event comes first; Chromium has none.
    declared: (node) => node.replace('H|close\n', 'H|error WebSocket connection failed\nH|close\n'),
  },
});
// Names only: the address is the server's, known once it listens.
const names = Object.keys(rows({ host: '', port: 0 }));

describe('an outside WebSocket holds the process while it is open, as in Node', () => {
  for (const name of names) {
    it(name, async () => {
      const row = rows(to)[name] as { code: string; declared?: (node: string) => string };
      const program: ParityCase = {
        kind: 'http',
        patchesSharedRealm: true,
        drainCapMs: 10_000,
        code: row.code,
      };
      const node = await heldRun(() => runInNode(program));
      expect(await heldRun(() => runInRifty(program))).toBe(row.declared?.(node) ?? node);
    }, 30_000);
  }
});
