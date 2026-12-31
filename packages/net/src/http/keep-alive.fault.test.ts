import { once } from 'node:events';
import { expect, it } from 'vitest';
import net from '../net.ts';
import http from './index.ts';

// Slow peer: the server's answer outlasts its keepAliveTimeout. Node 24 clears that wait once a request
// arrives (`parserOnIncoming`), and starts it again from the next answer. Parity: `http/keep-alive-after-slow-reply`.
// A process that stands still for 1 s between an answer and the next request changes nothing.
const KEEP_MS = 1_500;
const SLOW_MS = 2_000;

it('a reply slower than keepAliveTimeout keeps the connection; the wait after the next one ends it', async () => {
  const served: string[] = [];
  const server = http.createServer((req, res) => {
    served.push(req.url ?? '');
    if (req.url === '/slow') setTimeout(() => res.end('slow-done'), SLOW_MS);
    else res.end('fast-done');
  });
  server.keepAliveTimeout = KEEP_MS;
  server.keepAliveTimeoutBuffer = 0;
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw Error('missing port');
  const socket = net.connect({ port: address.port, host: '127.0.0.1' });
  const log: string[] = [];
  let text = '';
  socket.on('data', (d: unknown) => {
    text += Buffer.from(d as Uint8Array).toString('latin1');
  });
  socket.on('end', () => log.push('end'));
  socket.on('error', (e) => log.push(`error ${(e as NodeJS.ErrnoException).code}`));
  const closed = once(socket, 'close');
  // Its answer, or the connection's close without it.
  const ask = async (path: string, done: string) => {
    text = '';
    socket.write(`GET ${path} HTTP/1.1\r\nHost: own.test\r\n\r\n`);
    await new Promise<void>((resolve) => {
      const check = () => {
        if (text.includes(done)) log.push(path);
        else if (!socket.destroyed) return;
        socket.off('data', check).off('close', check);
        resolve();
      };
      socket.on('data', check).on('close', check);
    });
  };
  await once(socket, 'connect');
  await ask('/fast', 'fast-done');
  await ask('/slow', 'slow-done');
  await ask('/fast?3', 'fast-done');
  await closed;
  // The server's FIN after its wait from the last answer.
  expect(log).toEqual(['/fast', '/slow', '/fast?3', 'end']);
  expect(served).toEqual(['/fast', '/slow', '/fast?3']);
  server.close();
});
