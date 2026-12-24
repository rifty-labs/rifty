import type { ParityCase } from '../../src/types.ts';

/**
 * `node:http` ServerResponse.writeHead() Node 24 parity:
 *  - default statusMessage from STATUS_CODES (403 -> Forbidden) & status coercion ('200', 200.7),
 *  - overloads: (status, undefined|null|false, headers), (status, objA, objB) -> objB,
 *    flat array headers, nested [[k, v], ...] pair arrays (direct vs progressive),
 *  - progressive header store semantics: setHeader+removeHeader+writeHead, case-insensitive
 *    object replacement (`{ X: 'a', x: 'b' }`), empty key skip in progressive object & array vs
 *    throw in direct, `{ q: ['a', undefined] }` allowed in progressive vs throw in direct (object, flat
 *    list, pairs; nothing sent, the handler answers 500),
 *    flat-array delete+set key order,
 *  - exact Node 24 incremental validation & error precedence before headersSent = true
 *    (ERR_HTTP_INVALID_STATUS_CODE, progressive header errors before statusMessage check,
 *    partial mutation on `{ y: 2, x: 'bad\nvalue' }` and `['x', 'bad\nvalue']`,
 *    implicit-flush recovery after `writeHead(403, 'bad\nreason')`, ERR_INVALID_HTTP_TOKEN,
 *    ERR_HTTP_INVALID_HEADER_VALUE, ERR_INVALID_CHAR, ERR_INVALID_ARG_VALUE, ERR_INVALID_ARG_TYPE),
 *  - several values of `Cookie` go out as one line, joined before they are checked,
 *  - immediate commit (headersSent = true, post-writeHead status/statusMessage mutations ignored,
 *    second writeHead throws ERR_HTTP_HEADERS_SENT),
 *  - sync writeHead+flushHeaders+destroy (delivers 200 head + body ECONNRESET) vs
 *    sync writeHead+destroy without flushHeaders (request ECONNRESET).
 */
