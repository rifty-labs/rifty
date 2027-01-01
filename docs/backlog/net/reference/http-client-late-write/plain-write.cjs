// What a program sees of a plain write()'s completion on a connected socket: its place among ticks of ticks.
const http = require('node:http');
const srv = http.createServer((q, s) => q.resume().on('end', () => s.end('ok')));
srv.listen(0, '127.0.0.1', () => {
  const out = [];
  const p = (x) => () => out.push(x);
  const req = http.request(
    { port: srv.address().port, host: '127.0.0.1', agent: false, method: 'POST' },
    (r) => r.resume(),
  );
  req.on('close', () => {
    console.log(`plain write: ${out.join(', ')}`);
    srv.close();
  });
  req.write('0');
  setTimeout(() => {
    req.write('a', p('cb'));
    process.nextTick(() => {
      out.push('tick 1');
      process.nextTick(() => {
        out.push('tick 2');
        process.nextTick(p('tick 3'));
      });
    });
    queueMicrotask(p('job'));
    setTimeout(() => req.end(), 20);
  }, 20);
});
