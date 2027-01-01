/** `http.Server.listen('/path')` and its clients: `socketPath`, a raw socket, a `net.Server` that hands its sockets on. */
import type { ParityCase } from '../../src/types.ts';

const c: ParityCase = {
  kind: 'http',
  patchesSharedRealm: true,
  drainCapMs: 20_000,
  code: `
    const http = require('node:http');
    const net = require('node:net');
    const fs = require('node:fs');
    const { once } = require('node:events');
    const soon = (ms) => new Promise((ok) => setTimeout(ok, ms));
    const show = (e) => e.syscall + ' ' + e.code + ' ' + e.address + ' ' + e.port;
    const ask = (options, body) => new Promise((ok) => {
      const req = http.request(options, async (res) => {
        let text = '';
        for await (const part of res.setEncoding('latin1')) text += part;
        ok([res.statusCode, res.headers.connection, text.length > 200 ? text.length : text, req.reusedSocket, req.host, req.socketPath === options.socketPath].join(' '));
      });
      req.on('error', (e) => ok('error ' + show(e)));
      req.end(body);
    });
    (async () => {
      // An event that never comes: this row's red with the lines so far, not a silent browser page. Past drainCapMs.
      const hold = setTimeout(() => { console.log('hung'); process.exit(1); }, 25_000);
      const log = [];
      const server = http.createServer(async (req, res) => {
        let body = '';
        for await (const part of req) body += part;
        const { remoteAddress, remotePort, localPort } = req.socket;
        res.end(JSON.stringify([req.method, req.url, req.headers.host, body.length, remoteAddress, remotePort, localPort, req.socket.constructor === net.Socket, req.socket.address()]));
      });
      server.on('connection', () => log.push('connection')).on('listening', () => log.push('listening')).on('close', () => log.push('close'));
      await new Promise((ok) => server.listen('app.sock', ok));
      console.log(server.address(), server.listening, fs.statSync('app.sock').isSocket());
      console.log(await ask({ socketPath: 'app.sock', path: '/a?b=1' }));
      console.log(await ask({ socketPath: 'app.sock', path: '/post', method: 'POST', headers: { Host: 'x' } }, 'y'.repeat(300_000)));
      console.log(await ask({ socketPath: 'app.sock', path: '/', agent: false }));
      const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
      console.log(await Promise.all([1, 2, 3].map((n) => ask({ socketPath: 'app.sock', path: '/' + n, agent }))));
      console.log(Object.keys(agent.freeSockets), log.join());
      console.log(await ask({ socketPath: 'nobody.sock', path: '/' }));
      console.log(await ask({ createConnection: () => net.connect('app.sock'), path: '/own' }));

      console.log(await ask({ createConnection: net.createConnection, socketPath: 'app.sock', path: '/given' }));

      const raw = net.connect('app.sock');
      let got = '';
      raw.on('data', (d) => (got += d)).write('GET /1 HTTP/1.1\\r\\nHost: a\\r\\n\\r\\nGET /2 HTTP/1.1\\r\\nHost: a\\r\\nConnection: close\\r\\n\\r\\n');
      await once(raw, 'close');
      console.log(got.match(/HTTP.1.1 200|"\\/\\d"/g).join());
      // The parser reads the socket's handle: the program's ticks and jobs run behind each piece of a body.
      const { AsyncLocalStorage } = require('node:async_hooks');
      const als = new AsyncLocalStorage();
      const lines = [];
      const own = http.createServer((req, res) => {
        lines.push('request ' + req.url + ' ' + als.getStore());
        als.run('handler', () => {
          req.on('data', (d) => lines.push('data ' + d + ' ' + req.complete + ' ' + req.trailers.x + ' ' + als.getStore()));
          req.on('end', () => { lines.push('end ' + req.url + ' ' + req.trailers.x + ' ' + als.getStore()); res.end(); });
        });
      });
      own.on('connection', (socket) => socket.removeAllListeners('data'));
      const { shouldUpgradeCallback } = own;
      console.log(typeof shouldUpgradeCallback, shouldUpgradeCallback.call(own));
      await als.run('listener', () => new Promise((ok) => own.listen('own.sock', ok)));
      const post = (path, end) => 'POST ' + path + ' HTTP/1.1\\r\\nHost: a\\r\\n' + end;
      const three = net.connect('own.sock').resume();
      three.write(post('/1', 'Content-Length: 3\\r\\n\\r\\nfoo') + post('/2', 'Transfer-Encoding: chunked\\r\\n\\r\\n3\\r\\nbar\\r\\n0\\r\\nX: hi\\r\\n\\r\\n') + 'GET /3 HTTP/1.1\\r\\nHost: a\\r\\nConnection: close\\r\\n\\r\\n');
      await once(three, 'close');
      own.close();
      console.log(lines.join('\\n'));

      // A chunk the parser began is read to its end, whatever the program does to the socket meanwhile.
      for (const does of ['nothing', 'awaits', 'listens', 'pauses', 'destroys', 'limits', 'bad']) {
        const said = [];
        const one = http.createServer((req, res) => {
          said.push(req.url, req.socket.bytesRead);
          if (does === 'listens') req.socket.on('data', () => {});
          req.on('data', async (d) => {
            said.push(String(d));
            if (does === 'pauses') req.socket.pause();
            if (does === 'destroys') req.socket.destroy();
            if (does === 'limits') req.destroy();
            if (does === 'awaits') { for (let i = 0; i < 9; i++) await null; said.push('awaited'); }
          });
          req.on('end', () => { said.push('end'); res.end(); });
        }).on('clientError', (e, s) => { said.push(e.code, e.bytesParsed, e.rawPacket.length); s.destroy(); });
        await new Promise((ok) => one.listen('one.sock', ok));
        const c = net.connect('one.sock').on('error', () => {}).resume();
        // Read to its end: both answered, or the connection gone.
        let back = '';
        const read = new Promise((ok) => c.on('data', (d) => (back += d).split('HTTP/1.1 ').length > 2 && ok()).on('close', ok));
        const body = does === 'limits' ? 'Transfer-Encoding: chunked\\r\\n\\r\\n1\\r\\nf\\r\\n1\\r\\no\\r\\n1\\r\\no\\r\\n0\\r\\n\\r\\n' : 'Content-Length: 3\\r\\n\\r\\nfoo';
        c.write(post('/1', body) + (does === 'bad' ? 'BAD\\r\\n' : 'GET /2 HTTP/1.1\\r\\nHost: a\\r\\n\\r\\n'));
        await read;
        console.log(does, said.join());
        c.destroy();
        one.closeAllConnections();
        await new Promise((ok) => one.close(ok));
      }
      // A listener throws behind the first body of a chunk, and the program goes on: so does the connection.
      for (const [name, second] of Object.entries({ request: 'GET /2 HTTP/1.1\\r\\nHost: a\\r\\n\\r\\n', clientError: 'BAD\\r\\n' })) {
        const said = [];
        let threw, shut;
        const thrown = new Promise((ok) => (threw = ok));
        const closed = new Promise((ok) => (shut = ok));
        const mine = (e) => { said.push(e.message); threw(); };
        process.on('uncaughtException', mine);
        const one = http.createServer((req, res) => {
          said.push(req.url);
          if (req.url === '/2') throw new Error('mine');
          req.resume().socket.on('close', () => { said.push('closed'); shut(); });
          res.end();
        }).on('clientError', () => { throw new Error('mine'); });
        await new Promise((ok) => one.listen('one.sock', ok));
        const c = net.connect('one.sock').on('error', () => {}).resume();
        c.write(post('/1', 'Content-Length: 3\\r\\n\\r\\nfoo') + second);
        // Closed before any throw: a wrong line, not a hang.
        await Promise.race([thrown, closed]);
        c.end();
        await closed;
        console.log(name, [...new Set(said)].join());
        c.destroy();
        one.closeAllConnections();
        await new Promise((ok) => one.close(ok));
        process.off('uncaughtException', mine);
      }
      // The server looks once the client has had its time to push.
      let look;
      const slow = http.createServer().on('upgrade', (req, s) => { s.on('error', () => {}).pause(); s.write('hi'); look = () => { console.log('held back', s.readableLength < 1 << 20); s.destroy(); }; });
      await new Promise((ok) => slow.listen('slow.sock', ok));
      const fast = net.connect('slow.sock').on('error', () => {});
      fast.write('GET / HTTP/1.1\\r\\nHost: a\\r\\nConnection: Upgrade\\r\\nUpgrade: x\\r\\n\\r\\n');
      await once(fast, 'data');
      let whole = false;
      fast.write(Buffer.alloc(2 << 20), (e) => { whole = !e; });
      await soon(60);
      console.log('all went', whole);
      look();
      fast.destroy();
      slow.close();

      server.on('upgrade', (req, socket, head) => {
        socket.write('HTTP/1.1 101 Switching Protocols\\r\\nConnection: Upgrade\\r\\nUpgrade: echo\\r\\n\\r\\n');
        socket.pipe(socket);
      });
      const up = http.request({ socketPath: 'app.sock', headers: { Connection: 'Upgrade', Upgrade: 'echo' } }).end();
      const [res, socket] = await once(up, 'upgrade');
      socket.write('ping');
      console.log(res.statusCode, String((await once(socket, 'data'))[0]));
      socket.end();
      await once(socket, 'close');

      const second = http.createServer().on('error', (e) => console.log(show(e))).listen('app.sock');
      await once(second, 'error');
      console.log(await new Promise((ok) => server.getConnections((e, n) => ok(n))));
      // The agent's socket the closed server leaves.
      const gone = once(agent.freeSockets['localhost:80::app.sock'][0], 'close');
      server.close();
      await once(server, 'close');
      console.log(fs.existsSync('app.sock'), server.address(), Object.keys(agent.freeSockets), log.at(-1));
      await gone;
      console.log(Object.keys(agent.freeSockets));

      // A port that serves two protocols: the net.Server looks and hands the socket on.
      const web = http.createServer((req, res) => res.end('web ' + req.url));
      const both = net.createServer((s) => s.once('data', (first) => {
        if (first[0] === 0x47) { s.pause(); s.unshift(first); web.emit('connection', s); s.resume(); }
        else s.end('raw ' + first);
      }));
      await new Promise((ok) => both.listen(0, '127.0.0.1', ok));
      const { port } = both.address();
      const talk = async (text) => { const s = net.connect(port, '127.0.0.1'); let all = ''; s.on('data', (d) => (all += d)).write(text); await once(s, 'close'); return all.replace(/Date: .*\\r\\n/, ''); };
      console.log(JSON.stringify(await talk('hello')), JSON.stringify(await talk('GET /x HTTP/1.1\\r\\nHost: a\\r\\nConnection: close\\r\\n\\r\\n')));
      // http.request to it: net/net-framed-reply-framing.
      both.close();
      web.closeAllConnections();
      agent.destroy();
      clearTimeout(hold);
    })();
  `,
};

export default c;
