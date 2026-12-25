/** Bytes over a path socket: order, half-close, a reader that does not read, a peer that is gone. */
import type { ParityCase } from '../../src/types.ts';

const c: ParityCase = {
  kind: 'http',
  drainCapMs: 10_000,
  code: `
    const net = require('node:net');
    const fs = require('node:fs');
    const path = require('node:path');
    const { once } = require('node:events');
    const dir = path.join(fs.realpathSync('.'), 's');
    fs.mkdirSync(dir);
    const at = path.join(dir, 'a.sock');
    const soon = (ms) => new Promise((ok) => setTimeout(ok, ms));
    const closed = (socket) => new Promise((ok) => socket.on('close', ok));
    const serve = async (options, onSocket) => { const server = net.createServer(options, onSocket); await new Promise((ok) => server.listen(at, ok)); return server; };
    const stop = (server) => new Promise((ok) => server.close(ok));
    const told = (name, socket) => { for (const event of ['error', 'end', 'finish']) socket.on(event, (e) => console.log(name, event, e ? e.code + ' ' + e.syscall + ' ' + e.message : '')); return socket; };
    // The runner drains timers, not open sockets.
    const running = setInterval(() => {}, 1000);
    (async () => {
      let server = await serve({ allowHalfOpen: true }, (socket) => {
        socket.setEncoding('utf8').on('data', (text) => socket.write('[' + text + ']')).on('end', () => socket.end('bye'));
      });
      let socket = net.connect(at);
      console.log('before connect', socket.write('a'));
      let text = '';
      socket.setEncoding('utf8').on('data', (part) => { text += part; if (part === '[a]') socket.end('last'); });
      console.log('close', await closed(socket), text, socket.bytesWritten);
      await stop(server);

      // Nobody reads.
      let peer;
      server = await serve({}, (s) => (peer = s.pause()));
      socket = net.connect(at);
      await once(socket, 'connect');
      const piece = Buffer.alloc(16384, 1);
      let pieces = 1;
      while (socket.write(piece)) pieces++;
      let drained = false;
      socket.on('drain', () => (drained = true));
      await soon(150);
      console.log('held back', !drained, pieces < 40, socket.writableLength > 0);
      let bytes = 0;
      peer.on('data', (part) => (bytes += part.length));
      peer.resume();
      await once(socket, 'drain');
      socket.end();
      await closed(socket);
      console.log('all in', bytes === pieces * 16384, peer.bytesRead === bytes);
      await stop(server);

      // The bytes outlive the sender's end.
      server = await serve({}, (s) => s.end(Buffer.alloc(300000, 7)));
      socket = net.connect(at);
      await soon(60);
      bytes = 0;
      for await (const part of socket) bytes += part.length;
      console.log('late reader', bytes);
      await stop(server);

      // Closed with bytes unread.
      server = await serve({}, (s) => { s.pause().on('error', () => {}); setTimeout(() => s.destroy(), 60); });
      socket = told('unread', net.connect(at));
      socket.write(Buffer.alloc(400000), (e) => console.log('unread cb', e.code));
      console.log('unread close', await closed(socket));
      await stop(server);

      // Closed with nothing unread: the end, then a write has no reader.
      server = await serve({}, (s) => s.destroy());
      socket = told('gone', net.connect({ path: at, allowHalfOpen: true }).resume());
      await once(socket, 'end');
      await soon(20);
      const over = closed(socket);
      socket.write('x', (e) => console.log('gone cb', e.code));
      console.log('gone close', await over);
      await stop(server);

      // Left before the answer.
      const heard = [];
      server = await serve({}, (s) => s.resume().on('close', () => heard.push('close')));
      net.connect(at).destroy();
      const early = net.connect(at);
      early.write('x', (e) => heard.push(e.code));
      early.destroy();
      const failed = net.connect(at).on('error', (e) => heard.push(e.message));
      failed.destroy(new Error('given up'));
      await Promise.all([closed(early), closed(failed)]);
      await soon(60);
      console.log('left early', heard.includes('ERR_SOCKET_CLOSED_BEFORE_CONNECTION'), heard.filter((e) => e === 'close').length, heard.includes('given up'), server.listening);
      await new Promise((ok) => server.getConnections((e, n) => ok(console.log('connections', n))));

      // close() waits for the open one.
      socket = net.connect(at);
      const [held] = await once(server, 'connection');
      let done = false;
      const stopped = stop(server).then(() => (done = true));
      await soon(30);
      console.log('waits', done, fs.existsSync(at));
      socket.setTimeout(20, () => { console.log('idle'); held.destroy(); });
      await stopped;
      fs.rmSync(dir, { recursive: true });
      clearInterval(running);
    })();
  `,
};
export default c;
