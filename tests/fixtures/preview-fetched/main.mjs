import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import http from 'node:http';
import { deflateSync, gzipSync } from 'node:zlib';

const port = Number(process.argv[2]);
const ITEM = '<li>é one</li>';
const HTML = 'text/html; charset=utf-8';
/** Pages the preview's script does not run in tell what of theirs is the browser's: the class, one made of it, that of a window they open and of a Worker. */
const native = `
class Own extends WebSocket { own() {} }
const socket = new Own('ws://' + location.host + '/ws');
const view = open('');
const is = [/native code/.test(WebSocket), 'own' in socket, /native code/.test(view.WebSocket)];
view.close();
new Worker(URL.createObjectURL(new Blob(['postMessage(/native code/.test(WebSocket))']))).onmessage = ({ data }) => {
  fetch('/native' + location.search + '&is=' + [...is, data]);
};`;
const without = {
  '/guarded': [
    HTML,
    `<!doctype html><script nonce="a">${native}</script>`,
    { 'content-security-policy': "script-src 'nonce-a'; worker-src blob:" },
  ],
  '/drawn': [
    'image/svg+xml',
    `<svg xmlns="http://www.w3.org/2000/svg"><script><![CDATA[${native}]]></script></svg>`,
  ],
};
/** Of one length at any port. */
const spaces = ' '.repeat(5 - String(port).length);
/** Tells who shows it what its WebSocket says. */
const child = `<!doctype html><html lang="en"><head><title>child</title></head><body><script>
{
  const say = (what) => {
    const page = window.opener ?? parent;
    if (page === window) new BroadcastChannel('child').postMessage(what);
    else page.postMessage(what, '*');
  };
  const socket = new WebSocket('ws://localhost:${port}/ws'${spaces});
  socket.onmessage = ({ data }) => say(data + ' ' + document.compatMode + ' ' + document.documentElement.lang + ' ' + document.body.querySelectorAll('script').length);
  socket.onerror = () => say('error ' + WebSocket.name);
}
</script></body></html>`;

const whose = `<!doctype html><body><script>
const at = (from) => 'ws://' + location.host + '/whose' + location.search + '&from=' + from;
new WebSocket(at('page'));
new Worker(URL.createObjectURL(new Blob(['new WebSocket(' + JSON.stringify(at('worker')) + ')'])));
new (document.body.appendChild(document.createElement('iframe')).contentWindow.WebSocket)(at('frame'));
</script>`;
/** Its frame is there while its nodes change, each in a task of its own. */
const strict = `const element = document.body.appendChild(document.createElement('iframe'));
let left = 20;
const { port1, port2 } = new MessageChannel();
port1.onmessage = () => {
  document.body.append('x');
  if (left--) port2.postMessage(0);
  else parent.postMessage('done ' + element.contentDocument.childNodes.length, '*');
};
port2.postMessage(0);`;
const answers = {
  html: [HTML, ITEM],
  'html in latin1': ['text/html; charset=latin1', Buffer.from(ITEM, 'latin1')],
  'html document': [HTML, `<!doctype html><html><head></head><body>${ITEM}</body></html>`],
  'html, nothing in it': [HTML, ''],
  'html, not found': [HTML, ITEM, {}, 404],
  'html in gzip': [HTML, gzipSync(ITEM), { 'content-encoding': 'gzip' }],
  'html in deflate': [HTML, deflateSync(ITEM), { 'content-encoding': 'deflate' }],
  'json in gzip': ['application/json', gzipSync('{"a":1}'), { 'content-encoding': 'gzip' }],
};

const rest = Promise.withResolvers();
const prefetched = Promise.withResolvers();
/** Which server a WebSocket of a page at `/whose`, of its Worker and its frame came to, and whether as a page of that server. */
const came = {};
const socketOf = (name) =>
  function (req, socket) {
    const accept = createHash('sha1')
      .update(`${req.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
      .digest('base64');
    socket.write(
      `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`,
    );
    socket.write(Buffer.concat([Buffer.from([0x81, 2]), Buffer.from('hi')]));
    const { pathname, searchParams } = new URL(req.url, 'http://localhost');
    if (pathname !== '/whose') return;
    const own = `localhost:${this.address().port}`;
    came[`${searchParams.get('way')} ${searchParams.get('from')}`] = [
      name,
      req.headers.host === own,
      req.headers.origin === `http://${own}`,
    ];
  };
const other = http
  .createServer((req, res) => {
    const { pathname, searchParams } = new URL(req.url, 'http://localhost');
    if (pathname === '/native') came[searchParams.get('way')] = searchParams.get('is');
    const [type, body, headers] = without[pathname] ?? [HTML, whose];
    res.writeHead(200, { 'content-type': type, ...headers }).end(body);
  })
  .on('upgrade', socketOf('other'))
  .listen(0);
http
  .createServer((req, res) => {
    const { pathname, search, searchParams } = new URL(req.url, 'http://localhost');
    const send = (type, body, headers = {}, status = 200) => {
      const length = Buffer.byteLength(body);
      res.writeHead(status, {
        'content-type': type,
        'content-length': length,
        etag: '"e1"',
        ...headers,
      });
      res.end(req.method === 'HEAD' ? undefined : body);
    };
    if (pathname === '/') send('text/html', readFileSync('page.html'));
    else if (pathname === '/names') send('application/json', JSON.stringify(Object.keys(answers)));
    else if (pathname === '/answer') send(...answers[searchParams.get('name')]);
    else if (pathname === '/plain') send('application/json', JSON.stringify(child));
    else if (pathname === '/strict')
      send(
        HTML,
        `<!doctype html><meta http-equiv="content-security-policy" content="script-src 'self'"><body><script src="/strict.js"></script>`,
      );
    else if (pathname === '/strict.js') send('text/javascript', strict);
    else if (pathname === '/empty') send(HTML, '<!doctype html><title>empty</title>');
    else if (pathname === '/whose') send(HTML, whose);
    else if (pathname === '/native') {
      came[searchParams.get('way')] = searchParams.get('is');
      res.end();
    } else if (without[pathname]) send(...without[pathname]);
    else if (pathname.startsWith('/to-other')) {
      const path = pathname.slice('/to-other'.length) || '/';
      res
        .writeHead(302, { location: `http://localhost:${other.address().port}${path}${search}` })
        .end();
    } else if (pathname === '/came') send('application/json', JSON.stringify(came));
    // Of a prefetch by rules nothing tells the page.
    else if (pathname === '/prefetched') prefetched.promise.then(() => res.end());
    else if (pathname === '/child') {
      if (req.headers['sec-purpose']) prefetched.resolve();
      const fresh = searchParams.has('fresh');
      const caching = { 'cache-control': fresh ? 'max-age=600' : 'no-cache' };
      if (!fresh && req.headers['if-none-match'] === '"e1"')
        res.writeHead(304, { ...caching, etag: '"e1"' }).end();
      else send(HTML, child, caching);
    } else if (pathname === '/parts') {
      res.writeHead(200, { 'content-type': HTML });
      res.write('<li>one</li>');
      rest.promise.then(() => res.end('<li>two</li>'));
    } else if (pathname === '/rest') {
      rest.resolve();
      res.end();
    } else res.writeHead(404).end();
  })
  .on('upgrade', socketOf('own'))
  .listen(port, () => console.log('up'));
