import type { ParityCase } from '../../src/types.ts';

/**
 * A WebSocket handshake over a `net.connect` of the program's own, by `http.request` and by hand, also under a
 * `net.Socket.prototype.connect` of its own: the headers of both sides, a refusal, a server without `'upgrade'`.
 */
const c: ParityCase = {
  kind: 'http',
  drainCapMs: 20_000,
  expected: /by hand[\s\S]*its own connect/,
  code: `
    const http = require('node:http');
    const net = require('node:net');
    const { createHash } = require('node:crypto');
    const KEY = 'AQIDBAUGBwgJCgsMDQ4PEA==';
    const accept = createHash('sha1').update(KEY + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
    const sent = [
      'Host', 'h', 'Connection', 'Upgrade', 'Upgrade', 'websocket', 'Sec-WebSocket-Version', '13', 'Sec-WebSocket-Key', KEY,
      'Authorization', 'Basic x', 'X-Test', 'one', 'x-test', 'two', 'Cookie', 'c=1',
    ];
    const servers = {
      opens: (q, k) => k.write('HTTP/1.1 101 Mine\\r\\nUpgrade: websocket\\r\\nConnection: Upgrade\\r\\nSec-WebSocket-Accept: ' + accept +
        '\\r\\nSet-Cookie: a=1\\r\\nset-cookie: b=2\\r\\nX-Reply: ok\\r\\n\\r\\n'),
      refuses: (q, k) => k.end('HTTP/1.1 401 Unauthorized\\r\\nContent-Length: 2\\r\\nX-Why: token\\r\\n\\r\\nno'),
      destroys: (q, k) => k.destroy(),
      'does not upgrade': undefined,
    };
    const byRequest = (port, seen) => new Promise((done) => {
      const q = http.request({ path: '/x?q=1', headers: sent, createConnection: () => net.connect(port, '127.0.0.1') });
      q.on('upgrade', (res, k) => {
        seen.push('upgrade ' + res.statusCode + ' ' + res.statusMessage + ' ' + JSON.stringify(res.rawHeaders));
        k.on('error', () => {});
        k.destroy();
        done();
      });
      q.on('response', async (res) => {
        let body = '';
        for await (const chunk of res) body += chunk;
        seen.push('response ' + res.statusCode + ' ' + res.statusMessage + ' ' + res.headers['x-why'] + ' ' + body);
        done();
      });
      q.on('error', (e) => { seen.push('error ' + e.code + ' ' + e.message); done(); });
      q.end();
    });
    const byHand = (port, seen) => new Promise((done) => {
      const k = net.connect(port, '127.0.0.1');
      let head = 'GET /x?q=1 HTTP/1.1\\r\\n';
      for (let i = 0; i < sent.length; i += 2) head += sent[i] + ': ' + sent[i + 1] + '\\r\\n';
      k.write(head + '\\r\\n');
      let text = '';
      k.on('data', (d) => { text += d; if (text.startsWith('HTTP/1.1 101') && text.includes('\\r\\n\\r\\n')) k.destroy(); });
      k.on('error', (e) => seen.push('error ' + e.code));
      k.on('close', () => {
        // The names of an ordinary answer come in lower case.
        const [first, body] = text.split('\\r\\n\\r\\n');
        const lines = first.split('\\r\\n');
        seen.push(lines[0] + ' ' + (lines[0].includes(' 101 ') ? JSON.stringify(lines.slice(1)) : body));
        done();
      });
    });
    (async () => {
      const hold = setInterval(() => {}, 1000); // The runner's drain does not count an open connection.
      const own = net.Socket.prototype.connect;
      const ways = { request: byRequest, 'by hand': byHand };
      for (const title of ['the platform\\'s connect', 'its own connect']) {
        let calls = 0;
        if (title === 'its own connect') net.Socket.prototype.connect = function (...args) {
          calls++;
          return own.apply(this, args);
        };
        for (const [does, answer] of Object.entries(servers))
          for (const [way, ask] of Object.entries(ways)) {
            const seen = [];
            const s = http.createServer((q, r) => r.writeHead(426, { 'X-Why': q.headers.authorization, Connection: 'close', 'Content-Length': 6 }).end('please'));
            if (answer) s.on('upgrade', (q, k) => {
              k.on('error', () => {});
              seen.push(q.method + ' ' + q.url + ' ' + JSON.stringify(q.rawHeaders));
              answer(q, k);
            });
            await new Promise((done) => s.listen(0, '127.0.0.1', done));
            await ask(s.address().port, seen);
            s.closeAllConnections();
            s.close();
            console.log(title + ', the server ' + does + ', ' + way + '\\n  ' + seen.join('\\n  '));
          }
        console.log('calls', calls);
      }
      net.Socket.prototype.connect = own;
      clearInterval(hold);
    })();
  `,
};
export default c;
