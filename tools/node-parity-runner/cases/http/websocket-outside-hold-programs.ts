/**
 * What holds a process whose WebSocket to a server outside is `unref()`ed, ended or destroyed (C34): over
 * `http.request` with `Upgrade` and the npm `ws` client (7, 8; original tarballs) on top of it. Lines start
 * with `H|`. `watch()`: a second on, something still holds the process (`held`). Their server:
 * `holdServer`, which holds each connection until a `watch()` or the end of the run: no clock but that
 * timer's. Parity `websocket-outside-hold-faults.test.ts`, browser-unit `outside-upgrade-socket-hold.spec.ts`.
 */
import type { IncomingMessage, Server } from 'node:http';
import { createRequire } from 'node:module';
import type { Duplex } from 'node:stream';

export interface HoldTo {
  readonly host: string;
  readonly port: number;
}

export interface HoldProgram {
  readonly code: string;
  /** Its npm `ws` tree (`fixtures/npm/ws/<tree>`). */
  readonly ws?: 'v7' | 'v8';
  /** Node's stdout as rifty gives it, its backlog item named. */
  readonly declared?: (node: string) => string;
  /** The bytes of the program's messages its server read, `lost`: what rifty's gets of them (its backlog item named). */
  readonly sends?: { readonly bytes: number; readonly lost?: number };
}

interface Peer {
  readonly _socket: { pause(): void; resume(): void };
  on(event: 'message', listener: (data: Buffer) => void): unknown;
  send(data: string | Buffer): void;
  once(event: 'close', listener: () => void): unknown;
  close(code: number, reason: string): void;
  terminate(): void;
}
interface Wss {
  handleUpgrade(
    req: IncomingMessage,
    socket: Duplex,
    head: Buffer,
    done: (peer: Peer) => void,
  ): void;
  readonly clients: Set<Peer>;
  close(done: () => void): void;
}
const { WebSocketServer } = createRequire(import.meta.url)('ws') as {
  WebSocketServer: new (options: { noServer: true }) => Wss;
};

export interface HoldServer {
  /** One run: its connections are held until `watch()` or the returned release. */
  hold(): () => void;
  /** Of the run that has ended: the bytes of its messages, once its connections are gone. */
  received(): Promise<number>;
  close(): Promise<void>;
}

/** Four times the smallest write Chromium loses; 64 KiB is 1/32 of the largest it always delivers. */
const LOST_KIB = 16 * 1024;
const IN_FLIGHT = 2 * 1024 * 1024;

/**
 * On `server`, the npm `ws` server. `/echo`: sends each message back. `/push`, `/push-big`: three messages,
 * one of 2 MiB, at once. `/unread`: reads nothing until the release, then all, and closes nothing. `/mute`: reads nothing while held (a Close of the client stays
 * unanswered). `/pending-upgrade`: never answered; `GET /pending` answers once one has come.
 * `GET /close`: a Close to each connection, answered once all are gone. `GET /release`: `watch()`.
 */
export function holdServer(server: Server): HoldServer {
  const wss = new WebSocketServer({ noServer: true });
  let held: Promise<void> = Promise.resolve();
  let release = (): void => {};
  let pending = (): void => {};
  let upgradeCame = Promise.resolve();
  const unanswered = new Set<Duplex>();
  let bytes = 0;
  let gone: Promise<void>[] = [];
  server.on('request', (req, res) => {
    const answer = () => {
      res.writeHead(200, { 'access-control-allow-origin': '*' });
      res.end();
    };
    if (req.url === '/pending') void upgradeCame.then(answer);
    else if (req.url === '/close') {
      const gone = [...wss.clients].map(
        (peer) => new Promise<void>((resolve) => peer.once('close', resolve)),
      );
      for (const peer of wss.clients) peer.close(1000, 'bye');
      void Promise.all(gone).then(answer);
    } else {
      release();
      answer();
    }
  });
  server.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    if (req.url === '/pending-upgrade') {
      unanswered.add(socket);
      pending();
      return;
    }
    wss.handleUpgrade(req, socket, head, (peer) => {
      peer.on('message', (data) => {
        bytes += data.length;
        if (req.url === '/echo') peer.send(`re:${data}`);
      });
      gone.push(new Promise((resolve) => peer.once('close', resolve)));
      if (req.url === '/push') for (const text of ['one', 'two', 'three']) peer.send(text);
      if (req.url === '/push-big') peer.send(Buffer.alloc(IN_FLIGHT, 'z'));
      if (req.url === '/mute' || req.url === '/unread') peer._socket.pause();
      void held.then(() => {
        peer._socket.resume();
        if (req.url !== '/unread') peer.close(1000, 'bye');
      });
    });
  });
  return {
    hold() {
      bytes = 0;
      gone = [];
      held = new Promise<void>((resolve) => {
        release = resolve;
      });
      upgradeCame = new Promise<void>((resolve) => {
        pending = resolve;
      });
      return () => {
        release();
        for (const socket of unanswered) socket.destroy();
        unanswered.clear();
      };
    },
    async received() {
      await Promise.all(gone);
      return bytes;
    },
    async close() {
      for (const peer of wss.clients) peer.terminate();
      await new Promise<void>((resolve) => wss.close(() => resolve()));
    },
  };
}

