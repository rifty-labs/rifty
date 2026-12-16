// Same program on live Node, the in-process runtime and Chromium.
const http = require('node:http');
const net = require('node:net');
const { once } = require('node:events');
const { Readable, Writable, Duplex, finished, pipeline, isWritable } = require('node:stream');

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

const HANDSHAKE =
  'HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: s3pPLMBiTxaQ9kYGzzhZRbK+xOo=\r\n\r\n';
const UPGRADE_HEADERS = {
  Connection: 'Upgrade',
  Upgrade: 'websocket',
  'Sec-WebSocket-Version': '13',
  'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==',
};
async function upgrade() {
  const server = http.createServer();
  server.on('upgrade', (_, socket) => {
    socket.write(HANDSHAKE);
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
    headers: UPGRADE_HEADERS,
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

async function callbackReply() {
  const trace = [];
  const server = net.createServer((socket) => {
    socket.on('finish', () => trace.push('finish'));
    setImmediate(() =>
      socket.once('data', () => {
        const bytes = Buffer.from('ok');
        socket.write('HTTP/1.1 200 OK\r\nConnection: close\r\n\r\n');
        socket.write(bytes, () => {
          bytes.fill(120);
          trace.push('write');
          socket.end(() => trace.push('end'));
        });
      }),
    );
  });
  const [res] = await once(http.get(await listen(server)), 'response');
  const body = [];
  res.on('data', (b) => body.push(b));
  await once(res, 'end');
  server.close();
  return [Buffer.concat(body).toString('hex'), trace];
}
async function lifecycle(actions, connected) {
  const trace = [];
  let server;
  await new Promise((resolve) => {
    function run(s) {
      const record = (what) => (err) => trace.push([what, err?.code ?? err?.message]);
      s.on('error', record('error'));
      s.on('finish', record('finish'));
      s.once('close', () => {
        trace.push(['close', s.writableEnded, s.writableFinished, s.closed, s.readableDidRead]);
        setImmediate(resolve);
      });
      for (const action of actions) {
        if (action === 'e') s.end(record('end'));
        if (action === 'w') trace.push(s.write('x', record('write')));
        if (action === 'd') s.destroy();
        if (action === 'x') s.destroy(new Error('oops'));
      }
      trace.push(['sync', s.writableEnded, s.writableFinished, s.destroyed, s.errored?.code]);
    }
    if (connected === 'bare') return run(new net.Socket());
    if (connected === 'upgrade') {
      server = http.createServer();
      server.once('upgrade', (_, s) => {
        s.write(HANDSHAKE);
        run(s);
      });
      listen(server).then((opts) => {
        const req = http.request({ ...opts, headers: UPGRADE_HEADERS });
        req.on('error', () => {});
        req.on('upgrade', (_, s) => {
          s.on('error', () => {});
          s.resume();
        });
        req.end();
      });
      return;
    }
    server = net.createServer(run);
    listen(server).then((opts) => http.get(opts).on('error', () => {}));
  });
  server?.close();
  return trace;
}

async function faults() {
  const rows = [];
  for (const connected of ['bare', 'framed', 'upgrade']) {
    for (const actions of ['ed', 'ex', 'ew', 'dw', 'xw'])
      rows.push(await lifecycle(actions, connected));
  }
  return rows;
}

async function endDestroy() {
  const server = net.createServer((s) => {
    s.once('data', () => {
      s.end('HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nok');
      s.destroy();
    });
  });
  const [res] = await once(http.get(await listen(server)), 'response');
  const [chunk] = await once(res, 'data');
  server.close();
  return String(chunk);
}

async function framedStatus(status, deferred) {
  const trace = [];
  const server = net.createServer((s) => {
    s.once('data', () => {
      const send = () => {
        const done = (err) => trace.push(err?.code ?? 'end callback');
        if (status === null) s.end(done);
        else if (status === '') s.end('', done);
        else s.end(`HTTP/1.1 ${status} Probe\r\nConnection: close\r\n\r\n`, done);
      };
      if (deferred) setImmediate(send);
      else send();
    });
  });
  const req = http.get(await listen(server));
  try {
    const [res] = await once(req, 'response');
    trace.push(res.statusCode);
    res.on('data', (b) => trace.push(String(b)));
    await once(res, 'end');
    trace.push('end');
  } catch (error) {
    trace.push(error.code);
  } finally {
    server.close();
  }
  return trace;
}

async function framedStatuses() {
  const replies = [];
  for (const status of [204, 205, 304, null, '']) {
    for (const deferred of [false, true]) replies.push(await framedStatus(status, deferred));
  }
  return replies;
}

async function clientFinish(method) {
  const server = http.createServer((req, res) => {
    req.on('end', () => res.end('ok'));
    req.resume();
  });
  const req = http.request({ ...(await listen(server)), method });
  const response = once(req, 'response');
  req.end(method === 'POST' ? 'body' : undefined);
  const [res] = await response;
  const s = res.socket;
  const rows = [];
  const note = (ev) =>
    rows.push([ev, s.writable, s.writableEnded, s.writableFinished, isWritable(s)]);
  res.on('end', () => note('res end'));
  res.on('close', () => {
    note('res close');
    setImmediate(() => {
      note('immediate');
      s.destroy(new Error('late'));
    });
  });
  req.on('close', () => note('req close'));
  s.on('finish', () => note('finish'));
  s.on('end', () => note('socket end'));
  const closed = once(s, 'close');
  res.resume();
  await closed;
  note('socket close');
  server.close();
  return rows;
}

(async () => {
  const result = [
    await post(),
    await framed(),
    await upgrade(),
    await closed(),
    await faults(),
    await callbackReply(),
    await endDestroy(),
    await clientFinish('GET'),
    await clientFinish('POST'),
    await framedStatuses(),
  ];
  console.log(`@@SOCKET ${JSON.stringify(result)}`);
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
