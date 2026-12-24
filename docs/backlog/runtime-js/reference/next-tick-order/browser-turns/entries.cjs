// A callback the event loop enters: its tick runs before its promise job, whatever delivered it.
const log = {};
const pair = (name) => () => {
  if (log[name]) return;
  const o = [];
  log[name] = o;
  Promise.resolve().then(() => o.push('p'));
  process.nextTick(() => o.push('t'));
};
const path = require('node:path');
const steps = {
  timer: (d) => setTimeout(d(), 1),
  immediate: (d) => setImmediate(d()),
  'fs.readFile': (d) => require('node:fs').readFile(__filename, d()),
  'fs.promises': null,
  randomBytes: (d) => require('node:crypto').randomBytes(8, d()),
  pbkdf2: (d) => require('node:crypto').pbkdf2('a', 'b', 1, 8, 'sha256', d()),
  gzip: (d) => require('node:zlib').gzip('x', d()),
  lookup: (d) => require('node:dns').lookup('localhost', d()),
  http: (d, _n) => {
    const http = require('node:http');
    const s = http
      .createServer((_q, r) => {
        pair('http.request')();
        r.end('x');
      })
      .listen(4611, () => {
        pair('http.listening')();
        http.get('http://localhost:4611', (r) => {
          pair('http.response')();
          r.on('data', pair('http.data')).on('end', () => {
            pair('http.end')();
            s.close(d());
          });
        });
      });
  },
  port: (d) => {
    const { port1, port2 } = new (require('node:worker_threads').MessageChannel)();
    port1.onmessage = () => {
      pair('port.message')();
      port1.close();
      setTimeout(d(), 5);
    };
    port2.postMessage(1);
  },
};
if (process.argv[2] !== 'nochild')
  Object.assign(steps, {
    child: (d) => {
      const c = require('node:child_process').spawn(process.execPath, ['-e', 'console.log(1)']);
      c.on('spawn', pair('child.spawn'));
      c.stdout.on('data', pair('child.stdout'));
      c.on('exit', pair('child.exit'));
      c.on('close', d());
    },
    exec: (d) => require('node:child_process').exec('echo 1', d()),
    fork: (d) => {
      const c = require('node:child_process').fork(path.join(__dirname, 'forked.cjs'), []);
      c.on('message', (m) => {
        log['fork.child'] = m;
        pair('fork.message')();
        c.disconnect();
      });
      c.send('go');
      c.on('exit', d());
    },
    worker: (d) => {
      const w = new (require('node:worker_threads').Worker)(path.join(__dirname, 'threaded.cjs'));
      w.on('online', pair('worker.online'));
      w.on('message', (m) => {
        log['worker.thread'] = m;
        pair('worker.message')();
      });
      w.postMessage('go');
      w.on('exit', d());
    },
  });
(async () => {
  for (const [name, f] of Object.entries(steps))
    if (f)
      await new Promise((next) => {
        const to = setTimeout(() => {
          log[name] = log[name] ?? ['none'];
          next();
        }, 8000);
        try {
          f(() => () => {
            pair(name)();
            setTimeout(() => {
              clearTimeout(to);
              next();
            }, 5);
          });
        } catch (e) {
          log[name] = [e.message];
          clearTimeout(to);
          next();
        }
      });
  for (const [k, v] of Object.entries(log)) console.log(`${k}=${v.join(',')}`);
  process.exit(0);
})();
