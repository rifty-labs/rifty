// One line per row: the order of request/response/socket events around a late call.
// argv[2]: optional row-key substring filter. Rows run one after another in this process; a missing
// 'error' listener shows as `uncaught <code>` (process 'uncaughtException'); argv[3] 'raw': none, the process dies.
const http = require('node:http');
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const busy = (ms) => {
  for (const until = performance.now() + ms; performance.now() < until; );
};
const filter = process.argv[2] || '';
let current = null;
if (process.argv[3] !== 'raw')
  process
    .removeAllListeners('uncaughtException')
    .on('uncaughtException', (e) => current?.push(`uncaught ${e.code || e.message}`));

const servers = {
  sync: (f) => f(),
  nextTick: (f) => process.nextTick(f),
  setImmediate: (f) => setImmediate(f),
  setTimeout0: (f) => setTimeout(f, 0),
  setTimeout5: (f) => setTimeout(f, 5),
};
const code = (e) => (e ? e.code || e.message : 'ok');
const actions = {
  'end()': (req, log) => req.end(() => log.push('endcb')),
  'end(z)': (req, log) => req.end('z', (e) => log.push(`endcb ${code(e)}`)),
  'write(z)': (req, log) => req.write('z', (e) => log.push(`writecb ${code(e)}`)),
  'destroy()': (req) => req.destroy(),
};
const froms = {
  timer0: (f) => setTimeout(f, 0),
  setImmediate: (f) => setImmediate(f),
  nextTick: (f) => process.nextTick(f),
  microtask: (f) => queueMicrotask(f),
};

async function row(server, ended, conn, action, from, keep, listener) {
  const log = [];
  current = log;
  const close = conn === 'close';
  const reply = (res) => res.writeHead(413, close ? { Connection: 'close' } : {}).end('no');
  const srv = http.createServer((_req, res) => servers[server](() => reply(res)));
  await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
  const agent = close ? false : new http.Agent({ keepAlive: true });
  const req = http.request(
    { port: srv.address().port, host: '127.0.0.1', agent, method: 'PUT' },
    (res) => {
      res.on('close', () => log.push('res close'));
      res.resume().on('end', () => {
        log.push('res end');
        if (ended) req.end();
        froms[from](() => {
          log.push('A');
          actions[action](req, log);
        });
        if (keep) busy(20);
      });
    },
  );
  if (listener) req.on('error', (e) => log.push(`error ${code(e)}`));
  req.on('finish', () => log.push('req finish')).on('close', () => log.push('req close'));
  req.on('socket', (s) => s.on('close', () => log.push('sock close')));
  req.write('a');
  for (let left = 400; left && !(log.includes('A') && log.includes('req close')); left--)
    await wait(5);
  await wait(30);
  current = null;
  if (agent) agent.destroy();
  srv.closeAllConnections();
  srv.close();
  return log.join(', ');
}

(async () => {
  for (const conn of ['close', 'keep-alive'])
    for (const server of Object.keys(servers))
      for (const ended of [true, false])
        for (const action of Object.keys(actions))
          for (const from of Object.keys(froms))
            for (const keep of [true, false])
              for (const listener of [true, false]) {
                const key = [
                  conn,
                  server,
                  ended ? 'ended' : 'open',
                  action,
                  from,
                  keep ? 'busy' : 'idle',
                  listener ? 'listener' : 'nolistener',
                ].join('|');
                if (!key.includes(filter)) continue;
                console.log(
                  `${key}: ${await row(server, ended, conn, action, from, keep, listener)}`,
                );
              }
})();
