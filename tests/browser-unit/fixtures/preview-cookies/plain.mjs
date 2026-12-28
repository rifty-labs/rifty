// The least that sets cookies and says which it was sent; no packages. A port per argument.
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';

/** Of every request: a cookie of the host's page is in none. */
const seen = [];
let live = 0;
const sent = (request) => {
  const { cookie = '-' } = request.headers;
  seen.push(cookie);
  return cookie;
};
const asked = (request) => new URL(request.url, 'http://localhost').searchParams;

const make = () =>
  createServer((request, response) => {
    const { pathname } = new URL(request.url, 'http://localhost');
    const query = asked(request);
    const cookie = sent(request);
    response.setHeader('access-control-allow-origin', request.headers.origin ?? '*');
    response.setHeader('access-control-allow-credentials', 'true');
    if (query.has('line')) response.setHeader('set-cookie', query.getAll('line'));
    if (query.has('to')) {
      response.writeHead(Number(query.get('status')), { location: query.get('to') });
      return response.end();
    }
    // Another server, on a port of its own.
    if (pathname === '/start') {
      const server = make();
      server.listen(0, () => response.end(String(server.address().port)));
      return;
    }
    if (query.has('policy')) response.setHeader('referrer-policy', query.get('policy'));
    const page = pathname === '/' || pathname === '/page';
    response.setHeader('content-type', page ? 'text/html' : 'text/plain');
    const answer = page
      ? `<!doctype html><h1>${cookie}</h1>`
      : pathname === '/seen'
        ? JSON.stringify({ seen, live })
        : cookie;
    setTimeout(() => response.end(answer), Number(query.get('wait')));
  }).on('upgrade', (request, socket) => {
    const query = asked(request);
    const cookie = sent(request);
    const accept = createHash('sha1')
      .update(`${request.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
      .digest('base64');
    live++;
    socket.on('close', () => live--);
    socket.on('error', () => {});
    socket.on('end', () => socket.end());
    // The page says Close.
    socket.on('data', (bytes) => bytes[0] === 0x88 && socket.end());
    const head = [
      `HTTP/1.1 ${query.get('status')} Answer`,
      'Upgrade: websocket',
      'Connection: Upgrade',
      `Sec-WebSocket-Accept: ${query.has('wrong') ? 'wrong' : accept}`,
      ...query.getAll('line').map((line) => `Set-Cookie: ${line}`),
    ];
    if (query.get('status') !== '101') head.push('Content-Length: 0');
    socket.write(`${head.join('\r\n')}\r\n\r\n`);
    if (query.get('status') !== '101') socket.end();
    else if (!query.has('wrong')) {
      const text = Buffer.from(cookie);
      socket.write(Buffer.concat([Buffer.from([0x81, text.length]), text]));
    }
  });

for (const port of process.argv.slice(2))
  make().listen(Number(port), () => console.log(`listening ${port}`));
