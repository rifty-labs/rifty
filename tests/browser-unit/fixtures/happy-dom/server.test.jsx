import { once } from 'node:events';
import { openAsBlob, readFileSync, writeFileSync } from 'node:fs';
import { createServer, get } from 'node:http';
import { text } from 'node:stream/consumers';
import { setTimeout as sleep } from 'node:timers/promises';
import { render, screen } from '@testing-library/react';
import { useEffect, useState } from 'react';
import { afterAll, beforeAll, expect, test } from 'vitest';

let server;
let url;
beforeAll(async () => {
  server = createServer(async (req, res) => {
    const body = await text(req);
    if (req.url === '/slow') return;
    res.setHeader('access-control-allow-origin', '*');
    res.setHeader('access-control-allow-headers', '*');
    res.setHeader('content-type', 'application/json');
    res.statusCode = req.method === 'OPTIONS' ? 204 : 200;
    const { 'x-a': header, 'content-type': type } = req.headers;
    res.end(
      req.method === 'OPTIONS'
        ? undefined
        : JSON.stringify({ method: req.method, url: req.url, body, header, type }),
    );
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  url = `http://127.0.0.1:${server.address().port}`;
});
afterAll(() => {
  server.closeAllConnections();
  server.close();
});

function Users() {
  const [value, setValue] = useState('loading');
  useEffect(() => {
    fetch(`${url}/users`)
      .then((response) => response.json())
      .then(
        (seen) => setValue(`${seen.method} ${seen.url}`),
        (error) => setValue(String(error)),
      );
  }, []);
  return <p>{value}</p>;
}

test('a component that fetches', async () => {
  render(<Users />);
  await screen.findByText('GET /users');
});

test('fetch: a body, headers, a Request, twenty at once', async () => {
  const init = { method: 'POST', body: '{"a":1}', headers: { 'x-a': 'b' } };
  const response = await fetch(`${url}/post`, init);
  expect(response).toBeInstanceOf(Response);
  expect(await response.json()).toMatchSnapshot();
  const body = new URLSearchParams({ a: '1' });
  const put = await fetch(new Request(`${url}/put`, { method: 'PUT', body }));
  expect(await put.json()).toMatchSnapshot();
  const all = Array.from({ length: 20 }, async (_, i) => (await fetch(`${url}/${i}`)).json());
  expect((await Promise.all(all)).map((seen) => seen.url)).toMatchSnapshot();
});

test('XMLHttpRequest', async () => {
  const request = new XMLHttpRequest();
  request.open('GET', `${url}/xhr`);
  request.send();
  await new Promise((resolve) => request.addEventListener('loadend', resolve));
  expect([request.status, request.responseText]).toMatchSnapshot();
});

test("Node's modules with the page's URL and AbortSignal", async () => {
  const [response] = await once(get(new URL(`${url}/get`)), 'response');
  expect(await text(response)).toMatchSnapshot();
  writeFileSync('a.txt', 'abc');
  expect(readFileSync(new URL(`file://${process.cwd()}/a.txt`), 'utf8')).toBe('abc');
  expect(await (await openAsBlob('a.txt')).text()).toBe('abc');
  const aborted = async (start) => {
    const controller = new AbortController();
    const outcome = start(controller.signal).catch((error) => [error.name, error.code]);
    controller.abort();
    return outcome;
  };
  expect([
    await aborted((signal) => once(get(`${url}/slow`, { signal }), 'response')),
    await aborted((signal) => sleep(5000, 1, { signal })),
    await aborted((signal) => once(createServer().listen({ port: 0, signal }), 'close')),
  ]).toMatchSnapshot();
});

test('fails: another answer', async () => {
  const response = await fetch(`${url}/fails`);
  expect(await response.json()).toEqual({ method: 'GET', url: '/passes', body: '' });
});
