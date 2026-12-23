/** A page that is not a secure context has no Web Locks: no other realm, and servers work as before. */
import { once } from 'node:events';
import { afterAll, expect, it, vi } from 'vitest';

vi.hoisted(() => vi.stubGlobal('navigator', {}));

import http from '../http/index.ts';
import { dispatchToPort } from '../registry.ts';
import { serveCrossRealmPreview } from './preview-port.ts';

afterAll(() => vi.unstubAllGlobals());

it('a server is served, answers and closes', async () => {
  const server = http.createServer((_req, res) => res.end('ok')).listen(6201);
  await once(server, 'listening');
  const stop = serveCrossRealmPreview(6201, (request) => dispatchToPort(6201, request));
  const [res] = await once(http.get('http://localhost:6201/'), 'response');
  expect(String((await once(res, 'data'))[0])).toBe('ok');
  stop();
  await once(server.close(), 'close');
});

it('a port nobody listens on refuses', async () => {
  const [error] = await once(http.get('http://localhost:6202/'), 'error');
  expect(error).toMatchObject({ code: 'ECONNREFUSED' });
});

it('an upload destroyed as it ends closes', async () => {
  const req = http.request({ method: 'POST', port: 6203, agent: false });
  req.on('error', () => {});
  req.write('data');
  await new Promise((resolve) => setTimeout(resolve, 50));
  req.end();
  await new Promise((resolve) => req.destroy().once('close', resolve));
  await new Promise((resolve) => setTimeout(resolve, 50)); // What fails after it is unhandled.
});
