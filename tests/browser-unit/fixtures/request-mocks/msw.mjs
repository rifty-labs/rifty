import { readFileSync } from 'node:fs';
import http from 'node:http';
import { HttpResponse, delay, http as on, passthrough } from 'msw';
import { setupServer } from 'msw/node';
import { byAxios, byFetch, byHttp, ownServer, run, through, timed } from './ask.mjs';

const own = await ownServer();
const outside = readFileSync('outside.txt', 'utf8');
const api = 'http://api.example.com';
const john = { name: 'John' };
const server = setupServer(
  on.get(`${api}/user`, () => HttpResponse.json(john)),
  on.get('https://api.example.com/user', () => HttpResponse.json({ ...john, tls: true })),
  on.post(`${api}/echo`, async ({ request }) =>
    HttpResponse.text(`${request.headers.get('x-mine')} ${await request.text()}`, { status: 201 }),
  ),
  on.get(`${api}/late`, async () => {
    await delay(150);
    return HttpResponse.text('late');
  }),
  on.get(`${api}/error`, () => HttpResponse.error()),
  on.get(`${api}/500`, () => HttpResponse.json({ no: 1 }, { status: 500 })),
  on.get(`${api}/throws`, () => {
    // Its stack is printed and answered.
    throw Object.assign(new Error('in the handler'), { stack: 'where it was thrown' });
  }),
  on.get(`${own}/through`, () => passthrough()),
  on.get(`${own}/mocked`, () => HttpResponse.text('mocked')),
);
// Of a frame only msw 3 asks.
server.listen({ onUnhandledRequest: 'bypass', onUnhandledFrame: 'bypass' });
const post = { method: 'POST', headers: { 'x-mine': 'yes' } };
await run({
  'http.request': () => byHttp(`${api}/user`),
  'https.request': () => byHttp('https://api.example.com/user'),
  'http.request POST': () => byHttp(`${api}/echo`, { ...post, body: 'sent' }),
  'http.request, a kept socket': async () => {
    const agent = new http.Agent({ keepAlive: true });
    const both = [await byHttp(`${api}/user`, { agent }), await byHttp(`${api}/user`, { agent })];
    agent.destroy();
    return both;
  },
  fetch: () => byFetch(`${api}/user`),
  'fetch https': () => byFetch('https://api.example.com/user'),
  'fetch POST': () => byFetch(`${api}/echo`, { ...post, body: 'sent' }),
  axios: () => byAxios(`${api}/user`),
  'axios https': () => byAxios('https://api.example.com/user'),
  'axios POST': () => byAxios(`${api}/echo`, { ...post, data: 'sent' }),
  'axios over fetch': () => byAxios(`${api}/user`, { adapter: 'fetch' }),
  'late http': () => timed(byHttp(`${api}/late`), 150),
  'late fetch': () => timed(byFetch(`${api}/late`), 150),
  'error http': () => byHttp(`${api}/error`),
  'error fetch': () => byFetch(`${api}/error`),
  'error axios': () => byAxios(`${api}/error`),
  '500 http': () => byHttp(`${api}/500`),
  '500 axios': () => byAxios(`${api}/500`),
  'the handler throws': () => byHttp(`${api}/throws`),
  'an aborted request': () => {
    const stop = new AbortController();
    setTimeout(() => stop.abort(new Error('enough')), 30);
    return byHttp(`${api}/late`, { signal: stop.signal });
  },
  'own server, mocked path': () => byHttp(`${own}/mocked`),
  'own server, passthrough()': () => through(`${own}/through`),
  'own server, no handler: http': () => through(`${own}/free`),
  'own server, no handler: http POST': () => through(`${own}/free`, { ...post, body: 'sent' }),
  'own server, no handler: fetch': () => byFetch(`${own}/free`),
  'own server, no handler: axios': () => byAxios(`${own}/free`),
  'outside, no handler: http': () => through(`${outside}/free`),
  'outside, no handler: fetch': () => byFetch(`${outside}/free`),
  'after close(): http': () => {
    server.close();
    return through(`${own}/mocked`);
  },
  'after close(): fetch': () => byFetch(`${own}/mocked`),
});
