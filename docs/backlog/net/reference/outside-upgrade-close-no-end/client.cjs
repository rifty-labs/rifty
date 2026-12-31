// node client.cjs http://<host>:<port>/end (or /destroy, /late); <host>: one rifty takes for outside (a non-loopback IPv4, `outside.localhost`).
const http = require('node:http');
const log = (l) => console.log(`R|${l}`);
const req = http.request(process.argv[2], {
  headers: {
    Connection: 'Upgrade',
    Upgrade: 'websocket',
    'Sec-WebSocket-Version': '13',
    'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==',
  },
});
req.on('error', (e) => log(`request error ${e.message}`));
req.on('upgrade', (res, socket, head) => {
  log(`upgraded ${res.statusCode} head ${head.toString('hex')}`);
  socket.on('data', (d) => log(`data ${d.toString('hex')}`));
  socket.on('end', () => log('end'));
  socket.on('error', (e) => log(`error ${e.message}`));
  socket.on('close', () => log('close'));
});
req.end();
