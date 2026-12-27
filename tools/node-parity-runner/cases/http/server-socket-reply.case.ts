/**
 * The reply as bytes on the connection: head fields a client sees (`Date`, `Connection`,
 * `Keep-Alive`), a body that ends with the connection, a program answering on `req.socket` or in
 * `'clientError'` itself, and the order of a connection's end.
 */
import type { ParityCase } from '../../src/types.ts';

const c: ParityCase = {
  kind: 'http',
  drainCapMs: 20_000,
  code: `
    const http = require('node:http');
    const { Readable, pipeline } = require('node:stream');
    const run = async (name, handler, { options = {}, setup = () => {}, method = 'GET', headers = {}, send = (req) => req.end() } = {}) => {
      const log = [];
      const p = (x) => log.push(x);
      const server = http.createServer(options, (req, res) => handler(req, res, p));
      setup(server, p);
      await new Promise((ok) => server.listen(0, ok));
      const reply = await new Promise((ok) => {
        const req = http.request({ port: server.address().port, agent: false, method, headers }, (res) => {
          let body = '';
          const { date, ...rest } = res.headers;
          res.on('data', (c) => (body += c)).on('error', (e) => ok('body ' + JSON.stringify(body) + ' ' + e.code));
          res.on('end', () => ok([res.statusCode, res.statusMessage, JSON.stringify(Object.entries(rest).sort()), date !== undefined, JSON.stringify(body)].join(' ')));
        });
        req.on('error', (e) => ok(e.code));
        send(req);
      });
      await new Promise((ok) => setTimeout(ok, 30));
      await new Promise((ok) => server.close(ok));
      console.log(name, '->', reply, '|', log.join(', '));
    };
    const slow = { requestTimeout: 60, headersTimeout: 50, connectionsCheckingInterval: 20 };
    const half = { method: 'POST', send: (req) => req.write('half') };
    (async () => {
      const hold = setInterval(() => {}, 1000); // The runner's drain does not count an open connection.
      await run('head', (req, res) => res.end('ok'));
      await run('no date', (req, res) => { res.sendDate = false; res.write('a'); res.end('b'); });
      await run('keepAliveTimeout', (req, res) => res.end(), { options: { keepAliveTimeout: 9000 }, headers: { connection: 'keep-alive' } });
      await run('Connection: close', (req, res) => { res.setHeader('Connection', 'close'); res.end('x'); });
      await run('unframed', (req, res) => {
        res.useChunkedEncodingByDefault = false; res.write('until '); setTimeout(() => res.end('the end'), 5);
      });
      await run('HEAD', (req, res) => res.end('dropped'), { method: 'HEAD' });
      await run('205', (req, res) => { res.statusCode = 205; res.end(); });
      await run('no hints', (req, res) => { res.writeEarlyHints({}); res.end('plain'); });
      await run('short body', (req, res) => { res.setHeader('Connection', 'close'); res.setHeader('Content-Length', 5); res.end('abc'); });
      await run('source fails', (req, res) => {
        pipeline(Readable.from((async function* () { yield 'abc'; throw new Error('gone'); })()), res, () => {});
      });
      await run('raw reply', (req, res, p) => {
        req.socket.on('close', () => p('closed'));
        p(req.socket.write('HTTP/1.1 202 Raw\\r\\nX-A: 1\\r\\nTransfer-Encoding: chunked\\r\\n\\r\\n3\\r\\nab'));
        req.socket.end('c\\r\\n0\\r\\n\\r\\n');
      });
      await run('not http', (req, res, p) => {
        req.socket.on('close', () => p('closed'));
        req.socket.write('SMTP ready\\r\\n\\r\\n');
      });
      for (const te of ['xchunked', 'chunked, gzip', 'gzip , Chunked']) await run('Transfer-Encoding: ' + te, (req) => {
        req.socket.end('HTTP/1.1 200 OK\\r\\nTransfer-Encoding: ' + te + '\\r\\n\\r\\n1;x=y\\r\\na\\r\\n0\\r\\n\\r\\n');
      });
      for (const head of ['no colon', 'a b: c']) await run(head, (req, res, p) => {
        req.socket.on('close', () => p('closed'));
        req.socket.write('HTTP/1.1 200 OK\\r\\n' + head + '\\r\\n\\r\\nabc');
      });
      await run('a status line in parts', (req) => {
        req.socket.write('HTTP/1.1 2'); req.socket.write('0'); req.socket.end('1 Made\\r\\nContent-Length: 1\\r\\n\\r\\na');
      });
      await run('fragmented chunked head', (req) => {
        const { Buffer } = require('node:buffer');
        const head = Buffer.from('HTTP/1.1 202 Raw\\r\\nX-Name: caf\\xe9\\r\\nTransfer-Encoding: chunked\\r\\n\\r', 'latin1');
        for (let i = 0; i < head.length; i++) req.socket.write(head.subarray(i, i + 1));
        req.socket.end('\\n3\\r\\nabc\\r\\n0\\r\\n\\r\\n');
      });
      await run('unfinished head', (req) => {
        req.socket.write('HTTP/1.1 200 OK\\r\\nX-A: 1');
        req.socket.end('\\r\\n\\r');
      });
      await run('one request per connection', (req, res) => res.end('last'), { setup: (s) => { s.maxRequestsPerSocket = 1; }, headers: { connection: 'keep-alive' } });
      await run('a body like an interim head', (req, res) => { res.write('>'); res.end('HTTP/1.1 100 Continue'); });
      await run('a value keeps its no-break spaces', (req, res) => { res.setHeader('X-A', ' \u00a0a\u00a0 '); res.end(); });
      await run('whole raw reply, never ended', (req, res, p) => {
        req.socket.on('close', () => p('closed'));
        req.socket.write('HTTP/1.1 200 OK\\r\\nTransfer-Encoding: chunked\\r\\n\\r\\n2\\r\\nok\\r\\n0\\r\\n\\r\\n');
      });
      await run('clientError reply', () => {}, { options: slow, ...half, setup: (s, p) => s.once('clientError', (e, socket) => {
        p(e.code + ' ' + socket.writable); socket.end('HTTP/1.1 400 Too Slow\\r\\nConnection: close\\r\\n\\r\\nbye');
      }) });
      await run('res.destroy order', (req, res, p) => {
        req.on('aborted', () => p('aborted')).on('close', () => p('req close')).on('error', (e) => p('req ' + e.code));
        res.on('close', () => p('res close')); req.socket.on('close', (had) => p('socket close ' + had));
        res.destroy(new Error('gone'));
        res.write('x', (e) => p('write ' + e.code));
        p(res.closed + ' ' + res.errored.message);
      }, { setup: (s, p) => s.on('clientError', (e) => p('clientError ' + e.message)) });
      clearInterval(hold);
    })();
  `,
};

export default c;
