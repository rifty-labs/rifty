import type { ParityCase } from '../../src/types.ts';

// A test's fake clock (sinon, jest) puts timers that never fire over the program's. Node's own
// `http` and `net` keep the ones they have.
export default {
  kind: 'http',
  patchesSharedRealm: true,
  drainCapMs: 5_000,
  code: `
    const http = require('node:http');
    const net = require('node:net');
    const timers = require('node:timers');
    const names = ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'setImmediate', 'clearImmediate'];
    const real = Object.fromEntries(names.map(name => [name, globalThis[name]]));
    const clock = where => names.forEach(name => {
      const fake = () => ({ ref() { return this; }, unref() { return this; }, hasRef: () => true });
      where[name] = fake;
    });
    const restore = () => names.forEach(name => { globalThis[name] = timers[name] = real[name]; });
    const server = http.createServer((req, res) => {
      if (req.url === '/silent') return;
      let body = '';
      req.on('data', chunk => { body += chunk; });
      req.on('end', () => res.end(req.method + ' ' + req.url + ' ' + body));
    });
    let port;
    const ask = (options, body) => new Promise(done => {
      const late = real.setTimeout(() => done('nothing came'), 100);
      const end = text => { real.clearTimeout(late); done(text); };
      const req = http.request({ port, ...options }, res => {
        let text = '';
        res.on('data', chunk => { text += chunk; });
        res.on('end', () => end(res.statusCode + ' ' + text));
      });
      req.on('timeout', () => { req.destroy(); end('timeout'); });
      req.on('error', error => end(error.code));
      req.end(body);
    });
    const raw = () => new Promise(done => {
      const late = real.setTimeout(() => done('nothing came'), 100);
      const socket = net.connect(port, () => socket.end('GET /raw HTTP/1.1\\r\\nHost: a\\r\\nConnection: close\\r\\n\\r\\n'));
      let text = '';
      socket.on('data', chunk => { text += chunk; });
      socket.on('close', () => { real.clearTimeout(late); done(text.split('\\r\\n')[0]); });
    });
    async function round(name) {
      const agent = new http.Agent({ keepAlive: true });
      console.log(name, 'get', await ask({ path: '/a', agent: false }));
      console.log(name, 'post', await ask({ path: '/b', method: 'POST', agent: false }, 'body'));
      console.log(name, 'kept', await ask({ path: '/c', agent }));
      console.log(name, 'kept again', await ask({ path: '/d', agent }));
      console.log(name, 'timeout', await ask({ path: '/silent', agent: false, timeout: 20 }));
      console.log(name, 'net', await raw());
      agent.destroy();
    }
    (async () => {
      await new Promise(up => server.listen(0, '127.0.0.1', up));
      port = server.address().port;
      try {
        await round('real');
        clock(globalThis);
        await round('globals replaced');
        clock(timers);
        await round('node:timers replaced');
        const gone = new Promise(done => { server.close(() => done('closed')); real.setTimeout(done, 100, 'still open'); });
        server.closeAllConnections();
        console.log(await gone);
      } finally {
        restore();
      }
    })();
  `,
} satisfies ParityCase;
