/**
 * A body whose pieces are longer than the 64 KiB mark, both ways: whatever way its reader takes it
 * (`resume()` that keeps nothing, `'readable'`, `for await`, `pause()`), the writer's `'drain'` comes
 * and the body ends. What the writer's callback or `'drain'` listener throws once the reader took
 * the piece is the program's uncaught error.
 */
import type { ParityCase } from '../../src/types.ts';

const c: ParityCase = {
  kind: 'http',
  code: `
    const http = require('node:http');
    const { Readable } = require('node:stream');
    process.on('uncaughtException', (x) => console.log('UNCAUGHT', x.message));
    const PIECES = 6;
    const send = (to) => {
      let left = PIECES;
      const go = () => {
        while (left-- > 0) if (!to.write(Buffer.alloc(1e5))) return void to.once('drain', go);
        to.end();
      };
      go();
    };
    const answers = {
      '/loop': send,
      '/pipe': (res) => Readable.from(Array.from({ length: PIECES }, () => Buffer.alloc(1e5))).pipe(res),
      '/write': (res) => res.write(Buffer.alloc(1e6), () => { res.end(); throw new Error('write'); }),
      '/drain': (res) => {
        res.write(Buffer.alloc(1e6));
        res.once('drain', () => { res.end(); throw new Error('drain'); });
      },
    };
    const count = (from, start) => {
      let n = 0;
      from.on('data', (d) => (n += d.length));
      start?.(from);
      return new Promise((done) => from.on('end', () => done(n)));
    };
    const readers = {
      data: (from) => count(from),
      paused: (from) => count(from, () => from.on('data', () => {
        from.pause();
        setTimeout(() => from.resume(), 1);
      })),
      resume: (from) => new Promise((done) => from.resume().on('end', () => done('all'))),
      readable: (from) => new Promise((done) => {
        let n = 0;
        from.on('readable', () => { for (let d; (d = from.read()) !== null; ) n += d.length; });
        from.on('end', () => done(n));
      }),
      forAwait: async (from) => {
        let n = 0;
        for await (const d of from) n += d.length;
        return n;
      },
    };
    const server = http.createServer(async (req, res) => {
      if (req.method === 'GET') return void answers[req.url](res);
      res.end(String(await readers[req.url.slice(1)](req)));
    });
    server.listen(0, async () => {
      const port = server.address().port;
      const ask = (path, how) => new Promise((done) =>
        http.get({ port, path, agent: false }, async (res) => done(await readers[how](res))));
      for (const path of ['/loop', '/pipe'])
        for (const how of Object.keys(readers)) console.log(path, how, await ask(path, how));
      for (const how of Object.keys(readers)) {
        const got = await new Promise((done) =>
          send(http.request({ port, path: '/' + how, method: 'POST', agent: false }, async (res) =>
            done(Buffer.concat(await res.toArray()).toString()))));
        console.log('upload', how, got);
      }
      for (const path of ['/write', '/drain'])
        for (const how of ['data', 'resume']) console.log(path, how, await ask(path, how));
      server.close();
    });
  `,
};

export default c;
