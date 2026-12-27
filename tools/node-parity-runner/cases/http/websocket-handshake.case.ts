import type { ParityCase } from '../../src/types.ts';

/**
 * A WebSocket handshake by hand: what each side reads of the other's head, of a refusal, of a head
 * past the limit. A refusal's `rawHeaders` are left out: rifty gives them sorted and in lower case,
 * as of any answer.
 */
const c: ParityCase = {
  kind: 'http',
  drainCapMs: 20_000,
  expected: /took 16293[\s\S]*431[\s\S]*HPE_HEADER_OVERFLOW/,
  code: `
    const http = require('node:http');
    const { createHash } = require('node:crypto');
    const KEY = 'AQIDBAUGBwgJCgsMDQ4PEA==';
    const accept = createHash('sha1').update(KEY + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
    const ok = (extra = '') =>
      'HTTP/1.1 101 Switching Protocols\\r\\nUpgrade: websocket\\r\\nConnection: Upgrade\\r\\nSec-WebSocket-Accept: ' + accept + '\\r\\n' + extra + '\\r\\n';
    const upgrade = { Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Version': 13, 'Sec-WebSocket-Key': KEY };
    async function ask(name, { answer, request, server = {}, client = {}, headers = upgrade, leave }) {
      const seen = [];
      const s = http.createServer(server);
      if (server.heard) s.on('clientError', (e, k) => { seen.push('clientError ' + e.code + ' ' + e.message); k.destroy(); });
      if (answer) s.on('upgrade', (q, k) => { k.on('error', () => {}); answer(q, k, seen); });
      if (request) s.on('request', request);
      await new Promise((done) => s.listen(0, '127.0.0.1', done));
      const port = s.address().port;
      const text = (value) => JSON.stringify(value).replaceAll(String(port), 'PORT').replace(/a{99,}/, (run) => 'a × ' + run.length);
      const q = http.request({ host: '127.0.0.1', port, path: '/x?q=1', headers, ...client });
      await new Promise((done) => {
        let answered = false;
        q.on('upgrade', (res, k, head) => {
          seen.push('upgrade ' + res.statusCode + ' ' + res.statusMessage + ' ' + text(res.rawHeaders) + ' ' + text(res.headers));
          seen.push([res instanceof http.IncomingMessage, res.httpVersion, res.upgrade, res.complete, res.socket === k, head.length].join());
          k.on('error', () => {});
          k.destroy();
        });
        q.on('response', (res) => {
          answered = true;
          res.on('close', done);
          const { date, ...rest } = res.headers;
          seen.push('response ' + res.statusCode + ' ' + res.statusMessage + ' ' + text(Object.entries(rest).sort()));
          let body = '';
          res.on('data', (d) => (body += d));
          res.on('end', () => seen.push('body ' + body));
          res.on('error', (e) => seen.push('body ' + body + ' then ' + e.code + ' ' + e.message));
        });
        q.on('error', (e) => seen.push('error ' + e.code + ' ' + e.message));
        q.on('close', () => answered || done());
        if (leave) leave(q, s);
        q.end();
      });
      if (leave) await new Promise((heard) => (seen.length > 1 ? heard() : s.once('heard', heard)));
      if (leave) seen.sort(); // Of two ends, either is first.
      s.closeAllConnections();
      s.close();
      console.log(name + '\\n  ' + seen.join('\\n  '));
    }
    const see = (extra) => (q, k, seen) => {
      const port = String(k.server.address().port);
      seen.push(JSON.stringify([q.method, q.url, q.httpVersion, q.upgrade, q.complete, q.rawHeaders, q.headers]).replaceAll(port, 'PORT'));
      k.write(ok(extra));
    };
    const ends = (bytes) => ({ answer: (q, k) => k.end(bytes) });
    const long = (n) => ['Host', 'h', 'Connection', 'Upgrade', 'Upgrade', 'websocket', 'Sec-WebSocket-Key', KEY, 'X-Big', 'a'.repeat(n)];
    // The path and every name and value but the one of 'X-Big'.
    const rest = '/x?q=1'.length + long(0).join('').length;
    const took = (q, k, seen) => { seen.push('took ' + q.headers['x-big'].length); k.write(ok()); };
    (async () => {
      const hold = setInterval(() => {}, 1000); // The runner's drain does not count an open connection.
      await ask('a program\\'s headers, cookies of the answer', {
        headers: { ...upgrade, Authorization: 'Basic x', 'X-Test': ['one', 'two'], Cookie: 'c=1', Origin: 'https://a.test' },
        answer: see('Set-Cookie: a=1\\r\\nset-cookie: b=2\\r\\nX-Reply:  ok \\r\\n'),
      });
      await ask('order, repeats and a Host of its own', {
        headers: ['Host', 'v.test', ...long(0).slice(2, 8), 'x-a', '1', 'X-A', '2', 'Cookie', 'a', 'Cookie', 'b', 'User-Agent', 'u', 'User-Agent', 'w'],
        answer: see(),
      });
      await ask('repeats joined', {
        server: { joinDuplicateHeaders: true },
        headers: [...long(0).slice(0, 8), 'User-Agent', 'u', 'User-Agent', 'w'],
        answer: see(),
      });
      await ask('a DELETE to a path of two slashes, a value in spaces', {
        client: { path: '//a:x/y?z', method: 'DELETE' },
        headers: { ...upgrade, 'X-Pad': ' \\t a b \\t ' },
        answer: see('X-Pad: \\t c \\t \\r\\n'),
      });
      await ask('401 with a body', ends('HTTP/1.1 401 Unauthorized\\r\\nContent-Length: 2\\r\\nWWW-Authenticate: Basic\\r\\nSet-Cookie: a=1\\r\\nSet-Cookie: b=2\\r\\n\\r\\nno'));
      await ask('401 without one', ends('HTTP/1.1 401 Unauthorized\\r\\n\\r\\n'));
      await ask('401 till the end', ends('HTTP/1.1 401 Who\\r\\nConnection: close\\r\\n\\r\\nwho are you'));
      await ask('401 in chunks', ends('HTTP/1.1 401 Unauthorized\\r\\nTransfer-Encoding: chunked\\r\\n\\r\\n3\\r\\nabc\\r\\n0\\r\\n\\r\\n'));
      await ask('401 and destroy()', {
        answer: (q, k) => { k.write('HTTP/1.1 401 Unauthorized\\r\\nContent-Length: 2\\r\\n\\r\\nno'); k.destroy(); },
      });
      await ask('401, the server gone in its body', {
        answer: (q, k) => { k.write('HTTP/1.1 401 Unauthorized\\r\\nContent-Length: 9\\r\\n\\r\\nno'); setTimeout(() => k.destroy(), 50); },
      });
      await ask('a head byte by byte', {
        answer: async (q, k) => {
          for (const byte of 'HTTP/1.1 403 No\\r\\nContent-Length: 1\\r\\n\\r\\nx') { k.write(byte); await null; }
          k.end();
        },
      });
      await ask('a ServerResponse', {
        answer: (q, k) => {
          const r = new http.ServerResponse(q);
          r.assignSocket(k);
          r.writeHead(403, { 'Content-Length': 2, Connection: 'close' }).end('no');
        },
      });
      await ask('destroy() alone', { answer: (q, k) => k.destroy() });
      await ask('half a head', ends('HTTP/1.1 401 Unau'));
      await ask('a wrong Accept is the client\\'s to judge', {
        answer: (q, k) => k.write('HTTP/1.1 101 Mine\\r\\nUpgrade: websocket\\r\\nConnection: Upgrade\\r\\nSec-WebSocket-Accept: bad\\r\\n\\r\\n'),
      });
      await ask('nobody hears \\'upgrade\\'', {
        request: (q, r) => r.writeHead(426, { 'X-Key': q.headers['sec-websocket-key'], Connection: 'close' }).end('a WebSocket, please'),
      });
      await ask('the client gone first', {
        answer: (q, k, seen) => {
          k.on('end', () => { seen.push('end, writable ' + k.writable); k.end('HTTP/1.1 401 Unauthorized\\r\\n\\r\\n'); k.server.emit('heard'); }).resume();
          k.server.emit('asked');
        },
        leave: (q, s) => s.once('asked', () => q.destroy()),
      });
      await ask('a head one short of the limit', { headers: long(16383 - rest), answer: took });
      await ask('a head at the limit', { headers: long(16384 - rest), answer: took });
      await ask('heard as clientError', { server: { heard: true }, headers: long(16384 - rest), answer: took });
      await ask('the server\\'s own limit', { server: { maxHeaderSize: 1000 }, headers: long(1000 - rest), answer: took });
      const reply = 'UpgradewebsocketConnectionUpgradeSec-WebSocket-AcceptX-BigSwitching Protocols'.length + accept.length;
      for (const [name, n] of [['one short of', 16383], ['at', 16384]])
        await ask('an answer ' + name + ' the limit', {
          answer: (q, k) => k.write(ok('X-Big: ' + 'a'.repeat(n - reply) + '\\r\\n')),
        });
      clearInterval(hold);
    })();
  `,
};
export default c;
