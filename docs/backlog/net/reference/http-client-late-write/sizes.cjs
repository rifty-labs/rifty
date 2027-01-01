// how much of the body the socket has at end() after an early keep-alive answer. size|when the body is written|server|late
const http = require('node:http');
const code = (e) => (e ? e.code || e.message : 'ok');
const KB = 1024;
const MB = 1e6;
const sizes = {
  0: 0,
  '1K': KB,
  '16K': 16 * KB,
  '63K': 63 * KB,
  '64K-1': 64 * KB - 1,
  '64K': 64 * KB,
  '65K': 65 * KB,
  '1M': MB,
  '4M': 4 * MB,
  '5M': 5 * MB,
  '8M': 8 * MB,
};
const whens = [
  'end(body)',
  'write+end',
  'write|tick|end',
  'write|imm|end',
  'in data',
  'before answer',
  'before, drained',
];
const servers = { unread: () => {}, read: (q) => q.resume() };
const lates = {
  'end(z)|job': (r, l) =>
    queueMicrotask(() => {
      l.push(`late d=${r.destroyed}`);
      r.end('z', (e) => l.push(`latecb ${code(e)}`));
    }),
  'write(z)|tick': (r, l) =>
    process.nextTick(() => {
      l.push(`late d=${r.destroyed}`);
      r.write('z', (e) => l.push(`latecb ${code(e)}`));
    }),
};
const row = (size, when, server, late) =>
  new Promise((done) => {
    const l = [];
    const body = Buffer.alloc(size, 120);
    const srv = http.createServer((q, s) => {
      servers[server](q);
      q.on('error', () => {});
      s.writeHead(413).end('no');
    });
    srv.listen(0, '127.0.0.1', () => {
      const agent = new http.Agent({ keepAlive: true });
      const w = (r) => r.write(body, () => l.push('wcb'));
      const e = (r) => {
        r.end(when === 'end(body)' && size ? body : undefined, () => l.push('endcb'));
        lates[late](r, l);
      };
      const req = http.request(
        { port: srv.address().port, host: '127.0.0.1', agent, method: 'PUT' },
        (res) => {
          res
            .on('close', () => l.push('res close'))
            .on('data', () => {
              if (when === 'in data') w(req);
            })
            .on('end', () => {
              if (when === 'write+end') w(req);
              if (when === 'write|tick|end') {
                w(req);
                process.nextTick(() => e(req));
                return;
              }
              if (when === 'write|imm|end') {
                w(req);
                setImmediate(() => e(req));
                return;
              }
              if (when === 'before, drained') {
                setTimeout(() => e(req), 20);
                return;
              }
              e(req);
            });
        },
      );
      req.on('finish', () => l.push('finish')).on('error', (x) => l.push(`error ${code(x)}`));
      let over = false;
      const end = () => {
        if (over) return;
        over = true;
        clearTimeout(guard);
        const s = l.join(', ');
        agent.destroy();
        req.destroy();
        srv.closeAllConnections();
        srv.close(() => done(s));
      };
      const guard = setTimeout(end, 400);
      req.on('close', () => {
        l.push('req close');
        setTimeout(end, 5);
      });
      if (when.startsWith('before')) w(req);
      else req.write('a');
    });
  });
(async () => {
  for (const when of whens)
    for (const server of Object.keys(servers))
      for (const late of Object.keys(lates))
        for (const [name, size] of Object.entries(sizes))
          console.log(
            `${[when, server, late, name].join(' ; ')}: ${await row(size, when, server, late)}`,
          );
})();