const head = (to: HoldTo) => `const http = require('node:http');
const { Buffer } = require('node:buffer');
const log = (line) => console.log('H|' + line);
const get = (path, then) => http.get(
  { host: ${JSON.stringify(to.host)}, port: ${to.port}, path, agent: false },
  (res) => { res.resume(); then?.(); },
);
const watch = () => setTimeout(() => {
  log('held');
  get('/release');
}, 1000).unref();
`;
/** A masked frame, its key 0. */
const frames = `const frame = (data, opcode) => {
  const body = Buffer.from(data);
  const head = Buffer.alloc(14);
  head[0] = 0x80 | opcode;
  head[1] = 0x80 | 127;
  head.writeUInt32BE(body.length, 6);
  return Buffer.concat([head, body]);
};`;
const dial = (to: HoldTo, path: string) => `http.request({
  host: ${JSON.stringify(to.host)}, port: ${to.port}, path: ${JSON.stringify(path)},
  headers: {
    Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Version': '13',
    'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==',
  },
})`;
/** A Close of the server is answered (masked, its key 0), as the npm `ws` client does. */
const answering = `socket.on('data', (data) => {
    if ((data[0] & 15) === 8) socket.write(Buffer.from([0x88, 0x82, 0, 0, 0, 0, 0x03, 0xe8]));
  });`;
const upgrade = (to: HoldTo, path: string, body: string) => `${head(to)}
const req = ${dial(to, path)};
req.on('upgrade', (res, socket) => {
  log('upgraded');
  ${answering}
  socket.on('error', (e) => log('error ' + e.message));
  socket.on('close', () => log('close'));
  ${body}
});
req.end();`;
/** What the server sent before its end, by `wanted`; told at the socket's `'end'`. */
const reading = (to: HoldTo, path: string, wanted: string, body: string) => `${head(to)}
${frames}
const req = ${dial(to, path)};
req.on('upgrade', (res, socket, first) => {
  log('upgraded');
  if (first.length > 0) socket.unshift(first);
  const read = [];
  socket.on('data', (data) => read.push(data));
  socket.on('end', () => {
    const found = Buffer.concat(read).toString('latin1').match(${wanted}) ?? [];
    log('read ' + found.map((text) => (text.length > 9 ? text.length : text)));
  });
  socket.on('close', () => log('close'));
  watch();
  ${body}
});
req.end();`;
/** The platform's `WebSocket` has no FIN (backlog net/outside-upgrade-socket-hold): held until the server closes it. */
const noFin = (node: string) => node.replace('H|upgraded\n', 'H|upgraded\nH|held\n');
/** `kib` written, then cut off by `body`; the server reads once the process is gone, or held. */
const cutOff = (to: HoldTo, kib: number, body: string) => `${head(to)}
${frames}
const req = ${dial(to, '/unread')};
req.on('upgrade', (res, socket) => {
  log('upgraded');
  socket.on('data', () => {});
  watch();
  const last = frame(Buffer.alloc(${kib} * 1024), 2);
  ${body}
});
req.end();`;
/** Three at once, `unref()`ed as `unrefs` says; the close of a held one is logged. */
const three = (to: HoldTo, unrefs: readonly boolean[]) => `${head(to)}
let upgraded = 0;
for (const unref of ${JSON.stringify(unrefs)}) {
  const req = ${dial(to, '/')};
  req.on('upgrade', (res, socket) => {
    ${answering}
    if (unref) socket.unref();
    else socket.on('close', () => log('close'));
    if (++upgraded === 3) {
      log('upgraded 3');
      watch();
    }
  });
  req.end();
}`;
const npmWs = (to: HoldTo, path: string, body: string) => `${head(to)}
const WebSocket = require('ws');
const ws = new WebSocket(${JSON.stringify(`ws://${to.host}:${to.port}${path}`)});
ws.on('error', (e) => log('error ' + e.message));
ws.on('close', (code) => log('close ' + code));
ws.on('open', () => {
  log('open');
  ${body}
});`;

export const holdPrograms = (to: HoldTo): Record<string, HoldProgram> => ({
  // `websocket-outside-hold.test.ts` has these on the runner's host.
  'upgrade, unref()': { code: upgrade(to, '/', 'watch();\n  socket.unref();') },
  'upgrade, end()': {
    code: upgrade(to, '/', "watch();\n  socket.removeAllListeners('data').resume().end();"),
    declared: noFin,
  },
  'upgrade, destroy(), the server reads nothing': {
    code: upgrade(to, '/mute', 'watch();\n  socket.destroy();'),
  },
  'upgrade, end(), the server reads nothing': {
    code: upgrade(to, '/mute', "watch();\n  socket.removeAllListeners('data').resume().end();"),
    declared: noFin,
  },
  // Faults.
  'upgrade, end() twice': {
    code: upgrade(
      to,
      '/',
      "watch();\n  socket.removeAllListeners('data').resume().end();\n  socket.end();",
    ),
    declared: noFin,
  },
  // What the server still sends after the client's `end()` is read, as in Node.
  'upgrade, end(message), the server answers it': {
    code: reading(to, '/echo', '/re:ask/g', "socket.end(frame('ask', 1));"),
    declared: noFin,
  },
  'upgrade, end(), three messages under way': {
    code: reading(to, '/push', '/one|two|three/g', 'socket.end();'),
    declared: noFin,
  },
  'upgrade, end(), 2 MiB under way': {
    code: reading(to, '/push-big', '/z+/g', 'socket.end();'),
    declared: noFin,
  },
  ...Object.fromEntries(
    (['v7', 'v8'] as const).map((ws) => [
      `ws@${ws.slice(1)} send(), _socket.end(), the server answers it`,
      {
        code: npmWs(
          to,
          '/echo',
          "ws.on('message', (data) => log('read ' + data));\n  watch();\n  ws.send('ask');\n  ws._socket.end();",
        ),
        ws,
        declared: (node: string) => node.replace('H|close 1006', 'H|held\nH|close 1000'),
      },
    ]),
  ),
  'upgrade, unref(), the server closes it meanwhile': {
    code: upgrade(to, '/', "socket.unref();\n  get('/close', watch);"),
  },
  'upgrade, unref() then ref(), the server closes it meanwhile': {
    code: upgrade(to, '/', "socket.unref().ref();\n  get('/close', watch);"),
  },
  'upgrade, destroy() in the handshake': {
    code: `${head(to)}
