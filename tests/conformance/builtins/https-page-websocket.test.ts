import { createRequire } from 'node:module';
import { netBuiltins } from '@riftydev/net/internal/builtins';
import { expect, it } from 'vitest';
import { loadBuiltin, registerBuiltins } from '../../../packages/io/src/index.ts';
import '@riftydev/runtime-js';
import { BridgedWebSocket } from '../../../packages/net/src/ws/bridge.ts';
import { pemKeys } from '../../../tools/node-parity-runner/cases/crypto/pem-keys.ts';

registerBuiltins([netBuiltins]);
const https = loadBuiltin('https') as unknown as typeof import('node:https');
const { WebSocketServer } = createRequire(import.meta.url)('ws') as typeof import('ws');

// Next's page speaks first on its hot update socket; Vite's and webpack's only listen.
it("an HTTPS server hears what a page's WebSocket says, and tells its program of the connection", async () => {
  const [key, cert] = Object.values(pemKeys('agent1-key', 'agent1-cert'));
  const server = https.createServer({ key, cert });
  const heard: string[] = [];
  for (const event of ['connection', 'tlsClientError', 'clientError'])
    server.on(event, () => heard.push(event));
  const sockets = new WebSocketServer({ server: server as never });
  sockets.on('connection', (socket) => socket.on('message', (data) => socket.send(`echo ${data}`)));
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
});
