// A page on port A and the API on port B of one program (C72); a third port's server is closed at once.
// Arguments: A B [C]. What each server is told, by `?k=`: `/seen`.
const http = require('node:http');
const { existsSync, readFileSync } = require('node:fs');

const [A, B, C] = process.argv.slice(2).map(Number);
const seen = {};
const page = readFileSync(`${__dirname}/page.js`, 'utf8');
// In the project beside this file; in Node, the fixture's.
const spellings = [`${__dirname}/hosts.cjs`, `${__dirname}/../loopback-spellings/hosts.cjs`];
const hosts = readFileSync(
  spellings.find((file) => existsSync(file)),
  'utf8',
);
const worker = `onmessage = async ({ data: [b, k] }) => {
  const asked = await fetch(b + '/api?k=' + k).then(async (r) => r.status + ' ' + (await r.text()), (e) => e.name);
  try { importScripts(b + '/js?k=' + k + '-import'); } catch (e) { self.ran = e.name; }
  postMessage(asked + ', ' + self.ran);
};`;
const type = {
  js: 'text/javascript',
  css: 'text/css',
  html: 'text/html',
  events: 'text/event-stream',
};
const answer = (me) => (req, res) => {
  const url = new URL(req.url, 'http://x');
  const k = url.searchParams.get('k');
  const h = req.headers;
  const at = (port) => (port === A ? 'A' : port === B ? 'B' : port);
  const named = (text) =>
    text?.replace(/:(\d+)(?=\/|$)/g, (_, port) => `:${at(Number(port))}`).replace(/\?.*/, '?');
  if (k) {
    seen[k] ??= [];
    seen[k].push(
      [req.method, named(h.host), named(h.origin) ?? '-', named(h.referer) ?? '-', h.cookie ?? '-']
        .concat(['site', 'mode', 'dest'].map((name) => h[`sec-fetch-${name}`] ?? '-'))
        .join(' '),
    );
  }
  res.setHeader('x-custom', 'seen');
  const path = url.pathname;
  if (path !== '/n') {
    res.setHeader('access-control-allow-origin', h.origin ?? '*');
    res.setHeader('access-control-allow-credentials', 'true');
    res.setHeader('access-control-allow-headers', 'content-type');
  }
  if (req.method === 'OPTIONS') return res.writeHead(204).end();
  if (path === '/seen') return res.end(JSON.stringify(seen));
  if (path === '/') {
    res.setHeader('set-cookie', 'a=1; Path=/');
    res.setHeader('content-type', type.html);
    return res.end(
      `<!doctype html><title>${me}</title><script>${hosts.replace('module.exports =', 'globalThis.hosts =')}</script><script src="/page.js"></script>`,
    );
  }
  if (path === '/page.js') return res.writeHead(200, { 'content-type': type.js }).end(page);
  if (path === '/worker.js') return res.writeHead(200, { 'content-type': type.js }).end(worker);
  if (path === '/r') return res.writeHead(302, { location: url.searchParams.get('to') }).end();
  if (path === '/set') res.setHeader('set-cookie', 'd=1; Path=/');
  if (path === '/js')
    return res.writeHead(200, { 'content-type': type.js }).end(`self.ran = '${me} ran';`);
  if (path === '/mod')
    return res.writeHead(200, { 'content-type': type.js }).end(`export default '${me}';`);
  if (path === '/drop') return req.socket.destroy();
  if (path === '/css-imports')
    return res.writeHead(200, { 'content-type': type.css }).end(`@import '/css?k=${k}-2';`);
  if (path === '/css')
    return res.writeHead(200, { 'content-type': type.css }).end('i { color: red }');
  if (path === '/img')
    return res
      .writeHead(200, { 'content-type': 'image/svg+xml' })
      .end('<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>');
  if (path === '/events')
    return res.writeHead(200, { 'content-type': type.events }).end(`data: ${me}\n\n`);
  res.setHeader('content-type', 'text/plain');
  res.end(`${me} ${path}`);
};
let up = 0;
const ready = () => {
  up += 1;
  if (up === (C ? 3 : 2)) console.log('up');
};
http.createServer(answer('A')).listen(A, ready);
http.createServer(answer('B')).listen(B, ready);
if (C) {
  const closed = http
    .createServer(answer('C'))
    .listen(C, () => closed.close(() => setTimeout(ready, 1500)));
}
