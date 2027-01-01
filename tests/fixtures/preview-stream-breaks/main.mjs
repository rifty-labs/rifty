// An event stream the server breaks by `res.destroy()` (`?at`): before its head (each time: Chromium
// asks again on a connection it reused), after it, after the first event, after the last one; or ends
// (`end`). It breaks once the page says it has what came. A second request of one `key` (an
// `EventSource` again) gets 204.
import { readFileSync } from 'node:fs';
import http from 'node:http';

const signals = new Map();
const signal = (name) => {
  if (!signals.has(name)) signals.set(name, Promise.withResolvers());
  return signals.get(name);
};
const asked = new Set();

const routes = {
  page: (_q, _req, res) => {
    res.setHeader('content-type', 'text/html');
    res.end(readFileSync('page.html'));
  },
  has: (q, _req, res) => {
    signal(q.get('key')).resolve();
    res.end();
  },
  stream: async (q, req, res) => {
    const key = q.get('key');
    const at = q.get('at');
    req.resume();
    if (at === 'before') return res.destroy();
    if (asked.has(key)) return res.writeHead(204).end();
    asked.add(key);
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    if (at === 'head') res.flushHeaders();
    else res.write('retry: 100\ndata: 1\n\n');
    if (at === 'last' || at === 'end') res.write('data: 2\n\n');
    if (at === 'end') return res.end();
    await signal(key).promise;
    res.destroy();
  },
};

http
  .createServer((req, res) => {
    const { pathname, searchParams } = new URL(req.url, 'http://localhost');
    const route = routes[pathname.slice(1) || 'page'];
    if (route) route(searchParams, req, res);
    else res.writeHead(404).end();
  })
  .listen(Number(process.argv[2]), () => console.log('up'));
