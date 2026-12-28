// What a server is told of each request: by `?k=`, the ports by their names.
import { readFileSync } from 'node:fs';
import http from 'node:http';

let seen = {};
const page = process.argv[2];
let other;
const named = (text) => text?.replaceAll(`:${page}`, ':PAGE').replaceAll(`:${other}`, ':OTHER');
const answer = (req, res) => {
  const url = new URL(req.url, 'http://x');
  res.setHeader('access-control-allow-origin', '*');
  if (url.pathname === '/seen') return res.end(JSON.stringify(seen));
  if (url.pathname === '/outside') {
    const outside = Object.entries(seen).filter(([kind]) => kind.startsWith('outside-'));
    seen = {};
    return res.end(JSON.stringify(Object.fromEntries(outside)));
  }
  if (url.pathname === '/ports') return res.end(JSON.stringify([page, other]));
  const kind = url.searchParams.get('k');
  if (url.pathname === '/moved') return res.writeHead(307, { location: `/a?k=${kind}` }).end();
  if (url.pathname === '/leave')
    return res.writeHead(307, { location: url.searchParams.get('to') }).end();
  const { host, origin, referer, ...rest } = req.headers;
  if (kind)
    seen[kind] = [
      req.method,
      named(host),
      named(origin) ?? '-',
      named(referer) ?? '-',
      ...['site', 'mode', 'dest'].map((name) => rest[`sec-fetch-${name}`]),
    ].join(' ');
  const type = { '/img': 'image/svg+xml', '/js': 'text/javascript', '/css': 'text/css' }[
    url.pathname
  ];
  res.setHeader('content-type', type ?? 'text/html');
  if (url.pathname === '/start') return res.end(readFileSync('page.html'));
  if (url.pathname === '/quiet') return res.end(readFileSync('quiet.html'));
  if (url.pathname === '/policy') return res.end(readFileSync('policy.html'));
  res.end(url.pathname === '/img' ? '<svg xmlns="http://www.w3.org/2000/svg"/>' : '');
};
const second = http.createServer(answer).listen(0, () => {
  other = second.address().port;
  http.createServer(answer).listen(Number(page), () => console.log('up'));
});
