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
}

interface Peer {
  readonly _socket: { pause(): void; resume(): void };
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
  close(): Promise<void>;
}

/**
 * On `server`, the npm `ws` server. `/mute`: reads nothing while held (a Close of the client stays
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
      if (req.url === '/mute') peer._socket.pause();
      void held.then(() => {
        peer._socket.resume();
        peer.close(1000, 'bye');
      });
    });
  });
  return {
    hold() {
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
  },
  'upgrade, destroy(), the server reads nothing': {
    code: upgrade(to, '/mute', 'watch();\n  socket.destroy();'),
  },
  'upgrade, end(), the server reads nothing': {
    code: upgrade(to, '/mute', "watch();\n  socket.removeAllListeners('data').resume().end();"),
    // backlog net/outside-upgrade-socket-hold: Node's FIN is answered, the browser's Close is not read.
    declared: (node) => node.replace('H|close\n', 'H|held\nH|close\n'),
  },
  // Faults.
  'upgrade, end() twice': {
    code: upgrade(
      to,
      '/',
      "watch();\n  socket.removeAllListeners('data').resume().end();\n  socket.end();",
    ),
  },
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
});

/** Names only: the address is the server's, known once it listens. */
export const holdNames = Object.keys(holdPrograms({ host: '', port: 0 }));
