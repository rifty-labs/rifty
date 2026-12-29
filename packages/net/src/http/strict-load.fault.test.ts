/** `strict.ts` comes over the network with the first rare request: late, or not at all. */
import { setImmediate as turn } from 'node:timers/promises';
import { expect, it, vi } from 'vitest';
import type { ServerSocket } from './server-socket.ts';

async function loaded(strict: (real: () => Promise<object>) => Promise<object>) {
  vi.resetModules();
  await import('./upgrade-file.fixture.ts');
  vi.doMock('./strict.ts', (real) => strict(real as () => Promise<object>));
  const http = (await import('../http.ts')).default;
  const net = (await import('../net.ts')).default;
  return { http, net };
}

const turns = async () => {
  for (let i = 0; i < 20; i++) await turn();
};
const portOf = (server: { address(): unknown }) => (server.address() as { port: number }).port;

/** The file waits for `arrive()`. */
async function slow() {
  let arrive = (): void => {};
  const arrived = new Promise<void>((resolve) => {
    arrive = resolve;
  });
  const asked = vi.fn();
  const modules = await loaded(async (real) => {
    asked();
    await arrived;
    return real();
  });
  return { ...modules, arrive, asked };
}

it('fails the client by the reason and closes the server when the file does not load', async () => {
  const { http } = await loaded(async () => {
    throw new Error('no such chunk');
  });
  const seen: string[] = [];
  const server = http.createServer(() => seen.push('request'));
  server.on('connection', (socket) =>
    (socket as ServerSocket).on('close', () => seen.push('socket close')),
  );
  await new Promise<void>((resolve) => server.listen(0, () => resolve()));
  await new Promise<void>((resolve) => {
    const req = http.request({ port: portOf(server), method: 'PROPFIND', agent: false });
    req.on('error', () => {
      seen.push('client error');
      server.close(() => resolve());
    });
    req.end();
  });
  expect(seen.sort()).toEqual(['client error', 'socket close']);
});

it('refuses a handshake by the reason when the file does not load', async () => {
  const { http } = await loaded(async () => {
    throw new Error('no such chunk');
  });
  const seen: string[] = [];
  const server = http.createServer();
  server.on('upgrade', () => seen.push('upgrade'));
  server.on('clientError', (_error, socket) => {
    seen.push('clientError');
    (socket as ServerSocket).destroy();
  });
  await new Promise<void>((resolve) => server.listen(0, () => resolve()));
  await new Promise<void>((resolve) => {
    const headers = {
      Connection: 'Upgrade',
      Upgrade: 'websocket',
      'Sec-WebSocket-Version': 13,
      'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==',
    };
    const req = http.request({ port: portOf(server), path: 'http://h/x', headers });
    req.on('error', () => resolve());
    req.end();
  });
  await new Promise<void>((resolve) => server.close(() => resolve()));
  expect(seen).toEqual(['clientError']);
});

it('hands a net.Server the request it closed on while the file was coming', async () => {
  const { http, net, arrive, asked } = await slow();
  const seen: string[] = [];
  const server = net.createServer((socket) => {
    seen.push('connection');
    socket.on('data', () => socket.end('HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nok'));
  });
  await new Promise<void>((resolve) => server.listen(0, () => resolve()));
  const answered = new Promise<void>((resolve, reject) => {
    const req = http.request({ port: portOf(server), agent: false }, (res) => {
      seen.push(`answer ${res.statusCode}`);
      res.resume().on('end', () => resolve());
    });
    req.on('error', reject);
    req.end();
  });
  await vi.waitFor(() => expect(asked).toHaveBeenCalled());
  const closed = new Promise<void>((resolve) => {
    server.close(() => {
      seen.push('closed');
      resolve();
    });
  });
  await turns();
  expect(seen).toEqual([]);
  arrive();
  await Promise.all([answered, closed]);
  expect(seen[0]).toBe('connection');
  expect(seen.sort()).toEqual(['answer 200', 'closed', 'connection']);
});

it('tells no clientError of a connection that closed while the file was coming', async () => {
  const { http, arrive, asked } = await slow();
  const seen: string[] = [];
  const server = http.createServer();
  server.on('clientError', () => seen.push('clientError'));
  await new Promise<void>((resolve) => server.listen(0, () => resolve()));
  const failed = new Promise<void>((resolve) => {
    const req = http.request({ port: portOf(server), method: 'FOO', agent: false });
    req.on('error', () => resolve());
    req.end();
  });
  await vi.waitFor(() => expect(asked).toHaveBeenCalled());
  server.closeAllConnections();
  const closed = new Promise<void>((resolve) => server.close(() => resolve()));
  arrive();
  await Promise.all([failed, closed]);
  await turns();
  expect(seen).toEqual([]);
});
