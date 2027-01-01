const http = require('node:http');
const row = (count, headers) =>
  new Promise((done) => {
    const out = [];
    const srv = http.createServer((_req, res) => res.writeHead(413).end('no'));
    srv.listen(0, '127.0.0.1', () => {
      const agent = new http.Agent({ keepAlive: true });
      const req = http.request(
        { port: srv.address().port, host: '127.0.0.1', agent, method: 'PUT', headers },
        (res) => {
          res.resume().on('end', () => {
            for (let i = 0; i < count; i++) req.write('q');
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
          srv.close();
          done(out.join(', '));
        }),
      );
      req.write('a');
    });
  });
(async () => {
  for (const n of [1, 200, 255, 256, 300, 1000])
    console.log(`chunked, writes ${n}: ${await row(n, {})}`);
  for (const n of [1000, 1023, 1024, 1025, 2000])
    console.log(`Content-Length, writes ${n}: ${await row(n, { 'content-length': n + 1 })}`);
})();
