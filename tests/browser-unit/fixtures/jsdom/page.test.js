import { once } from 'node:events';
import { createServer, get } from 'node:http';
import { cpus } from 'node:os';
import { MessageChannel } from 'node:worker_threads';
import { expect, test } from 'vitest';
import { openPage } from './page.js';

test('a page with a script', () => {
  expect(openPage(globalThis.jsdom.window)).toMatchSnapshot();
});

test('a server answers beside the page', async () => {
  const server = createServer((req, res) => res.end(`answer ${req.url}`)).listen(0);
  await once(server, 'listening');
  const [res] = await once(get({ port: server.address().port, path: '/a' }), 'response');
  let body = '';
  for await (const chunk of res) body += chunk;
  expect(body).toBe('answer /a');
  await new Promise((resolve) => server.close(resolve));
});

test('a port of worker_threads gives the value', async () => {
  const { port1, port2 } = new MessageChannel();
  port2.postMessage({ a: 1 });
  expect(await once(port1, 'message')).toEqual([{ a: 1 }]);
  port1.close();
});

test('the processors are counted beside the page', () => {
  expect(cpus().length).toBeGreaterThan(0);
  expect(navigator.hardwareConcurrency).toBeGreaterThan(0);
});
