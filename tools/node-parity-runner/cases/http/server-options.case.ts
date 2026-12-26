/**
 * `http.createServer(options)`: validation, defaults, what is readable back, unknown keys ignored,
 * and the options a program observes on the wire: message classes, `highWaterMark`,
 * `rejectNonStandardBodyWrites`, `uniqueHeaders`.
 */
import type { ParityCase } from '../../src/types.ts';

const c: ParityCase = {
  kind: 'http',
  code: `
    const http = require('node:http');
    const net = require('node:net');
    const e = (f) => { try { return f(); } catch (x) { return x.name + ' ' + x.code + ' ' + x.message; } };
    const KEYS = ['timeout', 'keepAliveTimeout', 'keepAliveTimeoutBuffer', 'requestTimeout', 'headersTimeout',
      'connectionsCheckingInterval', 'maxHeaderSize', 'maxHeadersCount', 'maxRequestsPerSocket', 'insecureHTTPParser',
      'requireHostHeader', 'joinDuplicateHeaders', 'rejectNonStandardBodyWrites', 'httpAllowHalfOpen', 'allowHalfOpen',
      'pauseOnConnect', 'noDelay', 'keepAlive', 'keepAliveInitialDelay', 'highWaterMark', 'listening', 'maxConnections'];
    const show = (label, s) => console.log(label, KEYS.map((k) => k + '=' + String(s[k])).join(' '));
    show('http defaults', http.createServer());
    show('http set', http.createServer({ keepAliveTimeout: 1, keepAliveTimeoutBuffer: 2, requestTimeout: 30, headersTimeout: 4,
      connectionsCheckingInterval: 5, maxHeaderSize: 6, insecureHTTPParser: true, requireHostHeader: false,
      joinDuplicateHeaders: true, rejectNonStandardBodyWrites: true, noDelay: false, keepAlive: true,
      keepAliveInitialDelay: 9000, highWaterMark: 10, optimizeEmptyRequests: false, nonsense: 1 }));
    show('http short request', http.createServer({ requestTimeout: 100 }));
    show('net defaults', net.createServer());
    show('net set', net.createServer({ allowHalfOpen: true, noDelay: true, keepAlive: true, keepAliveInitialDelay: 2000, highWaterMark: 5, nonsense: 1 }));
    for (const o of [{ maxHeaderSize: 'x' }, { requestTimeout: -1 }, { requestTimeout: 1.5 }, { headersTimeout: null }, { keepAliveTimeout: '5' },
      { requestTimeout: 10, headersTimeout: 20 }, { insecureHTTPParser: 1 }, { requireHostHeader: 0 }, { joinDuplicateHeaders: 'a' },
      { rejectNonStandardBodyWrites: 1 }, { connectionsCheckingInterval: NaN }, { keepAliveInitialDelay: 'x' }, { highWaterMark: 'x' },
      { optimizeEmptyRequests: 1 }, { shouldUpgradeCallback: 1 }, 'str', 5, true]) {
      console.log(JSON.stringify(o), e(() => typeof http.createServer(o)));
    }
    console.log('net', e(() => net.createServer('x')), '|', e(() => net.createServer({ highWaterMark: 'x' })));
    const s = http.createServer();
    console.log('chainable', s.setTimeout(5) === s, s.timeout, s.ref() === s, s.unref() === s, s.setTimeout(0, () => {}) === s, s.listenerCount('timeout'));
    console.log('idle calls', s.closeAllConnections(), s.closeIdleConnections());

    class Req extends http.IncomingMessage { get shout() { return this.url.toUpperCase(); } }
    class Res extends http.ServerResponse { json(v) { this.setHeader('content-type', 'application/json'); this.end(JSON.stringify(v)); } }
    const once = (options, handler, init = {}) => new Promise((ok, no) => {
      const server = http.createServer(options, handler);
      server.listen(0, () => {
        const req = http.request({ port: server.address().port, agent: false, path: '/a?b=1', ...init }, (res) => {
          let body = '';
          res.on('data', (c) => (body += c)).on('end', () => { server.close(); ok([res.statusCode, res.headers, body]); });
        });
        req.on('error', no);
        req.end(init.body);
      });
    });
    (async () => {
      const [, headers, body] = await once({ IncomingMessage: Req, ServerResponse: Res }, (req, res) =>
        res.json([req instanceof Req, res instanceof Res, req.shout, req.headers['x-a'], res.req === req]), { headers: { 'x-a': '1' } });
      console.log('classes', headers['content-type'], body);
      console.log('body', (await once({ IncomingMessage: Req }, async (req, res) => {
        let n = 0; for await (const c of req) n += c.length; res.end('got ' + n);
      }, { method: 'POST', body: 'hello' }))[2]);
      console.log('hwm', (await once({ highWaterMark: 10 }, (req, res) => {
        const large = res.write('1234567890');
        res.end(' ' + large + ' ' + res.writableHighWaterMark);
      }))[2]);
      console.log('strict', (await once({ rejectNonStandardBodyWrites: true }, (req, res) => {
        res.writeHead(204);
        const m = e(() => res.write('x')); console.log(m); res.end();
      }))[0]);
      console.log('unique', (await once({ uniqueHeaders: ['x-one', 'X-Two'] }, (req, res) => {
        res.setHeader('X-One', ['a', 'b']); res.setHeader('x-two', ['c', 'd']); res.setHeader('x-three', ['e', 'f']); res.end();
      }).then(([, h]) => [h['x-one'], h['x-two'], h['x-three']].join(' | '))));
    })();
  `,
};

export default c;
