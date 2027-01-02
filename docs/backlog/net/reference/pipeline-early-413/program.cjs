// An upload piped into http.request; the server answers 413 without reading and its connection ends.
// Does pipeline()'s callback come (Node: 'finish' if the OS took it all, else EPIPE/ECONNRESET)?
const http = require('node:http');
const { pipeline, Readable } = require('node:stream');
const { fork } = require('node:child_process');
const serve = () =>
  new Promise((r) => {
    const s = http.createServer((req, res) =>
      res
        .writeHead(
          413,
          new URL(req.url, 'http://x').pathname === '/close' ? { connection: 'close' } : {},
        )
        .end('too large'),
    );
    s.listen(0, '127.0.0.1', () => r(s));
  });
const MB = 1 << 20;
const one = (port, path, size, agent) =>
  new Promise((done) => {
    const seen = [];
    const src = Readable.from(
      (function* () {
        for (let i = 0; i < size / (64 * 1024); i++) yield Buffer.alloc(64 * 1024);
      })(),
    );
    const req = http.request({ host: '127.0.0.1', port, path, method: 'POST', agent }, (res) => {
      seen.push(`res ${res.statusCode}`);
      res.resume();
    });
    for (const e of ['finish', 'close']) req.on(e, () => seen.push(e));
    req.on('error', (e) => seen.push(`error ${e.code}`));
    const late = setTimeout(() => done(`${seen.join(',')} | pipeline pending after 4s`), 4000);
    pipeline(src, req, (e) => {
      clearTimeout(late);
      setTimeout(() => done(`${seen.join(',')} | pipeline cb ${e ? e.code : 'ok'}`), 50);
    });
  });
const client = async () => {
  const same = await serve();
  const child = fork(__filename, ['serve']);
  const other = await new Promise((r) => child.once('message', r));
  for (const [where, port] of [
    ['same', same.address().port],
    ['forked', other],
  ])
    for (const path of ['/close', '/keep'])
      for (const size of [1 * MB, 16 * MB])
        for (const [an, agent] of [
          ['agent:false', false],
          ['keepAlive', new http.Agent({ keepAlive: true })],
        ])
          console.log(where, path, `${size / MB}MB`, an, '|', await one(port, path, size, agent));
  child.kill();
  same.close();
  process.exit(0);
};
if (process.argv[2] === 'serve') serve().then((s) => process.send(s.address().port));
else client();
