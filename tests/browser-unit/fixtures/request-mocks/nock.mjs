import { readFileSync } from 'node:fs';
import http from 'node:http';

/** `nock.mjs nock-13`: it answers no `fetch`. */
const [, , name = 'nock'] = process.argv;
const { default: nock } = await import(name);
// After the mock, as an import of it above would be.
const { byAxios, byFetch, byHttp, ownServer, run, through, timed } = await import('./ask.mjs');

const own = await ownServer();
const outside = readFileSync('outside.txt', 'utf8');
const api = 'http://api.example.com';
const john = { name: 'John' };
const get = (path, status = 200, body = john, times = 1) =>
  nock(api).get(path).times(times).reply(status, body);
const echo = () =>
  nock(api)
    .post('/echo', 'sent')
    .matchHeader('x-mine', 'yes')
    // nock 15 gives it a `Request`.
    .reply(201, async (asked, ...rest) =>
      typeof asked === 'string' ? `${asked} ${rest[0]}` : `${asked.url} ${await asked.text()}`,
    );
const late = () => nock(api).get('/late').delay(150).reply(200, 'late');
const breaks = (error) => nock(api).get('/error').replyWithError(error);
const post = { method: 'POST', headers: { 'x-mine': 'yes', 'content-type': 'text/plain' } };
const cases = {
  'http.request': () => {
    get('/user');
    return byHttp(`${api}/user`);
  },
  'https.request': () => {
    nock('https://api.example.com')
      .get('/user')
      .reply(200, { ...john, tls: true });
    return byHttp('https://api.example.com/user');
  },
  'http.request POST': () => {
    echo();
    return byHttp(`${api}/echo`, { ...post, body: 'sent' });
  },
  'http.request, a kept socket': async () => {
    get('/user', 200, john, 2);
    const agent = new http.Agent({ keepAlive: true });
    const both = [await byHttp(`${api}/user`, { agent }), await byHttp(`${api}/user`, { agent })];
    agent.destroy();
    return both;
  },
  fetch: () => {
    get('/user');
    return byFetch(`${api}/user`);
  },
  'fetch POST': () => {
    echo();
    return byFetch(`${api}/echo`, { ...post, body: 'sent' });
  },
  axios: () => {
    get('/user');
    return byAxios(`${api}/user`);
  },
  'axios POST': () => {
    echo();
    return byAxios(`${api}/echo`, { ...post, data: 'sent' });
  },
  'late http': () => {
    late();
    return timed(byHttp(`${api}/late`), 150);
  },
  'late fetch': () => {
    late();
    return timed(byFetch(`${api}/late`), 150);
  },
  'error http': () => {
    breaks('something awful');
    return byHttp(`${api}/error`);
  },
  'error fetch': () => {
    breaks('something awful');
    return byFetch(`${api}/error`);
  },
  'error axios': () => {
    breaks(Object.assign(new Error('reset'), { code: 'ECONNRESET' }));
    return byAxios(`${api}/error`);
  },
  'no such path of a mocked host': () => {
    get('/user');
    return byHttp(`${api}/other`);
  },
  'done and pending': () => {
    const { length } = nock.pendingMocks();
    nock.cleanAll();
    return [length, nock.pendingMocks().length];
  },
  'own server: http': () => through(`${own}/free`),
  'own server: http POST': () => through(`${own}/free`, { ...post, body: 'sent' }),
  'own server: fetch': () => byFetch(`${own}/free`),
  'own server: axios': () => byAxios(`${own}/free`),
  'outside: http': () => through(`${outside}/free`),
  'outside: fetch': () => byFetch(`${outside}/free`),
  'disableNetConnect(): http': () => {
    nock.disableNetConnect();
    return byHttp(`${own}/free`);
  },
  'disableNetConnect(): fetch': () => byFetch(`${own}/free`),
  'after restore(): http': () => {
    nock.enableNetConnect();
    nock.restore();
    return through(`${own}/free`);
  },
};
await run(
  Object.fromEntries(
    Object.entries(cases).filter(([it]) => name === 'nock' || !it.includes('fetch')),
  ),
);
