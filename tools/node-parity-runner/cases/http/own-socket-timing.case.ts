/**
 * A socket of the program's own and when the request learns of it: at once or later. What `write()` answers
 * inside `'socket'`, what was asked of the socket before it came, headers changed after `end()`, and the
 * request options that only such a request honours.
 */
import type { ParityCase } from '../../src/types.ts';

const c: ParityCase = {
  kind: 'http',
  drainCapMs: 30_000,
  code: `
    const http = require('node:http');
    const { Duplex } = require('node:stream');
    /** The log is whole: nothing came for 20 turns of the loop. A turn runs its timers and its immediates: rifty's own steps are both. */
    const turn = () => new Promise((resolve) => setTimeout(() => setImmediate(resolve), 0));
    const quiet = async (log) => {
      for (let left = 20, seen = log.length; left; left--) {
        await turn();
        if (log.length !== seen) { seen = log.length; left = 21; }
      }
    };
    async function run(name, later, options, go) {
      const log = [];
      let last;
      const wire = new Duplex({
        highWaterMark: 8,
        read() {},
        write(chunk, encoding, done) { log.push(chunk.toString('latin1')); setImmediate(done); },
      });
      for (const method of ['setNoDelay', 'setKeepAlive', 'setTimeout']) wire[method] = (...args) => { log.push(method + ' ' + args.map(String).join()); return wire; };
      try {
        const req = http.request({ host: 'example.test', method: 'POST', ...options, createConnection: later ? (_, done) => void setTimeout(done, 5, null, wire) : () => wire });
        for (const event of ['socket', 'drain', 'prefinish', 'finish', 'close']) req.on(event, () => log.push('<' + event + (event === 'prefinish' ? ' ' + req.finished + ' ' + req.writableEnded : '') + '>'));
        req.on('error', (error) => log.push('<error ' + error.code + '>'));
        last = '<socket>';
        await go(req, (...values) => log.push('[' + values.join() + ']'), wire);
        last = '<finish>';
      } catch (error) { log.push('threw ' + error.name + ' ' + error.code + ' ' + error.message); }
      while (last && !log.includes(last)) await turn();
      await quiet(log);
      wire.destroy();
      return name + (later ? ' later ' : ' now ') + JSON.stringify(log);
    }
    const nine = '123456789';
    const programs = [
      ['write in the socket listener', {}, (req, say, wire) => {
        req.on('socket', () => { say(req.write(nine), wire.writableLength > 0); });
        req.once('drain', () => req.end());
      }],
      ['the same after a write', {}, (req, say) => { say(req.write('a')); req.on('socket', () => { say(req.write('b')); req.end('c'); }); }],
      ['end in the socket listener', {}, (req) => { req.on('socket', () => req.end(nine)); }],
      ['write between two ticks of it', {}, (req, say) => { req.on('socket', () => process.nextTick(() => { say(req.write(nine)); req.end(); })); }],
      ['socket options before it', {}, (req) => { req.setNoDelay(true); req.setSocketKeepAlive(true, 25); req.end('a'); }],
      ['socket options undone before it', {}, (req) => { req.setNoDelay(true); req.setNoDelay(false); req.setSocketKeepAlive(false); req.end('a'); }],
      ['trailers', {}, (req) => { req.write('a'); req.addTrailers({ T: 'v', U: ['w', 'x'] }); req.end(); }],
      ['trailers without chunks', { headers: { 'Content-Length': 1 } }, (req) => { req.write('a'); req.addTrailers([['T', 'v']]); req.end(); }],
      ['bad trailers', {}, (req) => { req.write('a'); req.addTrailers({ 'a b': 'v' }); }],
      ['a header changed after end', {}, (req) => { const value = ['a', 'b']; req.setHeader('X', value); req.end(); value[1] = 'changed'; }],
      ['raw headers changed after end', { headers: [['X', 'a'], ['Y', 'b']] }, function (req) { req.end(); this.headers[1][1] = 'changed'; }],
      ['uniqueHeaders', { uniqueHeaders: ['x'], headers: { X: ['a', 'b'], Y: ['a', 'b'] } }, (req) => req.end()],
      ['no chunks by default', {}, (req) => { req.useChunkedEncodingByDefault = false; req.write('data'); req.end(); }],
      ['strictContentLength kept', { headers: { 'Content-Length': 2 } }, (req) => { req.strictContentLength = true; req.end('ab'); }],
      ...[{ maxHeaderSize: -1 }, { maxHeaderSize: 1.5 }, { maxHeaderSize: '9' }, { maxHeaderSize: null }, { insecureHTTPParser: 'false' }, { joinDuplicateHeaders: 0 }]
        .map((options) => [JSON.stringify(options), options, (req) => req.end()]),
    ];
    /** The order of an abort in the middle of the answer. */
    const abort = async (name, later, go) => {
      const log = [];
      const wire = new Duplex({ read() {}, write(chunk, encoding, done) { done(); if (!wire.told) { wire.told = true; setImmediate(() => wire.push('HTTP/1.1 200 OK\\r\\nContent-Length: 9\\r\\n\\r\\nab')); } } });
      const req = http.get({ host: 'example.test', createConnection: later ? (_, done) => void setTimeout(done, 5, null, wire) : () => wire });
      for (const event of ['abort', 'error', 'close']) req.on(event, () => log.push(event));
      req.on('response', (res) => {
        for (const event of ['aborted', 'error', 'close']) res.on(event, () => log.push('res ' + event));
        if (go) res.on('data', () => go(() => req.abort())); else req.abort();
      });
      while (!log.includes('res close')) await turn();
      await quiet(log);
      return 'abort ' + name + ' ' + log.join();
    };
    const all = [];
    for (const later of [false, true]) for (const [name, options, go] of programs) all.push(run(name, later, options, go.bind(options)));
    // Only at once: rifty learns that the request is written by Node when its socket comes.
    all.push(run('strictContentLength broken', false, { headers: { 'Content-Length': 5 } }, (req) => { req.strictContentLength = true; req.end('ab'); }));
    for (const later of [false, true]) {
      all.push(abort('in response', later), abort('in data', later, (run) => run()), abort('in a tick', later, (run) => process.nextTick(run)));
      all.push(abort('in a promise', later, (run) => Promise.resolve().then(run)), abort('in an immediate', later, setImmediate));
    }
    Promise.all(all).then((lines) => { console.log(lines.join('\\n')); });
  `,
};

export default c;
