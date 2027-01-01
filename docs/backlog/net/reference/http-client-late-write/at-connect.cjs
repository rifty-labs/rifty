const http = require('node:http');
const srv = http.createServer((req, res) => req.resume().on('end', () => res.end('ok')));
srv.listen(0, '127.0.0.1', async () => {
  const { port } = srv.address();
  for (const pre of ['none', 'write-cb', 'write-nocb', 'flushHeaders']) {
    const out = [];
    await new Promise((resolve) => {
      const req = http.request({ host: '127.0.0.1', port, method: 'POST', agent: false });
      req.on('finish', () => out.push('finish'));
      req.on('response', (res) => res.resume());
      req.on('close', resolve);
      req.on('socket', (sock) => {
        sock.once('connect', () => {
          out.push('connect');
          req.end(() => out.push('endcb'));
          process.nextTick(() => out.push('nt1'));
          queueMicrotask(() => out.push('mt1'));
        });
      });
      if (pre === 'write-nocb') req.write('a');
      if (pre === 'write-cb') req.write('a', () => out.push('wcb'));
      if (pre === 'flushHeaders') req.flushHeaders();
    });
    console.log(`${pre}: ${out.join(', ')}`);
  }
  srv.close();
});
