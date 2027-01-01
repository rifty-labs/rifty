// A write(cb) as the answer comes, early: is its callback told?
const http = require('node:http');
const row = (name, start) =>
  new Promise((done) => {
    const out = [];
    let req;
    const srv = http.createServer((_sreq, sres) => {
      sres.writeHead(413).end('no');
      start(() => {
        out.push(req.res ? 'write after the answer' : 'write');
        req.write('b', () => out.push('writecb'));
      });
    });
    srv.listen(0, '127.0.0.1', () => {
      const agent = new http.Agent({ keepAlive: true });
      req = http.request(
        { port: srv.address().port, host: '127.0.0.1', agent, method: 'PUT' },
        (res) => {
          out.push('response');
          res.resume().on('end', () => req.end(() => out.push('endcb')));
        },
      );
      req.on('error', (e) => out.push(`error ${e.code}`));
      req.on('close', () =>
        setTimeout(() => {
          console.log(`${name}: ${out.join(', ')}`);
          agent.destroy();
          srv.closeAllConnections();
          srv.close(done);
        }, 20),
      );
      req.write('a');
    });
  });
(async () => {
  await row('tick', (w) => process.nextTick(w));
  await row('job', (w) => queueMicrotask(w));
  await row('tick from a job', (w) => queueMicrotask(() => process.nextTick(w)));
  await row('tick after an await', async (w) => {
    await null;
    process.nextTick(w);
  });
  await row('job, tick, job', (w) =>
    queueMicrotask(() => process.nextTick(() => queueMicrotask(w))),
  );
})();
