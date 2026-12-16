// Same guest on live Node, the two browser hosts and the in-process core overlay.
const http = require('node:http');
const stream = process.argv.includes('--core')
  ? require('./guest-node-core.cjs').createGuestStreamCore(process)
  : require('node:stream');
const { Readable, finished, pipeline } = stream;
const { createHash } = require('node:crypto');
const tgz = Buffer.from('TARBALL_BASE64', 'base64');
const count = 32;
let serve;
const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
let held = false;
const server = http.createServer((req, res) => {
  if (req.url === '/probe') res.end('ok');
  else if (req.url === '/next') {
    if (held) throw Error('released a busy socket');
    res.end('ok');
  } else serve(res, req);
});
const options = (path) => ({
  host: '127.0.0.1',
  port: server.address().port,
  path,
  agent: path === '/probe' ? false : agent,
});
const get = (path, pause, method = 'GET') =>
  new Promise((resolve, reject) => {
    http
      .get({ ...options(path), method }, (res) => {
        if (pause) res.pause();
        resolve(res);
      })
      .on('error', reject);
  });
const read = (res) =>
  new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    res.on('data', (c) => hash.update(c));
    res.on('error', reject);
    res.on('end', () => resolve(hash.digest('hex')));
    res.resume();
  });
const probe = async (path = '/probe') => {
  const hash = await read(await get(path));
  if (hash !== createHash('sha256').update('ok').digest('hex')) throw Error('following response');
};

async function pressure(pause) {
  const events = [];
  let sent = 0;
  const closed = new Promise((resolve) => {
    serve = (res) => {
      res.on('finish', () => events.push('finish'));
      res.on('close', () => {
        events.push('close');
        resolve();
      });
      const cb = (id) => (err) => events.push(err === null ? id : String(err));
      if (res.write('x', cb('x')) !== true || res.write('y', cb('y')) !== true)
        throw Error('small writes');
      const pump = () => {
        if (sent === count) return res.end('!', () => events.push('end'));
        if (res.write(tgz, cb(++sent)) !== false || !res.writableNeedDrain)
          throw Error('large write');
        res.once('drain', () => {
          if (res.writableNeedDrain) throw Error('stale pressure');
          events.push('drain');
          pump();
        });
      };
      pump();
    };
  });
  const res = await get('/', pause);
  held = true;
  const next = probe('/next');
  // Leave the response paused across other real exchanges.
  await probe();
  await probe();
  if (sent >= count) throw Error('unbounded producer');
  console.log(`HELD ${sent}`);
  held = false;
  const digest = await read(res);
  await next;
  await closed;
  const expected = createHash('sha256').update('xy');
  for (let i = 0; i < count; i++) expected.update(tgz);
  if (digest !== expected.update('!').digest('hex')) throw Error('bytes');
  console.log(`FLOW ${JSON.stringify(events)}`);
}

async function disconnect() {
  let sent = 0;
  let response;
  const events = [];
  const closed = new Promise((resolve) => {
    serve = (res) => {
      response = res;
      const source = new Readable({
        read() {
          this.push(sent++ < count ? tgz : null);
        },
      });
      finished(res, (err) => events.push(`finished ${err?.code}`));
      res.on('close', () => events.push(`close ${res.writableEnded} ${res.writableFinished}`));
      pipeline(source, res, (err) => {
        events.push(`pipeline ${err?.code}`);
        resolve();
      });
    };
  });
  const res = await get('/');
  held = true;
  const next = probe('/next');
  await probe();
  if (sent >= count) throw Error('pipe ran ahead');
  held = false;
  res.destroy();
  await closed;
  await next;
  // A handler can finish preparing a stream after its client has left.
  try {
    pipeline(Readable.from(['late']), response, () => events.push('late callback'));
  } catch (error) {
    events.push(error.code);
  }
  await stream.promises.pipeline(Readable.from(['late']), response).then(
    () => events.push('late success'),
    (error) => events.push(error.code),
  );
  console.log(`DROP ${JSON.stringify(events)}`);
}

// Disconnect between small writes: plain pipe unpipes, leaving the source reusable.
async function detach() {
  let source;
  let controller;
  const events = [];
  const closed = new Promise((resolve) => {
    serve = (res) => {
      source = Readable.fromWeb(
        new ReadableStream({
          start(c) {
            controller = c;
            c.enqueue(Buffer.from('first'));
          },
        }),
      );
      source.on('pause', () => events.push('pause'));
      source.pipe(res);
      res.on('close', () => {
        events.push('close');
        resolve();
      });
    };
  });
  (await get('/')).destroy();
  await closed;
  for (let i = 0; i < 32; i++) controller.enqueue(Buffer.alloc(16384, i));
  controller.close();
  await probe();
  console.log(
    `DROP plain ${JSON.stringify([events, source.readableLength, source.readableEnded])}`,
  );
  const expected = createHash('sha256');
  for (let i = 0; i < 32; i++) expected.update(Buffer.alloc(16384, i));
  if (source.readableEnded || (await read(source)) !== expected.digest('hex'))
    throw Error('detached bytes');
}

