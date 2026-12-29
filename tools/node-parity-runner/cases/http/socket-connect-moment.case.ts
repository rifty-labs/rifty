/**
 * When a program's `connect` on `net.Socket.prototype` has a socket, and what a tracer sees of it: the
 * handle taken a tick later, after a `lookup`, answering with an error; `connect` replaced between two
 * hops of a `fetch`; the events of every request; what is refused or destroyed before the connection.
 */
import type { ParityCase } from '../../src/types.ts';

const program = `
    const http = require('node:http');
    const net = require('node:net');
    const tls = require('node:tls');
    const proto = net.Socket.prototype;
    const own = proto.connect;
    const host = '127.0.0.1';
    const settle = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    const failing = (code) => Object.assign(new Error(code), { code });
    let hits = 0;
    let onHit;
    const server = http.createServer((req, res) => {
      hits++;
      if (onHit?.(req, res)) return;
      res.setHeader('connection', 'close');
      res.end([req.method, req.url, req.headers.upgrade].join(' '));
    });
    server.on('upgrade', (req, socket) => socket.end('HTTP/1.1 101 Mine\\r\\nConnection: Upgrade\\r\\nUpgrade: websocket\\r\\n\\r\\n'));

    (async () => {
      await new Promise((resolve) => server.listen(0, host, resolve));
      const { port } = server.address();
      const url = 'http://' + host + ':' + port;
      const closed = await new Promise((resolve) => {
        const other = net.createServer().listen(0, host, () => {
          const { port } = other.address();
          other.close(() => resolve(port));
        });
      });
      const ask = (options, go = (req) => req.end()) => new Promise((resolve) => {
        const req = http.request({ host, port, agent: false, ...options }, async (res) => {
          let text = '';
          for await (const chunk of res) text += chunk;
          resolve(res.statusCode + ' ' + text);
        });
        req.on('error', (error) => resolve(error.code));
        req.on('upgrade', (res, socket) => { socket.destroy(); resolve('upgrade ' + res.statusCode); });
        go(req);
      });
      const byFetch = (path = '/', init) => fetch(url + path, init).then((res) => res.text()).catch((error) => error.cause?.code ?? error.name);
      const line = async (name, run) => {
        const before = hits;
        console.log(name + ':', await run(), 'asked the server:', hits - before);
      };
      const blocks = (socket) => {
        if (!socket._handle) return;
        socket._handle.connect = socket._handle.connect6 = () => { socket.destroy(failing('BLOCKED')); return 0; };
      };

      proto.connect = function (...args) { process.nextTick(blocks, this); return own.apply(this, args); };
      await line('taken a tick later', () => ask());
      await line('taken a tick later, fetch', () => byFetch());
      proto.connect = function (...args) { this.once('lookup', () => blocks(this)); return own.apply(this, args); };
      await line('taken at lookup', () => ask({ host: 'localhost' }));
      const lookup = (name, options, done) => {
        console.log('lookup', name, options);
        setTimeout(() => (options.all ? done(null, [{ address: host, family: 4 }]) : done(null, host, 4)), 2);
      };
      await line('taken at a lookup of its own', () => ask({ host: 'own.test', lookup }));
      proto.connect = own;
      proto.connect = function (...args) { return own.apply(this, args); };
      for (const options of [{}, { family: 4 }, { autoSelectFamily: false }]) await line('traced lookup', () => ask({ host: 'localhost', lookup, ...options }));

      proto.connect = function (...args) {
        const socket = own.apply(this, args);
        socket._handle.connect = () => -111;
        return socket;
      };
      await line('handle fails', () => ask());
      await line('handle fails, fetch', () => byFetch());
      const failed = net.connect(port, host);
      failed.on('error', (error) => console.log(error.code, error.errno, error.syscall, error.address, error.message.replace(port, 'PORT')));
      await new Promise((resolve) => failed.on('close', resolve));
      console.log(failed.connecting, failed.destroyed);

      proto.connect = function () { return this.destroy(failing('NO')); };
      await line('closed at once', () => ask());
      await line('closed at once, fetch', () => byFetch());

      proto.connect = own;
      onHit = (req, res) => {
        if (req.url !== '/away') return false;
        proto.connect = function (...args) { const socket = own.apply(this, args); blocks(this); return socket; };
        res.writeHead(302, { location: '/there', connection: 'close' });
        return !!res.end();
      };
      await line('replaced between hops', () => byFetch('/away'));

      let log = [];
      let traced;
      proto.connect = function (...args) {
        traced = this;
        log.push('call');
        for (const event of ['lookup', 'connectionAttempt', 'connect', 'ready', 'end', 'timeout']) this.on(event, () => log.push(event));
        this.on('error', (error) => log.push(error.code));
        this.on('close', (failed) => log.push('close ' + failed));
        return own.apply(this, args);
      };
      const trace = async (name, run) => {
        log = [];
        const answer = await run();
        while (!log.some((event) => String(event).startsWith('close'))) await settle(5);
        const end = log.indexOf('ready') + 1;
        console.log(name + ':', answer, '|', (name === 'fetch' ? log.slice(0, end) : log).join());
      };
      await trace('get', () => ask());
      await trace('the same socket', () => ask({}, (req) => req.on('socket', (socket) => log.push(socket === traced)).end()));
      // By family: a machine whose hosts file has ::1 too tells of two addresses.
      await trace('localhost', () => ask({ host: 'localhost', family: 4 }));
      await trace('post', () => ask({ method: 'POST' }, (req) => req.end('body')));
      await trace('refused', () => ask({ port: closed }));
      await trace('refused, raw', () => new Promise((resolve) => net.connect(closed, host).on('error', (error) => resolve(error.code))));
      await trace('refused, fetch', () => fetch('http://' + host + ':' + closed).catch((error) => error.cause.code));
      // Undici closes its connection with an error of its own; the exchange of rifty's \`fetch\` is another one.
      await trace('fetch', () => byFetch());
      await trace('destroyed', () => ask({}, (req) => req.destroy()));
      await trace('destroyed on socket', () => ask({}, (req) => req.on('socket', () => req.destroy()).end()));
      await trace('aborted', () => {
        const over = new AbortController();
        return ask({ signal: over.signal }, () => over.abort());
      });
      await trace('own socket', () => ask({ createConnection: () => net.connect(port, host) }));
      for (const headers of [{ Connection: 'upgrade' }, { Upgrade: 'x' }, { Upgrade: 'websocket', Connection: 'close' }])
        await trace(JSON.stringify(headers), () => ask({ headers, createConnection: () => net.connect(port, host) }));
      for (const error of [undefined, failing('MINE')]) {
        const socket = net.connect(port, host);
        socket.setTimeout(5);
        await trace('raw, destroyed', () => new Promise((resolve) => {
          socket.on('close', () => resolve([socket.connecting, socket.readyState]));
          socket.destroy(error);
        }));
      }
      for (const options of [{ port: -1 }, { port: 'x' }, {}, { port, host: 5 }, { port, localAddress: 'x' }, { port, autoSelectFamily: 1 }])
        for (const connect of [net.connect, tls.connect])
          try {
            connect({ host, ...options }).on('error', (error) => console.log('later', error.code)).destroy();
          } catch (error) {
            console.log('at once', error.code);
          }
      console.log({ secureConnecting: false } instanceof tls.TLSSocket, new net.Socket() instanceof tls.TLSSocket);

      proto.connect = function (...args) {
        this.on('lookup', (error, address, family, name) => console.log('lookup', error, address, family, name));
        return own.apply(this, args);
      };
      await new Promise((resolve) => {
        const several = (name, options, done) => setTimeout(done, 2, null, [{ address: host, family: 4 }]);
        net.connect({ host: 'own.test', port, lookup: several }, function () { this.destroy(); }).on('close', resolve);
      });
      const secure = (options, wrap) => new Promise((resolve) => {
        proto.connect = function (...args) {
          const socket = own.apply(this, args);
          const handle = this._handle;
          handle.connect = handle.connect6 = (req) => { setImmediate(() => req.oncomplete(0, handle, req, true, true)); return 0; };
          handle.start = () => setImmediate(() => handle.onhandshakedone());
          handle.verifyError = () => undefined;
          handle.readStart = () => 0;
          handle.setTypeOfService &&= undefined;
          return socket;
        };
        const log = [];
        const socket = tls.connect({ host, port: 443, ...options });
        const members = () => [socket.servername, socket.alpnProtocol, socket.authorized, socket.authorizationError, socket.encrypted];
        log.push(members());
        if (wrap) socket.on('connect', () => socket.destroy());
        socket.on('secureConnect', () => {
          log.push('secure', members());
          for (const name of ['getCertificate', 'getEphemeralKeyInfo', 'getFinished', 'getPeerCertificate', 'getPeerX509Certificate', 'getProtocol', 'getSharedSigalgs', 'getTLSTicket', 'isSessionReused'])
            log.push(name, socket[name]());
          socket.destroy();
          log.push(socket.getProtocol(), socket.getPeerCertificate());
        });
        socket.on('error', (error) => log.push(error.message));
        socket.on('close', () => { console.log('tls', log); resolve(); });
      });
      await secure({ servername: 'a.example', rejectUnauthorized: false, checkServerIdentity: (name, cert) => { console.log('asked of', name, cert); return failing('NOT MINE'); } });
      await secure({ checkServerIdentity: (name) => failing('NOT ' + name) });
      await secure({ checkServerIdentity: () => undefined });
      await secure({ checkServerIdentity: () => undefined }, true);
      process.exit();
    })().catch((error) => console.log(error.stack));
`;

/** Of a realm of its own: `fetch` is rifty's there. */
const c: ParityCase = {
  kind: 'child-worker',
  expectedPhysicalWorkers: 1,
  setup: { files: { 'program.cjs': program } },
  code: `
    const { fork } = require('node:child_process');
    const child = fork('program.cjs', { stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
    let out = '';
    for (const stream of [child.stdout, child.stderr]) stream.on('data', (data) => (out += data));
    child.on('close', (code) => console.log(out + 'exit ' + code));
  `,
};
export default c;
