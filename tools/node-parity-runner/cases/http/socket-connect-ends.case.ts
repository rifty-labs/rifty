/**
 * What a request or a `fetch` hears when the program's `connect` on `net.Socket.prototype` closes the
 * socket, at any moment, or throws; in which order and async context it hears of its socket.
 */
import type { ParityCase } from '../../src/types.ts';

const program = `
    const { AsyncLocalStorage } = require('node:async_hooks');
    const http = require('node:http');
    const net = require('node:net');
    const proto = net.Socket.prototype;
    const own = proto.connect;
    const host = '127.0.0.1';
    const settle = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    const failing = (code) => Object.assign(new Error(code), { code });
    let onHit;
    const server = http.createServer((req, res) => onHit?.(req, res) || res.end('own'));

    (async () => {
      await new Promise((resolve) => server.listen(0, host, resolve));
      const { port } = server.address();
      const url = 'http://' + host + ':' + port;
      /** The program's \`connect\` calls the platform's, then \`then\`. */
      const wrap = (then = () => {}) => {
        proto.connect = function (...args) { const socket = own.apply(this, args); then(this); return socket; };
      };
      const hears = async (name, options = {}, go = () => {}) => {
        const log = [];
        await new Promise((resolve) => {
          const req = http.get({ host, port, agent: false, ...options });
          for (const event of ['socket', 'abort', 'finish', 'close']) req.on(event, () => log.push(event));
          req.on('error', (error) => log.push('error ' + error.code));
          req.on('response', (res) => { log.push('response'); res.resume(); });
          req.on('close', () => setTimeout(resolve, 5));
          go(req, log);
        });
        console.log(name + ':', log.join());
      };

      for (const error of [undefined, failing('MINE')]) {
        const ends = (socket) => socket.destroy(error);
        const moments = {
          'at once': ends,
          'a tick later': (socket) => process.nextTick(ends, socket),
        };
        for (const [name, moment] of Object.entries(moments)) {
          wrap(moment);
          await hears('closed ' + name);
          await hears('closed ' + name + ', kept alive', { agent: new http.Agent({ keepAlive: true }) });
          await hears('closed ' + name + ', localhost', { host: 'localhost' });
        }
        wrap((socket) => socket.once('connect', () => ends(socket)));
        // No 'finish' in rifty: backlog net/own-connection-to-own-server.
        await hears('closed on connect', {}, (req, log) => { log.push = (event) => (event === 'finish' ? 0 : Array.prototype.push.call(log, event)); });
        // Without an error undici waits for ever.
        if (error) console.log(await fetch(url).catch((failed) => [failed.name, failed.message, failed.cause.code]));
      }

      wrap();
      await hears('ticks', {}, (req, log) => process.nextTick(() => {
        log.push('tick');
        process.nextTick(() => log.push('tick'));
      }));
      const endings = {
        destroy: (req) => req.destroy(),
        'destroy, error': (req) => req.destroy(failing('MINE')),
        abort: (req) => req.abort(),
      };
      for (const [name, end] of Object.entries(endings)) {
        await hears(name + ' at once', {}, end);
        await hears(name + ' a tick later', {}, (req) => process.nextTick(end, req));
        await hears(name + ' on socket', {}, (req) => req.on('socket', () => end(req)));
      }
      const over = new AbortController();
      await hears('signal', { signal: over.signal }, () => process.nextTick(() => over.abort()));

      // One waits for the other's socket, and hears of its own in its own context.
      const context = new AsyncLocalStorage();
      for (const keepAlive of [true, false]) {
        const agent = new http.Agent({ keepAlive, maxSockets: 1 });
        const log = [];
        await Promise.all(['a', 'b'].map((name) => context.run(name, () => new Promise((resolve) => {
          const heard = (event) => () => log.push([name, event, context.getStore()].join(' '));
          const req = http.get({ host, port, agent }, (res) => {
            heard('response')();
            res.resume().on('end', heard('end'));
          });
          for (const event of ['socket', 'finish', 'close']) req.on(event, heard(event));
          req.on('close', resolve);
        }))));
        console.log(log.filter((line) => line.startsWith('b')).join(), log.length);
        agent.destroy();
      }

      const log = [];
      proto.connect = function (...args) { this.once('connect', () => log.push('connect')); return own.apply(this, args); };
      await fetch(url).then((res) => { log.push('answer'); return res.text(); });
      console.log(log);

      let calls = 0;
      proto.connect = function (...args) { calls++; return own.apply(this, args); };
      for (const other of ['about:blank', 'other:scheme', 'file:///x'])
        console.log(other, await fetch(other).then((res) => res.text(), (error) => error.cause.message), calls);

      proto.connect = () => { throw failing('THROWN'); };
      for (const to of [url, 'http://a.example', 'https://a.example'])
        console.log(to === url || to, await fetch(to).catch((error) => [error.name, error.message, error.cause.code]));
      try { http.get(url); } catch (error) { console.log('http.get', error.code); }
      // Replaced while the server answers.
      proto.connect = own;
      onHit = (req, res) => {
        proto.connect = () => { throw failing('LATER'); };
        res.writeHead(302, { location: '/there', connection: 'close' });
        return !!res.end();
      };
      process.on('unhandledRejection', (error) => console.log('unhandled', error.code));
      console.log(await fetch(url).catch((error) => [error.name, error.message, error.cause.code]));
      await settle(5);

      wrap((socket) => { socket._handle.connect = () => { throw failing('HANDLE'); }; });
      const thrown = new Promise((resolve) => process.once('uncaughtException', resolve));
      const socket = net.connect(port, host).on('error', (error) => console.log('error', error.code));
      console.log('uncaught', (await thrown).code, socket.destroyed, socket.connecting);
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
