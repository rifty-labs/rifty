// the AsyncLocalStorage store each completion runs in. write() in W, end() in E.
const http = require('node:http');
const { AsyncLocalStorage } = require('node:async_hooks');
const S = new AsyncLocalStorage();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const gaps = {
  same: (f) => f(),
  job: (f) => queueMicrotask(f),
  'job x3': (f) => queueMicrotask(() => queueMicrotask(() => queueMicrotask(f))),
  tick: (f) => process.nextTick(f),
  'tick x2': (f) => process.nextTick(() => process.nextTick(f)),
  'tick x4': (f) =>
    process.nextTick(() => process.nextTick(() => process.nextTick(() => process.nextTick(f)))),
  promise: (f) => Promise.resolve().then(f),
  imm: (f) => setImmediate(f),
  timer: (f) => setTimeout(f, 1),
};
(async () => {
  for (const phase of ['sync', 'connected', 'inend'])
    for (const ka of [false, true])
      for (const writes of [1, 2])
        for (const [gap, go] of Object.entries(gaps)) {
          const order = [];
          const out = {};
          const srv = http.createServer((q, s) => {
            if (phase === 'inend') {
              q.resume();
              s.writeHead(413).end('no');
            } else q.resume().on('end', () => s.end('ok'));
          });
          await new Promise((r) => srv.listen(0, '127.0.0.1', r));
          const agent = ka && new http.Agent({ keepAlive: true });
          const note = (k) => {
            order.push(k);
            out[k] = S.getStore() ?? '-';
          };
          const req = S.run('R', () =>
            http.request({ port: srv.address().port, host: '127.0.0.1', agent, method: 'POST' }),
          );
          const act = () => {
            S.run('W', () => req.write('a', () => note('cba')));
            if (writes === 2) S.run('V', () => req.write('b', () => note('cbb')));
            go(() => S.run('E', () => req.end(() => note('endcb'))));
          };
          const closed = new Promise((r) => req.on('close', r));
          req.on('error', (e) => order.push(`error ${e.code}`)).on('finish', () => note('finish'));
          req.on('response', (res) => res.resume().on('end', () => phase === 'inend' && act()));
          if (phase === 'sync') act();
          else {
            req.write('0');
            if (phase === 'connected') setTimeout(act, 15);
          }
          await Promise.race([closed, sleep(400)]);
          await sleep(5);
          console.log(
            `${[phase, ka ? 'ka' : 'none', `${writes}w`, gap].join(' ; ')}: stores ${['cba', 'cbb', 'finish', 'endcb'].map((k) => `${k}=${out[k] ?? ''}`).join(' ')} | order ${order.join(',')}`,
          );
          if (agent) agent.destroy();
          srv.closeAllConnections();
          srv.close();
        }
})();
