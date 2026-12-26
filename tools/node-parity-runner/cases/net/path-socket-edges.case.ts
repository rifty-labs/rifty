/** Path sockets off the straight path: a reset over unread bytes, a peer's FIN, bad options, what stands at the name. */
import type { ParityCase } from '../../src/types.ts';

const c: ParityCase = {
  kind: 'http',
  patchesSharedRealm: true, // AsyncLocalStorage
  drainCapMs: 10_000,
  code: `
    const net = require('node:net');
    const fs = require('node:fs');
    const path = require('node:path');
    const { once } = require('node:events');
    const { AsyncLocalStorage } = require('node:async_hooks');
    const dir = path.join(fs.realpathSync('.'), 's');
    fs.mkdirSync(dir);
    const at = path.join(dir, 'a.sock');
    const plain = (text) => String(text).replaceAll(dir, '<dir>');
    const soon = (ms) => new Promise((ok) => setTimeout(ok, ms));
    const serve = async (options, onSocket) => { const server = net.createServer(options, onSocket); await new Promise((ok) => server.listen(at, ok)); return server; };
    const stop = (server) => new Promise((ok) => server.close(ok));
    const heard = (socket, list) => { for (const event of ['end', 'finish', 'error', 'close']) socket.on(event, (e) => list.push(event + (e && e.code ? ' ' + e.code + ' ' + e.syscall : ''))); return socket; };
    const closed = (socket) => new Promise((ok) => socket.on('close', ok));
    const attempt = (name, run) => { try { console.log(name, plain(run())); } catch (e) { console.log(name, e.name, e.code); } };
    const outcome = (socket) => new Promise((ok) => socket.on('connect', () => ok('connected')).on('error', (e) => ok(plain(e.message))));
    // The runner drains timers, not open sockets.
    const running = setTimeout(() => { throw new Error('stuck'); }, 5000);
    (async () => {
      // The peer closed over the request's bytes: its reply is read first, then the reset.
      let server = await serve({}, (s) => { s.pause().on('error', () => {}); setTimeout(() => s.write(Buffer.alloc(190000), () => s.destroy()), 60); });
      let events = [];
      let socket = heard(net.connect(at), events);
      socket.write(Buffer.alloc(100000));
      await soon(200);
      console.log('not yet', socket.destroyed, events.join());
      let bytes = 0;
      socket.on('data', (part) => (bytes += part.length));
      await closed(socket);
      console.log('reset', bytes, events.join());
      await stop(server);

      // A reader that stopped, or never began, finds the reply and the reset when it reads.
      for (const [name, reply, written] of [['full', 65536, 100000], ['paused', 4, 100000], ['held write', 4, 1000000]]) {
        server = await serve({}, (s) => { s.pause().on('error', () => {}); setTimeout(() => s.write(Buffer.alloc(reply), () => s.destroy()), 60); });
        events = [];
        socket = heard(net.connect(at).pause(), events);
        socket.write(Buffer.alloc(written), (e) => { if (e) events.push('cb ' + e.code); });
        await soon(160);
        const before = events.join();
        bytes = 0;
        const over = socket.closed || closed(socket);
        socket.on('data', (part) => (bytes += part.length)).resume();
        await over;
        console.log(name, '|', before, '|', bytes, events.join());
        await stop(server);
      }

      // Counted once, sent or not.
      let peer;
      server = await serve({}, (s) => (peer = s.pause().on('error', () => {})));
      socket = net.connect(at);
      await once(socket, 'connect');
      socket.write(Buffer.alloc(1000000));
      await soon(60);
      console.log('counted', socket.bytesWritten, socket.writableLength);
      socket.destroy();
      peer.destroy();
      await stop(server);

      // A write after the peer's FIN.
      server = await serve({}, (s) => s.on('error', () => {}).resume().end('x'));
      events = [];
      socket = heard(net.connect(at).resume(), events);
      await closed(socket);
      await new Promise((ok) => events.push('write ' + socket.write('q', (e) => ok(events.push('cb ' + e.code + ' ' + e.message)))));
      console.log('after the end', events.join());
      // An event after the callback is printed however late it comes.
      events.push = (what) => console.log('late:', what);
      await stop(server);

      // The async context: the listener's and the client's.
      const store = new AsyncLocalStorage();
      const seen = [];
      const mark = (name) => () => seen.push(name + ':' + store.getStore());
      server = net.createServer((s) => { mark('connection')(); s.on('data', mark('server data')); s.end('hi'); });
      await store.run('listen', () => new Promise((ok) => server.listen(at, ok)));
      socket = store.run('client', () => net.connect(at));
      for (const event of ['connect', 'data', 'end', 'close']) socket.on(event, mark(event));
      socket.write('x');
      await closed(socket);
      await stop(server);
      const failing = store.run('failing', () => net.connect(at));
      failing.on('error', mark('error'));
      await closed(failing);
      console.log(seen.sort().join());

      // Refused options leave no connection behind.
      let connections = 0;
      server = await serve({}, (s) => { connections++; s.resume(); });
      attempt('timeout', () => net.connect({ path: at, timeout: -1 }));
      attempt('signal', () => net.connect({ path: at, signal: {} }));
      await soon(60);
      console.log('connections', connections);

      // Its entry: who may connect, whose it is, and as a directory.
      fs.chownSync(at, -1, -1); // The harness's process is the host's: its uid is not the guest's.
      fs.chmodSync(at, 0o400);
      console.log('no write', await outcome(net.connect(at)));
      fs.chmodSync(at, 0o600);
      console.log('slash', await outcome(net.connect(at + '/')));
      attempt('open slash', () => fs.openSync(at + '/', 'r'));
      fs.unlinkSync(at);
      fs.mkdirSync(at);
      await stop(server);
      console.log('a directory in its place', fs.existsSync(at));

      fs.rmSync(dir, { recursive: true });
      clearTimeout(running);
    })();
  `,
};
export default c;
