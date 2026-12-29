import type { ParityCase } from '../../src/types.ts';

// The program writes HTTP/1.1 itself: `net.connect` and `new net.Socket().connect` to its own server.
const c: ParityCase = {
  kind: 'http',
  drainCapMs: 15_000,
  code: String.raw`
    const http = require('node:http');
    const net = require('node:net');
    const { once } = require('node:events');
    
    // A response as a parser reads it: names in lower case, chunks joined, 'cut' where the end is missing.
    function read(text, heads = []) {
      const out = [];
      while (text) {
        const at = text.indexOf('\r\n\r\n');
        if (at < 0) return [...out, 'cut head'];
        const [status, ...lines] = text.slice(0, at).split('\r\n');
        text = text.slice(at + 4);
        const headers = lines
          .map((line) => line.replace(/^[^:]+/, (name) => name.toLowerCase()))
          .filter((line) => !line.startsWith('date:'))
          .sort();
        const head = heads.shift();
        let body = '';
        if (headers.includes('transfer-encoding: chunked')) {
          for (;;) {
            const size = /^([0-9a-f]+)\r\n/i.exec(text);
            if (!size) { body += ' cut'; break; }
            const length = Number.parseInt(size[1], 16);
            body += text.substr(size[0].length, length);
            text = text.slice(size[0].length + length + 2);
            if (length === 0) break;
          }
        } else {
          const length = head ? 0 : Number(/content-length: (\d+)/.exec(headers.join('\n'))?.[1] ?? 0);
          body = text.slice(0, length);
          if (body.length < length) body += ' cut';
          text = text.slice(length);
        }
        out.push([status, headers.join(', '), body.length > 1000 ? body.length : body].join(' | '));
      }
      return out;
    }
    
    const close = 'Connection: close\r\n';
    let uploading;
    const seen = [];
    let told = () => {};
    const tell = (what) => { seen.push(what); told(); };
    const server = http.createServer((req, res) => {
      const { pathname } = new URL(req.url, 'http://x');
      if (pathname === '/chunks') { res.write('one'); setTimeout(() => res.end('two'), 20); }
      else if (pathname === '/length') res.setHeader('content-length', 5).end('whole');
      else if (pathname === '/refuse') res.writeHead(413, { connection: 'close' }).end('big');
      else if (pathname === '/large') { res.write('x'.repeat(100_000)); res.end('.'); }
      else if (pathname === '/204') res.writeHead(204).end();
      else if (pathname === '/304') res.writeHead(304, { etag: 'x' }).end();
      else if (pathname === '/headers') {
        res.setHeader('set-cookie', ['a=1', 'b=2']);
        res.end(JSON.stringify([req.method, req.url, req.headers.host, req.headers.cookie, req.headers.connection]));
      } else if (pathname === '/echo') { req.on('data', (c) => res.write(c)); req.on('end', () => res.end('.')); }
      else if (pathname === '/break') { res.write('half'); setTimeout(() => res.destroy(), 20); }
      else if (pathname === '/drop') req.socket.destroy();
      else if (pathname === '/short') { res.writeHead(200, { 'content-length': 10 }); res.end('five.'); }
      else if (pathname === '/open') { res.write('open'); res.on('close', () => tell('response closed')); }
      else if (pathname === '/upload') {
        req.on('data', () => uploading());
        req.on('error', (err) => tell('upload ' + err.code));
        req.on('close', () => tell('upload closed'));
      }
    });
    server.keepAliveTimeout = 60;
    server.keepAliveTimeoutBuffer = 0;
    
    async function talk(name, run, { heads, options } = {}) {
      const socket = net.connect({ port: server.address().port, host: '127.0.0.1', ...options });
      const events = [];
      let text = '';
      for (const event of ['connect', 'end', 'finish']) socket.on(event, () => events.push(event));
      socket.on('error', (err) => events.push('error ' + err.code));
      socket.on('data', (data) => { text += data.toString('latin1'); });
      const closed = once(socket, 'close').then(([bad]) => events.push('close ' + bad));
      const until = async (part) => { while (!text.includes(part)) await once(socket, 'data'); };
      await run(socket, until);
      await closed;
      console.log(name + ': ' + events.join(', '));
      for (const line of read(text, heads)) console.log('  ' + line);
    }
    const get = (path, more = '', method = 'GET') => method + ' ' + path + ' HTTP/1.1\r\nHost: own.test\r\n' + more + '\r\n';
    
    // The runner's drain counts timers, not ports.
    const alive = setInterval(() => {}, 1000);
    server.listen(0, async () => {
      await talk('chunks', (s) => s.write(get('/chunks', close)));
      await talk('one after another', async (s, until) => {
        s.write(get('/length'));
        await until('whole');
        s.write(get('/headers?a=1&b', 'Cookie: c=1\r\n'));
        await until('own.test');
        s.write(get('/204', close));
      });
      await talk('no body', async (s, until) => {
        s.write(get('/204'));
        await until('\r\n\r\n');
        s.write(get('/304'));
        await until('304');
        s.write(get('/length', close, 'HEAD'));
      }, { heads: [true, true, true] });
      await talk('left idle', (s) => s.write(get('/length')));
      await talk('upload of a length', async (s, until) => {
        s.write(get('/echo', 'Content-Length: 6\r\n' + close, 'POST') + 'one');
        await until('one');
        s.write('two');
      });
      await talk('upload in chunks', async (s, until) => {
        for (const byte of get('/echo', 'Transfer-Encoding: chunked\r\n' + close, 'POST') + '3\r\none\r\n') s.write(byte);
        await until('one');
        s.write('3\r\ntwo\r\n0\r\n\r\n');
      });
      await talk('server breaks', (s) => s.write(get('/break')));
      await talk('no answer', (s) => s.write(get('/drop')));
      await talk('short body', (s) => s.write(get('/short')));
      await talk('server refuses an upload early', (s) => s.write(get('/refuse', 'Content-Length: 100\r\n', 'POST') + 'part'));
      await talk('client leaves', async (s, until) => { s.write(get('/open')); await until('open'); s.destroy(); });
      await talk('client leaves its upload', async (s) => {
        const came = new Promise((resolve) => { uploading = resolve; });
        s.write(get('/upload', 'Content-Length: 6\r\n', 'POST') + 'one');
        await came;
        s.destroy();
      });
      await talk('ended with its request', (s) => s.end(get('/length')));
      await talk('read once it is written', async (s) => {
        s.pause();
        await new Promise((resolve) => s.write(get('/large', close), resolve));
        s.resume();
      });
      while (seen.length < 3) await new Promise((resolve) => { told = resolve; });
      console.log(seen.join(', '));

      const old = http.createServer((req, res) => res.end('old'));
      const next = http.createServer((req, res) => res.end('new'));
      await once(old.listen(0), 'listening');
      const { port: shared } = old.address();
      await talk('its server gave the port to another', async (s) => {
        await once(s, 'connect');
        old.close();
        await once(next.listen(shared), 'listening');
        s.write(get('/', close));
      }, { options: { port: shared } });
      next.close();
    
      const states = [];
      const s = new net.Socket();
      const state = (at) => states.push([at, s.connecting, s.pending, s.readyState, s.destroyed].join(' '));
      state('new');
      // The limit of an idle connection, and none before it: a slow connect would meet it first.
      s.setNoDelay(true).setKeepAlive(true, 1000).setTimeout(0);
      s.connect(server.address().port, 'localhost', () => { state('connect'); s.setTimeout(40); });
      state('connecting');
      s.once('timeout', () => { state('timeout'); s.end(); });
      s.resume();
      s.once('end', () => state('end'));
      await once(s, 'close');
      state('close');
      const counted = net.connect(server.address().port);
      counted.write(get('/length'));
      const written = counted.bytesWritten;
      await once(counted, 'data');
      states.push(['bytes', written, counted.bytesWritten, counted.bytesRead > 0].join(' '));
      counted.resetAndDestroy();
      await once(counted, 'close');
      console.log(states.join('\n'));
    
      // It reads nothing: what is on its way is lost with the connection, and told so.
      const deaf = http.createServer((req) => setTimeout(() => req.socket.destroy(), 100));
      await once(deaf.listen(0), 'listening');
      const upload = net.connect(deaf.address().port);
      const part = Buffer.alloc(1 << 20);
      const lost = [];
      upload.on('error', (err) => lost.push(err.message + ' ' + err.syscall));
      upload.write(get('/', 'Content-Length: ' + 64 * part.length + '\r\n', 'POST'));
      const parts = Array.from({ length: 64 }, () => new Promise((resolve) => upload.write(part, (err) => { if (err) lost.push(err.code); resolve(); })));
      await new Promise((resolve) => upload.on('close', (bad) => { lost.push('close ' + bad); resolve(); }));
      await Promise.all(parts);
      deaf.close();
      console.log('upload lost: ' + [...new Set(lost)].join(', '));

      await talk('server closes', async (s, until) => {
        server.keepAliveTimeout = 60_000;
        const answered = new Promise((resolve) => server.once('request', (req, res) => res.on('close', resolve)));
        s.write(get('/length'));
        await until('whole');
        await answered;
        server.close();
      });
      const port = 1;
      for (const open of [() => net.connect(port, '127.0.0.1'), () => new net.Socket().connect({ port, host: '127.0.0.1' })]) {
        const socket = open();
        const events = [];
        socket.on('connect', () => events.push('connect'));
        socket.on('error', (e) => events.push([e.name, e.message, e.code, e.syscall, e.errno, e.address, e.port].join(' ')));
        await new Promise((resolve) => socket.on('close', (bad) => { events.push('close ' + bad); resolve(); }));
        console.log(events.join(', '), socket.destroyed);
      }
      console.log('told', seen.length);
      clearInterval(alive);
    });
  `,
};

export default c;
