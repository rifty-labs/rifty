// A program whose pages name what the server got, for every way a page is reached.
import { createServer, get } from 'node:http';

const types = { '.js': 'text/javascript', '.json': 'application/json' };
const page = (seen) => `<!doctype html><html><head><title>${seen}</title>
<script>window.atStart = { path: location.pathname, state: history.state, length: history.length, base: document.baseURI };</script>
</head><body><h1>${seen}</h1>
<a id="absolute" href="/about/?x=1#top">a</a><a id="relative" href="next/page">r</a><a id="blank" href="/blank" target="_blank">b</a>
<a id="moved" href="/moved" target="_blank">m</a>
<form id="get" action="/search"><input name="q" value="1"></form>
<form id="post" method="post" action="/submit"><input name="q" value="2"></form>
<form id="see-other" method="post" action="/303"><input name="q" value="3"></form>
</body></html>`;

/** Resolved with what lets the request for `/held` go on, once it has come. */
let held = Promise.withResolvers();
const answer = (PORT) => async (request, response) => {
  const url = new URL(request.url, 'http://localhost');
  let body = '';
  for await (const chunk of request) body += chunk;
  // A `fetch` one port redirects to another is cross-origin on localhost.
  response.setHeader('access-control-allow-origin', '*');
  const seen = `${PORT} ${request.method} ${url.pathname}${url.search}${body && ` ${body}`}`;
  const send = (type, text, headers = {}) => {
    response.writeHead(200, { 'content-type': type, ...headers });
    response.end(text);
  };
  if (url.pathname === '/moved') return response.writeHead(302, { location: '/login' }).end();
  if (url.pathname === '/out')
    return response.writeHead(302, { location: 'http://elsewhere.test/' }).end();
  if (url.pathname === '/303') return response.writeHead(303, { location: '/done' }).end();
  if (url.pathname.startsWith('/held')) {
    const { promise, resolve } = Promise.withResolvers();
    held.resolve(resolve);
    await promise;
    if (url.pathname === '/held.js') return send(types['.js'], '');
    return send('text/html', page(seen), { 'referrer-policy': 'no-referrer' });
  }
  if (url.pathname === '/arrived') await held.promise;
  if (url.pathname === '/release') {
    (await held.promise)();
    held = Promise.withResolvers();
  }
  const target = url.searchParams.get('to');
  if (url.pathname === '/redirect')
    return response.writeHead(Number(url.searchParams.get('status')), { location: target }).end();
  // What a client inside the project reads of that answer.
  if (url.pathname === '/inside') {
    const redirect = `http://localhost:${PORT}/redirect?status=302&to=${encodeURIComponent(target)}`;
    const byFetch = (await fetch(redirect, { redirect: 'manual' })).headers.get('location');
    return get(redirect, ({ headers }) => send('text/plain', `${headers.location} ${byFetch}`));
  }
  if (url.pathname === '/refresh')
    return send('text/html', page(seen), { refresh: `0;url=${target}` });
  if (url.pathname.startsWith('/api/')) return send('text/plain', seen);
  if (url.pathname === '/data.json') return send(types['.json'], '{"json":true}');
  if (url.pathname === '/worker.js')
    return send(
      types['.js'],
      "(onmessage = () => fetch('/api/worker').then((r) => r.text()).then(postMessage))()",
    );
  if (url.pathname === '/file')
    return send('application/zip', seen, { 'content-disposition': 'attachment' });
  if (url.pathname === '/none') return response.writeHead(204).end();
  if (url.pathname === '/csp')
    return send('text/html', page(seen), { 'content-security-policy': "script-src 'self'" });
  if (url.pathname === '/unsaid')
    return send('text/html', `${page(seen)}<iframe name="inner" src="/inner"></iframe>`, {
      'referrer-policy': 'no-referrer',
    });
  if (url.pathname === '/frames')
    return send(
      'text/html',
      `${page(seen)}<iframe name="inner" src="/inner"></iframe><iframe name="srcdoc" srcdoc="<body><script>fetch('/api/srcdoc').then((r) => r.text()).then((t) => document.body.append(t))</script><a id='out' target='_blank' href='/from-srcdoc'>o</a>"></iframe>`,
    );
  send('text/html', page(seen));
};
for (const port of process.argv.slice(2).map(Number))
  createServer(answer(port)).listen(port, () => console.log(`listening ${port}`));
