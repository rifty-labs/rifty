// Same program on live Node, the in-process runtime and Chromium.
const http = require('node:http');
const net = require('node:net');
const { once } = require('node:events');
const { Readable, Writable, Duplex, finished, pipeline } =
  globalThis.__bsoCoreStream ?? require('node:stream');

async function listen(server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return { host: '127.0.0.1', port: server.address().port, agent: false };
}

async function post() {
  const server = http.createServer((req, res) => {
    const cleanup = finished(req.socket, (err) => {
      throw err ?? new Error('early socket finish');
    });
    let body = '';
    req.on('data', (chunk) => {
      body += chunk;
    });
    req.on('end', () => {
      cleanup();
      res.write(body);
    });
  });
  const req = http.request({ ...(await listen(server)), method: 'POST' });
  const response = once(req, 'response');
  await new Promise((resolve, reject) =>
    pipeline(Readable.from(['he', 'llo']), req, (err) => (err ? reject(err) : resolve())),
  );
  const [res] = await response;
  const socket = res.socket;
  const done = new Promise((resolve) => finished(socket, (err) => resolve(err?.message)));
  const [body] = await once(res, 'data');
  req.on('error', () => {});
  res.on('error', () => {});
  socket.destroy(new Error('stop'));
  const result = [String(body), await done];
  server.close();
  return result;
}

async function framed() {
  const server = net.createServer((socket) => {
    socket.pipe(
      new Writable({
        write(chunk, encoding, cb) {
          const line = Buffer.from(chunk).toString().split('\r\n')[0];
          socket.end(
            `HTTP/1.1 200 OK\r\nContent-Length: ${line.length}\r\nConnection: close\r\n\r\n${line}`,
          );
          cb();
        },
      }),
    );
  });
  const [res] = await once(http.get({ ...(await listen(server)), path: '/x' }), 'response');
  const [body] = await once(res, 'data');
  server.close();
  return String(body);
}

async function upgrade() {
  const server = http.createServer();
  server.on('upgrade', (_, socket) => {
    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: s3pPLMBiTxaQ9kYGzzhZRbK+xOo=\r\n\r\n',
    );
    socket.pipe(
      new Writable({
        write(chunk, encoding, cb) {
          const byte = chunk[6] ^ chunk[2];
          socket.write(Buffer.from([0x81, 1, byte]));
          cb();
        },
      }),
    );
  });
  const req = http.request({
    ...(await listen(server)),
    headers: {
      Connection: 'Upgrade',
      Upgrade: 'websocket',
      'Sec-WebSocket-Version': '13',
      'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==',
    },
  });
  const upgraded = once(req, 'upgrade');
  req.end();
  const [, socket] = await upgraded;
  const pair = Duplex.from({ readable: socket, writable: socket });
  pair.on('error', () => {});
  const answer = once(pair, 'data');
  pair.write(Buffer.from([0x81, 0x81, 1, 2, 3, 4, 0x41 ^ 1]));
  const [frame] = await answer;
  socket.destroy();
  server.close();
  return Buffer.from(frame).toString('hex');
}

async function closed() {
  const socket = new net.Socket();
  const trace = [];
  const done = new Promise((resolve) => socket.on('close', () => resolve([...trace, 'close'])));
  socket.on('error', (err) => trace.push(err.code));
  trace.push(socket.write('x', (err) => trace.push(err.code)));
  const src = Readable.from(['p', 'q']);
  const dest = new net.Socket();
  const error = once(dest, 'error');
  src.pipe(dest, { end: false });
  return [await done, (await error)[0].code];
}

(async () => {
  const result = [await post(), await framed(), await upgrade(), await closed()];
  console.log(`@@SOCKET ${JSON.stringify(result)}`);
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
