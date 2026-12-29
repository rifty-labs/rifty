/**
 * A program puts its own `connect` on `net.Socket.prototype` and answers from the socket's `_handle`, as
 * request mocks do: requests, `fetch` and raw sockets it takes, lets through, refuses; one that only
 * counts the calls (a tracer); `connect` put back.
 */
import type { ParityCase } from '../../src/types.ts';

const program = `
    const http = require('node:http');
    const net = require('node:net');
    const { AsyncLocalStorage } = require('node:async_hooks');
    const asked = new AsyncLocalStorage();
    const own = net.Socket.prototype.connect;
    let hits = 0;
    let port;
    const plain = (text) => String(text).replaceAll(port, 'PORT');
    const settle = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

    /** \`wrap\`: when it takes the handle; \`answer\`: a reply, an error, or undefined to let through. */
    const intercept = (log, wrap, answer) => {
      net.Socket.prototype.connect = function (...args) {
        const socket = this;
        const take = () => {
          const handle = socket._handle;
          const { connect } = handle;
          handle.connect = handle.connect6 = (req, address, to) => {
            log.push('handle ' + [address, plain(to), socket.connecting, socket.pending, asked.getStore()]);
            const reply = answer(address);
            if (reply === undefined) return connect.call(handle, req, address, to);
            if (reply instanceof Error) return void process.nextTick(() => socket.destroy(reply));
            // The handle has no connection: Node would hear EBADF and ENOTCONN from it.
            handle.setTypeOfService &&= undefined;
            handle.readStart = handle.readStop = () => 0;
            let text = '';
            socket._writeGeneric = (writev, data, encoding, done) => {
              const parts = writev && Array.isArray(data) ? data : [{ chunk: data, encoding }];
              for (const { chunk, encoding } of parts) text += Buffer.from(chunk, encoding).toString('latin1');
              if (text.includes('\\r\\n\\r\\n')) setImmediate(() => socket.push(reply(plain(text))));
              done();
            };
            socket._final = (done) => { done(); socket.push(null); };
            setImmediate(() => req.oncomplete(0, handle, req, true, true));
            return 0;
          };
        };
        if (wrap === 'attempt') socket.prependOnceListener('connectionAttempt', take);
        const result = own.apply(this, args);
        if (wrap === 'after') take();
        return result;
      };
    };
    const reply = (text) => {
      const body = text.split('\\r\\n')[0] + ' | ' + text.split('\\r\\n\\r\\n')[1] + ' | ' + asked.getStore();
      return 'HTTP/1.1 201 Mine\\r\\nConnection: close\\r\\nContent-Type: text/plain\\r\\nContent-Length: ' + body.length + '\\r\\n\\r\\n' + body;
    };
    const ask = (options, body) => new Promise((resolve) => {
      const log = [];
      const agent = options.createConnection ? undefined : false;
      const req = http.request({ path: '/p', agent, ...options }, async (res) => {
        let text = '';
        for await (const chunk of res) text += chunk;
        resolve([res.statusCode, plain(text), ...log].join(' '));
      });
      req.on('socket', (socket) => {
        socket.on('connect', () => log.push('connect'));
        socket.on('connectionAttempt', (address, to, family) => log.push('attempt ' + address + ' ' + family));
      });
      req.on('error', (error) => resolve([error.name, error.code, plain(error.message), ...log].join(' ')));
      req.end(body);
    });
    const byFetch = async (url, init) => {
      try {
        const res = await fetch(url, init);
        return [res.status, res.statusText, res.headers.get('content-type'), plain(await res.text()), res.redirected].join(' ');
      } catch (error) {
        return [error.name, error.message, error.cause?.code, plain(error.cause?.message)].join(' ');
      }
    };
    const raw = () => new Promise((resolve) => {
      const log = [];
      const socket = net.connect(port, '127.0.0.1');
      const state = () => [socket.connecting, socket.pending, socket.readyState].join();
      log.push(state());
      socket.on('connect', () => {
        log.push('connect ' + state());
        log.push(plain([socket.remoteAddress, socket.remotePort, socket.localAddress, typeof socket.localPort]));
        socket.write('GET /raw HTTP/1.1\\r\\nHost: a\\r\\n\\r\\n');
      });
      let got = '';
      socket.on('data', (data) => { got += data; if (got.includes('/raw')) socket.end(); });
      socket.on('error', (error) => log.push(error.code + ' ' + error.message));
      socket.on('close', (failed) => resolve(log.concat(got.split('\\r\\n')[0], 'close ' + failed).join('; ')));
    });
    const later = (host, options, done) => setTimeout(() => (options.all ? done(null, [{ address: '127.0.0.1', family: 4 }]) : done(null, '127.0.0.1', 4)), 2);
    const nowhere = (host, options, done) => setTimeout(done, 2, Object.assign(new Error('nowhere'), { code: 'ENOTFOUND' }));

    const all = async (log, names) => {
      const lines = {
        ip: () => ask({ host: '127.0.0.1', port }),
        'ip, POST': () => ask({ host: '127.0.0.1', port, method: 'POST' }, 'body'),
        'own lookup': () => ask({ host: 'own.test', port, lookup: later }),
        'lookup fails': () => ask({ host: 'own.test', port, lookup: nowhere }),
        context: () => asked.run('mine', () => ask({ host: '127.0.0.1', port })),
        'net.connect': () => ask({ createConnection: () => net.connect(port, '127.0.0.1') }),
        fetch: () => byFetch('http://127.0.0.1:' + port + '/f'),
        'fetch POST': () => byFetch('http://127.0.0.1:' + port + '/f', { method: 'POST', body: 'body' }),
        'fetch, redirected': () => byFetch('http://127.0.0.1:' + port + '/away'),
        'fetch, context': () => asked.run('mine', () => byFetch('http://127.0.0.1:' + port + '/f')),
        raw,
      };
      for (const name of names ?? Object.keys(lines)) {
        const before = hits;
        console.log('  ' + name + ':', await lines[name](), 'asked the server:', hits - before, '|', log.splice(0).join('; '));
      }
    };

    (async () => {
      const server = http.createServer(async (req, res) => {
        hits++;
        let body = '';
        for await (const chunk of req) body += chunk;
        res.setHeader('connection', 'close');
        if (req.url === '/away') res.writeHead(302, { location: '/there' });
        res.end([req.method, req.url, body].join(' '));
      });
      await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
      ({ port } = server.address());
      const wide = ['ip', 'ip, POST', 'context', 'net.connect', 'fetch', 'fetch POST', 'fetch, redirected', 'raw'];
      for (const wrap of ['attempt', 'after']) {
        const log = [];
        console.log('answers,', wrap);
        intercept(log, wrap, () => reply);
        await all(log);
        console.log('lets through,', wrap);
        intercept(log, wrap, () => undefined);
        await all(log);
        console.log('refuses,', wrap);
        intercept(log, wrap, () => Object.assign(new Error('not from here'), { code: 'ENETUNREACH' }));
        await all(log);
      }
      console.log('counts');
      const log = [];
      net.Socket.prototype.connect = function (...args) {
        log.push('connect');
        return own.apply(this, args);
      };
      await all(log, wide);
      console.log('put back');
      net.Socket.prototype.connect = own;
      await all(log, wide);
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
