// 8c-b removes the hand-written core column. Use real exchanges to bound
// observation where that core never calls back.
const { EventEmitter } = require('node:events');
const http = require('node:http');
const { Readable, Writable, PassThrough, pipeline, finished } = require('node:stream');
const source = () => new Readable({ read() {} });
let serve;
const server = http.createServer((req, res) => {
  if (req.url === '/probe') res.end('ok');
  else serve(res);
});
const options = () => ({ host: '127.0.0.1', port: server.address().port, agent: false });
const get = (path = '/') =>
  new Promise((resolve, reject) => http.get({ ...options(), path }, resolve).on('error', reject));
const collect = (res) =>
  new Promise((resolve, reject) => {
    const parts = [];
    res.on('error', reject);
    res.on('data', (c) => parts.push(c));
    res.on('end', () => resolve(Buffer.concat(parts)));
  });
const probe = async () => collect(await get('/probe'));

function reattach(dest) {
  const src = source();
  if (dest.write(Buffer.alloc(65536, 65)) !== false) throw Error('no initial pressure');
  src.pipe(dest);
  dest.once('drain', () => {
    src.unpipe(dest);
    src.push('gap');
    setImmediate(() => {
      src.pipe(dest);
      src.push('tail');
      src.push(null);
    });
  });
}

function suffix(body) {
  if (!body.subarray(0, 65536).equals(Buffer.alloc(65536, 65))) throw Error('prefix');
  return body.toString('utf8', 65536);
}

async function pipes() {
  const parts = [];
  const sink = new Writable({
    highWaterMark: 65536,
    write(c, _, cb) {
      parts.push(c);
      setImmediate(cb);
    },
  });
  await new Promise((resolve) => {
    sink.once('finish', resolve);
    reattach(sink);
  });
  serve = reattach;
  console.log('reattach', suffix(Buffer.concat(parts)), suffix(await collect(await get())));

  const manual = [];
  serve = (res) => {
    const src = source();
    res.write(Buffer.alloc(65536));
    src.on('data', (c) => manual.push(String(c)));
    src.pipe(res);
    src.push('hello');
    src.unpipe(res);
    src.push(null);
    res.end();
  };
  await collect(await get());
  console.log('manual', manual.join());
}

async function legacy() {
  class Sink extends EventEmitter {
    writable = true;
    text = '';
    write(chunk) {
      this.text += chunk;
      return true;
    }
    end() {
      this.emit('close');
    }
  }
  const dest = new Sink();
  const events = [];
  finished(dest, (e) => events.push(`finished=${e?.code}`));
  pipeline(Readable.from(['x']), dest, (e) => events.push(`pipeline=${e?.code}`));
  await probe();
  console.log('legacy', dest.text, events.join());
}

async function completion(mode) {
  const src = source();
  const events = [];
  let res;
  serve = (reply) => {
    res = reply;
    res.on('finish', () => events.push('finish'));
    res.on('close', () => events.push('close'));
    finished(res, (e) => events.push(`finished=${e?.code}`));
    const cb = (e) => events.push(`pipeline=${e?.code}`);
    if (mode === 'chain') pipeline(src, new PassThrough(), res, cb);
    else pipeline(src, res, cb);
    src.push('first');
    if (mode === 'normal') src.push(null);
  };
  const client = await get();
  client.on('error', () => {});
  await new Promise((resolve) => client.once('data', resolve));
  if (mode === 'disconnect') client.destroy();
  if (mode === 'destroy') res.destroy();
  if (mode === 'early') res.end();
  if (mode === 'chain' || mode === 'source') src.destroy();
  await probe();
  await probe();
  console.log(mode, JSON.stringify([events, src.destroyed, res.destroyed]));
  src.destroy();
  res.destroy();
}

async function resetAfterHeaders() {
  let stop;
  serve = (res) => {
    stop = () => res.destroy();
    res.write('first');
  };
  const events = [];
  await new Promise((resolve) => {
    const req = http.request({ ...options(), method: 'POST' }, (res) => {
      res.once('data', stop);
      res.on('aborted', () => events.push('aborted'));
      res.on('error', (err) => events.push(`res=${err.code}`));
      res.once('close', resolve);
    });
    req.on('error', (err) => events.push(`req=${err.code}`));
    req.on('close', () => events.push('req-close'));
    req.write(Buffer.alloc(262144));
  });
  console.log('reset', events.join());
}

server.listen(0, '127.0.0.1', async () => {
  try {
    await pipes();
    await legacy();
    for (const mode of ['chain', 'normal', 'disconnect', 'destroy', 'early', 'source'])
      await completion(mode);
    await resetAfterHeaders();
  } finally {
    server.close();
  }
});
