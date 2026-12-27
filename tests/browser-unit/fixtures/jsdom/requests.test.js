import { once } from 'node:events';
import { createServer } from 'node:http';
import { JSDOM } from 'jsdom';
import { afterAll, beforeAll, expect, test } from 'vitest';

let base;
const server = createServer(async (req, res) => {
  res.setHeader('access-control-allow-origin', '*');
  res.setHeader('access-control-allow-headers', 'content-type, x-a');
  if (req.method === 'OPTIONS') return res.writeHead(204).end();
  if (req.url === '/page')
    return res.setHeader('content-type', 'text/html').end('<script src="/s.js"></script>');
  if (req.url === '/s.js') return res.end('window.loaded = document.location.pathname');
  let body = '';
  for await (const chunk of req) body += chunk;
  res.setHeader('content-type', 'application/json');
  res.end(JSON.stringify({ method: req.method, url: req.url, a: req.headers['x-a'], body }));
});
beforeAll(async () => {
  await once(server.listen(0), 'listening');
  base = `http://localhost:${server.address().port}`;
});
afterAll(() => new Promise((resolve) => server.close(resolve)));

const xhr = (method, path, body, sync = false) =>
  new Promise((resolve) => {
    const request = new XMLHttpRequest();
    request.onloadend = () => resolve([request.status, request.responseText]);
    request.open(method, base + path, !sync);
    request.setRequestHeader('x-a', '1');
    request.send(body);
  });

test('fetch', async () => {
  expect(await (await fetch(`${base}/f`, { method: 'POST', body: 'b' })).json()).toMatchObject({
    method: 'POST',
    url: '/f',
    body: 'b',
  });
});
test('XMLHttpRequest GET', async () => {
  expect(await xhr('GET', '/x')).toEqual([200, '{"method":"GET","url":"/x","a":"1","body":""}']);
});
test('XMLHttpRequest POST', async () => {
  expect(await xhr('POST', '/x', 'b')).toEqual([
    200,
    '{"method":"POST","url":"/x","a":"1","body":"b"}',
  ]);
});
test('XMLHttpRequest abort', async () => {
  const request = new XMLHttpRequest();
  const ended = new Promise((resolve) => {
    request.onabort = () => resolve('aborted');
  });
  request.open('GET', `${base}/x`);
  request.send();
  request.abort();
  expect(await ended).toBe('aborted');
});
test('XMLHttpRequest to a closed port', async () => {
  const request = new XMLHttpRequest();
  const ended = new Promise((resolve) => {
    request.onerror = () => resolve([request.status, request.readyState]);
  });
  request.open('GET', 'http://localhost:9/');
  request.send();
  expect(await ended).toEqual([0, 4]);
});
test('JSDOM.fromURL with the page scripts', async () => {
  const { window } = await JSDOM.fromURL(`${base}/page`, {
    resources: 'usable',
    runScripts: 'dangerously',
  });
  await new Promise((resolve) => window.addEventListener('load', resolve));
  expect(window.loaded).toBe('/page');
  window.close();
});
