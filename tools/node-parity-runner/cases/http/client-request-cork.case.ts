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
      // It answers what it was asked first, and leaves the rest unread.
      if (req.url === '/early') return res.end('early');
      const got = [];
      req.on('data', (chunk) => got.push(String(chunk))).on('error', () => {});
      req.on('end', () => res.end(req.url === '/pieces' ? JSON.stringify(got) : got.join('').replace(/x{9,}/g, (it) => it.length)));
    });
    const ask = (port, options, send) => new Promise((resolve) => {
      const seen = [];
      let body = Promise.resolve();
      const req = http.request({ host, port, method: 'POST', ...options });
      const note = (...it) => seen.push(it.join(' '));
      const state = (when) => note(when, req.writableCorked, req.writableLength > 0, req.writableNeedDrain, req.writableHighWaterMark, req.writableObjectMode, req.errored, req.closed, req.writableEnded);
      // Read apart: over a socket of its own it can end after the request's 'close'.
      req.on('response', (res) => { body = (async () => { let text = ''; for await (const chunk of res) text += chunk; return ' | body ' + text; })(); });
      req.on('error', (error) => note('error', error.code ?? error.message)).on('finish', () => note('finish')).on('drain', () => note('drain'));
      req.on('close', () => { state('close'); body.then((text = '') => resolve(seen.join(' | ') + text)); });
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
      'destroyed, then uncorked': [2, (req, state, note) => { req.write('0'); later(() => { req.cork(); req.write('a', (error) => note(1, error.message)); req.destroy(new Error('mine')); later(() => { req.uncork(); state('uncorked'); req.end(); state('ended'); }); }); }],
      'its socket destroyed, then ended': [3, (req, state, note) => { req.write('0'); later(() => { req.cork(); req.write('a', () => note(1)); req.socket.destroy(); later(() => { req.uncork(); req.end('z'); state('ended'); }); }); }],
      'ended with the drain due': [70001, (req, state, note) => { req.write('0'); later(() => { req.on('drain', () => req.write('more')); req.cork(); req.write('x'.repeat(70000)); req.uncork(); note(req.writableNeedDrain); req.end(); }); }, '/', true],
      'ended by the drain': [100000, (req, state, note) => { req.cork(); note(req.write('x'.repeat(100000))); state('large'); req.uncork(); req.once('drain', () => req.end()); }, '/', true],
      'ended by a later drain': [100001, (req, state, note) => { req.write('0'); later(() => { req.cork(); note(req.write('x'.repeat(100000))); req.uncork(); req.once('drain', () => req.end()); }); }, '/', true],
      'piped into': [200001, (req) => { req.write('0'); later(() => { req.cork(); Readable.from([Buffer.alloc(100000, 'x'), Buffer.alloc(100000, 'x')]).pipe(req); setImmediate(() => req.uncork()); }); }, '/', true],
      'uncorked, then the first': [2, (req, state, note) => { req.uncork(); req.write('a', told(note, 1)); later(() => { state('went'); req.cork(); req.end('b'); }); }],
      'destroyed at its socket': [9, (req, state, note) => { req.on('socket', () => later(() => { req.cork(); req.write('a', (error) => note(1, error.message)); req.write('b', (error) => note(2, error.message)); req.destroy(new Error('mine')); state('destroyed'); })); }],
      'answered early': [2, (req, state, note) => { req.write('0'); req.on('response', () => { req.cork(); req.write('a', told(note, 1)); }); }, '/early', true],
      flushed: [1, (req, state) => { req.cork(); req.flushHeaders(); req.write('a'); later(() => { state('held'); req.uncork(); req.end(); }); }],
      pipeline: [2, (req, state, note) => { pipeline(Readable.from(['p', 'q']), req, (error) => note('pipeline', error?.code)); }],
      piped: [2, (req) => { Readable.from(['p', 'q']).pipe(req); }],
      finished: [1, (req, state, note) => { finished(req, (error) => note('finished', error?.code)); req.end('f'); }],
      'a source': [0, (req) => { req.pipe(new PassThrough()); req.end(); }],
    };
    server.listen(0, async () => {
      const { port } = server.address();
      let made = 0;
      // Where one piece ends over a raw connection is the transport's: only '/' there.
      const own = () => { made++; const socket = net.connect(port, host); return Duplex.from({ readable: socket, writable: socket }); };
      for (const [name, [length, send, path = '/', whole]] of Object.entries(programs))
        for (const [how, options] of Object.entries({ chunked: { agent: false }, length: { agent: false, headers: { 'Content-Length': length } }, own: { createConnection: own }, 'own, length': { createConnection: own, headers: { 'Content-Length': length } } }))
          // Over a raw connection the server's FIN races the write.
          if ((!whole || options.headers) && !(path === '/early' && options.createConnection)) console.log(name + ', ' + how + ': ' + (await ask(port, { path: options.createConnection && path === '/pieces' ? '/' : path, ...options }, send)));
      console.log('sockets of its own', made);
      server.close();
    });
  `,
};

export default c;
