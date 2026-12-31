/**
 * The client leaves on the head by `req.destroy()` or its signal; the server's producer has no end (C12).
 * The writes stop, `'close'` comes, a timer of the same process fires: the loop turns. Not printed: how
 * much was written, the kernel's buffer decides it. A producer that kept the loop is ended by its guard.
 */
import type { ParityCase } from '../../src/types.ts';

const c: ParityCase = {
  kind: 'http',
  code: `
    const http = require('node:http');
    const { Readable, pipeline } = require('node:stream');
    const GUARD_MS = 1500;
    const loop = (size) => (res, more) => {
      const go = () => {
        while (more()) if (!res.write(Buffer.alloc(size, 97))) return void res.once('drain', go);
        res.end();
      };
      res.once('drain', go);
      res.write(Buffer.alloc(4096));
    };
    const producers = {
      'pipeline': (res, more) => {
        const source = new Readable({ read() { this.push(more() ? Buffer.alloc(4096, 97) : null); } });
        pipeline(source, res, () => {});
      },
      'a loop on drain': loop(4096),
      'by one byte': loop(1),
      'past its Content-Length': (res, more) => {
        res.setHeader('content-length', 5000);
        loop(100)(res, more);
      },
    };
    const leaves = {
      'req.destroy()': (req) => req.destroy(),
      'its signal': (req, client) => client.abort(),
    };
    async function scene(name, produce, leave) {
      let closed;
      const serverClosed = new Promise((r) => (closed = r));
      let left = 0;
      let kept = false;
      const server = http.createServer({ highWaterMark: 1024 }, (req, res) => {
        res.on('close', closed);
        res.on('error', () => {});
        produce(res, () => !(kept ||= left > 0 && Date.now() - left > GUARD_MS));
      });
      await new Promise((r) => server.listen(0, r));
      const client = new AbortController();
      let fired;
      const timer = new Promise((r) => (fired = r));
      const req = http.get({ port: server.address().port, agent: false, signal: client.signal }, (res) => {
        res.on('error', () => {});
        left = Date.now();
        setTimeout(fired, 20);
        leave(req, client);
      });
      req.on('error', () => {});
      await Promise.all([serverClosed, timer]);
      console.log(name + ': close, ' + (kept ? 'the loop was kept' : 'the loop turned'));
      server.close();
    }
    (async () => {
      for (const [how, leave] of Object.entries(leaves))
        for (const [what, produce] of Object.entries(producers)) await scene(what + ', ' + how, produce, leave);
    })();
  `,
};

export default c;
