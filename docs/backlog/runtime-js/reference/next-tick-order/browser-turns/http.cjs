const mk =
  process.argv[2] === 'express'
    ? () => {
        const a = require('express')();
        a.use((_q, _s, n) => n());
        a.get('/', (_q, s) => s.json({ a: 1 }));
        return a;
      }
    : () => (_q, s) => s.end('{"a":1}');
const http = require('node:http');
const s = http.createServer(mk()).listen(3456, async () => {
  const get = () =>
    new Promise((r, j) =>
      http
        .get('http://localhost:3456/', (x) => {
          x.resume();
          x.on('end', r);
        })
        .on('error', j),
    );
  const a = [];
  for (let k = 0; k < 9; k++) {
    const t = performance.now();
    for (let i = 0; i < 10; i++) await Promise.all(Array.from({ length: 20 }, get));
    a.push(performance.now() - t);
  }
  a.splice(0, 2);
  a.sort((x, y) => x - y);
  console.log(process.argv[2] || 'http', '200 req ms', a[3].toFixed(0), 'min', a[0].toFixed(0));
  s.close();
  process.exit();
});
