import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:https';
import type { AddressInfo } from 'node:net';
import { networkInterfaces } from 'node:os';
import { afterEach, expect, it, vi } from 'vitest';
import '../register-builtins.ts';
import https from '../https.ts';

const pem = (name: string) =>
  readFileSync(
    new URL(
      `../../../runtime-js/tests/fixtures/node-crypto/test/fixtures/keys/agent1-${name}.pem`,
      import.meta.url,
    ),
  );
afterEach(() => {
  vi.unstubAllEnvs();
});

// Node: one socket, `authorized` and `encrypted` true. Here the browser's WebSocket carries it.
it('wss: the request socket and the upgraded one are authorized once the server answered 101', async () => {
  // This host's own fetch and WebSocket take the certificate, as a browser takes a real one.
  vi.stubEnv('NODE_TLS_REJECT_UNAUTHORIZED', '0');
  // Not a loopback address: those are the project's.
  const host = Object.values(networkInterfaces())
    .flat()
    .find((one) => one?.family === 'IPv4' && !one.internal)?.address as string;
  expect(host).toBeTypeOf('string');
  const server = createServer({ key: pem('key'), cert: pem('cert') });
  server.on('upgrade', (req, socket) => {
    const accept = createHash('sha1')
      .update(`${req.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
      .digest('base64');
    socket.on('error', () => {});
    socket.write(
      `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`,
    );
  });
  await new Promise<void>((resolve) => server.listen(0, host, resolve));
  const { port } = server.address() as AddressInfo;
  try {
    const seen = await new Promise((resolve, reject) => {
      const req = https.get({
        host,
        port,
        headers: {
          Connection: 'Upgrade',
          Upgrade: 'websocket',
          'Sec-WebSocket-Version': '13',
          'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==',
        },
      });
      req.on('error', reject);
      req.on('upgrade', (_res, given) => {
        const told = (s: object) =>
          ['authorized', 'authorizationError'].map((name) => Reflect.get(s, name));
        const socket = given as { encrypted: unknown; destroy(): void };
        resolve([told(req.socket as object), told(socket), socket.encrypted]);
        socket.destroy();
      });
    });
    expect(seen).toEqual([[true, null], [true, null], true]);
  } finally {
    server.closeAllConnections();
    server.close();
  }
});
