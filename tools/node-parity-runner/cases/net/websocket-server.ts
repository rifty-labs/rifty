/** Text of `websocket.cjs`: the server's half of RFC 6455 over an upgraded socket, no package. */
export const websocketServer = String.raw`
const { createHash } = require('node:crypto');
const frame = (first, data) => {
  const body = Buffer.from(data);
  const size = body.length < 126 ? [body.length] : [126, body.length >> 8, body.length & 255];
  return Buffer.concat([Buffer.from([first, ...size]), body]);
};
/** Takes the handshake, then on(op, body) for each frame of the client. */
const accept = (req, socket, on) => {
  const hash = createHash('sha1').update(req.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11');
  const protocol = req.headers['sec-websocket-protocol']?.split(', ')[1];
  socket.write(
    'HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ' +
      hash.digest('base64') + '\r\n' + (protocol ? 'Sec-WebSocket-Protocol: ' + protocol + '\r\n' : '') + '\r\n',
  );
  let got = Buffer.alloc(0);
  socket.on('error', () => {});
  socket.on('data', (data) => {
    got = Buffer.concat([got, data]);
    while (got.length >= 2) {
      const short = got[1] & 127;
      const at = short === 126 ? 8 : 6;
      if (got.length < at) return;
      const size = short === 126 ? got.readUInt16BE(2) : short;
      if (got.length < at + size) return;
      const mask = got.subarray(at - 4, at);
      const body = Buffer.from(got.subarray(at, at + size)).map((byte, i) => byte ^ mask[i % 4]);
      const op = got[0] & 15;
      got = got.subarray(at + size);
      on(op, body);
    }
  });
};
module.exports = { accept, frame };
`;
