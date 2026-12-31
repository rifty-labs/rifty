/**
 * An outside WebSocket holds the process while it is open, as Node's socket, and lets it end once it
 * is closed (#2220). The npm `ws` server holds each connection until the program says that something
 * still holds it (a timer it `unref()`ed fired), or until the run has ended: no clock but that timer's.
 * Global `WebSocket` and `http.request` with `Upgrade` (the npm `ws` client's way).
 */
import { type Server, createServer } from 'node:http';
import { createRequire } from 'node:module';
import type { AddressInfo } from 'node:net';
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
  on(event: 'connection', listener: (peer: Peer, req: { readonly url?: string }) => void): unknown;
  readonly clients: Set<Peer>;
  close(done: () => void): void;
}
const { WebSocketServer } = createRequire(import.meta.url)('ws') as {
  WebSocketServer: new (options: { server: Server }) => Wss;
};

let http: Server;
let wss: Wss;
let to: To;
let held: Promise<void> = Promise.resolve();
let release = (): void => {};
beforeAll(async () => {
  const host = Object.values(networkInterfaces())
    .flat()
    .find((info) => info?.family === 'IPv4' && !info.internal)?.address;
  if (host === undefined) throw new Error('no non-loopback IPv4 interface');
  http = createServer((_req, res) => {
    release();
    res.end();
  });
  wss = new WebSocketServer({ server: http });
  // `/drop`: gone at once, no Close. `/mute`: reads nothing (a Close of the client stays unanswered).
  wss.on('connection', (peer, req) => {
    if (req.url === '/drop') return peer.terminate();
    if (req.url === '/mute') peer._socket.pause();
    void held.then(() => {
      peer._socket.resume();
      peer.close(1000, 'bye');
    });
  });
  await new Promise<void>((resolve) => http.listen(0, host, resolve));
  to = { host, port: (http.address() as AddressInfo).port };
});
afterAll(async () => {
  for (const peer of wss.clients) peer.terminate();
  await new Promise<void>((resolve) => wss.close(resolve));
  await new Promise<void>((resolve) => http.close(() => resolve()));
});

interface To {
  readonly host: string;
  readonly port: number;
}

async function heldRun(run: () => Promise<string>): Promise<string> {
  held = new Promise<void>((resolve) => {
    release = resolve;
  });
  try {
    return await run();
  } finally {
    release();
  }
}

/** `watch()`: a second on, does something still hold the process? */
const head = (to: To) => `const http = require('node:http');
const { Buffer } = require('node:buffer');
const log = (line) => console.log('H|' + line);
const watch = () => setTimeout(() => {
  log('held');
  http.get({ host: ${JSON.stringify(to.host)}, port: ${to.port}, agent: false }, (res) => res.resume());
}, 1000).unref();
`;
const global = (to: To, path: string, body: string) => `${head(to)}
const url = ${JSON.stringify(`ws://${to.host}:${to.port}${path}`)};
${body}`;
const upgrade = (to: To, path: string, body: string) => `${head(to)}
const req = http.request({
  host: ${JSON.stringify(to.host)}, port: ${to.port}, path: ${JSON.stringify(path)},
  headers: {
    Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Version': '13',
    'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==',
  },
});
req.on('upgrade', (res, socket) => {
  log('upgraded');
  watch();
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
/** Its end is what is watched. */
const lastClose = "(e) => { log('close ' + e.code); watch(); }";

/** `declared`: Node's stdout as rifty gives it, its backlog item named. */
const rows = (to: To): Record<string, { code: string; declared?: (node: string) => string }> => ({
  'global, open, no listeners': { code: global(to, '/', 'new WebSocket(url);\nwatch();') },
  'global, closed by the client': {
    code: global(
      to,
      '/',
      `const ws = new WebSocket(url);\nws.onopen = () => ws.close();\nws.onclose = ${lastClose};`,
    ),
  },
  'global, closed by the client, the server does not answer': {
    code: global(
      to,
      '/mute',
      `const ws = new WebSocket(url);\nws.onopen = () => { ws.close(); watch(); };\nws.onclose = ${onClose};`,
    ),
  },
  'global, the server gone without a Close': {
    code: global(
      to,
      '/drop',
      `const ws = new WebSocket(url);\nws.onerror = () => {};\nws.onclose = ${lastClose};`,
    ),
  },
  'global, one of two closed': {
    code: global(
      to,
      '/',
      `new WebSocket(url).onclose = ${onClose};\nconst ws = new WebSocket(url);\nws.onopen = () => ws.close();\nws.onclose = ${lastClose};`,
    ),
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
  'upgrade, destroy(), the server does not answer': {
    code: upgrade(to, '/mute', 'socket.destroy();'),
    // backlog net/outside-upgrade-socket-hold: the browser's WebSocket waits for the server's Close.
    declared: (node) => `${node}H|held\n`,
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
