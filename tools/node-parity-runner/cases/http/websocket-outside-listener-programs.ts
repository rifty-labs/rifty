/**
 * Programs whose WebSocket to a server outside, over `http.request` with `Upgrade` (the npm `ws` client's
 * way), has a listener that throws (C32). Each file is a process of its own; its lines start with `U|`.
 * Their server: `upgradeServer`.
 * Parity `websocket-outside-listener-throw.test.ts`, browser-unit `outside-upgrade-listener-throw.spec.ts`.
 */
import type { Server } from 'node:http';
import { createRequire } from 'node:module';

export interface UpgradeTo {
  readonly host: string;
  readonly port: number;
}

/** What these tests take of the npm `ws` server (the tree has no `@types/ws`). */
export interface UpgradeServer {
  once(event: 'listening', listener: () => void): unknown;
  address(): { readonly port: number };
  readonly clients: Set<{ terminate(): void }>;
  close(done: () => void): void;
}
interface Peer {
  on(event: 'message', listener: () => void): unknown;
  send(data: string | Uint8Array): void;
  close(code: number, reason: string): void;
}
interface Wss extends UpgradeServer {
  on(event: 'connection', listener: (ws: Peer, req: { readonly url?: string }) => void): unknown;
}
const { WebSocketServer } = createRequire(import.meta.url)('ws') as {
  WebSocketServer: new (options: { host: string; port: 0 } | { server: Server }) => Wss;
};

/**
 * The npm `ws` server: each message of a client is answered with its next frame (on `/binary` its number,
 * 0 and 255), on `/close` with a Close.
 */
export function upgradeServer(
  options: { host: string; port: 0 } | { server: Server },
): UpgradeServer {
  const wss = new WebSocketServer(options);
  wss.on('connection', (ws, req) => {
    let sent = 0;
    ws.on('message', () => {
      if (req.url === '/close') ws.close(1000, 'bye');
      else if (req.url === '/binary') ws.send(Uint8Array.of(++sent, 0, 255));
      else ws.send(`frame ${++sent}`);
    });
  });
  return wss;
}

type Handlers = 'both' | 'exception' | 'rejection';

/**
 * `body`: the `'upgrade'` listener's, with `socket`, `ask()` (a frame of the client: the server answers
 * it) and `threw(label)`, which queues a tick and a promise job where `order` and throws.
 */
function program(to: UpgradeTo, path: string, handlers: Handlers, order: boolean, body: string) {
  return `const http = require('node:http');
const { Buffer } = require('node:buffer');
const log = (line) => console.log('U|' + line);
${handlers === 'rejection' ? '' : "process.on('uncaughtException', (e, origin) => log('uncaughtException ' + origin + ': ' + e.message));"}
${handlers === 'exception' ? '' : "process.on('unhandledRejection', (e) => log('unhandledRejection: ' + e.message));"}
/** A masked frame of the client (its key 0): text, or a Close. */
const frame = (text) => Buffer.concat([Buffer.from([0x81, 0x80 | text.length, 0, 0, 0, 0]), Buffer.from(text)]);
const close = Buffer.from([0x88, 0x82, 0, 0, 0, 0, 0x03, 0xe8]);
const threw = (label) => {
  ${order ? "process.nextTick(() => log(label + ' tick'));\n  Promise.resolve().then(() => log(label + ' job'));" : ''}
  throw new Error(label);
};
const req = http.request({
  host: ${JSON.stringify(to.host)},
  port: ${to.port},
  path: ${JSON.stringify(path)},
  headers: {
    Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Version': '13',
    'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==',
  },
});
req.on('error', (e) => log('request error: ' + e.message));
req.on('upgrade', (res, socket) => {
  log('upgraded ' + res.statusCode);
  const ask = () => socket.write(frame('next'));
  ${body}
});
req.end();
`;
}

/** Frames until `last`; the one at `throwAt` throws, after it asked for the next. */
const frames = (throwAt: number, last: number) => `let n = 0;
  socket.on('data', (data) => {
    log('data ' + data.subarray(2));
    if (++n === ${last}) return socket.destroy();
    ask();
    if (n === ${throwAt}) threw('data ' + n);
  });
  socket.on('close', () => log('close'));
  ask();`;

/** Its server closes at the first frame; the client answers the Close, then the server ends the connection. */
const ends = (throwing: 'end' | 'close') => `socket.on('data', (data) => {
    log('data ' + data.subarray(4));
    if ((data[0] & 15) === 8) socket.write(close);
  });
  socket.on('end', () => { log('end'); ${throwing === 'end' ? "threw('end');" : ''} });
  socket.on('close', () => { log('close'); ${throwing === 'close' ? "threw('close');" : ''} });
  ask();`;

/** A write callback of the client throws. */
const written = `socket.on('data', (data) => {
    log('data ' + data.subarray(2));
    socket.destroy();
  });
  socket.on('close', () => log('close'));
  socket.write(frame('next'), () => {
    log('written');
    threw('write');
  });`;

export function upgradePrograms(to: UpgradeTo, { order }: { order: boolean }) {
  const p = (path: string, handlers: Handlers, body: string) =>
    program(to, path, handlers, order, body);
  return {
    'data-both.cjs': p('/', 'both', frames(1, 2)),
    'data-exception.cjs': p('/', 'exception', frames(1, 2)),
    'data-rejection.cjs': p('/', 'rejection', frames(1, 2)),
    // Amid a stream of frames: the next ones come.
    'data-amid.cjs': p('/', 'both', frames(2, 4)),
    'end.cjs': p('/close', 'both', ends('end')),
    'close.cjs': p('/close', 'both', ends('close')),
    'upgrade.cjs': p('/', 'both', `${frames(0, 1)}\n  threw('upgrade');`),
    'write.cjs': p('/', 'both', written),
  };
}

/** Its browser class's member replaced, as a page's instrumentation may: `node:http` has none of it. */
const replaced = `Object.defineProperty(WebSocket.prototype, 'binaryType', {
  configurable: true, get: () => 'blob', set() {},
});`;

/** Its browser class replaced by what makes the browser's sockets, and has a prototype of its own or none. */
const inPlace = (made: string) =>
  `globalThis.WebSocket = Object.assign(${made}, { CONNECTING: 0, OPEN: 1, CLOSING: 2, CLOSED: 3 });`;
const wrapped = `const Browser = WebSocket;
${inPlace('function (url, protocols) { return new Browser(url, protocols); }')}`;

/** Binary frames, byte for byte, of a program that changes the realm's `WebSocket`. */
export function binaryPrograms(to: UpgradeTo) {
  const body = `let n = 0;
  socket.on('data', (data) => {
    log('data ' + data.toString('hex'));
    if (++n === 2) return socket.destroy();
    ask();
  });
  socket.on('close', () => log('close'));
  ask();`;
  const p = (upgraded: string) => program(to, '/binary', 'both', false, upgraded);
  return {
    'binary-replaced-before.cjs': `${replaced}\n${p(body)}`,
    'binary-replaced-after.cjs': p(`${replaced}\n  ${body}`),
    'binary-class-wrapped.cjs': `${wrapped}\n${p(body)}`,
    'binary-class-bound.cjs': `${inPlace('WebSocket.bind(null)')}\n${p(body)}`,
    // Every descriptor inherits it: Node's own modules load before.
    'binary-object-value.cjs': `require('node:http');\nObject.prototype.value = 1;\n${p(body)}`,
  };
}
