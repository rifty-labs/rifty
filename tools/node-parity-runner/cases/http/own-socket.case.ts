/**
 * A request over a socket the program made (`createConnection`, an agent's, `req.onSocket`): the bytes
 * that went into it, the events and the answer. The peer is the program's too: a script of replies.
 */
import type { ParityCase } from '../../src/types.ts';

const c: ParityCase = {
  kind: 'http',
  code: `
    const http = require('node:http');
    const { Duplex } = require('node:stream');
    /** One end of a connection: what is written goes to \`peer(text, socket)\`. */
    class Wire extends Duplex {
      constructor(peer, options) { super(options); this.peer = peer; this.sent = ''; }
      _read() {}
      _write(chunk, encoding, done) {
        this.sent += chunk.toString('latin1');
        setImmediate(() => { this.peer?.(this.sent, this); done(); });
      }
      reply(text) { if (!this.destroyed) this.push(text === null ? null : Buffer.from(text, 'latin1')); }
    }
    const EVENTS = ['socket', 'finish', 'drain', 'continue', 'information', 'response', 'upgrade', 'connect', 'abort', 'timeout', 'error', 'close'];
    const show = (value) => value instanceof Error ? value.code + ' ' + value.message : value?.statusCode ? String(value.statusCode) : '';
    async function run(name, { options = {}, peer, go = (req) => req.end(), wait = 250, wire = new Wire(peer) }, later) {
      const log = [];
      const req = http.request({ host: 'example.test', path: '/p', ...options, createConnection: later ? (_, done) => void setTimeout(done, 5, null, wire) : () => wire });
      for (const event of EVENTS) req.on(event, event === 'upgrade' || event === 'connect' ? (res, socket, head) => {
        log.push(event + ' ' + res.statusCode + ' ' + (socket === wire) + ' head=' + head);
        socket.on('data', (data) => log.push('raw ' + data));
        socket.write('after');
      } : (value) => log.push((event + ' ' + show(value)).trim()));
      req.on('response', (res) => {
        res.setEncoding('latin1');
        res.on('data', (data) => log.push('data ' + data));
        for (const event of ['aborted', 'error', 'end', 'close']) res.on(event, (error) => {
          log.push('res ' + event + ' ' + show(error));
          if (event === 'end') log.push('res ' + JSON.stringify([res.httpVersion, res.statusMessage, res.rawHeaders, res.headers, res.trailers, res.complete]));
        });
      });
      let threw = '';
      const waited = new Promise((resolve) => setTimeout(resolve, wait));
      try { await Promise.race([go(req, wire, log), waited]); } catch (error) { threw = show(error); }
      await waited;
      return ['== ' + name + (threw && ' threw ' + threw), JSON.stringify(wire.sent.replace(/(.)\\1{99,}/g, (all, one) => one + '*' + all.length)), log.join(' | '), [req.finished, req.writableFinished, req.destroyed, req.headersSent, req.reusedSocket, req.shouldKeepAlive, req.socket === wire, wire.destroyed, wire.writableEnded].join()].join('\\n');
    }
    const once = (text) => { let done = false; return (sent, wire) => { if (!done) { done = true; wire.reply(text); } }; };
    const whole = (length, text) => (sent, wire) => { const at = sent.indexOf('\\r\\n\\r\\n'); if (at >= 0 && sent.length >= at + 4 + length && !wire.told) { wire.told = true; wire.reply(text); } };
    const OK = 'HTTP/1.1 200 OK\\r\\nContent-Length: 2\\r\\n\\r\\nok';
    const programs = (later) => Promise.all([
      (later) => run('get', { peer: once(OK) }, later),
      (later) => run('keep-alive answer of a request that closes', { peer: once('HTTP/1.1 200 Fine by me\\r\\nConnection: keep-alive\\r\\nSet-Cookie: a=1\\r\\nset-cookie: b=2\\r\\nX: 1\\r\\nx: 2\\r\\nContent-Length: 2\\r\\n\\r\\nok') }, later),
      (later) => run('post with a length', { options: { method: 'POST' }, peer: whole(4, OK), go: (req) => req.end('body') }, later),
      (later) => run('post in pieces', { options: { method: 'POST', headers: { A: ['1', '2'], cookie: ['a=1', 'b=2'], 'X-Num': 5 } }, peer: whole(30, OK), go: (req) => { req.write('one'); req.write(Buffer.from('two'), (error) => 0); req.write('dHdv', 'base64'); req.end('three'); } }, later),
      (later) => run('post later', { options: { method: 'POST' }, peer: whole(30, OK), go: async (req) => { req.write('one'); await new Promise((r) => setTimeout(r, 10)); req.write('two'); req.end(); } }, later),
      (later) => run('a GET with a body', { peer: whole(4, OK), options: { headers: { 'Content-Length': 4 } }, go: (req) => req.end('body') }, later),
      (later) => run('a DELETE with a written body', { options: { method: 'DELETE' }, peer: whole(4, OK), go: (req) => { req.write('bo'); req.end('dy'); } }, later),
      (later) => run('raw headers', { options: { headers: ['Host', 'x', 'B', '2', 'b', '3'] }, peer: once(OK) }, later),
      (later) => run('raw header pairs and a body', { options: { method: 'PUT', headers: [['Host', 'x'], ['Content-Length', '4']] }, peer: whole(4, OK), go: (req) => req.end('body') }, later),
      (later) => run('a kept connection without an agent', { options: { headers: { Connection: 'keep-alive' } }, peer: once(OK) }, later),
      (later) => run('raw headers that keep it', { options: { headers: ['Connection', 'keep-alive', 'Content-Length', '0'] }, peer: once(OK) }, later),
      (later) => run('no default headers', { options: { setDefaultHeaders: false, method: 'POST' }, peer: once(OK), go: (req) => req.end('x') }, later),
      (later) => run('removed headers', { options: { method: 'POST' }, peer: once(OK), go: (req) => { req.removeHeader('connection'); req.removeHeader('Transfer-Encoding'); req.write('x'); req.end(); } }, later),
      (later) => run('a removed length', { options: { method: 'POST' }, peer: once(OK), go: (req) => { req.removeHeader('content-length'); req.end('xy'); } }, later),
      (later) => run('flushed headers', { options: { method: 'POST' }, peer: whole(1, OK), go: async (req, wire, log) => { req.flushHeaders(); await new Promise((r) => setTimeout(r, 10)); log.push('sent ' + JSON.stringify(wire.sent)); req.end('late'); } }, later),
      (later) => run('expect', { options: { method: 'POST', headers: { Expect: '100-continue', 'Content-Length': 4 } }, peer: (sent, wire) => { if (sent.endsWith('body')) wire.reply(OK); else wire.reply('HTTP/1.1 100 Continue\\r\\n\\r\\n'); }, go: (req) => req.on('continue', () => req.end('body')) }, later),
      (later) => run('early hints', { peer: once('HTTP/1.1 103 Early Hints\\r\\nLink: </a>\\r\\n\\r\\n' + OK) }, later),
      (later) => run('chunks and trailers', { peer: once('HTTP/1.1 200 OK\\r\\nTransfer-Encoding: chunked\\r\\nTrailer: T\\r\\n\\r\\n3\\r\\nabc\\r\\n2;x=y\\r\\nde\\r\\n0\\r\\nT: v\\r\\n\\r\\n') }, later),
      (later) => run('a body to the end', { peer: (sent, wire) => { if (wire.told) return; wire.told = true; wire.reply('HTTP/1.0 200 OK\\r\\n\\r\\nab'); setTimeout(() => { wire.reply('cd'); wire.reply(null); }, 10); } }, later),
      (later) => run('byte by byte', { peer: (sent, wire) => { if (wire.told) return; wire.told = true; for (const c of OK) wire.reply(c); } }, later),
      (later) => run('head', { options: { method: 'HEAD' }, peer: once('HTTP/1.1 200 OK\\r\\nContent-Length: 100\\r\\n\\r\\n') }, later),
      (later) => run('304', { peer: once('HTTP/1.1 304 Not Modified\\r\\nContent-Length: 100\\r\\n\\r\\n') }, later),
      (later) => run('upgrade', { options: { headers: { Connection: 'Upgrade', Upgrade: 'x' } }, peer: (sent, wire) => { if (!wire.told) { wire.told = true; wire.reply('HTTP/1.1 101 Go\\r\\nUpgrade: x\\r\\nConnection: Upgrade\\r\\n\\r\\nhead'); } else wire.reply('more'); } }, later),
      (later) => run('CONNECT', { options: { method: 'CONNECT', path: 'far:443' }, peer: (sent, wire) => { if (!wire.told) { wire.told = true; wire.reply('HTTP/1.1 200 Open\\r\\n\\r\\n'); } else wire.reply('tunnel'); } }, later),
      (later) => run('an absolute target', { options: { path: 'http://other/a/../b' }, peer: once(OK) }, later),
      (later) => run('not HTTP', { peer: once('hello there\\r\\n\\r\\n') }, later),
      (later) => run('a bad length', { peer: once('HTTP/1.1 200 OK\\r\\nContent-Length: x\\r\\n\\r\\n') }, later),
      (later) => run('ended before an answer', { peer: (sent, wire) => wire.reply(null) }, later),
      (later) => run('ended in the body', { peer: (sent, wire) => { wire.reply('HTTP/1.1 200 OK\\r\\nContent-Length: 9\\r\\n\\r\\nab'); wire.reply(null); } }, later),
      (later) => run('destroyed by the peer', { peer: (sent, wire) => wire.destroy(Object.assign(new Error('gone'), { code: 'EGONE' })) }, later),
      (later) => run('destroyed in the body', { peer: (sent, wire) => { wire.reply('HTTP/1.1 200 OK\\r\\nContent-Length: 9\\r\\n\\r\\nab'); setTimeout(() => wire.destroy(), 5); } }, later),
      (later) => run('aborted', { peer: () => {}, go: async (req) => { req.end(); await new Promise((r) => setTimeout(r, 80)); req.abort(); } }, later),
      (later) => run('destroyed with an error at once', { peer: once(OK), go: (req) => { req.end(); req.destroy(Object.assign(new Error('mine'), { code: 'EMINE' })); } }, later),
      (later) => run('a signal', { options: { signal: AbortSignal.timeout(80) }, peer: () => {} }, later),
      (later) => run('two answers', { peer: once(OK + OK) }, later),
      (later) => run('write after end', { options: { method: 'POST' }, peer: once(OK), go: (req) => { req.end('x'); req.write('y', (error) => 0); } }, later),
      (later) => run('a refused chunk', { options: { method: 'POST' }, peer: once(OK), go: (req) => { req.write(5); } }, later),
      (later) => run('a small window', { options: { method: 'POST' }, wire: new Wire(whole(90000, OK), { highWaterMark: 1000 }), go: async (req, wire, log) => { log.push('ok ' + req.write('x'.repeat(70000))); await new Promise((r) => req.once('drain', r)); log.push('ok ' + req.write('y'.repeat(20000))); req.end(); } }, later),
    ].map((run) => run(later))).then((texts) => { for (const text of texts) console.log(text); });
    programs(false).then(() => { console.log('\\nthe socket comes later'); return programs(true); });
  `,
};

export default c;
