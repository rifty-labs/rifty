/**
 * `require('_http_common')`: its members and its `HTTPParser`, driven as a program drives it. The
 * callbacks, their order and arguments, the pieces and the parse errors, on written messages and on
 * 1200 generated ones (a hash of all; the first that differs is told by its number's own line).
 */
import type { ParityCase } from '../../src/types.ts';

const c: ParityCase = {
  kind: 'http',
  code: `
    const common = require('_http_common');
    const { Buffer } = require('node:buffer');
    const { createHash } = require('node:crypto');
    const { HTTPParser, methods } = common;
    console.log(Object.keys(common).join(), require('node:_http_common') === common);
    console.log(methods.join());
    console.log(Object.entries(HTTPParser).map(([name, value]) => name + '=' + value).join());
    console.log(['parsers', 'freeParser', 'kIncomingMessage', '_checkIsHttpToken', '_checkInvalidHeaderChar', 'isLenient'].map((name) => typeof common[name]).join());
    console.log(common._checkIsHttpToken('a b'), common._checkIsHttpToken('a-b'), common._checkInvalidHeaderChar('a\\n'), common.isLenient());
    const parser = common.parsers.alloc();
    parser.initialize(HTTPParser.RESPONSE, {});
    parser.onIncoming = (res, keep) => { console.log(res.statusCode, res.headers.a, keep, res.constructor.name); res.on('data', (data) => console.log('data ' + data)).on('end', () => console.log('end ' + JSON.stringify(res.trailers))); return 0; };
    parser.socket = new (require('node:stream').PassThrough)();
    console.log(parser.execute(Buffer.from('HTTP/1.1 200 OK\\r\\nA: b\\r\\nTransfer-Encoding: chunked\\r\\n\\r\\n3\\r\\nabc\\r\\n0\\r\\nT: v\\r\\n\\r\\n')));

    const NAMES = ['begin', 'headers', 'complete', 'body', 'end'];
    function run(type, chunks, { max = 0, lenient = 0, skip, throwAt, without, pauseAt, finish } = {}) {
      const log = [];
      const parser = new HTTPParser();
      NAMES.forEach((name, event) => { if (name !== without) parser[event] = function (...args) {
        log.push([name, ...args.map((arg) => Buffer.isBuffer(arg) ? arg.toString('latin1') : arg)]);
        if (this !== parser) log.push('this');
        if (name === throwAt) throw new RangeError(name + log.length);
        if (name === pauseAt) parser.pause();
        if (name === 'complete') return skip;
      }; });
      parser.initialize(type, {}, max, lenient);
      let stopped = false; // Past the first stop Node counts from an address it no longer holds.
      const step = (call, length) => {
        try {
          const value = call();
          if (value instanceof Error) { log.push([value.message, value.code, value.reason, stopped || value.code === 'HPE_PAUSED' ? '' : value.bytesParsed]); stopped = true; }
          else { log.push([stopped || value <= 0 ? '' : value]); if (value !== length) stopped = true; }
        } catch (error) { log.push([error.name, error.message]); stopped = true; }
      };
      for (const chunk of chunks) { step(() => parser.execute(chunk), chunk.length); if (stopped && pauseAt) parser.resume(); }
      if (finish) step(() => { const error = parser.finish(); if (error) delete error.bytesParsed; return error; });
      parser.close();
      return log;
    }
    const bytes = (text) => [Buffer.from(text, 'latin1')];
    const show = (name, type, text, options) => console.log(name + ' ' + JSON.stringify(run(type, bytes(text), options)));
    show('request', 1, 'POST /a?b HTTP/1.1\\r\\nHost: h\\r\\nContent-Length: 2\\r\\n\\r\\nhiGET / HTTP/1.0\\r\\n\\r\\n');
    show('response', 2, 'HTTP/1.1 404 Not Found\\r\\nSet-Cookie: a\\r\\nset-cookie:  b \\t\\r\\nConnection: close\\r\\n\\r\\nrest', { finish: true });
    show('33 headers', 1, 'GET / HTTP/1.1\\r\\n' + Array.from({ length: 33 }, (_, i) => 'h' + i + ': ' + i + '\\r\\n').join('') + '\\r\\n');
    show('upgrade', 1, 'GET / HTTP/1.1\\r\\nConnection: Upgrade\\r\\nUpgrade: x\\r\\n\\r\\nraw', { skip: 2 });
    for (const [name, text, options] of [
      ['method', 'FOO / HTTP/1.1\\r\\n\\r\\n'], ['version', 'GET / HTTP/9.9\\r\\n\\r\\n'], ['token', 'GET / HTTP/1.1\\r\\na b: c\\r\\n\\r\\n'],
      ['length', 'GET / HTTP/1.1\\r\\nContent-Length: 1x\\r\\n\\r\\n'], ['twice', 'GET / HTTP/1.1\\r\\nContent-Length: 1\\r\\nContent-Length: 1\\r\\n\\r\\n'],
      ['both', 'POST / HTTP/1.1\\r\\nContent-Length: 1\\r\\nTransfer-Encoding: chunked\\r\\n\\r\\n'], ['chunk', 'POST / HTTP/1.1\\r\\nTransfer-Encoding: chunked\\r\\n\\r\\nzz\\r\\n'],
      ['overflow', 'GET / HTTP/1.1\\r\\na: ' + 'x'.repeat(300) + '\\r\\n\\r\\n', { max: 200 }], ['thrown', 'POST / HTTP/1.1\\r\\nContent-Length: 1\\r\\n\\r\\nx', { throwAt: 'body' }], ['thrown at the start', 'POST / HTTP/1.1\\r\\nContent-Length: 1\\r\\n\\r\\nx', { throwAt: 'begin' }],
      ['cut', 'GET / HTTP/1.1\\r\\nContent-Length: 5\\r\\n\\r\\nx', { finish: true }],
    ]) show('error ' + name, 1, text, options);

    // One parser called again inside its own callback: whole and cut messages. (A cut body in a chunked one aborts Node.)
    const OK = 'HTTP/1.1 200 OK\\r\\n';
    const outer = { length: OK + 'Content-Length: 5\\r\\n\\r\\nouter', chunked: OK + 'Transfer-Encoding: chunked\\r\\n\\r\\n5\\r\\nouter\\r\\n0\\r\\n\\r\\n' };
    const inner = { whole: OK + 'Content-Length: 2\\r\\n\\r\\nin', status: 'HTTP/1.1 200 O', field: OK + 'X-Lo', value: OK + 'X: lon', body: OK + 'Transfer-Encoding: chunked\\r\\n\\r\\n9\\r\\nabc', extension: OK + 'Transfer-Encoding: chunked\\r\\n\\r\\n9;e=q', none: 'inner' };
    const calls = { finish: (p) => p.finish(), initialize: (p) => p.initialize(2, {}), pause: (p) => p.pause(), remove: (p) => p.remove() };
    for (const [name, text] of Object.entries(inner)) calls[name] = (p) => p.execute(Buffer.from(text));
    const said = (call) => { try { const value = call(); return value instanceof Error ? value.code + ' ' + value.reason : String(value); } catch (error) { return 'threw ' + error.message; } };
    for (const [kind, text] of Object.entries(outer)) for (const [name, call] of Object.entries(calls)) for (const when of [0, 2, 3, 4]) {
      if (kind === 'chunked' && name === 'body') continue;
      const parser = new HTTPParser();
      const log = [];
      let once = true;
      for (const event of [0, 2, 3, 4]) parser[event] = (...args) => {
        log.push(NAMES[event] + (event === 3 ? ' ' + JSON.stringify(String(args[0])) : event === 2 ? ' ' + args[2] : ''));
        if (event === when && once) { once = false; log.push('in=' + said(() => call(parser))); }
      };
      parser.initialize(2, {});
      for (const turn of ['first', 'then']) log.push(turn + '=' + said(() => parser.execute(Buffer.from(text))));
      console.log('inside', kind, name, NAMES[when], log.join(' | '));
    }

    let seed = 20261227;
    const random = () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
    const below = (n) => Math.floor(random() * n);
    const pick = (list) => list[below(list.length)];
    const rare = (odds, list, usual) => pick(random() < odds ? list : usual);
    const fields = (n) => Array.from({ length: n }, () => pick(['a', 'X-Y', 'content', 'z9', 'set-cookie']) + below(50) + rare(0.02, [' : ', ''], [': ', ':', ':  ']) + pick(['v', 'a b', '\\xe9\\xff', '', 'q'.repeat(below(200)), '1,2 ']) + pick(['', '', ' ', '\\t']));
    function message(type) {
      const eol = rare(0.04, ['\\n'], ['\\r\\n']);
      const list = fields(below(pick([4, 4, 40])));
      const body = 'B'.repeat(below(pick([5, 100, 3000])));
      const kind = pick(['none', 'length', 'chunked', 'chunked', 'trailer', 'extension', 'eof', 'both', 'bad']);
      let tail = kind === 'length' || kind === 'eof' || kind === 'bad' ? body : '';
      if (kind === 'length') list.push('Content-Length: ' + body.length);
      if (kind === 'bad') list.push('Content-Length: ' + pick(['-1', 'x', '1x', '99999999999999999999999', '3, 3', '']));
      if (kind === 'both') list.push('Content-Length: 3', 'Transfer-Encoding: chunked');
      if (['chunked', 'trailer', 'extension'].includes(kind)) {
        list.push('Transfer-Encoding: ' + rare(0.3, ['gzip, chunked', 'chunked, gzip', 'identity'], ['chunked', 'Chunked']));
        for (let i = below(5); i > 0; i--) { const data = 'c'.repeat(1 + below(40)); tail += data.length.toString(16) + (kind === 'extension' ? pick([';a=b', ';a="q w"', ';x', ' ;a', ';' + 'e'.repeat(below(20000))]) : '') + eol + data + rare(0.05, ['zz', ''], [eol]); }
        tail += '0' + eol + (kind === 'trailer' ? fields(below(40)).map((field) => field + eol).join('') : '') + eol;
      }
      if (random() < 0.2) list.push('Connection: ' + pick(['close', 'keep-alive', 'upgrade', 'Upgrade, keep-alive']));
      if (random() < 0.1) list.push('Upgrade: x');
      const first = type === 1
        ? rare(0.1, ['get', 'FOO', 'PRI', 'DESCRIBE'], ['GET', 'POST', 'CONNECT', 'QUERY', 'M-SEARCH', 'OPTIONS']) + ' ' + pick(['/', '/a?b#c', 'http://h:1/x', 'h:443', '*', '/\\xe9', '/' + 'p'.repeat(below(300))]) + ' ' + rare(0.1, ['HTTP/2.0', 'HTTP/9.9', 'RTSP/1.0', 'http/1.1'], ['HTTP/1.1', 'HTTP/1.0'])
        : rare(0.05, ['HTTP/3.0', 'HTTX/1.1'], ['HTTP/1.1', 'HTTP/1.0']) + ' ' + rare(0.1, ['99', '2000'], [200, 204, 304, 100, 101, 103, 404]) + pick([' OK', '', ' ', ' N\\xe9 x']);
      return [first, ...list, '', tail].join(eol);
    }
    const codes = {};
    for (let block = 0; block < 12; block++) {
      const hash = createHash('sha256');
      for (let i = 0; i < 100; i++) {
        const type = 1 + below(2);
        const data = Buffer.from(Array.from({ length: 1 + below(3) }, () => message(type)).join(''), 'latin1');
        const size = pick([1e9, 7, 100, 1000]);
        const chunks = [];
        for (let at = 0; at < data.length; at += size) chunks.push(data.subarray(at, at + size));
        const log = run(type, chunks, { max: pick([0, 0, 200, 1000]), lenient: random() < 0.3 ? below(1024) : 0, finish: random() < 0.5, skip: pick([undefined, undefined, 0, 1, 2, true]), throwAt: random() < 0.1 ? pick(NAMES) : '', without: random() < 0.1 ? pick(NAMES) : '' });
        for (const [message, code] of log) if (message === 'Parse Error') codes[code] = (codes[code] ?? 0) + 1;
        hash.update(JSON.stringify(log));
      }
      console.log('generated ' + block + ' ' + hash.digest('hex').slice(0, 16));
    }
    console.log(JSON.stringify(codes));
  `,
};

export default c;
