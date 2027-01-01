// Many small writes before the early answer, under 64 KiB in all; then end() in the answer's 'end' and a late write in a tick.
const http = require('node:http');
const row = (label, count, useCL, reuse) =>
  new Promise((done) => {
    const out = [];
    let seen = 0;
    const srv = http.createServer((req, res) => {
      seen++;
      if (reuse && seen === 1) return req.resume().on('end', () => res.end('first'));
      res.writeHead(413).end('no');
    });
    srv.listen(0, '127.0.0.1', () => {
      const agent = new http.Agent({ keepAlive: true });
      const start = () => {
        const headers = useCL ? { 'Content-Length': String(count) } : {};
        const req = http.request(
          { port: srv.address().port, host: '127.0.0.1', agent, method: 'PUT', headers },
          (res) => {
            res.resume().on('end', () => {
              req.end();
              process.nextTick(() => {
                out.push(`destroyed ${req.destroyed}`);
                req.write('z');
              });
            });
          },
        );
        req.on('error', (e) => out.push(`error ${e.code}`));
        req.on('close', () =>
          setImmediate(() => {
            agent.destroy();
            srv.closeAllConnections();
            srv.close(() => done(`${label}: ${out.join(', ')}`));
          }),
        );
        for (let i = 0; i < count; i++) req.write('q');
      };
      if (reuse)
        http.get({ port: srv.address().port, host: '127.0.0.1', agent }, (r) =>
          r.resume().on('end', () => setImmediate(start)),
        );
      else start();
    });
  });
(async () => {
  for (const n of [1, 200, 300, 500, 600, 1000, 2000, 5000, 20000])
    console.log(await row(`chunked ${n} before the answer`, n, false, false));
  for (const n of [1000, 2000, 10000])
    console.log(await row(`Content-Length ${n} before the answer`, n, true, false));
  console.log(await row('chunked 5000 on a used connection', 5000, false, true));
})();
