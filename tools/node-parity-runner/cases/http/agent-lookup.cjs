const http = require('node:http');
const https = require('node:https');
const net = require('node:net');
const dns = require('node:dns');
const npm = require('@npmcli/agent');
const { Agent } = require('agent-base');
class Direct extends Agent {
  connect(req, opts) {
    return net.connect({ ...opts });
  }
}
const rows = {};
const uncaught = [];
process.on('uncaughtException', (e) => uncaught.push(e.code || e.feature || e.message));
const deadline = setTimeout(
  () => console.log(JSON.stringify({ rows, uncaught, hung: true })),
  10000,
);
async function row(owner, op, action) {
  const id = [owner, op, action].join('/');
  const log = [];
  rows[id] = log;
  const ac = new AbortController();
  let pending = false;
  const lookup = (host, options, cb) => {
    pending = true;
    if (action === 'abort-pending') ac.abort();
    const answer = (...args) => {
      pending = false;
      cb(...args);
    };
    const finish = () => {
      if (op.startsWith('delegate')) return dns.lookup(host, options, answer);
      if (op === 'address') return answer(null, [{ address: '127.0.0.1', family: 4 }]);
      answer(Error('no dns'));
    };
    if (op.endsWith('sync')) finish();
    else setTimeout(finish, 60);
  };
  const connect = (o) => net.connect(o);
  const opts = { signal: ac.signal, lookup };
  if (owner === 'npm') opts.agent = new npm.Agent({ keepAlive: true, dns: { lookup } });
  if (owner === 'base') opts.agent = new Direct();
  if (owner === 'http') {
    opts.agent = new http.Agent({ keepAlive: true });
    opts.agent.createConnection = connect;
  }
  if (owner === 'factory') opts.createConnection = connect;
  const closed = new Promise((resolve) => {
    const q = http.get(base, opts, (r) => {
      log.push(r.statusCode);
      r.resume();
    });
    q.on('socket', () => log.push('socket'));
    q.on('error', (e) => log.push(e.feature || e.code || e.message));
    q.on('close', () => {
      log.push('close');
      resolve();
    });
    if (action === 'abort-now') ac.abort();
    if (action === 'destroy') q.destroy();
    if (action === 'timeout')
      q.setTimeout(15, () => {
        if (pending) log.push('timeout during lookup');
      });
  });
  await closed;
  opts.agent?.destroy();
}
(async () => {
  for (const name of ['late', 'early']) {
    const log = [];
    rows[name] = log;
    const ac = new AbortController();
    const agent =
      name === 'late'
        ? new npm.Agent({
            keepAlive: true,
            dns: {
              lookup(h, o, cb) {
                setTimeout(() => cb(Error('dns failed')), 15);
              },
            },
          })
        : new Direct();
    await new Promise((resolve) => {
      const req =
        name === 'late'
          ? https.get('https://registry.invalid/', { agent, signal: ac.signal })
          : http.get('http://registry.invalid/', {
              agent,
              lookup(h, o, cb) {
                cb(Error('no dns'));
              },
            });
      req.on('socket', () => log.push('socket'));
      req.on('error', (e) => log.push(e.code || e.message));
      req.on('close', () => {
        log.push('close');
        resolve();
      });
      ac.abort();
    });
    agent.destroy();
  }
  const jobs = [];
  for (const owner of ['npm', 'base', 'http', 'factory']) {
    for (const op of ['fail-sync', 'fail-late', 'address', 'delegate-sync', 'delegate-late']) {
      for (const action of ['nothing', 'abort-now', 'abort-pending', 'destroy', 'timeout'])
        jobs.push(row(owner, op, action));
    }
  }
  await Promise.all(jobs);
  clearTimeout(deadline);
  console.log(JSON.stringify({ rows, uncaught }));
})();
