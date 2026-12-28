import type { ParityCase } from '../../src/types.ts';

// One read of libuv's takes all that has come, up to 64 KiB: a socket closed in that `'data'` left nothing unread.
export default {
  kind: 'http',
  patchesSharedRealm: true,
  drainCapMs: 20_000,
  code: `
    const net = require('node:net');
    const soon = (ms) => new Promise((ok) => setTimeout(ok, ms));
    // The runner drains timers, not open sockets.
    const running = setInterval(() => {}, 1000);
    const told = (socket, list) => {
      for (const event of ['end', 'error', 'close']) socket.on(event, (e) => list.push(event + (e && e.code ? ' ' + e.code : '')));
      return socket;
    };
    const row = async (name, at, serve, client) => {
      const [ofServer, ofClient] = [[], []];
      const server = net.createServer((s) => serve(told(s, ofServer)));
      await new Promise((ok) => server.listen(at, ok));
      client(told(net.connect(at || server.address().port), ofClient));
      while (!ofServer.includes('close') || !ofClient.includes('close')) await soon(5);
      await new Promise((ok) => server.close(ok));
      console.log(name, '| server:', ofServer.join(), '| client:', ofClient.join());
    };
    const leaves = (c) => c.once('data', () => c.destroy());
    (async () => {
      for (const [kind, at] of [['port', 0], ['path', './one-read.sock']]) {
        await row(kind + ', two writes', at, (s) => { s.write('220 ready'); s.write('220 really'); s.resume(); }, leaves);
        await row(kind + ', a request in two parts', at, (s) => s.once('data', () => { s.write('ok'); s.destroy(); }), (c) => { c.resume(); c.write('header '); c.write('body'); });
        await row(kind + ', more than one read', at, (s) => { s.write(Buffer.alloc(65536)); s.write('tail'); s.resume(); }, leaves);
        // The third one fills the reader's buffer: it reads no more.
        await row(kind + ', a write after the last read', at, (s) => { s.resume(); [40000, 40000, 40000, 3].forEach((n, i) => setTimeout(() => s.write(Buffer.alloc(n)), 40 * i)); }, (c) => c.once('data', () => { c.pause(); setTimeout(() => c.destroy(), 200); }));
      }
      clearInterval(running);
    })();
  `,
} satisfies ParityCase;
