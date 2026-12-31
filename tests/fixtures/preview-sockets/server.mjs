// WebSockets by hand: text frames under 126 bytes, each way.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import http from 'node:http';

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const frame = (opcode, body) => Buffer.concat([Buffer.from([0x80 | opcode, body.length]), body]);
// Which server is asked, and what it is told of the page: a text frame, by the ports' names.
const who = (req, server) => {
  const name = (at) =>
    String(at).replace(process.argv[2], 'PAGE').replace(other.address().port, 'OTHER');
  const told = [req.headers.host, req.headers.origin, server.address().port].map(name);
  return [...told, Boolean(req.socket.encrypted)].join(' ');
};
// What each `/tail` socket got, frame by frame, its end too.
const tails = [];
const server = http.createServer((req, res) => {
  if (req.url === '/tails') return res.end(JSON.stringify(tails));
  if (req.url === '/other') return res.end(JSON.stringify([other.address().port, nobody]));
  if (req.url === '/end') return res.end('bye', () => setTimeout(() => process.exit(3), 100));
  res.setHeader('content-type', 'text/html');
  if (req.url === '/part') return res.end('<!doctype html><title>part</title>');
  // A page without an origin.
  if (req.url === '/boxed') res.setHeader('content-security-policy', 'sandbox allow-scripts');
  if (req.url === '/leaf' || req.url === '/boxed') return res.end(readFileSync('leaf.html'));
  const policy = /^\/policy\?(.+)/.exec(req.url);
  if (policy) {
    res.setHeader('content-security-policy', decodeURIComponent(policy[1]));
    return res.end(readFileSync('policy.html'));
  }
  res.end(readFileSync(req.url === '/about' ? 'about.html' : 'page.html'));
});
function upgrade(req, socket) {
  if (req.url === '/refused') return socket.end('HTTP/1.1 404 Not Found\r\n\r\n');
  if (req.url === '/never') return;
  // A server's usual defence: a page of its own only.
  if (req.url === '/own' && req.headers.origin !== `http://${req.headers.host}`)
    return socket.end('HTTP/1.1 403 Forbidden\r\n\r\n');
  const accept = createHash('sha1').update(req.headers['sec-websocket-key'] + GUID);
  // Busy before it answers: the page waits with one socket, or Next 16 gives its page's only
  // channel to one that is gone.
  if (req.url === '/late') for (const until = Date.now() + 2500; Date.now() < until; );
  socket.write(
    `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept.digest('base64')}\r\n\r\n`,
  );
  socket.on('error', () => {});
  if (req.url === '/tail') return tail(socket);
  socket.on('data', (data) => {
    const body = data.subarray(6, 6 + (data[1] & 127)).map((byte, at) => byte ^ data[2 + (at % 4)]);
    const answer = () => socket.write(frame(data[0] & 15, body));
    if (req.url === '/slow-close' && (data[0] & 15) === 8) setTimeout(answer, 1500);
    else answer();
  });
  if (req.url === '/who' || req.url === '/own') socket.write(frame(1, Buffer.from(who(req, this))));
  if (req.url === '/busy') for (const until = Date.now() + 2500; Date.now() < until; );
  if (req.url === '/bye')
    setTimeout(() => socket.end(frame(8, Buffer.from('\x0f\xa1bye', 'latin1'))), 100);
}
// Frames may come in one chunk: each is read. Close is answered, but for 1001: its sender does not wait.
function tail(socket) {
  const seen = [];
  tails.push(seen);
  let got = Buffer.alloc(0);
  socket.on('data', (data) => {
    got = Buffer.concat([got, data]);
    while (got.length >= 6 + (got[1] & 127)) {
      const size = got[1] & 127;
      const body = got.subarray(6, 6 + size).map((byte, at) => byte ^ got[2 + (at % 4)]);
      const opcode = got[0] & 15;
      const code = opcode === 8 && size ? body.readUInt16BE(0) : 'none';
      seen.push(opcode === 8 ? `close ${code}` : `${opcode} ${body}`);
      got = got.subarray(6 + size);
      if (opcode === 8 && code !== 1001) socket.end(frame(8, body));
    }
  });
  socket.on('end', () => {
    seen.push('end');
    socket.end();
  });
}
const other = http.createServer().on('upgrade', upgrade);
server.on('upgrade', upgrade);
let nobody;
const closed = http.createServer().listen(0, () => {
  nobody = closed.address().port;
  other.listen(0, () => closed.close());
});
closed.on('close', () => server.listen(Number(process.argv[2]), () => console.log('up')));
