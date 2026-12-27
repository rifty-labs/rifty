/**
 * A request's members of `OutgoingMessage` that tell how its writing stands: `cork`, `uncork`, `writable*`, `errored`,
 * `closed`; over `node:http`'s connection and over a socket of the program's own.
 */
import type { ParityCase } from '../../src/types.ts';

const c: ParityCase = {
  kind: 'http',
  drainCapMs: 10_000,
  code: `
    const http = require('node:http');
    const net = require('node:net');
    const { Duplex, PassThrough, Readable, finished, pipeline } = require('node:stream');
    const host = '127.0.0.1';
    const server = http.createServer((req, res) => {
      const got = [];
      req.on('data', (chunk) => got.push(String(chunk))).on('error', () => {});
      req.on('end', () => res.end(req.url === '/pieces' ? JSON.stringify(got) : got.join('').replace(/x{9,}/g, (it) => it.length)));
    });
    const ask = (port, options, send) => new Promise((resolve) => {
      const seen = [];
      const req = http.request({ host, port, method: 'POST', agent: false, ...options });
      const note = (...it) => seen.push(it.join(' '));
      const state = (when) => note(when, req.writableCorked, req.writableLength > 0, req.writableNeedDrain, req.writableHighWaterMark, req.writableObjectMode, req.errored, req.closed, req.writableEnded);
      req.on('response', async (res) => { let text = ''; for await (const chunk of res) text += chunk; note('body', text); });
      req.on('error', (error) => note('error', error.code ?? error.message)).on('finish', () => note('finish')).on('drain', () => note('drain'));
      req.on('close', () => { state('close'); resolve(seen.join(' | ')); });
      state('new');
      send(req, state, note);
    });
    const told = (note, name) => (error) => note(name, error);
    const later = (run) => setTimeout(run, 30);
    // Its length, and what it does.
    const programs = {
      corked: [3, (req, state, note) => { req.cork(); note(req.write('a', told(note, 1)), req.write('b', told(note, 2)), req.write('c')); state('held'); req.uncork(); state('sent'); req.end(); state('ended'); }],
      'corked later': [4, (req, state, note) => { req.write('0'); later(() => { req.cork(); req.write('a', told(note, 1)); later(() => { req.write('b'); state('held'); req.uncork(); later(() => { state('sent'); req.end('z'); }); }); }); }, '/pieces'],
      twice: [3, (req, state) => { req.cork(); req.cork(); req.write('a'); req.uncork(); state('one'); req.write('b'); req.uncork(); state('none'); later(() => req.end('z')); }],
      'uncorked alone': [1, (req, state) => { req.uncork(); state('uncorked'); req.write('a'); req.end(); state('ended'); }],
      nothing: [1, (req, state) => { req.cork(); req.uncork(); state('none'); req.end('x'); }],
      // Without a length Node breaks the body here.
      ended: [3, (req, state, note) => { req.cork(); req.cork(); req.write('a', told(note, 1)); req.write('b', told(note, 2)); req.end('z', told(note, 'end')); state('ended'); }, '/', true],
      'ended later': [2, (req, state, note) => { req.write('0'); later(() => { req.cork(); req.write('a', told(note, 1)); later(() => { note('waited'); req.end(); }); }); }, '/', true],
      destroyed: [3, (req, state, note) => { req.cork(); req.write('a', told(note, 1)); req.destroy(new Error('mine')); state('destroyed'); }],
      large: [200000, (req, state, note) => { note(req.write('x'.repeat(200000))); state('large'); req.once('drain', () => { state('drained'); req.end(); }); }],
      'large, corked': [200001, (req, state, note) => { req.cork(); note(req.write('x'.repeat(200000), told(note, 1))); state('large'); req.write('y'); req.uncork(); state('sent'); req.end(); }],
      // With a length what is written goes out; in chunks Node holds it, and then breaks the body.
      'uncorked twice': [3, (req, state, note) => { req.write('0'); later(() => { req.uncork(); req.write('a', told(note, 1)); later(() => { state('went'); req.cork(); later(() => { req.write('b'); req.end(); }); }); }); }, '/', true],
      'uncorked twice, held': [9, (req, state, note) => { req.write('0'); later(() => { req.uncork(); req.write('a', told(note, 1)); later(() => { state('written'); req.destroy(); }); }); }],
      'ended with more': [4, (req, state, note) => { req.write('0'); later(() => { req.cork(); req.write('a', told(note, 1)); req.write('b', told(note, 2)); req.end('z', told(note, 'end')); state('ended'); }); }, '/pieces', true],
      'destroyed later': [9, (req, state, note) => { req.write('0'); later(() => { req.cork(); req.write('a', (error) => note(1, error.code)); req.write('b', (error) => note(2, error.code)); req.destroy(); state('destroyed'); }); }],
      flushed: [1, (req, state) => { req.cork(); req.flushHeaders(); req.write('a'); later(() => { state('held'); req.uncork(); req.end(); }); }],
      pipeline: [2, (req, state, note) => { pipeline(Readable.from(['p', 'q']), req, (error) => note('pipeline', error?.code)); }],
      piped: [2, (req) => { Readable.from(['p', 'q']).pipe(req); }],
      finished: [1, (req, state, note) => { finished(req, (error) => note('finished', error?.code)); req.end('f'); }],
      'a source': [0, (req) => { req.pipe(new PassThrough()); req.end(); }],
    };
    server.listen(0, async () => {
      const { port } = server.address();
      const own = () => { const socket = net.connect(port, host); return Duplex.from({ readable: socket, writable: socket }); };
      for (const [name, [length, send, path = '/', whole]] of Object.entries(programs))
        for (const [how, options] of Object.entries({ chunked: {}, length: { headers: { 'Content-Length': length } }, own: { createConnection: own }, 'own, length': { createConnection: own, headers: { 'Content-Length': length } } }))
          if (!whole || options.headers) console.log(name + ', ' + how + ': ' + (await ask(port, { path, ...options }, send)));
      server.close();
    });
  `,
};

export default c;
