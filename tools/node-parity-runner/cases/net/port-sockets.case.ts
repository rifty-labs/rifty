import type { ParityCase } from '../../src/types.ts';

// Any protocol between two sockets of a program: who speaks first, bytes as they are, addresses, what a
// server counts and drops, and the ports a client takes.
export default {
  kind: 'http',
  patchesSharedRealm: true,
  drainCapMs: 20_000,
  code: `
    const net = require('node:net');
    const http = require('node:http');
    const { once } = require('node:events');
    const soon = (ms) => new Promise((ok) => setTimeout(ok, ms));
    const running = setInterval(() => {}, 1000);
    const serve = async (options, onSocket) => {
      const server = net.createServer(options, onSocket);
      await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
      return server;
    };
    const stop = (server) => new Promise((ok) => server.close(ok));
    const closing = (socket) => new Promise((ok) => socket.on('close', ok));
    const text = async (socket) => { let all = ''; for await (const part of socket) all += part; return all; };
    const heard = (socket) => { const list = []; for (const event of ['connect', 'ready', 'data', 'end', 'finish', 'error', 'close']) socket.on(event, (e) => list.push(event + (e && e.code ? ' ' + e.code + ' ' + e.syscall + ' ' + e.address : ''))); socket.heard = list; return socket; };
    (async () => {
      // The server greets, the client answers, lines cross.
      let server = await serve({}, (s) => {
        s.setEncoding('utf8').write('220 hello\\r\\n');
        s.on('data', (line) => (line === 'QUIT\\r\\n' ? s.end('221 bye\\r\\n') : s.write('250 ' + line)));
      });
      let c = net.connect(server.address().port, 'localhost');
      let lines = '';
      const said = ['HELO\\r\\n', 'QUIT\\r\\n'];
      c.on('data', (d) => { lines += d; if (said.length) c.write(said.shift()); });
      await closing(c);
      console.log(JSON.stringify(lines), c.bytesRead, c.bytesWritten);
      await stop(server);

      // Every byte, past every window, each way at once.
      const big = Buffer.allocUnsafe(6e6);
      for (let i = 0; i < big.length; i++) big[i] = (i * 31 + (i >> 8)) & 255;
      server = await serve({}, (s) => s.pipe(s));
      c = net.connect({ port: server.address().port, host: '127.0.0.1' });
      const parts = [];
      let most = 0;
      c.on('data', (d) => { parts.push(d); most = Math.max(most, d.length); });
      c.end(big);
      await closing(c);
      console.log(Buffer.concat(parts).equals(big), most <= 65536, c.bytesRead, c.bytesWritten);
      await stop(server);

      // Each end's names.
      let peer;
      server = await serve({}, (s) => { peer = s; });
      const { port } = server.address();
      c = net.connect(port, '127.0.0.1');
      await once(c, 'connect');
      while (!peer) await soon(1);
      console.log(c instanceof net.Socket, peer instanceof net.Socket, peer.constructor.name, peer.server === server);
      console.log(c.remotePort === port, peer.localPort === port, c.localPort === peer.remotePort, c.localPort !== port);
      console.log(c.localAddress, c.localFamily, c.remoteAddress, c.remoteFamily, peer.localAddress, peer.localFamily, peer.remoteAddress, peer.remoteFamily);
      console.log(peer.address().port === port, Object.keys(peer.address()));
      const taken = net.createServer().on('error', (e) => console.log('a client has it', e.code, e.port === c.localPort));
      taken.listen(c.localPort, '127.0.0.1');
      await once(taken, 'error');
      server.getConnections((e, n) => console.log('connections', n));
      await soon(1);
      let closed = false;
      server.close(() => (closed = true));
      await soon(20);
      console.log('closed over a connection', closed, server.listening);
      const late = heard(net.connect(port, '127.0.0.1'));
      await closing(late);
      console.log('to a closed server', late.heard);
      c.end();
      peer.end();
      await once(server, 'close');

      // One too many.
      server = await serve({}, (s) => s.resume());
      server.maxConnections = 1;
      server.on('drop', (data) => console.log('drop', Object.entries(data).map(([k, v]) => k + ' ' + (k.endsWith('Port') ? typeof v : v))));
      c = net.connect(server.address().port, '127.0.0.1');
      await once(c, 'connect');
      await soon(10);
      const extra = heard(net.connect(server.address().port, '127.0.0.1')).resume();
      await closing(extra);
      console.log(extra.heard);
      c.end();
      await stop(server);

      // Nobody there; and a server that listens a turn later is there for the next one.
      const none = heard(net.connect(port, '127.0.0.1'));
      await closing(none);
      console.log(none.heard);
      const six = heard(net.connect(port, '::1'));
      await closing(six);
      console.log(six.heard);

      // HTTP by hand, both ways: a server that writes its own answer, a client that writes its request.
      server = await serve({}, (s) => s.once('data', (d) => s.end('HTTP/1.1 200 OK\\r\\nTransfer-Encoding: chunked\\r\\n\\r\\n3\\r\\n' + String(d).slice(0, 3) + '\\r\\n0\\r\\n\\r\\n')));
      c = net.connect(server.address().port, '127.0.0.1');
      c.write('GET / HTTP/1.1\\r\\nHost: a\\r\\n\\r\\n');
      console.log(JSON.stringify(await text(c)));
      const answer = await new Promise((ok) => http.get({ port: server.address().port, createConnection: () => net.connect(server.address().port, '127.0.0.1') }, ok));
      console.log(answer.statusCode, answer.headers, await text(answer));
      await stop(server);

      // The same socket type at both ends of a pipeline of servers.
      const back = await serve({}, (s) => s.on('data', (d) => s.write(String(d).toUpperCase())));
      server = await serve({}, (s) => { const to = net.connect(back.address().port, '127.0.0.1'); s.pipe(to).pipe(s); });
      c = net.connect(server.address().port, '127.0.0.1');
      c.write('through');
      console.log(String((await once(c, 'data'))[0]));
      c.end();
      await closing(c);
      await stop(server);
      await stop(back);
      clearInterval(running);
    })();
  `,
} satisfies ParityCase;
