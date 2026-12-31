// node server.cjs <host>: answers an upgrade with 101, a Close (1000 'bye') at once, then ends its socket (`/destroy`: destroys it;
// `/late`: a text frame `hi` at once, the Close and the end 300 ms later).
const { createHash } = require('node:crypto');
const server = require('node:http').createServer();
server.on('upgrade', (req, socket) => {
  socket.on('error', () => {}); // a client cut short resets it: the next runs still need the server
  const key = createHash('sha1').update(
    `${req.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`,
  );
  socket.write(
    `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${key.digest('base64')}\r\n\r\n`,
  );
  const close = () => {
    socket.write(Buffer.from([0x88, 0x05, 0x03, 0xe8, 0x62, 0x79, 0x65]));
    if (req.url === '/destroy') socket.destroy();
    else socket.end();
  };
  if (req.url !== '/late') return close();
  socket.write(Buffer.from([0x81, 0x02, 0x68, 0x69]));
  setTimeout(close, 300);
});
server.listen(0, process.argv[2], () =>
  console.log(`http://${process.argv[2]}:${server.address().port}/end`),
);
