import type { ParityCase } from '../../src/types.ts';

// The server answers before it has the whole upload. Its keepAliveTimeout then runs from the last bytes it took:
// a client that falls silent is left after one of them, one whose upload is read on is served.
// Not printed: Node resets the first connection (unread bytes), rifty ends it.
// Times: a process that stands still for 1 s between any two steps changes nothing.
const c: ParityCase = {
  kind: 'http',
  drainCapMs: 20_000,
  code: String.raw`
    const http = require('node:http');
    const net = require('node:net');
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    const open = async (keepMs, listener, length) => {
      const server = http.createServer(listener);
      server.keepAliveTimeout = keepMs;
      server.keepAliveTimeoutBuffer = 0;
      await new Promise((r) => server.listen(0, '127.0.0.1', r));
      const s = net.connect({ port: server.address().port, host: '127.0.0.1' });
      let text = '';
      const over = new Promise((r) => s.on('end', r).on('error', r).on('close', r));
      const heard = (what) => Promise.race([over, new Promise((r) => {
        const look = () => text.includes(what) && r();
        s.on('data', look);
        look();
      })]);
      s.on('data', (d) => { text += d.toString('latin1'); });
      await new Promise((r) => s.on('connect', r));
      s.write('POST /upload HTTP/1.1\r\nHost: own.test\r\nContent-Length: ' + length + '\r\n\r\n' + 'a'.repeat(1000));
      await heard('early');
      return { s, over, heard, served: (what) => text.includes(what), close: () => { s.destroy(); server.close(); server.closeAllConnections(); } };
    };
    const silent = async () => {
      const c = await open(1500, (req, res) => {
        req.on('error', () => {});
        req.on('data', () => req.pause());
        res.end('early');
      }, 900000);
      await wait(300);
      const wrote = performance.now();
      c.s.write('b'.repeat(300000));
      let late;
      const tooLate = new Promise((r) => { late = setTimeout(r, 2800, 'still open after it'); });
      const how = await Promise.race([c.over.then(() => (performance.now() - wrote < 1350 ? 'over before it' : 'over')), tooLate]);
      clearTimeout(late);
      c.close();
      return how;
    };
    const slowlyRead = async () => {
      const c = await open(2200, (req, res) => {
        if (req.url === '/next') return void res.end('next');
        req.on('error', () => {});
        req.on('data', () => { req.pause(); setTimeout(() => req.resume(), 300); });
        res.end('early');
      }, 641000);
      c.s.write('b'.repeat(640000));
      c.s.write('GET /next HTTP/1.1\r\nHost: own.test\r\n\r\n');
      await c.heard('next');
      const served = c.served('next');
      c.close();
      return served ? 'served' : 'lost';
    };
    Promise.all([silent(), slowlyRead()]).then(([a, b]) => {
      console.log('silent for one wait: ' + a);
      console.log('slowly read: ' + b);
    });
  `,
};
export default c;
