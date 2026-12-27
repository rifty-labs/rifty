// WebSockets by hand: text frames under 126 bytes, each way.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import http from 'node:http';

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const frame = (opcode, body) => Buffer.concat([Buffer.from([0x80 | opcode, body.length]), body]);
const server = http.createServer((req, res) => {
  if (req.url === '/end') return res.end('bye', () => setTimeout(() => process.exit(3), 100));
  res.setHeader('content-type', 'text/html');
  if (req.url === '/part') return res.end('<!doctype html><title>part</title>');
  const policy = /^\/policy\?(.+)/.exec(req.url);
  if (policy) {
    res.setHeader('content-security-policy', decodeURIComponent(policy[1]));
    return res.end(readFileSync('policy.html'));
  }
  res.end(readFileSync(req.url === '/about' ? 'about.html' : 'page.html'));
});
server.on('upgrade', (req, socket) => {
  if (req.url === '/refused') return socket.end('HTTP/1.1 404 Not Found\r\n\r\n');
  if (req.url === '/never') return;
  const accept = createHash('sha1').update(req.headers['sec-websocket-key'] + GUID);
  // Busy before it answers: the page waits with one socket, or Next 16 gives its page's only
  // channel to one that is gone.
  if (req.url === '/late') for (const until = Date.now() + 2500; Date.now() < until; );
  socket.write(
    `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept.digest('base64')}\r\n\r\n`,
  );
  socket.on('error', () => {});
  socket.on('data', (data) => {
    const body = data.subarray(6, 6 + (data[1] & 127)).map((byte, at) => byte ^ data[2 + (at % 4)]);
    const answer = () => socket.write(frame(data[0] & 15, body));
    if (req.url === '/slow-close' && (data[0] & 15) === 8) setTimeout(answer, 1500);
    else answer();
  });
  if (req.url === '/busy') for (const until = Date.now() + 2500; Date.now() < until; );
  if (req.url === '/bye')
    setTimeout(() => socket.end(frame(8, Buffer.from('\x0f\xa1bye', 'latin1'))), 100);
});
server.listen(Number(process.argv[2]), () => console.log('up'));
