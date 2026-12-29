import { createRequire } from 'node:module';
import { netBuiltins } from '@riftydev/net/internal/builtins';
import { expect, it } from 'vitest';
import { loadBuiltin, registerBuiltins } from '../../../packages/io/src/index.ts';
import '@riftydev/runtime-js';
import { BridgedWebSocket } from '../../../packages/net/src/ws/bridge.ts';
import { pemKeys } from '../../../tools/node-parity-runner/cases/crypto/pem-keys.ts';

registerBuiltins([netBuiltins]);
const https = loadBuiltin('https') as unknown as typeof import('node:https');
const http2 = loadBuiltin('http2') as unknown as typeof import('node:http2');
const { WebSocketServer } = createRequire(import.meta.url)('ws') as typeof import('ws');

// Next's page speaks first on its hot update socket; Vite's and webpack's only listen.
it.each([
  ['https.createServer', (pair: object) => https.createServer(pair)],
  // Vite's.
  ['http2', (pair: object) => http2.createSecureServer({ ...pair, allowHTTP1: true })],
])(
  "%s hears what a page's WebSocket says, and tells its program of the connection",
  async (_name, create) => {
    const [key, cert] = Object.values(pemKeys('agent1-key', 'agent1-cert'));
    const server = create({ key, cert });
    const heard: string[] = [];
    // A page's comes past TLS: no 'secureConnection' tells of it.
    for (const event of ['connection', 'secureConnection', 'tlsClientError', 'clientError'])
      server.on(event, () => heard.push(event));
    const sockets = new WebSocketServer({ server: server as never });
    sockets.on('connection', (socket) =>
      socket.on('message', (data) => socket.send(`echo ${data}`)),
    );
    await new Promise<void>((done) => server.listen(0, done));
    const { port } = server.address() as { port: number };
    const page = new BridgedWebSocket(`ws://localhost:${port}/`);
    const answer = await new Promise((resolve) => {
      page.addEventListener('open', () => page.send('hello'), { once: true });
      page.addEventListener('message', (event) => resolve((event as MessageEvent).data));
      page.addEventListener('close', (event) => resolve(`closed ${(event as CloseEvent).code}`));
    });
    expect(answer).toBe('echo hello');
    expect(heard).toEqual(['connection']);
    page.close();
    sockets.close();
    server.close();
  },
);
