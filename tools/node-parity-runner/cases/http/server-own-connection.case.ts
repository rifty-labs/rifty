/**
 * `server.emit('connection', socket)` with a stream the program made: the requests read off it, the bytes
 * of the answers, the events on both. The client is a script of bytes.
 */
import type { ParityCase } from '../../src/types.ts';

const c: ParityCase = {
  kind: 'http',
  drainCapMs: 20_000,
  code: `
    const http = require('node:http');
    const { Duplex, duplexPair } = require('node:stream');
    const soon = (ms) => new Promise((ok) => setTimeout(ok, ms));
    const HOST = 'Host: a\\r\\n';
    const GET = 'GET /a HTTP/1.1\\r\\n' + HOST + '\\r\\n';
    const text = (bytes) => bytes.replace(/Date: [^\\r]*/g, 'Date: D').replace(/(.)\\1{99,}/g, (all, one) => one + '*' + all.length);
    const show = (error) => error instanceof Error ? error.code + ' ' + error.message : '';
    /** A step: writes \`bytes\`, then waits until the client has read \`last\`, or its end. */
    const until = (bytes, last) => ({ client }) => new Promise((ok) => {
      let read = '';
      client.on('data', (d) => (read += d.toString('latin1')).endsWith(last) && ok()).once('end', ok);
      client.write(bytes, 'latin1');
    });
    /** Bytes go to a server one step at a time; \`listens\`: it has a port, so it keeps a list. */
    async function run(name, steps, { options = {}, on = {}, listens, app, end, set } = {}) {
      const log = [];
      const server = http.createServer(options, app ?? ((req, res) => {
        let body = '';
        req.setEncoding('latin1').on('data', (d) => (body += d)).on('end', () => {
          log.push(['body', body.length > 99 ? body.length : body, JSON.stringify(req.trailers)].join(' '));
          res.end(req.method + ' ' + req.url);
        }).on('error', (e) => log.push('req error ' + show(e))).on('aborted', () => log.push('req aborted')).on('close', () => log.push('req close'));
        res.on('close', () => log.push('res close ' + res.writableFinished));
      }));
      Object.assign(server, set);
      for (const event of ['request', 'checkContinue', 'checkExpectation', 'clientError', 'dropRequest', 'upgrade', 'connect', 'timeout', 'close'])
        if (on[event]) server.on(event, (...args) => { log.push(event); on[event](...args, log); });
      server.prependListener('request', (req) => log.push(['request', req.method, req.url, req.httpVersion, JSON.stringify(req.rawHeaders)].join(' ')));
      if (listens) await new Promise((ok) => server.listen(0, ok));
      const [client, socket] = duplexPair();
      let got = '';
      client.on('data', (d) => (got += d.toString('latin1'))).on('end', () => log.push('client end')).on('error', () => {});
      socket.on('close', () => log.push('socket close')).on('error', (e) => log.push('socket error ' + show(e)));
      server.emit('connection', socket);
      for (const step of [].concat(steps)) {
        if (typeof step === 'function') await step({ client, socket, server, log });
        else if (!client.destroyed) client.write(step, 'latin1');
        await soon(10);
      }
      if (end !== false && !client.writableEnded) client.end();
      await soon(20);
      console.log(['== ' + name, JSON.stringify(text(got)), log.join(' | '), [socket.destroyed, socket.writableEnded, socket.parser == null, socket.server === server].join()].join('\\n'));
      client.destroy();
      socket.destroy();
      if (listens) { server.closeAllConnections(); await new Promise((ok) => server.close(ok)); }
    }
    const post = (head, body = '') => 'POST /p HTTP/1.1\\r\\n' + HOST + head + '\\r\\n' + body;
    const upgrade = 'GET /ws HTTP/1.1\\r\\n' + HOST + 'Connection: Upgrade\\r\\nUpgrade: x\\r\\n\\r\\nhead';
    (async () => {
      // An event that never comes: this row's red with the lines so far, not a silent browser page. Past drainCapMs.
      const hold = setTimeout(() => { console.log('hung'); process.exit(1); }, 25_000);
      await run('a request', GET);
      await run('two, one after the other', [GET, GET]);
      await run('three at once', GET + GET.replace('/a', '/b') + GET.replace('/a', '/c'));
      // The client ends once it has the last answer: /a's 8 ms, armed after the parse, raced its 10 ms step (#2258).
      await run('answered in another order', until(GET + GET.replace('/a', '/b') + GET.replace('/a', '/c'), '/c'), { app: (req, res) => setTimeout(() => res.end(req.url), { '/a': 8, '/b': 4, '/c': 1 }[req.url]) });
      await run('split at each byte', [...GET].map((c) => ({ client }) => void client.write(c)));
      await run('a body by its length', post('Content-Length: 4\\r\\n', 'body'));
      await run('a body in pieces', [post('Content-Length: 4\\r\\n'), 'bo', 'dy']);
      await run('a chunked body, trailers', post('Transfer-Encoding: chunked\\r\\nTrailer: X\\r\\n', '2\\r\\nbo\\r\\n2;ext=1\\r\\ndy\\r\\n0\\r\\nX: 1\\r\\n\\r\\n') + GET);
      await run('HTTP/1.0', 'GET /a HTTP/1.0\\r\\n\\r\\n');
      await run('HTTP/1.0, kept', 'GET /a HTTP/1.0\\r\\nConnection: keep-alive\\r\\n\\r\\n');
      await run('Connection: close', 'GET /a HTTP/1.1\\r\\n' + HOST + 'Connection: close\\r\\n\\r\\n');
      await run('HEAD', 'HEAD /a HTTP/1.1\\r\\n' + HOST + '\\r\\n');
      await run('no Host', 'GET /a HTTP/1.1\\r\\n\\r\\n');
      await run('no Host, allowed', 'GET /a HTTP/1.1\\r\\n\\r\\n', { options: { requireHostHeader: false } });
      await run('repeated headers', 'GET /a HTTP/1.1\\r\\n' + HOST + 'A: 1\\r\\na: 2\\r\\nCookie: x\\r\\nCookie: y\\r\\nSet-Cookie: 1\\r\\nset-cookie: 2\\r\\n\\r\\n', { app: (req, res) => res.end(JSON.stringify(req.headers)) });
      await run('forty headers', 'GET /a HTTP/1.1\\r\\n' + HOST + Array.from({ length: 40 }, (_, i) => 'H' + i + ': ' + i + '\\r\\n').join('') + '\\r\\n', { app: (req, res) => res.end(String(req.rawHeaders.length)) });
      await run('maxHeadersCount', 'GET /a HTTP/1.1\\r\\n' + HOST + 'A: 1\\r\\nB: 2\\r\\nC: 3\\r\\n\\r\\n', { set: { maxHeadersCount: 2 }, app: (req, res) => res.end(JSON.stringify(req.headers)) });
      await run('not HTTP', 'hello\\r\\n\\r\\n');
      await run('not HTTP after an answer', [GET, 'hello\\r\\n\\r\\n']);
      await run('TLS', '\\x16\\x03\\x01\\x02\\x00\\x01');
      await run('a length and chunks', post('Content-Length: 4\\r\\nTransfer-Encoding: chunked\\r\\n', '0\\r\\n\\r\\n'));
      await run('the same, lenient', post('Content-Length: 4\\r\\nTransfer-Encoding: chunked\\r\\n', '0\\r\\n\\r\\n'), { options: { insecureHTTPParser: true } });
      await run('a header line without a colon', 'GET /a HTTP/1.1\\r\\n' + HOST + 'bad\\r\\n\\r\\n');
      await run('headers over 16 KiB', 'GET /a HTTP/1.1\\r\\n' + HOST + 'A: ' + 'x'.repeat(17000) + '\\r\\n\\r\\n');
      await run('maxHeaderSize', 'GET /a HTTP/1.1\\r\\n' + HOST + 'A: ' + 'x'.repeat(200) + '\\r\\n\\r\\n', { options: { maxHeaderSize: 100 } });
      await run('chunk extensions over 16 KiB', post('Transfer-Encoding: chunked\\r\\n', '2;' + 'x'.repeat(17000) + '\\r\\nbo\\r\\n'));
      await run('clientError answers', 'hello\\r\\n\\r\\n', { on: { clientError: (e, s, log) => { log.push(show(e), String(e.bytesParsed), String(e.rawPacket)); s.end('HTTP/1.1 400 Mine\\r\\n\\r\\n'); } } });
      await run('Expect: 100-continue', [post('Content-Length: 4\\r\\nExpect: 100-continue\\r\\n'), 'body']);
      await run('checkContinue', [post('Content-Length: 4\\r\\nExpect: 100-continue\\r\\n'), 'body'], { on: { checkContinue: (req, res) => { res.writeContinue(); req.resume().on('end', () => res.end('mine')); } } });
      await run('another expectation', post('Expect: x\\r\\nContent-Length: 0\\r\\n'));
      await run('checkExpectation', post('Expect: x\\r\\nContent-Length: 0\\r\\n'), { on: { checkExpectation: (req, res) => res.end('mine') } });
      await run('upgrade', [upgrade, 'more'], { on: { upgrade: (req, socket, head, log) => { log.push(String(head), String(req.upgrade), String(socket.listenerCount('data'))); socket.on('data', (d) => { log.push('raw ' + d); socket.write('echo ' + d); }); socket.write('HTTP/1.1 101 S\\r\\n\\r\\n'); } } });
      await run('upgrade, nobody listens', upgrade);
      await run('CONNECT', 'CONNECT b:1 HTTP/1.1\\r\\n' + HOST + '\\r\\nraw', { on: { connect: (req, socket, head, log) => { log.push(req.url, String(head)); socket.end('HTTP/1.1 200 OK\\r\\n\\r\\n'); } } });
      await run('CONNECT, nobody listens', 'CONNECT b:1 HTTP/1.1\\r\\n' + HOST + '\\r\\n');
      await run('the preface of HTTP/2', 'PRI * HTTP/2.0\\r\\n\\r\\nSM\\r\\n\\r\\n');
      await run('maxRequestsPerSocket', [GET, GET, GET], { set: { maxRequestsPerSocket: 2 }, on: { dropRequest: () => {} } });
      await run('the client ends inside a body', post('Content-Length: 9\\r\\n', 'body'));
      await run('the client ends before the answer', [GET, ({ client }) => void client.end()], { app: (req, res) => setTimeout(() => res.end('late'), 20) });
      await run('the same, half open', [GET, ({ client }) => void client.end(), () => soon(30)], { set: { httpAllowHalfOpen: true }, app: (req, res) => setTimeout(() => res.end('late'), 20) });
      await run('the connection breaks inside a body', [post('Content-Length: 9\\r\\n', 'body'), ({ socket }) => void socket.destroy()]);
      await run('the connection breaks before the answer', [GET, ({ socket }) => void socket.destroy()], { app: (req, res) => { res.on('close', () => res.write('x', (e) => e)); } });
      await run('req.destroy()', GET, { app: (req) => req.destroy() });
      await run('an answer without a length, trailers', GET, { app: (req, res) => { res.setHeader('Trailer', 'X'); res.write('a'); res.write('b'); res.addTrailers({ X: '1' }); res.end('c'); } });
      await run('304', GET, { app: (req, res) => { res.statusCode = 304; res.end(); } });
      await run('early hints', GET, { app: (req, res) => { res.writeEarlyHints({ link: '</a>; rel=preload' }); res.writeProcessing(); res.end('x'); } });
      await run('written on the socket', GET, { app: (req) => req.socket.end('HTTP/1.1 200 Raw\\r\\n\\r\\nraw') });
      await run('its own classes', GET, { options: { IncomingMessage: class Mine extends http.IncomingMessage {}, ServerResponse: class Yours extends http.ServerResponse {} }, app: (req, res) => res.end(req.constructor.name + ' ' + res.constructor.name) });
      await run('uniqueHeaders', GET, { options: { uniqueHeaders: ['x-a'] }, app: (req, res) => { res.setHeader('x-a', ['1', '2']); res.setHeader('x-b', ['1', '2']); res.end(); } });
      await run('server.setTimeout is for a net.Socket', [() => soon(30), GET], { set: { timeout: 15 }, on: { timeout: () => {} } });
      await run('an idle time after the answer', [GET, () => soon(60)], { options: { keepAliveTimeout: 20, keepAliveTimeoutBuffer: 0 }, end: false });
      await run('headersTimeout', ['GET /a HTTP/1.1\\r\\n', () => soon(120)], { listens: true, end: false, options: { headersTimeout: 40, requestTimeout: 500, connectionsCheckingInterval: 10 } });
      await run('requestTimeout', [post('Content-Length: 9\\r\\n', 'bo'), () => soon(120)], { listens: true, end: false, options: { headersTimeout: 40, requestTimeout: 50, connectionsCheckingInterval: 10 } });
      await run('idle between two requests, past both limits', [GET, () => soon(120), GET], { listens: true, end: false, options: { headersTimeout: 40, requestTimeout: 50, connectionsCheckingInterval: 10 } });
      await run('nothing in time', [() => soon(120)], { listens: true, end: false, options: { headersTimeout: 40, requestTimeout: 50, connectionsCheckingInterval: 10 } });
      await run('closeIdleConnections, before a request', [({ server }) => server.closeIdleConnections()], { listens: true, end: false });
      await run('closeIdleConnections, between two', [GET, ({ server }) => server.closeIdleConnections()], { listens: true, end: false });
      await run('closeIdleConnections, before the answer', [GET, ({ server }) => server.closeIdleConnections()], { listens: true, end: false, app: () => {} });
      await run('closeAllConnections', [GET, ({ server }) => server.closeAllConnections()], { listens: true, end: false, app: () => {} });
      await run('closeAllConnections of a server without a port', [GET, ({ server }) => server.closeAllConnections()], { end: false });
      await run('close()', [GET, ({ server }) => void server.close()], { listens: true, end: false });

      const server = http.createServer();
      const [, socket] = duplexPair();
      server.emit('connection', socket);
      try { socket.setEncoding('utf8'); } catch (e) { console.log(e.code); }
      console.log(server.listeners('connection').map((f) => f.name), http._connectionListener?.name, http._connectionListener?.length, http._connectionListener === server.listeners('connection')[0]);
      try { http.createServer().emit('connection', {}); } catch (e) { console.log(e.name, e.message); }
      clearTimeout(hold);
    })();
  `,
};

export default c;
