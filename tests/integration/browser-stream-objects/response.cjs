// Same guest on live Node, the two browser hosts and the in-process core overlay.
const http = require('node:http');
const { Readable, finished, pipeline } = require('node:stream');
const { createHash } = require('node:crypto');
const tgz = Buffer.from('TARBALL_BASE64', 'base64');
const count = 32;
let serve;
const server = http.createServer((req, res) => {
  if (req.url === '/probe') res.end('ok');
  else serve(res);
});
const get = (path, pause) =>
  new Promise((resolve, reject) => {
    http
      .get({ host: '127.0.0.1', port: server.address().port, path, agent: false }, (res) => {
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
const probe = async () => {
  const hash = await read(await get('/probe'));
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
  // Leave the response paused across other real exchanges.
  await probe();
  await probe();
  if (sent >= count) throw Error('unbounded producer');
  console.log(`HELD ${sent}`);
  const digest = await read(res);
  await closed;
  const expected = createHash('sha256').update('xy');
  for (let i = 0; i < count; i++) expected.update(tgz);
  if (digest !== expected.update('!').digest('hex')) throw Error('bytes');
  console.log(`FLOW ${JSON.stringify(events)}`);
}

async function disconnect() {
  let sent = 0;
  const events = [];
  const closed = new Promise((resolve) => {
    serve = (res) => {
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
  await probe();
  if (sent >= count) throw Error('pipe ran ahead');
  res.destroy();
  await closed;
  await probe();
  console.log(`DROP ${JSON.stringify(events)}`);
}
server.listen(0, '127.0.0.1', async () => {
  try {
    await pressure(false);
    await pressure(true);
    await disconnect();
    console.log('FLOW done');
  } finally {
    server.close();
  }
});
