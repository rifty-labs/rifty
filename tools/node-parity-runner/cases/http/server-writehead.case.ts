import type { ParityCase } from '../../src/types.ts';

/**
 * `node:http` ServerResponse.writeHead() Node 24 parity:
 *  - default statusMessage from STATUS_CODES (403 -> Forbidden),
 *  - overloads: (status, undefined|null|false, headers), (status, objA, objB) -> objB,
 *    flat array headers, nested [[k, v], ...] pair arrays,
 *  - progressive header merge when setHeader() ran before writeHead() vs empty getHeaders() without it,
 *  - validation before headersSent = true (ERR_HTTP_INVALID_STATUS_CODE, ERR_INVALID_CHAR,
 *    ERR_INVALID_HTTP_TOKEN, ERR_HTTP_INVALID_HEADER_VALUE, odd flat array ERR_INVALID_ARG_VALUE),
 *  - immediate commit (headersSent = true, post-writeHead status/statusMessage mutations ignored,
 *    second writeHead throws ERR_HTTP_HEADERS_SENT),
 *  - sync writeHead+flushHeaders+destroy (delivers 200 head + body ECONNRESET) vs
 *    sync writeHead+destroy without flushHeaders (request ECONNRESET).
 */
const c: ParityCase = {
  kind: 'http',
  expected: [
    'blocked:403|Forbidden|text/plain|blocked',
    'overloads:undef-ok|null-ok|false-ok|second|1, 2|9',
    'progressive:2, 3|{"x-a":["2","3"],"z":42}|none:true|{}',
    'validate:ERR_HTTP_INVALID_STATUS_CODE|ERR_INVALID_CHAR|ERR_INVALID_HTTP_TOKEN|ERR_HTTP_INVALID_HEADER_VALUE|ERR_INVALID_ARG_VALUE|false',
    'commit:403||ERR_HTTP_HEADERS_SENT',
    'destroy:flush=200:ECONNRESET|noflush=req:ECONNRESET',
  ].join('\n'),
  code: `
    const http = require('node:http');
    function req(port, path) {
      return new Promise((resolve) => {
        const r = http.get({ host: '127.0.0.1', port, path }, (res) => {
          const chunks = [];
          let resErr = null;
          res.on('data', (c) => chunks.push(c));
          res.on('error', (e) => { resErr = e.code; });
          res.on('close', () => resolve({
            status: res.statusCode,
            msg: res.statusMessage,
            headers: res.headers,
            body: Buffer.concat(chunks).toString(),
            resErr,
          }));
        });
        r.on('error', (e) => resolve({ reqErr: e.code }));
      });
    }

    const server = http.createServer((request, res) => {
      switch (request.url) {
        case '/blocked':
          res.writeHead(403, { 'Content-Type': 'text/plain' });
          res.end('blocked');
          break;
        case '/undef':
          res.writeHead(200, undefined, { 'x-t': 'undef-ok' });
          res.end();
          break;
        case '/null':
          res.writeHead(200, null, { 'x-t': 'null-ok' });
          res.end();
          break;
        case '/false':
          res.writeHead(200, false, { 'x-t': 'false-ok' });
          res.end();
          break;
        case '/two-obj':
          res.writeHead(200, { 'x-t': 'first' }, { 'x-t': 'second' });
          res.end();
          break;
        case '/nested':
          res.writeHead(200, [['x-p', '1'], ['x-p', '2'], ['x-q', 9]]);
          res.end();
          break;
        case '/progressive':
          res.setHeader('x-a', '1');
          res.writeHead(200, ['x-a', '2', 'x-a', '3', 'z', 42]);
          res.end(JSON.stringify(res.getHeaders()));
          break;
        case '/no-progressive':
          res.writeHead(200, { 'x-only': '1' });
          res.end(JSON.stringify({ none: res.getHeader('x-only') === undefined, all: res.getHeaders() }));
          break;
        case '/validate': {
          const codes = [];
          for (const fn of [
            () => res.writeHead(99),
            () => res.writeHead(200, 'Bad\\r\\nReason'),
            () => res.writeHead(200, { 'bad name': '1' }),
            () => res.writeHead(200, { 'x-u': undefined }),
            () => res.writeHead(200, ['only-key']),
          ]) {
            try { fn(); codes.push('OK'); } catch (e) { codes.push(e.code); }
            res.statusMessage = undefined;
          }
          const sent = res.headersSent;
          res.statusCode = 200;
          res.statusMessage = undefined;
          res.end(codes.join('|') + '|' + String(sent));
          break;
        }
        case '/commit': {
          res.writeHead(403, '');
          let second = 'OK';
          try { res.writeHead(200); } catch (e) { second = e.code; }
          res.statusCode = 200;
          res.statusMessage = undefined;
          res.end(second);
          break;
        }
        case '/flush-destroy':
          res.writeHead(200);
          res.flushHeaders();
          res.destroy();
          break;
        case '/noflush-destroy':
          res.writeHead(200);
          res.destroy();
          break;
      }
    });

    server.listen(0, async () => {
      const port = server.address().port;
      const blocked = await req(port, '/blocked');
      console.log('blocked:' + [blocked.status, blocked.msg, blocked.headers['content-type'], blocked.body].join('|'));

      const u = await req(port, '/undef');
      const n = await req(port, '/null');
      const f = await req(port, '/false');
      const two = await req(port, '/two-obj');
      const nested = await req(port, '/nested');
      console.log('overloads:' + [u.headers['x-t'], n.headers['x-t'], f.headers['x-t'], two.headers['x-t'], nested.headers['x-p'], nested.headers['x-q']].join('|'));

      const prog = await req(port, '/progressive');
      const noprog = await req(port, '/no-progressive');
      const noprogJson = JSON.parse(noprog.body);
      console.log('progressive:' + [prog.headers['x-a'], prog.body, 'none:' + noprogJson.none, JSON.stringify(noprogJson.all)].join('|'));

      const val = await req(port, '/validate');
      console.log('validate:' + val.body);

      const commit = await req(port, '/commit');
      console.log('commit:' + [commit.status, commit.msg, commit.body].join('|'));

      const fd = await req(port, '/flush-destroy');
      const nfd = await req(port, '/noflush-destroy');
      console.log('destroy:flush=' + fd.status + ':' + fd.resErr + '|noflush=req:' + nfd.reqErr);
      server.close();
    });
  `,
};

export default c;