const req = ${dial(to, '/pending-upgrade')};
req.on('upgrade', () => log('upgraded'));
req.on('error', (e) => log('error ' + e.message));
req.on('close', () => log('close'));
req.end();
get('/pending', () => {
  req.destroy();
  watch();
});`,
  },
  'upgrade, three, two unref()': { code: three(to, [true, false, true]) },
  'upgrade, three, all unref()': { code: three(to, [true, true, true]) },
  'ws@7 terminate(), the server reads nothing': {
    code: npmWs(to, '/mute', 'watch();\n  ws.terminate();'),
    ws: 'v7',
  },
  'ws@8 terminate(), the server reads nothing': {
    code: npmWs(to, '/mute', 'watch();\n  ws.terminate();'),
    ws: 'v8',
  },
  'ws@7 _socket.unref()': { code: npmWs(to, '/', 'watch();\n  ws._socket.unref();'), ws: 'v7' },
  'ws@8 _socket.unref()': { code: npmWs(to, '/', 'watch();\n  ws._socket.unref();'), ws: 'v8' },
  'ws@8 close(), the server reads nothing': {
    code: npmWs(to, '/mute', 'watch();\n  ws.close();'),
    ws: 'v8',
  },
  // The last write before the socket is cut off, the server reading later: up to 64 KiB it arrives.
  ...Object.fromEntries(
    [64, LOST_KIB].flatMap((kib) => {
      const sends = { bytes: kib * 1024, ...(kib === LOST_KIB ? { lost: 0 } : {}) };
      // backlog net/outside-upgrade-write-cut-off: gone without a word; Node's process waits for its write.
      const declared = (node: string) => node.replace('H|held\n', '');
      const row = (code: string, ws?: 'v8') => ({
        code,
        sends,
        ...(ws ? { ws } : {}),
        ...(kib === LOST_KIB ? { declared } : {}),
      });
      return [
        [
          `upgrade, ${kib} KiB written, destroy() in the callback`,
          row(cutOff(to, kib, 'socket.write(last, () => socket.destroy());')),
        ],
        [
          `upgrade, ${kib} KiB written, unref()`,
          row(cutOff(to, kib, 'socket.write(last);\n  socket.unref();')),
        ],
        [
          `ws@8 ${kib} KiB sent, terminate() in the callback`,
          row(
            npmWs(
              to,
              '/unread',
              `watch();\n  ws.send(Buffer.alloc(${kib} * 1024), () => ws.terminate());`,
            ),
            'v8',
          ),
        ],
      ];
    }),
  ),
});

/** Names only: the address is the server's, known once it listens. */
export const holdNames = Object.keys(holdPrograms({ host: '', port: 0 }));
