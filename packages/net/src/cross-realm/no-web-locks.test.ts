/** A page that is not a secure context has no Web Locks: no other realm, and servers work as before. */
import { once } from 'node:events';
import { afterAll, expect, it, vi } from 'vitest';

vi.hoisted(() => vi.stubGlobal('navigator', {}));

import http from '../http/index.ts';
import net from '../net.ts';

afterAll(() => vi.unstubAllGlobals());

it('a server is served, answers and closes', async () => {
  const server = http.createServer((_req, res) => res.end('ok')).listen(6201);
  await once(server, 'listening');
  const [res] = await once(http.get('http://localhost:6201/'), 'response');
  expect(String((await once(res, 'data'))[0])).toBe('ok');
  await once(server.close(), 'close');
});

it('a port nobody listens on refuses', async () => {
  const [error] = await once(http.get('http://localhost:6202/'), 'error');
  expect(error).toMatchObject({ code: 'ECONNREFUSED' });
});

it('bytes go both ways, and a port nobody listens on refuses them', async () => {
  const server = net.createServer((socket) => socket.end('220 hello')).listen(6203);
  await once(server, 'listening');
  const client = net.connect(6203);
  expect(String((await once(client, 'data'))[0])).toBe('220 hello');
  await once(client, 'close');
  await once(server.close(), 'close');
  const [error] = await once(net.connect(6203), 'error');
  expect(error).toMatchObject({ code: 'ECONNREFUSED', syscall: 'connect' });
});