async function earlyEnd(cancelSource) {
  let response;
  let source;
  const events = [];
  const result = new Promise((resolve) => {
    serve = (res) => {
      response = res;
      const src = new Readable({ read() {} });
      source = src;
      res.on('finish', () => events.push('finish'));
      res.on('close', () => events.push('close'));
      src.on('error', (err) => events.push(err.code));
      src.on('close', () => events.push('source closed'));
      pipeline(src, res, (err) => {
        events.push(`pipeline ${err?.code} ${src.destroyed}`);
        resolve();
      });
      src.push('first');
    };
  });
  const client = await get('/');
  if (cancelSource) {
    const failed = read(client);
    source.destroy();
    await failed.then(
      () => {
        throw Error('truncated response succeeded');
      },
      (err) => {
        if (err.code !== 'ECONNRESET') throw err;
      },
    );
  } else {
    response.end();
    await read(client);
  }
  await result;
  await probe();
  console.log('FLOW early', JSON.stringify(events));
}

async function head() {
  const events = [];
  serve = (res) => {
    res.on('drain', () => events.push('drain'));
    res.setHeader('Content-Length', tgz.length);
    events.push(
      res.write(tgz, (err) => events.push(String(err))),
      res.writableNeedDrain,
    );
    res.end();
  };
  const res = await get('/', false, 'HEAD');
  console.log('FLOW head', JSON.stringify(events), res.headers['content-length'], await read(res));
}

// An early reply must release a completely ignored upload without stealing a paused one.
async function upload(mode) {
  const discard = ['ignored', 'bare', 'pause-first'].includes(mode);
  const hash = createHash('sha256');
  const expected = createHash('sha256');
  let request;
  let received = 0;
  const collect = (chunk) => {
    hash.update(chunk);
    received++;
  };
  const hold = () => {};
  const ended = new Promise((resolve) => {
    serve = (res, req) => {
      request = req;
      req.on('end', () => resolve());
      if (mode === 'bare' || mode === 'pause-first') req.pause();
      if (mode === 'readable') req.on('readable', hold);
      else if (mode === 'resumed') req.resume().pause();
      else if (!discard || mode === 'pause-first') req.on('data', collect);
      if (mode === 'paused') req.pause();
      if (mode === 'partial') {
        req.once('data', () => {
          req.pause();
          res.end('ok');
        });
      } else res.end('ok');
    };
  });
  const reply = new Promise((resolve, reject) => {
    const req = http.request({ ...options('/'), method: 'POST' }, resolve).on('error', reject);
    let sent = 0;
    const pump = () => {
      while (sent < 16) {
        const chunk = Buffer.alloc(16384, ++sent);
        if (!discard) expected.update(chunk);
        if (!req.write(chunk)) return req.once('drain', pump);
      }
      req.end();
    };
    pump();
  });
  const next = probe('/next');
  await read(await reply);
  if (!discard && mode !== 'active') {
    await probe();
    if (request.readableEnded || received !== (mode === 'partial' ? 1 : 0))
      throw Error('read while paused');
    if (mode === 'readable') request.removeListener('readable', hold);
    if (mode === 'readable' || mode === 'resumed') request.on('data', collect);
    request.resume();
  }
  await Promise.all([ended, next]);
  if (hash.digest('hex') !== expected.digest('hex')) throw Error('upload bytes');
  console.log('FLOW upload', mode);
}
async function interrupt(side) {
  const incoming = [];
  const outgoing = [];
  const caller = [];
  let req;
  let res;
  const ready = new Promise((resolve) => {
    serve = (reply, request) => {
      req = request;
      res = reply;
      for (const key of ['aborted', 'end', 'close']) req.on(key, () => incoming.push(key));
      req.on('error', (err) => incoming.push(err.code));
      res.on('finish', () => outgoing.push('finish'));
      res.on('close', () => outgoing.push('close'));
      if (side === 'client') req.pause();
      resolve();
    };
  });
  const client = http.request({ ...options('/'), method: 'POST' });
  client.on('error', (err) => caller.push(err.code));
  client.on('response', (msg) => {
    caller.push('reply');
    msg.resume();
  });
  const closed = new Promise((resolve) =>
    client.on('close', () => {
      caller.push('close');
      resolve();
    }),
  );
  client.write(Buffer.alloc(262144));
  const next = probe('/next');
  await ready;
  await probe();
  await probe();
  if (req.readableLength < req.readableHighWaterMark || req.complete)
    throw Error('upload not held');
  if (side === 'request') {
    req.destroy();
    res.end('late');
  } else if (side === 'response') res.destroy();
  else client.destroy();
  await closed;
  await next;
  if (side === 'client') {
    if (req.aborted || req.destroyed || res.destroyed) throw Error('early abort');
    const done = new Promise((resolve) => req.once('close', resolve));
    req.resume();
    await done;
  }
  await probe();
  console.log(
    'DROP upload',
    side,
    JSON.stringify([incoming, outgoing, caller, req.aborted, req.destroyed]),
  );
}
server.listen(0, '127.0.0.1', async () => {
  try {
    await pressure(false);
    await pressure(true);
    for (const side of ['response', 'request', 'client']) await interrupt(side);
    if (!process.argv.includes('--http-only')) {
      await disconnect();
      await earlyEnd(false);
      await earlyEnd(true);
      await detach();
    }
    await head();
    for (const mode of [
      'active',
      'paused',
      'partial',
      'ignored',
      'readable',
      'resumed',
      'bare',
      'pause-first',
    ])
      await upload(mode);
    console.log('FLOW done');
  } finally {
    agent.destroy();
    server.close();
  }
});