const c: ParityCase = {
  kind: 'http',
  expected: [
    'blocked:403|Forbidden|text/plain|blocked',
    'coerce:200|OK|200|OK',
    'overloads:undef-ok|null-ok|false-ok|second|1, 2|9',
    'progressive:2, 3|{"x-a":["2","3"],"z":42}|none:true|{}',
    'prog-edges:rm={"y":2}|case={"a":"0","x":"b"}|arr-empty={"a":"0","z":"1"}|arr-undef=a, undefined|{"a":"0","q":["a",null]}|order=["y","x"]|ctor=abc|{"a":"0","constructor":"abc"}|twopass=ERR_INVALID_ARG_TYPE:{}|ERR_INVALID_CHAR:{}|emptygetter=false:{"a":"1","z":"2"}|nested=ERR_INVALID_ARG_TYPE:ERR_INVALID_ARG_VALUE|direct-empty=ERR_INVALID_HTTP_TOKEN|direct-case=a, b',
    'validate:ERR_HTTP_INVALID_STATUS_CODE|ERR_INVALID_CHAR|ERR_INVALID_CHAR|ERR_INVALID_HTTP_TOKEN|ERR_HTTP_INVALID_HEADER_VALUE|ERR_INVALID_CHAR|ERR_INVALID_CHAR|ERR_INVALID_ARG_TYPE|ERR_INVALID_ARG_VALUE|{"x-ok":"1","y":2}|false',
    'precedence:prog=ERR_INVALID_HTTP_TOKEN|direct=ERR_INVALID_CHAR|implicit=403|Forbidden|ERR_INVALID_CHAR:ERR_INVALID_CHAR:y|implicit-status=403|Forbidden|ERR_HTTP_INVALID_STATUS_CODE:false:ok',
    'elements:500|Failed|none|ERR_HTTP_INVALID_HEADER_VALUE:false|ERR_HTTP_INVALID_HEADER_VALUE:false|ERR_HTTP_INVALID_HEADER_VALUE:false|ERR_INVALID_CHAR:false',
    'cookie:a=1; b=2|a=1;|c=3|a=1; b=2|ERR_HTTP_INVALID_HEADER_VALUE:false',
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
        case '/coerce-str':
          res.writeHead('200');
          res.end();
          break;
        case '/coerce-float':
          res.writeHead(200.7);
          res.end();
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
        case '/prog-rm':
          res.setHeader('x', '1');
          res.removeHeader('x');
          res.writeHead(200, { y: 2 });
          res.end(JSON.stringify(res.getHeaders()));
          break;
        case '/prog-case':
          res.setHeader('a', '0');
          res.writeHead(200, { '': 'skip', X: 'a', x: 'b' });
          res.end(JSON.stringify(res.getHeaders()));
          break;
        case '/prog-arr-empty':
          res.setHeader('a', '0');
          res.writeHead(200, ['', 'v', 'z', '1']);
          res.end(JSON.stringify(res.getHeaders()));
          break;
        case '/prog-arr-undef':
          res.setHeader('a', '0');
          res.writeHead(200, { q: ['a', undefined] });
          res.end(JSON.stringify(res.getHeaders()));
          break;
        case '/prog-order':
          res.setHeader('x', '1');
          res.setHeader('y', '2');
          res.writeHead(200, ['x', '3']);
          res.end(JSON.stringify(res.getHeaderNames()));
          break;
        case '/prog-ctor':
          res.setHeader('a', '0');
          res.writeHead(200, ['constructor', 'abc']);
          res.end(JSON.stringify(res.getHeaders()));
          break;
        case '/prog-twopass': {
          res.setHeader('a', '1');
          res.setHeader('b', '2');
          let c1 = 'OK';
          try { res.writeHead(200, ['a', 'x', 'b', 'y', 123, 'z']); } catch (e) { c1 = e.code; }
          const h1 = JSON.stringify(res.getHeaders());
          res.setHeader('a', '1');
          res.setHeader('b', '2');
          let c2 = 'OK';
          try { res.writeHead(200, ['a', 'bad\\nval', 'b', 'y']); } catch (e) { c2 = e.code; }
          const h2 = JSON.stringify(res.getHeaders());
          res.end(c1 + ':' + h1 + '|' + c2 + ':' + h2);
          break;
        }
        case '/prog-emptygetter': {
          res.setHeader('a', '1');
          let called = false;
          const h = { get ''() { called = true; return 'v'; }, z: '2' };
          res.writeHead(200, h);
          res.end(String(called) + ':' + JSON.stringify(res.getHeaders()));
          break;
        }
        case '/prog-nested': {
          res.setHeader('a', '1');
          let eEven = 'OK';
          let eOdd = 'OK';
          try { res.writeHead(200, [['a', 'a'], ['b', 'b']]); } catch (e) { eEven = e.code; }
          try { res.writeHead(200, [['a', 'a']]); } catch (e) { eOdd = e.code; }
          res.end(eEven + ':' + eOdd);
          break;
        }
        case '/direct-empty': {
          let err = 'OK';
          try { res.writeHead(200, { '': 'skip', x: '1' }); } catch (e) { err = e.code; }
          res.end(err);
          break;
        }
        case '/direct-case':
          res.writeHead(200, { X: 'a', x: 'b' });
          res.end();
          break;
        case '/validate': {
          res.setHeader('x', '1');
          const codes = [];
          const run = (fn) => { try { fn(); codes.push('OK'); } catch (e) { codes.push(e.code); } };
          run(() => res.writeHead(99));
          run(() => res.writeHead(200, 'Bad\\r\\nReason'));
          // Non-reset statusMessage stays invalid on next writeHead until cleared (x-ok already merged).
          run(() => res.writeHead(200, { 'x-ok': '1' }));
          res.statusMessage = undefined;
          run(() => res.writeHead(200, { 'bad name': '1' }));
          run(() => res.writeHead(200, { 'x-u': undefined }));
          // Progressive object sets y:2 before failing on x:'a\\nb'; flat array deletes x before failing.
          run(() => res.writeHead(200, { y: 2, x: 'a\\nb' }));
          run(() => res.writeHead(200, ['x', 'a\\x01b']));
          run(() => res.writeHead(200, [123, 'val']));
          run(() => res.writeHead(200, ['only-key']));
          const headersAfter = JSON.stringify(res.getHeaders());
          const sent = res.headersSent;
          res.statusCode = 200;
          res.statusMessage = undefined;
          res.end(codes.join('|') + '|' + headersAfter + '|' + String(sent));
          break;
        }
        case '/prec-prog': {
          res.setHeader('a', '0');
          let code = 'OK';
          try { res.writeHead(403, 'bad\\nreason', { 'bad name': '2' }); } catch (e) { code = e.code; }
          res.statusCode = 200;
          res.statusMessage = undefined;
          res.end(code);
          break;
        }
        case '/prec-direct': {
          let code = 'OK';
          try { res.writeHead(403, 'bad\\nreason', { 'bad name': '2' }); } catch (e) { code = e.code; }
          res.statusCode = 200;
          res.statusMessage = undefined;
          res.end(code);
          break;
        }
        case '/implicit-recover': {
          let c1 = 'OK';
          let c2 = 'OK';
          try { res.writeHead(403, 'bad\\nreason'); } catch (e) { c1 = e.code; }
          try { res.end('x'); } catch (e) { c2 = e.code; }
          res.statusMessage = 'Forbidden';
          res.end(c1 + ':' + c2 + ':y');
          break;
        }
        case '/implicit-status': {
          res.statusCode = 99;
          let c1 = 'OK';
          try { res.end('x'); } catch (e) { c1 = e.code; }
          const sent = res.headersSent;
          res.statusCode = 403.7;
          res.end(c1 + ':' + String(sent) + ':ok');
          break;
        }
        case '/elements': {
          const bad = ['a=1', undefined], codes = [];
          for (const h of [{ 'set-cookie': bad }, ['set-cookie', bad], [['set-cookie', bad]], { q: ['a', 'b\\nc'] }]) {
            let code = 'OK';
            try { res.writeHead(403, 'Blocked request', h); } catch (e) { code = e.code; }
            codes.push(code + ':' + res.headersSent);
          }
          if (!res.headersSent) res.writeHead(500, 'Failed');
          res.end(codes.join('|'));
          break;
        }
        case '/cookie': {
          let code = 'OK';
          try { res.writeHead(200, { Cookie: [undefined] }); } catch (e) { code = e.code + ':' + res.headersSent; }
          res.writeHead(200, { Cookie: ['a=1', 'b=2'] });
          res.end(code);
          break;
        }
        case '/cookie-undef':
          res.writeHead(200, ['cookie', ['a=1', undefined]]);
          res.end();
          break;
        case '/cookie-one':
          res.writeHead(200, { cookie: ['c=3'] });
          res.end();
          break;
        case '/cookie-set':
          res.setHeader('Cookie', ['a=1', 'b=2']);
          res.end();
          break;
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

      const cs = await req(port, '/coerce-str');
      const cf = await req(port, '/coerce-float');
      console.log('coerce:' + [cs.status, cs.msg, cf.status, cf.msg].join('|'));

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

      const prm = await req(port, '/prog-rm');
      const pcase = await req(port, '/prog-case');
      const parrEmpty = await req(port, '/prog-arr-empty');
      const parrUndef = await req(port, '/prog-arr-undef');
      const porder = await req(port, '/prog-order');
      const pctor = await req(port, '/prog-ctor');
      const ptwopass = await req(port, '/prog-twopass');
      const pemptygetter = await req(port, '/prog-emptygetter');
      const pnested = await req(port, '/prog-nested');
      const dempty = await req(port, '/direct-empty');
      const dcase = await req(port, '/direct-case');
      console.log('prog-edges:' + [
        'rm=' + prm.body,
        'case=' + pcase.body,
        'arr-empty=' + parrEmpty.body,
        'arr-undef=' + parrUndef.headers.q + '|' + parrUndef.body,
        'order=' + porder.body,
        'ctor=' + pctor.headers.constructor + '|' + pctor.body,
        'twopass=' + ptwopass.body,
        'emptygetter=' + pemptygetter.body,
        'nested=' + pnested.body,
        'direct-empty=' + dempty.body,
        'direct-case=' + dcase.headers.x,
      ].join('|'));

      const val = await req(port, '/validate');
      console.log('validate:' + val.body);

      const pprog = await req(port, '/prec-prog');
      const pdirect = await req(port, '/prec-direct');
      const imp = await req(port, '/implicit-recover');
      const impSt = await req(port, '/implicit-status');
      console.log('precedence:' + [
        'prog=' + pprog.body,
        'direct=' + pdirect.body,
        'implicit=' + [imp.status, imp.msg, imp.body].join('|'),
        'implicit-status=' + [impSt.status, impSt.msg, impSt.body].join('|'),
      ].join('|'));

      const el = await req(port, '/elements');
      console.log('elements:' + [el.status, el.msg, el.headers['set-cookie'] ?? 'none', el.body].join('|'));

      const cookies = [];
      for (const path of ['', '-undef', '-one', '-set']) cookies.push(await req(port, '/cookie' + path));
      console.log('cookie:' + cookies.map((c) => c.headers.cookie).join('|') + '|' + cookies[0].body);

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
