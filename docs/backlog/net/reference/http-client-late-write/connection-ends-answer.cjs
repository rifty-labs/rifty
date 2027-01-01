const http = require('node:http');
const net = require('node:net');
const servers = {
  'http.Server, both length headers removed': () =>
    http.createServer((_req, res) => {
      res.removeHeader('Content-Length');
      res.removeHeader('Transfer-Encoding');
      res.statusCode = 413;
      res.write('no');
      res.end();
    }),
  'net.Server, no length, FIN': () =>
    net.createServer((s) => {
      s.on('error', () => {}).once('data', () => s.end('HTTP/1.1 413 Too Large\r\n\r\nno'));
    }),
  'net.Server, HTTP/1.0 with length, FIN': () =>
    net.createServer((s) => {
      s.on('error', () => {}).once('data', () =>
        s.end('HTTP/1.0 413 Too Large\r\nContent-Length: 2\r\n\r\nno'),
      );
    }),
};
const row = (name, late) =>
  new Promise((done) => {
    const out = [];
    const srv = servers[name]().listen(0, '127.0.0.1', () => {
      const agent = new http.Agent({ keepAlive: true });
      const req = http.request(
        { port: srv.address().port, host: '127.0.0.1', agent, method: 'PUT' },
        (res) => {
          res.resume().on('end', () => {
            req.end();
            late(() => {
              out.push(`destroyed ${req.destroyed}`);
              req.write('z', (e) => out.push(`writecb ${e?.code}`));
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
  for (const name of Object.keys(servers)) {
    console.log(`${name} | tick: ${await row(name, (f) => process.nextTick(f))}`);
    console.log(`${name} | job: ${await row(name, (f) => queueMicrotask(f))}`);
  }
})();
