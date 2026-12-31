// The client leaves on the response head; the server writes past highWaterMark and ends in 'drain' (endNow: at once).
// node program.cjs (Node, or the Playground terminal); parity: pnpm -s test:parity repro docs/backlog/net/reference/server-client-leaves-mid-body
const http = require('node:http');
const { Readable } = require('node:stream');
const buf = (n) => Buffer.alloc(n, 97);
const writers = {
  one: (res, cb, n) => {
    res.once('drain', () => res.end());
    res.write(buf(n), cb);
  },
  two: (res, cb, n) => {
    res.once('drain', () => res.end());
    res.write(buf(10), cb);
    res.write(buf(n), cb);
  },
  loop4: (res, cb, n) => {
    let left = 4;
    const go = () => {
      while (left-- > 0) if (!res.write(buf(n), cb)) return void res.once('drain', go);
      res.end();
    };
    go();
  },
  pipe: (res, _cb, n) => {
    Readable.from([buf(n), buf(n), buf(n)]).pipe(res);
  },
  endNow: (res, cb, n) => {
    res.write(buf(n), cb);
    res.end();
  },
};
async function run(w, n) {
  const seen = [];
  const { promise: c, resolve: closed } = Promise.withResolvers();
  const server = http.createServer((req, res) => {
    if (req.url !== '/x') return res.end(); // the Playground's preview asks for '/' of a new port
    for (const e of ['drain', 'finish', 'close']) res.on(e, () => seen.push(e));
    res.on('error', (e) => seen.push(`error:${e.code}`));
    res.on('close', closed);
    writers[w](res, (e) => seen.push(`cb:${e ? e.code : 'ok'}`), n);
  });
  await new Promise((r) => server.listen(0, r));
  const req = http.get({ port: server.address().port, path: '/x', agent: false }, (res) => {
    res.on('error', () => {});
    res.destroy();
  });
  req.on('error', () => {});
  const t = setTimeout(closed, 2000);
  await c;
  clearTimeout(t);
  await new Promise((r) => setTimeout(r, 30));
  console.log(`${w} ${n}: ${seen.join(' ')}`);
  server.closeAllConnections();
  server.close();
}
(async () => {
  for (const [w, n] of [
    ['one', 100000],
    ['two', 100000],
    ['loop4', 100000],
    ['one', 20000000],
    ['pipe', 50000],
    ['endNow', 100000],
  ])
    await run(w, n);
  console.log('DONE');
})();
